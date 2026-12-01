// Jest config for forge-merge (forge#222). Offline: every dependency is injected.
module.exports = {
  testEnvironment: 'node',
  testPathIgnorePatterns: ['/node_modules/'],
};
