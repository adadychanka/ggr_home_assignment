// `testTimeout` in a Jest project config is ignored (it is a global option): set it here for integration tests.
// Testcontainers pull and start Postgres + RabbitMQ.
jest.setTimeout(120_000);
