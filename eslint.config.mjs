import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import jest from 'eslint-plugin-jest';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Unit specs live next to code, integration specs in test/.
const testFiles = ['**/*.spec.ts', 'test/**/*.ts'];

// AGENTS.md module table: who must not import whom. Regexes match the import string.
const moduleBoundaries = {
  scoring: [
    { regex: '^(@golevelup/|amqplib$|@nestjs/platform-fastify$)', message: 'scoring knows nothing about RabbitMQ and HTTP' },
    { regex: '(^|/)(ingestion|leaderboard|messaging|health)(/|$)', message: 'scoring is the domain core' },
  ],
  ingestion: [
    { regex: '^(drizzle-orm|pg$)', message: 'ingestion does not run SQL, scoring does' },
    { regex: '(^|/)(db|leaderboard|health)(/|$)', message: 'ingestion only calls scoring' },
  ],
  leaderboard: [
    { regex: '(^|/)(scoring|ingestion|messaging)(/|$)', message: 'leaderboard reads the snapshot only' },
    { regex: '^(@golevelup/|amqplib$)', message: 'leaderboard knows nothing about RabbitMQ' },
  ],
  health: [
    { regex: '^(drizzle-orm|pg$|@golevelup/|amqplib$)', message: 'DECISIONS.md #18: health does not depend on DB or RabbitMQ' },
    { regex: '(^|/)(db|messaging|scoring|ingestion)(/|$)', message: 'DECISIONS.md #18: health does not depend on DB or RabbitMQ' },
  ],
  db: [
    { regex: '(^|/)(scoring|ingestion|leaderboard|health|messaging)(/|$)', message: 'db knows nothing about scoring rules' },
  ],
  messaging: [
    { regex: '^(drizzle-orm|pg$)', message: 'messaging only owns the RabbitMQ connection and topology' },
    { regex: '(^|/)(scoring|ingestion|leaderboard|health|db)(/|$)', message: 'messaging only owns the RabbitMQ connection and topology' },
  ],
  shared: [
    { regex: '^(drizzle-orm|pg$|@golevelup/|amqplib$|@nestjs/|node:)', message: 'shared holds pure helpers: no I/O, no framework' },
    { regex: '(^|/)(scoring|ingestion|leaderboard|health|db|messaging|config)(/|$)', message: 'shared depends on no other module' },
  ],
};

export default tseslint.config(
  { ignores: ['dist', 'drizzle', 'node_modules', 'coverage', '*.config.*js'] },
  // A disable comment that no longer suppresses anything must be removed.
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  // Last of the shared configs: turns off rules that fight Prettier.
  prettier,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { 'import-x': importX },
    settings: {
      // Built-in resolver instead of eslint-import-resolver-typescript: no path aliases, plain .ts files.
      'import-x/resolver-next': [createNodeResolver({ extensions: ['.ts', '.js'] })],
      // Without these, import-x does not parse imported .ts files and no-cycle sees nothing.
      'import-x/extensions': ['.ts', '.js'],
      'import-x/parsers': { '@typescript-eslint/parser': ['.ts'] },
    },
    rules: {
      // Nest modules are empty classes with a decorator.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      // Nest declares option shapes as classes and expects plain object literals for them.
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
      // Without await inside try, a rejected promise skips catch (DECISIONS.md #20 error classification).
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // AGENTS.md: no `as` to bypass types. `as const` stays allowed.
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      // AGENTS.md: logs go through nestjs-pino.
      'no-console': 'error',
      eqeqeq: ['error', 'always'],
      // DECISIONS.md #9: money and points are decimal.js and numeric, never number.
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.name='Number']", message: 'DECISIONS.md #9: no Number() for money, use Decimal' },
        { selector: "CallExpression[callee.name=/^parse(Float|Int)$/]", message: 'DECISIONS.md #9: no parseFloat/parseInt, use Decimal' },
        { selector: "MemberExpression[object.name='Number'][property.name=/^parse(Float|Int)$/]", message: 'DECISIONS.md #9: no Number.parseFloat/parseInt, use Decimal' },
        { selector: "CallExpression[callee.property.name='toNumber']", message: 'DECISIONS.md #9: keep Decimal, do not convert to number' },
        {
          selector: "CallExpression[callee.name='numeric'] Property[key.name='mode'][value.value=/^(number|bigint)$/]",
          message: "DECISIONS.md #9: numeric comes as string, no mode: 'number' or 'bigint'",
        },
      ],
      // Nest resolves circular imports to undefined at runtime.
      'import-x/no-cycle': 'error',
      'import-x/no-self-import': 'error',
      'import-x/no-duplicates': 'error',
      // Production image has no devDependencies (`npm prune --omit=dev` in Dockerfile).
      'import-x/no-extraneous-dependencies': ['error', { devDependencies: false }],
    },
  },
  ...Object.entries(moduleBoundaries).map(([module, patterns]) => ({
    files: [`src/${module}/**/*.ts`],
    // Specs may wire neighbouring modules together.
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns }] },
  })),
  {
    // One-off scripts print to stdout (AGENTS.md).
    files: ['src/db/migrate.ts', 'scripts/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: [...testFiles, 'scripts/**/*.ts', 'drizzle.config.ts'],
    rules: { 'import-x/no-extraneous-dependencies': ['error', { devDependencies: true }] },
  },
  {
    files: testFiles,
    ...jest.configs['flat/recommended'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
    rules: {
      ...jest.configs['flat/recommended'].rules,
      'jest/no-disabled-tests': 'error',
      'jest/no-focused-tests': 'error',
      // Type-aware replacement: allows passing jest mocks around.
      '@typescript-eslint/unbound-method': 'off',
      'jest/unbound-method': 'error',
    },
  },
);
