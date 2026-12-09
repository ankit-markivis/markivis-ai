// Integration tests: real NestJS app + real PostgreSQL (DATABASE_URL_TEST). Run with `pnpm test:int`.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'test',
  testRegex: '.*[.]int-spec[.]ts$',
  globalSetup: '<rootDir>/global-setup.js',
  testTimeout: 30000,
  maxWorkers: 1, // files share one database and each truncates it

};
