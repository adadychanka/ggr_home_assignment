# Турнир на ставках

## Задание

Сервис «Турнир на ставках» на NestJS + PostgreSQL + RabbitMQ.

1) Очки начисляются по событиям bet.settled из очереди: 1 очко за каждый 1 USD выигранной ставки. Валюты конвертируются по курсу из конфига. Ставку может отменить событие bet.rollback.
2) Схема событий: { betId, playerId, currency, stake, winAmount, settledAt }. Продюсер для проверки пишешь сам.
3) Эндпоинт лидерборда: топ-100 и позиция игрока из заголовка X-Player-Id.

Что сдать:
1) Репозиторий с кодом, README, AGENTS.md.
2) DECISIONS.md: какие вопросы возникли, что решил и почему.

Решения — в [DECISIONS.md](DECISIONS.md), остальное — в [docs/](docs/).

## Запуск

Нужен только Docker (с Compose v2).

```bash
docker compose up --build
```

Поднимутся четыре контейнера: `postgres`, `rabbitmq`, разовый `migrate` и `app`. `migrate` применяет миграции ролью `tournament_migrator` и завершается до старта `app`, который работает под минимальной ролью `tournament_app` (без `UPDATE`/`DELETE` на `score_entries` и без DDL). Порты Postgres (5432) и RabbitMQ (5672, 15672) привязаны только к `127.0.0.1`.

> Если `pgdata` остался от старого запуска без ролей, сначала пересоздайте volume командой `docker compose down -v`.

| Что | Адрес |
|---|---|
| Сервис | http://localhost:3000 |
| Лидерборд | `curl -H 'X-Player-Id: p1' localhost:3000/leaderboard` (лимит 10 запросов/с на IP) |
| Процесс жив | `curl localhost:3000/health/live` → `{"status":"ok"}` (без лимита запросов) |
| Готов к трафику | `curl localhost:3000/health/ready` → `{"status":"ok"}` после первого снимка лидерборда, до него 503 (без лимита запросов) |
| RabbitMQ UI | http://127.0.0.1:15672, логин `admin` / `admin` (`guest` выключен, лимит сообщения 16 КБ). Очереди `tournament.bet-settled`, `tournament.bet-rollback`, их `.retry` и `.dlq` |

Проверить весь путь от события до лидерборда (нужен Node 24.16+ и `npm ci`):

```bash
npm run producer -- normal              # 200 событий bet.settled в USD для 20 новых игроков
npm run producer -- normal --count 1000
npm run producer -- edge                # дубли, rollback до и после settled, все валюты из конфига, 50 ставок одного игрока разом
npm run producer -- burst               # всплеск 5000 событий bet.settled для 100 новых игроков во всех валютах из конфига
```

Продюсер публикует события в exchange `bets` (по умолчанию как `bet-producer` / `bet-producer`; сервис ходит как `tournament-service`), затем опрашивает `GET /leaderboard` и сверяет очки каждого игрока. Сошлись — код выхода 0, нет — список расхождений и код 1. Адреса меняются через `RABBITMQ_URL` и `API_URL`. Сценарии `edge` и `burst` считают очки по курсам из `CURRENCY_RATES`; по умолчанию они как в `docker-compose.yml`, при другом конфиге сервиса задайте ту же переменную продюсеру.

Остановить и удалить данные:

```bash
docker compose down -v
```

Порты 3000, 5432, 5672 и 15672 должны быть свободны.

## Локальная разработка

Нужны Node 24.16+ и Docker.

```bash
npm ci
cp .env.example .env
docker compose up -d --wait postgres rabbitmq
docker compose run --rm migrate
npm run start:dev
```

| Команда | Что делает |
|---|---|
| `npm run check` | Все быстрые проверки: типы, линт, форматирование, юнит-тесты, миграции |
| `npm test` | Все тесты. Интеграционные сами поднимают Postgres и RabbitMQ через Testcontainers, нужен Docker |
| `npm run test:unit` | Только юнит-тесты |
| `npm run test:int` | Только интеграционные |
| `npm run lint` | ESLint |
| `npm run typecheck` | Проверка типов |
| `npm run db:generate` | SQL-миграция из `src/db/schema.ts` в `drizzle/` |
| `npm run db:check` | Падает, если схему изменили без миграции |
| `npm run producer -- normal`, `edge`, `burst` | Сценарии продюсера против запущенного сервиса |
