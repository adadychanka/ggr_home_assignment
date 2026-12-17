# Финальное ревью проекта перед сдачей

Дата проверки: 2026-12-17  
Коммит: `25600fb` (`Sync docs and C4 diagrams with code and remove roadmap`)

## Общий вердикт

Проект готов к сдаче по функциональности, качеству кода и тестовому покрытию. Свежий запуск через `docker compose up --build` и локальный запуск из `README.md` проходят успешно, все проверки и интеграционные тесты зелёные, инварианты данных выдерживаются под всплеском 5000 событий.

Найдено **3 замечания среднего приоритета** (свежая среда с ранними версиями Node 24, права `tournament-service` в RabbitMQ vs `DECISIONS.md #19`, отсутствие `--wait` в локальной инструкции) и **4 мелких замечания** (гигиена репозитория и пограничные мелочи). Критических багов и нарушений доменных инвариантов не обнаружено.

---

## Что проверено фактически

| Проверка | Команда / сценарий | Результат |
|---|---|---|
| Быстрые проверки | `npm run check` (`typecheck`, `lint`, `format:check`, `test:unit`, `db:check`) | ✅ Пройдено (0 ошибок, 0 предупреждений, 15 сьютов / 145 юнит-тестов, дрейфа схемы нет) |
| Интеграционные тесты | `npm run test:int` (Testcontainers: Postgres 18 + RabbitMQ 4) | ✅ Пройдено (12 сьютов / 86 тестов за 13.2 с) |
| Свежий запуск Docker | `docker compose down -v`, удаление `bet-tournament:local`, `docker compose up --build -d --wait` | ✅ Все 4 контейнера поднялись за 11 с: `migrate` вышел с кодом `0`, `postgres`/`rabbitmq`/`app` в статусе `healthy`, порты `5432`/`5672`/`15672` только на `127.0.0.1`, предупреждений сборки нет |
| HTTP API и логи | `GET /health/live`, `/health/ready`, `/leaderboard` (с `X-Player-Id`, без него, пустой, невалидный) | ✅ Коды ответов и JSON соответствуют `DECISIONS.md #10, #18, #22`; запросы `/health/*` в логи не попадают |
| E2E продюсер против Docker-стека | `npm run producer -- normal`, `edge`, `burst` | ✅ `normal`: 200 событий / 0.97 с; `edge`: 180 событий / 1.47 с; `burst`: 5000 событий / 1.51 с (~3313 событий/с) |
| Инварианты БД после прогона | SQL-сверка `player_scores` и `bets` с `score_entries` на живом Postgres | ✅ 5310 ставок, 3576 проводок, 131 игрок, расхождений 0; все 6 очередей RabbitMQ пусты (`msgs=0`), политики применены |
| Плавная остановка | `docker compose stop app` | ✅ Контейнер остановился за 0.2 с, каналы `settled` и `rollback` закрыты чисто |
| Свежий локальный запуск | `docker compose down -v`, удаление образа, `postgres` + `rabbitmq`, `docker compose run --rm migrate`, `cp .env.example .env`, `npm run start:dev` | ✅ Миграции применились, сервис поднялся и ответил `200` на `/health/ready` и `/leaderboard` |
| Аудит прод-зависимостей | `npm audit --omit=dev` | ✅ 0 уязвимостей |
| Ссылки в документации | Проверка всех относительных ссылок в `README.md`, `DECISIONS.md`, `AGENTS.md`, `docs/*.md` | ✅ Битых ссылок нет |

---

## Находки

### Средний приоритет

#### 1. `crypto.randomUUIDv7` требует Node >= 24.16.0, а в проекте указан просто Node 24 — ✅ исправлено
- **Где:** `package.json` (`"engines": { "node": ">=24.16" }`), `README.md` (стр. 37, 58), `docs/tech-stack.md:95`, `scripts/producer.ts:7`, `scripts/burst.ts:1` (используется и в `test/burst.int-spec.ts`).
- **Суть:** `randomUUIDv7` из `node:crypto` появился только в **Node.js v24.16.0** (подтверждается `@since v24.16.0` в `node_modules/@types/node/crypto.d.ts:4192`).
- **Исправление:** Требование обновлено до `>=24.16` в `package.json`, `Node 24.16+` в `README.md` и `docs/tech-stack.md`.

