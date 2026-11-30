// Jest config for the shared GitHub REST client (forge#218). Every test is
// offline: the gh runner is injected, so nothing here can reach GitHub.
// testMatch stays at the jest default, as in tools/labels/jest.config.js.
module.exports = {
  testEnvironment: 'node',
  testPathIgnorePatterns: ['/node_modules/'],
};
