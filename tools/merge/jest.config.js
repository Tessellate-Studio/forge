// Jest config for forge-merge (forge#222). Offline: every dependency is injected.
module.exports = {
  testEnvironment: 'node',
  testPathIgnorePatterns: ['/node_modules/'],

  // The loadPreMerge tests build real git repos and spawn node: init, commit,
  // clone. On a OneDrive checkout under Windows that ran past jest's 5 s
  // default and failed 2-4 tests per run (2026-12-16) while CI passed. A
  // test that is slow on a slow disk is not a failing test.
  testTimeout: 30_000,
};