#### 2. Права `tournament-service` в RabbitMQ шире, чем заявлено в `DECISIONS.md #19` и `docs/tech-design.md` — ✅ исправлено
- **Где:** `infra/rabbitmq/definitions.json:33`, `DECISIONS.md:771-775`, `docs/tech-design.md:240`, `test/rabbit-definitions.int-spec.ts`.
- **Суть:** В `DECISIONS.md #19` и `docs/tech-design.md` утверждалось, что `tournament-service` публикует «только в `.retry`» и что точные регулярные выражения прав проверяются тестом. Фактически `write` включает `amq.default` (нужно для публикации повторов через `""`) и `bets.dlx$` (требуется RabbitMQ при `QueueDeclare` с `x-dead-letter-exchange: bets.dlx`, проверено падением `QueueDeclare` с `403 ACCESS_REFUSED` при удалении), а интеграционный тест не проверял сами регулярные выражения через Management API.
- **Исправление:** Уточнены формулировки в `DECISIONS.md #19` и `docs/tech-design.md §10` (объяснены реальные права `amq.default` и `bets.dlx` и запрет на `bets`), а в `test/rabbit-definitions.int-spec.ts` добавлена проверка точных regex прав всех трёх пользователей через Management API `/api/vhosts/%2F/permissions`.

#### 3. Возможная гонка при локальном запуске по инструкции из `README.md` (нет `--wait`) — ✅ исправлено
- **Где:** `README.md:63`, `AGENTS.md:23`, `.env.example:2`, `src/messaging/messaging.module.ts:52`.
- **Суть:** `docker compose up -d postgres rabbitmq` возвращался до готовности RabbitMQ, из-за чего `npm run start:dev` мог упасть по 10-секундному таймауту подключения.
- **Исправление:** Добавлен флаг `--wait` (`docker compose up -d --wait postgres rabbitmq`) в `README.md`, `AGENTS.md` и `.env.example`.

---

### Незначительный приоритет

#### 4. Рабочие файлы планирования и ревью остались в `docs/plans/`, а `.superpowers/` не в `.dockerignore`
- **Где:** `docs/plans/2026-12-16-iteration-1.md` … `docs/plans/2026-12-17-iteration-5.md`, `docs/plans/antigravity-review-prompt.md`, `docs/plans/reviews/*`, `.dockerignore`.
- **Суть:** В коммите `25600fb` удалили временный `docs/roadmap.md`, но в `docs/plans/` остались пошаговые планы итераций, промпт для ревью и триаж-заметки. При открытии `docs/` по ссылке из `README.md` («Решения — в DECISIONS.md, остальное — в docs/») эти служебные файлы смешиваются с финальной архитектурной документацией. Также локальная директория `.superpowers/` не указана в `.dockerignore` (передаётся в build context Docker, хотя в финальный образ не попадает) и не указана в `.gitignore` репозитория (скрывается только глобальным gitignore).
- **Как исправить:** Перед сдачей решить, нужно ли оставлять `docs/plans/` в репозитории (обычно перед сдачей черновики и промпты удаляют, оставляя только финальную документацию и `AGENTS.md`), и добавить `.superpowers` в `.dockerignore` (и `.gitignore`).

#### 5. `src/db/migrate.ts` завершается с кодом `0`, если отсутствует `drizzle/meta/_journal.json`
- **Где:** `src/db/migrate.ts:12-15`.
- **Суть:** Ранний выход `if (!existsSync(...)) { console.log('No migrations yet, skipping'); return; }` остался от этапа до создания первой миграции. Если из-за ошибки сборки папка `drizzle/` не попадёт в образ, `migrate` завершится успешно (`0`), и `app` запустится на пустой базе без таблиц.
- **Как исправить:** Убрать тихий пропуск и бросать ошибку при отсутствии `_journal.json`.

#### 6. Граничные случаи валидации конфига в `src/config/env.schema.ts`
- **Где:** `src/config/env.schema.ts:20-40`.
- **Суть:**
  - `CURRENCY_RATES='{"eur":"1.08","EUR":"1.10"}'` — дубликат валюты в разном регистре молча перезаписывает первое значение вместо ошибки валидации.
  - Коды валют в `CURRENCY_RATES` не проверяются регуляркой `^[A-Za-z]{3,10}$` (как в `src/ingestion/events.ts:23`), поэтому опечатка вроде `{"US1":"1.08"}` или пустой ключ пройдёт старт сервиса, но никогда не совпадёт с событием.
  - `PORT` проверяется на `int().positive()`, но без верхней границы `.max(65535)`.
- **Как исправить:** Добавить проверку формата кода валюты, отказ при дубликате кода после `toUpperCase()` и `.max(65535)` на `PORT`.

