import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = resolve(rootDir, "dist");
const requireFromTest = createRequire(import.meta.url);

describe("Built package exports & subpath hygiene (@paymos/graphql)", () => {
  const hasDist = existsSync(resolve(distDir, "esm", "index.js"));
  const isCi = Boolean(process.env.CI);

  it("requires dist/ to be built in CI (never silently skips in CI)", () => {
    if (isCi) {
      expect(hasDist).toBe(true);
    } else {
      expect(typeof hasDist).toBe("boolean");
    }
  });

  it.skipIf(!hasDist)(
    "keeps dist/*/sdl.js and dist/*/sdl.d.ts completely free of node:* and graphql imports",
    () => {
      const forbidden = /from\s+["'](?:node:|graphql)|require\(["'](?:node:|graphql)|import\(["'](?:node:|graphql)/;

      for (const relPath of [
        "esm/sdl.js",
        "cjs/sdl.js",
        "esm/sdl.d.ts",
        "cjs/sdl.d.ts",
        "esm/constants.js",
        "cjs/constants.js",
      ]) {
        const content = readFileSync(resolve(distDir, relPath), "utf8");
        expect(content, relPath).not.toMatch(forbidden);
      }
    },
  );

  it.skipIf(!hasDist)(
    "keeps dist/*/webhooks.js and dist/*/errors.js completely free of graphql runtime imports",
    () => {
      const forbiddenGraphql = /from\s+["']graphql["']|require\(["']graphql["']\)/;

      for (const relPath of [
        "esm/webhooks.js",
        "cjs/webhooks.js",
        "esm/errors.js",
        "cjs/errors.js",
      ]) {
        const content = readFileSync(resolve(distDir, relPath), "utf8");
        expect(content, relPath).not.toMatch(forbiddenGraphql);
      }
    },
  );

  it.skipIf(!hasDist)(
    "loads built ESM and CJS entrypoints & subpaths cleanly with exact export parity",
    async () => {
      const esmRoot = await import(pathToFileURL(resolve(distDir, "esm", "index.js")).href);
      const esmSdl = await import(pathToFileURL(resolve(distDir, "esm", "sdl.js")).href);
      const esmWebhooks = await import(pathToFileURL(resolve(distDir, "esm", "webhooks.js")).href);

      const cjsRoot = requireFromTest(resolve(distDir, "cjs", "index.js")) as Record<string, unknown>;
      const cjsSdl = requireFromTest(resolve(distDir, "cjs", "sdl.js")) as Record<string, unknown>;
      const cjsWebhooks = requireFromTest(resolve(distDir, "cjs", "webhooks.js")) as Record<
        string,
        unknown
      >;

      // Root GraphQL + client + webhooks exports
      for (const fnName of [
        "createPaymosTypeDefs",
        "createPaymosResolvers",
        "createPaymosExecutableSchema",
        "createPaymosGraphQLContext",
        "createPaymosLoaders",
        "mapPaymosErrorToGraphQLError",
        "PaymosClient",
        "createPaymosWebhookHandler",
        "verifyPaymosWebhook",
        "constructPaymosWebhookEvent",
        "InMemoryWebhookDedupeStore",
      ]) {
        expect(typeof esmRoot[fnName], `esmRoot.${fnName}`).toBe("function");
        expect(typeof cjsRoot[fnName], `cjsRoot.${fnName}`).toBe("function");
      }
      expect(typeof esmRoot.paymosTypeDefs).toBe("string");
      expect(typeof cjsRoot.paymosTypeDefs).toBe("string");

      // ./sdl subpath exports
      expect(typeof esmSdl.createPaymosTypeDefs).toBe("function");
      expect(typeof cjsSdl.createPaymosTypeDefs).toBe("function");
      expect(typeof esmSdl.paymosBaseTypeDefs).toBe("string");
      expect(typeof esmSdl.paymosRefundsTypeDefs).toBe("string");
      expect(typeof esmSdl.paymosPayoutsTypeDefs).toBe("string");
      expect(typeof esmSdl.paymosSandboxTypeDefs).toBe("string");
      expect(esmSdl.PAYMOS_STABLECOINS).toHaveLength(4);
      expect(esmSdl.PAYMOS_ASSETS).toHaveLength(5);
      expect(esmSdl.PAYMOS_DEPOSIT_NETWORKS).toHaveLength(13);
      expect(esmSdl.PAYMOS_WITHDRAWAL_NETWORKS).toHaveLength(11);
      expect(esmSdl.PAYMOS_FIAT_CURRENCIES).toHaveLength(45);
      expect(esmSdl.PAYMOS_WEBHOOK_EVENTS).toHaveLength(18);
      expect(cjsSdl.PAYMOS_FIAT_CURRENCIES).toHaveLength(45);

      // ./webhooks subpath exports
      expect(typeof esmWebhooks.createPaymosWebhookHandler).toBe("function");
      expect(typeof cjsWebhooks.createPaymosWebhookHandler).toBe("function");
      expect(typeof esmWebhooks.verifyPaymosWebhook).toBe("function");
      expect(typeof esmWebhooks.assertPaymosWebhookSignature).toBe("function");
      expect(typeof esmWebhooks.constructPaymosWebhookEvent).toBe("function");
      expect(typeof esmWebhooks.InMemoryWebhookDedupeStore).toBe("function");
      expect(esmWebhooks.PAYMOS_WEBHOOK_SIGNATURE_HEADER).toBe("X-Webhook-Signature");
      expect(esmWebhooks.PAYMOS_WEBHOOK_EVENTS).toHaveLength(18);
      expect(esmWebhooks.PAYMOS_WEBHOOK_EVENT_SET.has("invoice.paid")).toBe(true);
      expect(typeof esmWebhooks.PaymosWebhookSignatureError).toBe("function");
      expect(typeof cjsWebhooks.PaymosWebhookPayloadError).toBe("function");

      // Exact ESM vs CJS export parity
      expect(Object.keys(esmRoot).sort()).toEqual(Object.keys(cjsRoot).sort());
      expect(Object.keys(esmSdl).sort()).toEqual(Object.keys(cjsSdl).sort());
      expect(Object.keys(esmWebhooks).sort()).toEqual(Object.keys(cjsWebhooks).sort());
    },
  );
});
