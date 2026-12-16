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
    numeric rate "курс на момент начисления"
    numeric points "0 по умолчанию"
    timestamptz settled_at "null у отметки"
    timestamptz rolled_back_at "null, пока не отменена"
    timestamptz updated_at
  }
  score_entries {
    bigint id PK
    text bet_id "UK с kind"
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

Все три меняются в одной транзакции. Внешних ключей нет: у отметки от ранней отмены нет `player_id`. Связи логические, их держит транзакция.

## `bets`

Состояние ставки. Одна строка на `betId`, отвечает за идемпотентность и блокировку (Р4, Р5). Строка меняется, поэтому история изменений очков хранится не здесь, а в `score_entries`.

| Поле | Тип | Комментарий |
|---|---|---|
| `bet_id` | text, PK | Ключ идемпотентности |
| `player_id` | text, null | |
| `currency` | text, null | В верхнем регистре (Р7) |
| `stake`, `win_amount` | numeric, null | Как пришли в событии |
| `rate` | numeric, null | Курс к USD на момент начисления (Р12) |
| `points` | numeric, not null, default 0 | `win_amount × rate` или 0: вне дат турнира (Р2), settled после rollback (Р5) |
| `settled_at` | timestamptz, null | Из события. Пусто, пока settled не пришёл |
| `rolled_back_at` | timestamptz, null | Из события rollback (Р5) |
| `updated_at` | timestamptz | Время последнего изменения строки |

Состояние ставки следует из двух полей, отдельной колонки `status` нет:

| `settled_at` | `rolled_back_at` | Состояние |
|---|---|---|
| есть | пусто | Рассчитана, очки начислены |
| пусто | есть | Отметка «отменена»: rollback пришёл раньше settled |
| есть | есть | Отменена. Очки сняты или не начислялись |

Типы `numeric` без точности и масштаба: хранят любое десятичное число точно (Р9).

## `score_entries`

Журнал проводок (Р15). Строки никогда не меняются и не удаляются.

| Поле | Тип | Комментарий |
|---|---|---|
| `id` | bigint, identity, PK | Порядок записи |
| `bet_id` | text, not null | Ставка, к которой относится проводка |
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
| `updated_at` | timestamptz | Время последнего изменения очков. Решает ничьи (Р6) |

Строка появляется с первым выигрышем. Проигрыши её не создают (Р13).

## Индексы

| Индекс | Зачем |
|---|---|
| `bets (bet_id)`, PK | Дедупликация и блокировка строки ставки |
| `score_entries (bet_id, kind)`, unique | Не больше одного начисления и одной отмены на ставку. Вторая защита от дублей |
| `player_scores (player_id)`, PK | Атомарный upsert очков |
| `player_scores (points DESC, updated_at ASC, player_id ASC) WHERE points > 0` | Снимок читается в готовом порядке рейтинга (Р6). Частичный: снимок берёт только игроков с очками больше 0 (Р13) |

Индекс `score_entries (player_id, created_at)` для истории очков игрока в V1 не нужен: такого запроса нет. Это прод-шаг (Р15).
