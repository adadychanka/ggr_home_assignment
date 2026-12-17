# Финальное ревью проекта перед сдачей

Дата проверки: 2026-12-17  
Коммит: `25600fb` (`Sync docs and C4 diagrams with code and remove roadmap`)  
Повторная проверка: `7204af0` (после `878a0d8` `Address medium findings from final review`)  
Третья проверка: правки по находкам #4–#8 поверх `7204af0`

## Общий вердикт

Проект готов к сдаче по функциональности, качеству кода и тестовому покрытию. Свежий запуск через `docker compose up --build` и локальный запуск из `README.md` проходят успешно, все проверки и интеграционные тесты зелёные, инварианты данных выдерживаются под всплеском 5000 событий.

Всего найдено **3 замечания среднего приоритета** и **6 мелких**. Критических багов и нарушений доменных инвариантов не обнаружено.

- Средние #1–#3 исправлены в `878a0d8`.
- Мелкие #4–#6 исправлены полностью, #7 и #8 — частично.
- Отложены три пункта, у каждого указана причина: двойное `build: .` в compose (из #7), вариант исправления #8 в коде и #9.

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
| Повторно на `7204af0`: быстрые проверки | `npm run check` | ✅ Пройдено (15 сьютов / 145 юнит-тестов, дрейфа схемы нет) |
| Повторно на `7204af0`: интеграционные тесты | `npm run test:int` | ✅ Пройдено (12 сьютов / 87 тестов за 13.6 с; +1 тест на точные regex прав RabbitMQ из `878a0d8`) |
| Повторно на `7204af0`: ревью кода | Ручной проход по транзакциям `settle`/`rollback`, классификации ошибок, retry/DLQ, снимку, shutdown, точности `decimal.js` | ✅ Блокировки и порядок захвата строк (`bets` → `player_scores`) не дают дедлоков; `Decimal.neg()` и `toFixed()` не округляют длинные значения (проверено на 49 знаках); гонки settled/rollback закрыты `INSERT … ON CONFLICT` + `SELECT … FOR UPDATE` |
| Третья проверка: быстрые проверки | `npm run check` | ✅ Пройдено (15 сьютов / 151 юнит-тест: +6 на валидацию `CURRENCY_RATES` и `PORT`; дрейфа схемы нет) |
| Третья проверка: интеграционные тесты | `npm run test:int` | ✅ Пройдено (12 сьютов / 87 тестов за 12.2 с) |
| Третья проверка: новые ESLint-границы | Временные файлы в `src/messaging/` и `src/shared/` с запрещёнными импортами (`../scoring/...`, `pg`) | ✅ Оба импорта отклонены `no-restricted-imports`; на реальном коде 0 ошибок |
| Третья проверка: `migrate` без журнала | Скомпилированный `migrate.js` в каталоге без `drizzle/` | ✅ `Migration failed { message: 'Migration journal not found in …/drizzle' }`, код выхода `1` |
| Третья проверка: Docker с нуля | `docker compose down -v`, `docker compose up --build -d --wait` | ✅ `migrate` вышел с `0` («Migrations applied»), `app` `healthy`, `/health/ready` → `{"status":"ok"}`, `/leaderboard` → `200` |
| Третья проверка: E2E продюсер | `normal`, `edge`, `burst` против Docker-стека | ✅ `edge`: 180 событий / 1.48 с; `normal`: 200 / 0.57 с; `burst`: 5000 / 1.91 с (~2612 событий/с). Продюсер собран `tsc` и запущен через `node`: `node_modules` в песочнице ревью собран под macOS, и `tsx`/esbuild под Linux не стартует. Код тот же |
| Третья проверка: инварианты БД | SQL-сверка после трёх сценариев | ✅ 5310 ставок, расхождений `player_scores` ↔ `score_entries` и `bets` ↔ `score_entries` — 0; все 6 очередей пусты |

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
- **Исправление:** Уточнены формулировки в `DECISIONS.md #19` и `docs/tech-design.md §10` (объяснены реальные права `amq.default` и `bets.dlx` и запрет на `bets`), а в `test/rabbit-definitions.int-spec.ts` добавлена проверка точных regex прав всех трёх пользователей через Management API `/api/vhosts/%2F/permissions`. `bets\.dlx$` в `write` оставлен осознанно: без него основные очереди не объявляются.

#### 3. Возможная гонка при локальном запуске по инструкции из `README.md` (нет `--wait`) — ✅ исправлено
- **Где:** `README.md:63`, `AGENTS.md:23`, `.env.example:2`, `src/messaging/messaging.module.ts:52`.
- **Суть:** `docker compose up -d postgres rabbitmq` возвращался до готовности RabbitMQ, из-за чего `npm run start:dev` мог упасть по 10-секундному таймауту подключения.
- **Исправление:** Добавлен флаг `--wait` (`docker compose up -d --wait postgres rabbitmq`) в `README.md`, `AGENTS.md` и `.env.example`.

---

### Незначительный приоритет

#### 4. Рабочие файлы планирования и ревью остались в `docs/plans/`, а `.superpowers/` не в `.dockerignore` — ✅ исправлено
- **Где:** `docs/plans/*`, `.dockerignore`, `.gitignore`.
- **Суть:** В коммите `25600fb` удалили временный `docs/roadmap.md`, но в `docs/plans/` остались пошаговые планы итераций, промпт для ревью и триаж-заметки. При открытии `docs/` по ссылке из `README.md` («Решения — в DECISIONS.md, остальное — в docs/») эти служебные файлы смешивались с финальной архитектурной документацией. Локальная директория `.superpowers/` не была указана ни в `.dockerignore` (попадала в build context Docker), ни в `.gitignore` (в `git status` её не было видно только потому, что внутри одна пустая папка `sdd/`).
- **Исправление:** `docs/plans/` удалена из репозитория, в истории git она остаётся. Ссылок на неё из остальной документации не было. `.superpowers` добавлена в `.dockerignore` и `.gitignore`.

#### 5. `src/db/migrate.ts` завершается с кодом `0`, если отсутствует `drizzle/meta/_journal.json` — ✅ исправлено
- **Где:** `src/db/migrate.ts:12-15`.
- **Суть:** Ранний выход `if (!existsSync(...)) { console.log('No migrations yet, skipping'); return; }` остался от этапа до создания первой миграции. Если из-за ошибки сборки папка `drizzle/` не попадёт в образ, `migrate` завершится успешно (`0`), и `app` запустится на пустой базе без таблиц.
- **Исправление:** Вместо тихого пропуска — `throw new Error('Migration journal not found in …')`. Ошибка уходит в существующий обработчик: лог `Migration failed` и `exit(1)`, поэтому `app` не стартует (`depends_on: service_completed_successfully`). Проверено запуском без `drizzle/` и полным `docker compose up --build` с нуля.

#### 6. Граничные случаи валидации конфига в `src/config/env.schema.ts` — ✅ исправлено
- **Где:** `src/config/env.schema.ts`, `src/shared/currency.ts`, `src/ingestion/events.ts`, `src/config/env.schema.spec.ts`.
- **Суть:**
  - `CURRENCY_RATES='{"eur":"1.08","EUR":"1.10"}'` — дубликат валюты в разном регистре молча перезаписывал первое значение вместо ошибки валидации.
  - Коды валют в `CURRENCY_RATES` не проверялись регуляркой `^[A-Za-z]{3,10}$` (как в событиях), поэтому опечатка вроде `{"US1":"1.08"}` или пустой ключ проходили старт сервиса, но никогда не совпали бы с событием.
  - `PORT` проверялся на `int().positive()`, но без верхней границы.
- **Исправление:** Формат кода валюты вынесен в `CURRENCY_CODE_PATTERN` (`src/shared/currency.ts`). Им пользуются и схема события, и конфиг, поэтому разойтись они не могут. Конфиг отклоняет код не по формату и повтор кода после `toUpperCase()`. У `PORT` добавлен `.max(65535)`. Новые юнит-тесты: два регистра одного кода, цифра в коде, пустой код, 11 букв, `PORT=65536`, а также допустимые границы (3 и 10 букв, `PORT=65535`). Правило добавлено в `DECISIONS.md #7`, хелпер — в таблицы модулей `AGENTS.md` и `docs/tech-design.md`.

#### 7. Мелкие несоответствия и шероховатости — ✅ 3 из 4 исправлены, 1 отложен
- **Уровень лога для неизвестной валюты — ✅ исправлено.** В `DECISIONS.md #7` было «В лог пишется ошибка с `betId` и валютой», а в `src/ingestion/settled.consumer.ts` — `warn`. Код верен: событие не потеряно и ждёт в DLQ. Поэтому поправлена документация: «предупреждение (`warn`) с `betId`, `playerId` и валютой» и пример в том же решении.
- **ESLint-границы для `messaging` и `shared` — ✅ исправлено.** В `moduleBoundaries` (`eslint.config.mjs`) добавлены правила по таблице модулей `AGENTS.md`. `messaging` не импортирует `scoring`, `ingestion`, `leaderboard`, `health`, `db`, `drizzle-orm` и `pg`. `shared` не импортирует другие модули, I/O-библиотеки, `@nestjs/*` и `node:*`. Срабатывание проверено временными файлами, на реальном коде 0 ошибок.
- **Точность `Decimal` в `scripts/producer.ts` (`edge`) — ✅ исправлено.** Ожидаемые очки в `edge()` теперь считаются и складываются в `Decimal.clone({ precision: 1000 })`, как в `src/scoring/points.ts` и `scripts/burst.ts`. До правки округлялось не только умножение, но и накопление суммы: `plus` на обычном `Decimal` тоже режет результат до 20 знаков. Проверено живым `edge`.
- **Двойное `build: .` в `docker-compose.yml:36-38,49-51` — ⏸ отложено.** И `migrate`, и `app` указывают `image: bet-tournament:local` + `build: .`, поэтому `docker compose up --build` запускает две сборки одного `Dockerfile`; вторая берётся из кэша BuildKit за доли секунды. **Почему отложено:** если убрать `build` у `migrate`, команда `docker compose run --rm migrate` из `README.md` («Локальная разработка») на чистой машине перестанет работать. Образа ещё нет, и Compose попытается скачать `bet-tournament:local` из реестра. Исправление ломает документированный сценарий ради косметики. Варианты без поломки (`additional_contexts`, профили, отдельный `build`-сервис) усложняют compose сильнее, чем стоит лишняя закэшированная сборка.

#### 8. Возврат из DLQ после исчерпания повторов сохраняет `x-attempt`, и повторов больше не будет — ✅ задокументировано, изменение кода ⏸ отложено
- **Где:** `src/ingestion/retry.ts:23-29, 49-56`, `docs/flows.md:51`, `DECISIONS.md #7, #16`, `docs/tech-design.md` §4.
- **Суть:** Событие, исчерпавшее 60 повторов (~5 минут недоступности БД), уходит в DLQ с заголовком `x-attempt: 60`. Документация предлагает возвращать события из DLQ в работу (Management UI → «Move messages», т.е. shovel), а shovel заголовки сохраняет. После возврата `readAttempt` снова читает `60`, и первая же временная ошибка отправит событие в DLQ сразу, без единого повтора. Если база уже доступна, событие обработается нормально, поэтому это не баг потери данных, а неочевидная особенность разбора DLQ.
- **Исправление:** В `docs/tech-design.md` §4 (после таблицы ответов консьюмера) описано, что `x-attempt` сохраняется при возврате из DLQ. Там же правило: события, попавшие в DLQ из-за долгой недоступности БД, возвращаем только после восстановления базы.
- **⏸ Отложено — вариант в коде.** Вместо `nack` при исчерпании лимита публиковать в `<queue>.dlq` копию без `x-attempt`, с подтверждением, и затем делать ack. **Почему отложено:** меняется поведение `DECISIONS.md #16` и путь ack/DLQ, который сейчас покрыт `test/retry.int-spec.ts` и проверен под нагрузкой. Нужны новые права `write` на `.dlq` через `""` (а это пересмотр `DECISIONS.md #19`) и новые тесты. Выигрыш — только удобство ручного разбора DLQ, а правило в документации закрывает его без риска перед сдачей.

#### 9. Каждый запрос `/leaderboard` пишется в лог уровня `info` со всеми заголовками — ⏸ отложено
- **Где:** `src/app.module.ts:17-29` (`pinoHttp.autoLogging.ignore` исключает только `/health/*`), сериализатор `req` из `pino-std-serializers` (поле `headers`).
- **Суть:** `nestjs-pino` по умолчанию логирует каждый HTTP-запрос со всеми заголовками. При целевой нагрузке из `DECISIONS.md #3` (до 1000 чтений лидерборда в секунду) это ~1000 строк лога в секунду на экземпляр только на успешные `GET /leaderboard`, плюс CPU на сериализацию. Заголовки попадают в лог целиком: если шлюз или BFF пробросит `Cookie` или `Authorization`, они окажутся в логах.
- **Как исправить, когда дойдёт до прода:** `customLogLevel`, который пишет 2xx на уровне `debug`, а 4xx/5xx — на `warn`/`error`; `redact: ['req.headers.authorization', 'req.headers.cookie']`. Плюс строка в `DECISIONS.md #19`.
- **Почему отложено:** `DECISIONS.md #19` осознанно относит `redact` к прод-мерам. В V1 нет аутентификации (`docs/tech-design.md` → «Вне скоупа»), поэтому `Authorization` и `Cookie` сервису никто не шлёт. 1000 запросов в секунду — оценка для прода, а не для локального стенда. Менять поведение логов сейчас — это изменение решения ради нагрузки, которой в V1 нет.

---

## Сверка с решениями из `DECISIONS.md` и требованиями `README.md`

| № | Требование / решение | Статус | Комментарий |
|---|---|---|---|
| README | Схема `bet.settled`, очки = 1 за 1 USD, конвертация по конфигу, rollback, `GET /leaderboard` (топ-100 + `X-Player-Id`), продюсер, `AGENTS.md`, `DECISIONS.md` | ✅ | Всё реализовано и проверено на живом стеке |
| README | Запуск одной командой `docker compose up --build` в свежей среде | ✅ | Проверено с нуля после удаления volume и образа |
| README | Локальная разработка (`npm ci`, `.env`, `postgres`/`rabbitmq`, `migrate`, `start:dev`, `producer`) | ✅ | Исправлено: добавлен `--wait` и уточнено требование Node 24.16+ |
| Р1 | Очки = `winAmount` в USD, проигрыш = 0, фрибет валиден | ✅ | `src/scoring/points.ts`, `test/scoring.int-spec.ts` |
| Р2 | Окно турнира `[TOURNAMENT_STARTS_AT, TOURNAMENT_ENDS_AT)`, валидация старта, rollback после конца применяется | ✅ | `src/config/env.schema.ts`, `src/scoring/points.ts`, `test/scoring.int-spec.ts` |
| Р3 | Снимок раз в секунду в памяти, `prefetch` 10/5, UUIDv7 в продюсере, проверка всплеском 5000 событий | ✅ | Проверено и в `test/burst.int-spec.ts`, и живым `npm run producer -- burst` (1.51 с, повторно 1.91 с) |
| Р4 | Ключ идемпотентности `betId`, rollback окончательный | ✅ | `bets.bet_id` PK, `UNIQUE (bet_id, kind)` в `score_entries` |
| Р5 | Rollback `{ betId, rolledBackAt }`, отметка при раннем rollback, заполнение всех полей расчёта при позднем settled с 0 очков, гонки под блокировкой | ✅ | `src/scoring/scoring.service.ts`, 10×20 гоночных тестов в `test/scoring.int-spec.ts` |
| Р6 | Ничьи: `points DESC, updated_at ASC, player_id ASC`, частичный индекс, явный `updated_at = now()` | ✅ | Индекс `player_scores_ranking_idx`, проверено в `test/leaderboard.int-spec.ts` и `test/scoring.int-spec.ts` |
| Р7 | Неизвестная валюта → DLQ, upper-case кода, USD = 1 всегда (нельзя задавать в конфиге) | ✅ | Уровень лога в документации выровнен с кодом (`warn`), коды в `CURRENCY_RATES` проверяются тем же форматом, что в событиях, дубль в разном регистре отклоняется (находки #6, #7) |
| Р8 | Невалидные события → `nack` без requeue → DLQ, дубль с другим содержимым сравнивается по значению и логирует `warn` | ✅ | `src/ingestion/events.ts`, `sameSettlement` в `src/scoring/scoring.service.ts` |
| Р9 | `numeric` + `decimal.js` (precision 1000 в `computePoints`), API округляет вниз до 2 знаков (`ROUND_DOWN`), суммы строками, запрет `Number`/`parseFloat` в ESLint | ✅ | Проверено на 18 знаках ETH и 40-значных суммах; продюсер `edge` теперь тоже считает с precision 1000 |
| Р10 | Ответ `GET /leaderboard`: `snapshotAt`, `top`, опциональный `me`, 400 на пустой/невалидный заголовок, `position: null` + `"0.00"` вне рейтинга, 503 до первого снимка | ✅ | Проверено юнит-, интеграционными тестами и `curl` |
| Р11 | Две отдельные очереди (`tournament.bet-settled`, `tournament.bet-rollback`), отдельные каналы, `.retry` и `.dlq` | ✅ | `src/messaging/topology.ts`, `src/messaging/messaging.module.ts` |
| Р12 | Курс и очки фиксируются в `bets`, rollback снимает сохранённые очки | ✅ | Проверено интеграционным тестом со сменой `CURRENCY_RATES` |
| Р13 | В рейтинге только `points > 0`, проигрыши не создают строку `player_scores` | ✅ | `WHERE points > 0`, частичный индекс |
| Р14 | Снимок в памяти каждого экземпляра, без Redis | ✅ | `SnapshotStore` |
| Р15 | Append-only журнал `score_entries`, без `UPDATE`/`DELETE`, инварианты в тестах | ✅ | Защищено правами роли `tournament_app` и `CHECK`-ограничениями |
| Р16 | Отложенные повторы через `.retry` (TTL 5 с, 60 попыток, `x-attempt`), ack только после подтверждения публикации на ConfirmChannel | ✅ | Проверено: `amqp-connection-manager` создаёт `ConfirmChannel` по умолчанию (`confirm: true`), `test/retry.int-spec.ts` (settled и rollback). Поведение `x-attempt` при возврате из DLQ задокументировано (находка #8) |
| Р17 | Отдельный контейнер `migrate` под `tournament_migrator` до старта `app` | ✅ | `migrate` без журнала миграций теперь падает с кодом `1` и не пускает `app` (находка #5) |
| Р18 | `/health/live` всегда 200; `/health/ready` и `/leaderboard` — 503 до первого снимка, далее не зависят от БД | ✅ | Проверено в `test/leaderboard.int-spec.ts` с остановкой контейнера Postgres |
| Р19 | Безопасность: роли Postgres, пользователи RabbitMQ, порты `127.0.0.1`, лимит 16 КБ, 40 символов суммы, rate-limit 10 req/s на `/leaderboard`, скрытие 500, санитизация логов, non-root контейнер | ✅ | Формулировки в `DECISIONS.md #19` и `docs/tech-design.md` соответствуют `definitions.json`, точные regex прав проверяются в `test/rabbit-definitions.int-spec.ts`. `redact` и объём HTTP-логов отложены до прода (находка #9) |
| Р20 | Классификация временных ошибок БД в `scoring` (`TransientError`), постоянные и баги сразу в DLQ | ✅ | `src/scoring/errors.ts`, `test/scoring.int-spec.ts`, `test/retry.int-spec.ts` |
| Р21 | Все очереди `quorum`, политики `dead-letter-strategy: at-least-once`, `overflow: reject-publish`, `delivery-limit: 20` | ✅ | Проверено через Management API в `test/rabbit-definitions.int-spec.ts` и на живом стеке |
| Р22 | Единый формат `^[A-Za-z0-9_-]{1,64}$` для `betId`, `playerId` и `X-Player-Id` | ✅ | `src/shared/ids.ts` |

---

## Итог по правкам

Сделано в `878a0d8`:
1. ✅ **#1** Node `>=24.16` в `package.json`, `README.md`, `docs/tech-stack.md`.
2. ✅ **#2** Права `tournament-service` описаны как есть, точные regex проверяются тестом.
3. ✅ **#3** `--wait` в `README.md`, `AGENTS.md` и `.env.example`.

Сделано по итогам третьей проверки:
4. ✅ **#4** `docs/plans/` удалена, `.superpowers` в `.dockerignore` и `.gitignore`.
5. ✅ **#5** `migrate` падает без журнала миграций.
6. ✅ **#6** Формат и уникальность кодов в `CURRENCY_RATES` (общий `CURRENCY_CODE_PATTERN` с событиями), `PORT <= 65535`, +6 юнит-тестов.
7. ✅ **#7** Уровень лога в `DECISIONS.md #7`, ESLint-границы `messaging`/`shared`, precision 1000 в продюсере `edge`.
8. ✅ **#8** Поведение `x-attempt` при возврате из DLQ описано в `docs/tech-design.md`.

Отложено:

| Что | Почему |
|---|---|
| #7: двойное `build: .` в compose | Исправление ломает `docker compose run --rm migrate` на чистой машине (сценарий из `README.md`), а польза — одна лишняя сборка из кэша |
| #8: публикация в DLQ без `x-attempt` в коде | Меняет `DECISIONS.md #16` и `#19` (права на `.dlq`), проверенный путь ack/DLQ и требует новых тестов; правило в документации закрывает проблему без риска |
| #9: уровень HTTP-логов и `redact` | `DECISIONS.md #19` осознанно относит это к проду; в V1 нет аутентификации и прод-нагрузки |
