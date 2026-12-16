# Модель данных

Три таблицы в PostgreSQL. Как они меняются при событиях, описано в [tech-design.md](tech-design.md#6-потоки). Ссылки «Р5» и т. п. ведут на решения в [DECISIONS.md](../DECISIONS.md).

```mermaid
erDiagram
  bets {
    text bet_id PK
    text player_id "null у отметки"
    text currency "null у отметки"
    numeric stake "null у отметки"
    numeric win_amount "null у отметки"
    numeric rate "null у отметки"
    numeric points "0 по умолчанию"
    timestamptz settled_at "null у отметки"
    timestamptz rolled_back_at "null, пока не отменена"
    timestamptz updated_at
  }
  score_entries {
    bigint id PK
    text bet_id FK "UK с kind"
    text player_id
    text kind "settle | rollback"
    numeric points "со знаком"
    timestamptz created_at
  }
  player_scores {
    text player_id PK
    numeric points
    timestamptz updated_at
  }
  bets ||--o{ score_entries : "0–2 проводки"
  player_scores ||--o{ score_entries : "сумма проводок"
```

| Таблица | Роль | Меняется |
|---|---|---|
| `bets` | Состояние ставки, идемпотентность, строка для блокировки | INSERT и UPDATE |
| `score_entries` | Журнал проводок: каждое изменение очков (Р15) | Только INSERT |
| `player_scores` | Готовая сумма журнала по игроку, из неё строится снимок (Р3) | Upsert |

Все три меняются в одной транзакции.

## Связи

| Связь | Внешний ключ | Почему |
|---|---|---|
| `score_entries.bet_id → bets.bet_id` | Есть | Строка ставки всегда появляется раньше проводки, в той же транзакции. Ключ ловит проводку на несуществующую ставку. Проверка дешёвая: строка ставки уже заблокирована `FOR UPDATE` |
| `score_entries.player_id → player_scores` | Нет | В потоке проводка пишется раньше, чем создаётся строка игрока. При первом выигрыше ключ упал бы |
| `bets.player_id → player_scores` | Нет | У проигравшего нет строки в `player_scores` (Р13) |

Связи без ключа держит транзакция, а проверяют тесты на инварианты.

В проде старые данные удаляют партициями (Р3): из-за ключа сначала проводки, потом ставки.

## `bets`

Состояние ставки. Одна строка на `betId`, отвечает за идемпотентность и блокировку (Р4, Р5). Строка меняется, поэтому история изменений очков хранится не здесь, а в `score_entries`.

| Поле | Тип | Комментарий |
|---|---|---|
| `bet_id` | text, PK | Ключ идемпотентности |
| `player_id` | text, null | |
| `currency` | text, null | В верхнем регистре (Р7) |
| `stake`, `win_amount` | numeric, null | Значения из события |
| `rate` | numeric, null | Курс к USD на момент обработки (Р12). Пишется у каждой рассчитанной ставки, даже если очков 0 |
| `points` | numeric, not null, default 0 | `win_amount × rate` или 0: проигрыш, вне дат турнира (Р2), settled после rollback (Р5) |
| `settled_at` | timestamptz, null | Из события. Пусто, пока settled не пришёл |
| `rolled_back_at` | timestamptz, null | Из события rollback (Р5) |
| `updated_at` | timestamptz, not null, default now() | Время последнего изменения строки. При `UPDATE` ставится явно: default работает только при вставке |

Состояние ставки следует из двух полей, отдельной колонки `status` нет:

| `settled_at` | `rolled_back_at` | Состояние |
|---|---|---|
| есть | пусто | Рассчитана, очки начислены |
| пусто | есть | Отметка «отменена»: rollback пришёл раньше settled |
| есть | есть | Отменена. Очки сняты или не начислялись |

Поля расчёта (`player_id`, `currency`, `stake`, `win_amount`, `rate`, `settled_at`) заполнены либо все, либо ни одного. Settled после отметки дописывает их все, включая курс, а очки ставит 0 (Р5).

Типы `numeric` без точности и масштаба: хранят любое десятичное число точно (Р9).

Дубль с другим содержимым (Р8) сравнивается по значению, а не по строке: `"1.5"` и `"1.50"` — одна сумма, `settledAt` в разных часовых поясах может быть одним моментом.

## `score_entries`

Журнал проводок (Р15). Строки никогда не меняются и не удаляются.

| Поле | Тип | Комментарий |
|---|---|---|
| `id` | bigint, identity, PK | Порядок записи |
| `bet_id` | text, not null, FK → `bets` | Ставка, к которой относится проводка |
| `player_id` | text, not null | Копия из `bets`, чтобы сумма по игроку не требовала join |
| `kind` | text, not null | `settle` — начисление, `rollback` — отмена |
| `points` | numeric, not null | Со знаком: `+108` при начислении, `−108` при отмене |
| `created_at` | timestamptz, not null, default now() | Время обработки у нас |

- Проводка пишется только для ненулевых очков. Проигрыш, ставка вне дат турнира и settled после rollback проводки не дают.
- Инварианты: `player_scores.points` = сумма проводок игрока. Сумма проводок по ставке = `bets.points`, если ставка не отменена, иначе 0.

## `player_scores`

Текущие очки игрока. Из неё раз в секунду строится снимок лидерборда (Р3).

| Поле | Тип | Комментарий |
|---|---|---|
| `player_id` | text, PK | |
| `points` | numeric, not null | Сумма проводок игрока из `score_entries` |
| `updated_at` | timestamptz, not null, default now() | Время последнего изменения очков. Решает ничьи (Р6). В `ON CONFLICT DO UPDATE` ставится явно: `updated_at = now()` |

Строка появляется с первым выигрышем. Проигрыши её не создают (Р13). Если откатили все выигрыши, строка остаётся с `points = 0`, и снимок её не берёт: `WHERE points > 0`.

`not null` на `updated_at` важен: Postgres при сортировке по возрастанию ставит пустые значения в конец. Пустое время тихо опустило бы игрока ниже соперника с теми же очками.

## Ограничения

Инварианты держат код и тесты, а ограничения — вторая линия защиты в самой базе. При нарушении база откатывает транзакцию с ошибкой `23514`. По Р20 это постоянная ошибка: событие уходит в DLQ, в логе — имя ограничения.

| Таблица | Ограничение | Какой баг ловит |
|---|---|---|
| `score_entries` | `kind IN ('settle', 'rollback')` | Опечатка в виде проводки |
| `score_entries` | `(kind = 'settle' AND points > 0) OR (kind = 'rollback' AND points < 0)` | Отмена с плюсом вместо минуса. Нулевая проводка (Р15) |
| `bets` | `points >= 0` | Отрицательные очки за ставку |
| `bets` | `rate > 0` | Нулевой или отрицательный курс |
| `bets` | `settled_at IS NOT NULL OR rolled_back_at IS NOT NULL` | Строка без расчёта и без отмены |
| `bets` | `num_nulls(player_id, currency, stake, win_amount, rate, settled_at) IN (0, 6)` | Settled после отметки дописал не все поля |
| `player_scores` | `points >= 0` | Rollback снял очки, которых не начисляли |

## Права

Таблицы создаёт и владеет ими `tournament_migrator` (Р17). Сервис ходит ролью `tournament_app` (Р19):

| Таблица | `tournament_app` |
|---|---|
| `bets` | `SELECT`, `INSERT`, `UPDATE` |
| `score_entries` | `SELECT`, `INSERT`. Без `UPDATE` и `DELETE`: журнал защищает сама база (Р15) |
| `player_scores` | `SELECT`, `INSERT`, `UPDATE` |

drizzle-kit не генерирует `GRANT`. Права выдаёт ручная миграция (`drizzle-kit generate --custom`) рядом с той, что создаёт таблицу.

## Индексы

| Индекс | Зачем |
|---|---|
| `bets (bet_id)`, PK | Дедупликация и блокировка строки ставки |
| `score_entries (bet_id, kind)`, unique | Не больше одного начисления и одной отмены на ставку. Вторая защита от дублей |
| `player_scores (player_id)`, PK | Атомарный upsert очков |
| `player_scores (points DESC, updated_at ASC, player_id ASC) WHERE points > 0` | Снимок читается в готовом порядке рейтинга (Р6). Частичный: снимок берёт только игроков с очками больше 0 (Р13) |

Прод-шаги, в V1 таких запросов нет:

- `score_entries (player_id, created_at)` — история очков игрока для поддержки (Р15).
- `bets (rolled_back_at) WHERE settled_at IS NULL` — метрика «потерянных» rollback: отметки старше часа без settled (Р5).
