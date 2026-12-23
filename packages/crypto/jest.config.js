/** @type {import("@jest/types").Config.InitialOptions} */
const config = {
  transform: {
    "\\.[jt]sx?$": "@turnkey/jest-config/transformer.js",
  },
  // @noble/post-quantum and its @noble dependencies are ESM-only, so compile them too.
  transformIgnorePatterns: ["/node_modules/(?!(\\.pnpm/)?@noble[+/])"],
  testPathIgnorePatterns: [
    "<rootDir>/dist/",
    "<rootDir>/node_modules/",
    "<rootDir>/src/__tests__/shared.ts",
  ],
  testTimeout: 30 * 1000, // For Github CI machines. Locally tests are quite fast.
  setupFilesAfterEnv: ["./jest.setup.ts"],
};

module.exports = config;
