import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // graphql@16 exposes `"main": "index"` (used by Node.js / graphql-yoga) and `"module": "index.mjs"`
      // (used by Vite). Pin Vitest to `graphql/index.js` so tests and graphql-yoga share one graphql realm.
      graphql: "graphql/index.js",
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
