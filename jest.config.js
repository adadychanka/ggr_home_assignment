/** @type {import('jest').Config} */
const tsJest = ['ts-jest', { tsconfig: 'tsconfig.json' }];

// Shared by both projects: no mock leaks between tests, no deprecated Jest APIs.
const base = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': tsJest },
  restoreMocks: true,
  errorOnDeprecated: true,
};

module.exports = {
  projects: [
    {
      ...base,
      displayName: 'unit',
      roots: ['<rootDir>/src'],
      testMatch: ['**/*.spec.ts'],
    },
    {
      ...base,
      displayName: 'integration',
      roots: ['<rootDir>/test'],
      testMatch: ['**/*.int-spec.ts'],
      // Testcontainers pull and start Postgres + RabbitMQ.
      testTimeout: 120_000,
      // nodenext needs ".js" in dynamic imports; map them back to .ts sources.
      moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
    },
  ],
};