#### 7. Мелкие несоответствия и шероховатости
- **Уровень лога для неизвестной валюты (`DECISIONS.md #7` vs `src/ingestion/settled.consumer.ts:74`):** В `DECISIONS.md #7` сказано «В лог пишется ошибка с `betId` и валютой», а в коде используется `this.logger.warn(...)`. Поля (`betId`, `playerId`, `currency`) корректные; при желании выровнять уровень или формулировку.
- **ESLint-границы для `messaging` и `shared` (`eslint.config.mjs:12-32` vs `AGENTS.md`):** В `moduleBoundaries` проверены 5 модулей (`scoring`, `ingestion`, `leaderboard`, `health`, `db`), а `messaging` и `shared` не добавлены. По факту сейчас оба модуля чистые и ничего лишнего не импортируют.
- **Точность `Decimal` в `scripts/producer.ts:108` (`edge`):** В сценарии `edge` используется `new Decimal(b.winAmount).times(rate)` с дефолтной точностью 20 знаков, тогда как `src/scoring/points.ts:8` и `scripts/burst.ts:9` используют `Decimal.clone({ precision: 1000 })`. Для курсов по умолчанию не влияет, но для кастомных длинных курсов в `CURRENCY_RATES` может дать расхождение.
- **Двойное `build: .` в `docker-compose.yml:36-38,49-51`:** И `migrate`, и `app` указывают `image: bet-tournament:local` + `build: .`, из-за чего `docker compose up --build` запускает две параллельные задачи сборки одного и того же `Dockerfile`. Благодаря кэшу BuildKit это занимает доли секунды, но в некоторых версиях Compose может выдавать предупреждение о сборке одного тега двумя сервисами.

---

## Сверка с решениями из `DECISIONS.md` и требованиями `README.md`

