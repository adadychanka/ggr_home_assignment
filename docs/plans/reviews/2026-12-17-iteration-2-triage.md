# И2: разбор ревью

Два ревью ветки `iteration-2` после задач 1–4: свежий агент Claude (задача 5) и Antigravity (задача 6). Каждое замечание проверено по коду.

## Ревью Claude

Вердикт: «Ready to merge». Критичных и важных замечаний нет, шесть мелких.

| Замечание | Решение |
|---|---|
| `test/scoring.int-spec.ts:243-253`: `process.env.CURRENCY_RATES` восстанавливается после `compile()` вне `try/finally`; при ошибке компиляции значение `EUR=1.10` утечёт в следующие тесты | **Исправлено.** Восстановление `CURRENCY_RATES` перенесено в `finally` вокруг `compile()` |
| `test/scoring.int-spec.ts:368-385`: гонка settled и rollback не проверяет, какие исходы случились, и нет детерминированного теста для `mark → settled → settled` | **Исправлено.** Добавлен детерминированный тест `treats a second settled after a mark as a duplicate`. В тесте гонки чередуется порядок старта (`(n + i) % 2 === 0`), на каждой итерации проверяется точный набор исходов (либо `settled + rolledBack`, либо `marked + settledAfterRollback`, и 18 `duplicate`) и соответствие проводок |
| Нет проверки `bets.updated_at` на двух новых `UPDATE bets` (`scoring.service.ts:106` и `:146`) | **Исправлено.** Добавлен тест `bumps bets.updated_at on rollback and on settled after a mark` со сдвигом `updated_at` на минуту назад перед обновлением |
| `scripts/producer.ts`: `edge` не видит попадания в DLQ событий, не меняющих очки (дубли, повторный rollback, rollback проигранной ставки) | Отклонено: продюсер имитирует платформу ставок (публикует в exchange `bets` и проверяет HTTP API), не должен зависеть от внутренних имён очередей и прав чтения в RabbitMQ. Оба DLQ проверяются интеграционными тестами (`test/rollback.int-spec.ts`, `test/ingestion.int-spec.ts`) и шагом `rabbitmqctl list_queues` в compose |
| Нет юнит-теста логирования `RollbackConsumer` по аналогии с `settled.consumer.spec.ts` | **Исправлено.** Добавлен `src/ingestion/rollback.consumer.spec.ts`: при ошибке БД логируются `code` и `constraint`, без параметров запроса и полей события (Р19) |
| `docs/roadmap.md:21`: И2 отмечена ✅ до завершения задач 5–6 | Верно после задачи 6 (как в И1) |

## Ревью Antigravity

Отчёт: [2026-12-17-iteration-2-antigravity.md](2026-12-17-iteration-2-antigravity.md). Вердикт: `ready`. Критичных и важных замечаний нет, одно мелкое.

| Замечание | Решение |
|---|---|
| `scripts/producer.ts:169`: в `edge` обе зачётные ставки игрока (`win` и первый `dup`) публикуются раньше дублей и rollback; `publishAndCheck` удаляет игрока из `pending` при первом совпадении очков и больше не перепроверяет, поэтому поздний дубль или rollback мог бы незаметно испортить счёт | **Исправлено.** В `edge` ставка `win` перенесена в конец серии игрока (после дублей и rollback), а в `publishAndCheck` после опустошения `pending` добавлена пауза 1.2 с (интервал снимка) и финальная перепроверка всех игроков |

## Проверка

- `npm run check` — зелёный (75 юнит-тестов, `db:check` без изменений схемы).
- `npm run test:int` — зелёный (61 интеграционный тест, 6 наборов).
- `docker compose up --build -d` → `npm run producer -- normal` и `npm run producer -- edge` (оба exit 0), все очереди и обе `.dlq` = 0; стек остановлен `docker compose down -v`.