| № | Требование / решение | Статус | Комментарий |
|---|---|---|---|
| README | Схема `bet.settled`, очки = 1 за 1 USD, конвертация по конфигу, rollback, `GET /leaderboard` (топ-100 + `X-Player-Id`), продюсер, `AGENTS.md`, `DECISIONS.md` | ✅ | Всё реализовано и проверено на живом стеке |
| README | Запуск одной командой `docker compose up --build` в свежей среде | ✅ | Проверено с нуля после удаления volume и образа |
| README | Локальная разработка (`npm ci`, `.env`, `postgres`/`rabbitmq`, `migrate`, `start:dev`, `producer`) | ✅ | Исправлено: добавлен `--wait` и уточнено требование Node 24.16+ |
| Р1 | Очки = `winAmount` в USD, проигрыш = 0, фрибет валиден | ✅ | `src/scoring/points.ts`, `test/scoring.int-spec.ts` |
| Р2 | Окно турнира `[TOURNAMENT_STARTS_AT, TOURNAMENT_ENDS_AT)`, валидация старта, rollback после конца применяется | ✅ | `src/config/env.schema.ts`, `src/scoring/points.ts`, `test/scoring.int-spec.ts` |
| Р3 | Снимок раз в секунду в памяти, `prefetch` 10/5, UUIDv7 в продюсере, проверка всплеском 5000 событий | ✅ | Проверено и в `test/burst.int-spec.ts`, и живым `npm run producer -- burst` (1.51 с) |
| Р4 | Ключ идемпотентности `betId`, rollback окончательный | ✅ | `bets.bet_id` PK, `UNIQUE (bet_id, kind)` в `score_entries` |
| Р5 | Rollback `{ betId, rolledBackAt }`, отметка при раннем rollback, заполнение всех полей расчёта при позднем settled с 0 очков, гонки под блокировкой | ✅ | `src/scoring/scoring.service.ts`, 10×20 гоночных тестов в `test/scoring.int-spec.ts` |
| Р6 | Ничьи: `points DESC, updated_at ASC, player_id ASC`, частичный индекс, явный `updated_at = now()` | ✅ | Индекс `player_scores_ranking_idx`, проверено в `test/leaderboard.int-spec.ts` и `test/scoring.int-spec.ts` |
| Р7 | Неизвестная валюта → DLQ, upper-case кода, USD = 1 всегда (нельзя задавать в конфиге) | ✅ | Мелкий нюанс с уровнем лога `warn` vs `error` (находка #7) и валидацией ключей конфига (находка #6) |
| Р8 | Невалидные события → `nack` без requeue → DLQ, дубль с другим содержимым сравнивается по значению и логирует `warn` | ✅ | `src/ingestion/events.ts`, `sameSettlement` в `src/scoring/scoring.service.ts` |
| Р9 | `numeric` + `decimal.js` (precision 1000 в `computePoints`), API округляет вниз до 2 знаков (`ROUND_DOWN`), суммы строками, запрет `Number`/`parseFloat` в ESLint | ✅ | Проверено на 18 знаках ETH и 40-значных суммах |
| Р10 | Ответ `GET /leaderboard`: `snapshotAt`, `top`, опциональный `me`, 400 на пустой/невалидный заголовок, `position: null` + `"0.00"` вне рейтинга, 503 до первого снимка | ✅ | Проверено юнит-, интеграционными тестами и `curl` |
| Р11 | Две отдельные очереди (`tournament.bet-settled`, `tournament.bet-rollback`), отдельные каналы, `.retry` и `.dlq` | ✅ | `src/messaging/topology.ts`, `src/messaging/messaging.module.ts` |
| Р12 | Курс и очки фиксируются в `bets`, rollback снимает сохранённые очки | ✅ | Проверено интеграционным тестом со сменой `CURRENCY_RATES` |
| Р13 | В рейтинге только `points > 0`, проигрыши не создают строку `player_scores` | ✅ | `WHERE points > 0`, частичный индекс |
| Р14 | Снимок в памяти каждого экземпляра, без Redis | ✅ | `SnapshotStore` |
| Р15 | Append-only журнал `score_entries`, без `UPDATE`/`DELETE`, инварианты в тестах | ✅ | Защищено правами роли `tournament_app` и `CHECK`-ограничениями |
| Р16 | Отложенные повторы через `.retry` (TTL 5 с, 60 попыток, `x-attempt`), ack только после подтверждения публикации на ConfirmChannel | ✅ | Проверено: `amqp-connection-manager` создаёт `ConfirmChannel` по умолчанию (`confirm: true`), `test/retry.int-spec.ts` |
| Р17 | Отдельный контейнер `migrate` под `tournament_migrator` до старта `app` | ✅ | Работает; мелкое замечание по тихому пропуску при отсутствии `_journal.json` (находка #5) |
| Р18 | `/health/live` всегда 200; `/health/ready` и `/leaderboard` — 503 до первого снимка, далее не зависят от БД | ✅ | Проверено в `test/leaderboard.int-spec.ts` с остановкой контейнера Postgres |
| Р19 | Безопасность: роли Postgres, пользователи RabbitMQ, порты `127.0.0.1`, лимит 16 КБ, 40 символов суммы, rate-limit 10 req/s на `/leaderboard`, скрытие 500, санитизация логов, non-root контейнер | ✅ | Исправлено: формулировки в `DECISIONS.md #19` и `docs/tech-design.md` приведены в соответствие с фактическими правами `definitions.json`, а точные regex прав всех пользователей проверяются через Management API в `test/rabbit-definitions.int-spec.ts` |
| Р20 | Классификация временных ошибок БД в `scoring` (`TransientError`), постоянные и баги сразу в DLQ | ✅ | `src/scoring/errors.ts`, `test/scoring.int-spec.ts`, `test/retry.int-spec.ts` |
| Р21 | Все очереди `quorum`, политики `dead-letter-strategy: at-least-once`, `overflow: reject-publish`, `delivery-limit: 20` | ✅ | Проверено через Management API в `test/rabbit-definitions.int-spec.ts` и на живом стеке |
| Р22 | Единый формат `^[A-Za-z0-9_-]{1,64}$` для `betId`, `playerId` и `X-Player-Id` | ✅ | `src/shared/ids.ts` |

---

## Рекомендуемый план правок перед сдачей

Обязательно / желательно исправить перед финальной отправкой:
1. **Находка #1:** Зафиксировать Node >= 24.16 или заменить `randomUUIDv7` на свой хелпер, чтобы продюсер и `test/burst.int-spec.ts` гарантированно работали на любом Node 24.
2. **Находка #2:** Убрать `bets\.dlx$` из `write` `tournament-service` и либо выделить отдельный exchange для `.retry`, либо привести формулировки `DECISIONS.md #19`, `docs/tech-design.md` и `test/rabbit-definitions.int-spec.ts` в точное соответствие с реальными правами в `definitions.json`.
3. **Находка #3:** Добавить `--wait` в команду `docker compose up -d --wait postgres rabbitmq` в `README.md`, `AGENTS.md` и `.env.example`.
4. **Находка #4:** Принять решение по `docs/plans/` (удалить черновики и промпт перед сдачей или осознанно оставить) и добавить `.superpowers` в `.dockerignore`.

Опционально (полировка):
5. Находки #5–#7 (`migrate.ts` без тихого пропуска, довалидация `CURRENCY_RATES`/`PORT`, `Exact` в `edge()`, ESLint-границы для `messaging`/`shared`).
