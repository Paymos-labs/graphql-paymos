import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  PaymosApiError,
  PaymosClient,
  PaymosConfigurationError,
  PaymosError,
  buildApiError,
  isValidBaseUrl,
  redactSecrets,
  signRequestHeaders,
} from "../src/index.js";

const servers: Server[] = [];

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, rawBody: string) => void | Promise<void>,
): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      void Promise.resolve(handler(req, res, rawBody)).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("server error");
        }
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const addr = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    srv.closeAllConnections();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe("PaymosClient security, signing, redaction, and transport controls", () => {
  it("enforces strict anti-SSRF baseUrl validation (public HTTPS + exact loopback only)", () => {
    for (const valid of [
      "https://api.paymos.io",
      "https://api.paymos.io/",
      "https://sandbox.example.com:8443",
      "http://localhost:8080",
      "http://127.0.0.1:9999",
      "http://[::1]:9999",
      "https://127.0.0.1:8443",
    ]) {
      expect(isValidBaseUrl(valid), valid).toBe(true);
    }

    for (const invalid of [
      "",
      "http://api.paymos.io",
      "http://example.com",
      "https://user:pass@api.paymos.io",
      "https://@api.paymos.io",
      "https://api.paymos.io/v1",
      "https://api.paymos.io?foo=1",
      "https://api.paymos.io#frag",
      "https://169.254.169.254",
      "https://10.0.0.1",
      "https://192.168.1.1",
      "https://172.16.0.1",
      "https://127.0.0.2",
      "https://0.0.0.0",
      "https://[::ffff:127.0.0.1]",
      "https://[fe80::1]",
      "https://[fc00::1]",
      "https://metadata",
      "https://internal.local",
      "https://service.internal",
      "https://api.paymos.io\\",
      "https://localhost.",
    ]) {
      expect(isValidBaseUrl(invalid), invalid).toBe(false);
    }

    expect(
      () =>
        new PaymosClient({
          apiKey: "pk_test_1",
          apiSecret: "sk_test_1",
          baseUrl: "https://169.254.169.254",
        }),
    ).toThrow(PaymosConfigurationError);
  });

  it("signs requests with exact HMAC-SHA256 Authorization & X-Request-Timestamp headers and sends GET /v1/time unauthenticated", async () => {
    const observed: Array<{
      method: string | undefined;
      url: string | undefined;
      auth: string | undefined;
      ts: string | undefined;
      ua: string | undefined;
      body: string;
    }> = [];

    const { url } = await startServer((req, res, rawBody) => {
      observed.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        ts: req.headers["x-request-timestamp"] as string | undefined,
        ua: req.headers["user-agent"],
        body: rawBody,
      });

      if (req.url === "/v1/time") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ server_time: 1700000000 }));
        return;
      }

      if (req.method === "POST" && req.url === "/v1/invoices") {
        res.statusCode = 201;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            invoice_id: "inv_1",
            project_id: "prj_1",
            status: "awaiting_client",
            is_final: false,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_1",
            order: { external_id: "ord-1", amount: "10.00", currency: "USD" },
            created_at: 1700000000,
            updated_at: 1700000000,
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end("{}");
    });

    const client = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      baseUrl: url,
      clock: () => 1_700_000_000_000,
    });

    const time = await client.getTime();
    expect(time.server_time).toBe(1700000000);
    expect(observed[0]?.auth).toBeUndefined();
    expect(observed[0]?.ts).toBeUndefined();
    expect(observed[0]?.ua).toMatch(/^paymos-graphql\/\d+\.\d+\.\d+$/);

    const invoice = await client.createInvoice({
      project_id: "prj_1",
      amount: "10.00",
      currency: "USD",
      external_order_id: "ord-1",
    });
    expect(invoice.invoice_id).toBe("inv_1");

    const expectedSigned = signRequestHeaders({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      timestamp: "1700000000",
      method: "POST",
      path: "/v1/invoices",
      query: "",
      body: observed[1]!.body,
    });
    expect(observed[1]?.auth).toBe(expectedSigned.authorization);
    expect(observed[1]?.ts).toBe("1700000000");
  });

  it("refuses 302 redirects without following them or forwarding credentials", async () => {
    let targetHit = false;
    const target = await startServer((_req, res) => {
      targetHit = true;
      res.end('{"leaked":true}');
    });

    const redirector = await startServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader("location", `${target.url}/steal`);
      res.end();
    });

    const client = new PaymosClient({
      apiKey: "pk_test_redirect",
      apiSecret: "sk_test_redirect_secret",
      baseUrl: redirector.url,
      retry: false,
    });

    await expect(client.getInvoice("inv_1")).rejects.toThrow(/redirect/i);
    expect(targetHit).toBe(false);
  });

  it("aborts streaming responses that exceed maxResponseBytes (chunked without Content-Length)", async () => {
    const { url } = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.write('{"data":"');
      res.write("x".repeat(600));
      res.end('"}');
    });

    const client = new PaymosClient({
      apiKey: "pk_test_cap",
      apiSecret: "sk_test_cap_secret",
      baseUrl: url,
      maxResponseBytes: 256,
      retry: false,
    });

    await expect(client.getInvoice("inv_1")).rejects.toThrow(/maxResponseBytes/);
  });

  it("aborts requests that stall past timeoutMs (both headers and mid-body)", async () => {
    const { url } = await startServer((req, res) => {
      if (req.url === "/v1/invoices/inv_slow_body") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.write('{"invoice_id":');
        const timer = setTimeout(() => {
          if (!res.writableEnded) res.end('"inv_slow_body"}');
        }, 1_000);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      const timer = setTimeout(() => {
        if (!res.writableEnded) res.end("{}");
      }, 1_000);
      res.on("close", () => clearTimeout(timer));
    });

    const client = new PaymosClient({
      apiKey: "pk_test_timeout",
      apiSecret: "sk_test_timeout_secret",
      baseUrl: url,
      timeoutMs: 80,
      retry: false,
    });

    await expect(client.getInvoice("inv_slow_headers")).rejects.toThrow(PaymosError);
    await expect(client.getInvoice("inv_slow_body")).rejects.toThrow(PaymosError);
  });

  it("retries safe GET requests on 500/429 but NEVER retries POST mutations", async () => {
    let getAttempts = 0;
    let postAttempts = 0;

    const { url } = await startServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/invoices/inv_flaky") {
        getAttempts += 1;
        if (getAttempts === 1) {
          res.statusCode = 500;
          res.end('{"title":"Internal","status":500,"detail":"transient"}');
          return;
        }
        if (getAttempts === 2) {
          res.statusCode = 429;
          res.setHeader("retry-after", "0");
          res.end('{"title":"Too Many Requests","status":429,"detail":"slow down"}');
          return;
        }
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            invoice_id: "inv_flaky",
            project_id: "prj_1",
            status: "paid",
            is_final: true,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_flaky",
            order: { external_id: "ord-1", amount: "10.00", currency: "USD" },
            created_at: 1700000000,
            updated_at: 1700000000,
          }),
        );
        return;
      }

      if (req.method === "POST" && req.url === "/v1/invoices") {
        postAttempts += 1;
        res.statusCode = 500;
        res.end('{"title":"Internal","status":500,"detail":"boom"}');
        return;
      }

      res.statusCode = 404;
      res.end("{}");
    });

    const client = new PaymosClient({
      apiKey: "pk_test_retry",
      apiSecret: "sk_test_retry_secret",
      baseUrl: url,
      retry: { maxRetries: 2, baseDelayMs: 5 },
      sleep: async () => undefined,
    });

    const recovered = await client.getInvoice("inv_flaky");
    expect(recovered.invoice_id).toBe("inv_flaky");
    expect(getAttempts).toBe(3);

    await expect(
      client.createInvoice({
        project_id: "prj_1",
        amount: "10.00",
        currency: "USD",
        external_order_id: "ord-no-retry",
      }),
    ).rejects.toThrow(PaymosApiError);
    expect(postAttempts).toBe(1);
  });

  it("redacts secrets in PaymosApiError, client.toJSON(), and util.inspect(), including unicode/hex/url escapes, lone surrogates, 'İ', and 50k backslashes in O(N)", async () => {
    const secret = "sk_test_super_sensitive_9999";
    const key = "pk_test_visible_key_9999";

    const { url } = await startServer((_req, res) => {
      res.statusCode = 401;
      res.setHeader("content-type", "application/problem+json");
      res.setHeader("authorization", `HMAC-SHA256 ${key}:leaked_sig`);
      res.end(
        JSON.stringify({
          type: "about:blank",
          title: "Unauthorized",
          status: 401,
          detail: `Bad secret ${secret} for key ${key}`,
          code: "invalid_signature",
        }),
      );
    });

    const client = new PaymosClient({
      apiKey: key,
      apiSecret: secret,
      baseUrl: url,
      retry: false,
    });

    expect(JSON.stringify(client)).not.toContain(secret);
    expect(JSON.stringify(client)).not.toContain(key);
    expect(inspect(client)).not.toContain(secret);
    expect(inspect(client)).not.toContain(key);

    let caught: unknown;
    try {
      await client.getInvoice("inv_1");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PaymosApiError);
    const apiErr = caught as PaymosApiError;
    expect(apiErr.message).not.toContain(secret);
    expect(apiErr.rawBody).not.toContain(secret);
    expect(apiErr.headers.get("authorization")).toBe("[REDACTED]");

    // \xXX, \u{...}, multi-level \u005cxXX, \/, %2b redaction
    const escapeCases: Array<[string, readonly string[], string]> = [
      ["err \\x73k_live_abcdef123456", [], "abcdef123456"],
      ["err sk_live_abcdef\\x2b123456", [], "123456"],
      ["err \\u005cx73k_live_abcdef123456", [], "abcdef123456"],
      ["err sk_live_abc\\u{2b}def123456", [], "def123456"],
      ["err sk_test_abc\\/def9876543210==", ["sk_test_abc/def9876543210=="], "def9876543210"],
      ["err my_custom_secret\\x31\\x32\\x33", ["my_custom_secret123"], "my_custom_secret"],
    ];
    for (const [raw, secrets, canary] of escapeCases) {
      const redacted = redactSecrets(raw, secrets);
      expect(redacted, raw).not.toContain(canary);
      expect(redacted, raw).toContain("[REDACTED]");
    }

    // Preserves unrelated JSON escapes (\u0022, \u005c) so rawBody remains valid parseable JSON
    const quoteErr = buildApiError(
      400,
      '{"detail":"Quote \\u0022hello\\u0022 and Path \\u005ctest and sk_live_secret123"}',
      new Headers(),
      ["sk_live_secret123"],
    );
    expect(quoteErr.rawBody).not.toContain("sk_live_secret123");
    expect(quoteErr.rawBody).toContain("Path \\u005ctest");
    expect(JSON.parse(quoteErr.rawBody)).toEqual({
      detail: 'Quote "hello" and Path \\test and [REDACTED]',
    });

    // Multiline \n before whsec_ is redacted while benign foo_whsec_bar is preserved
    const multilineErr = buildApiError(
      400,
      '{"detail":"Webhook failed:\\nwhsec_live_canary_999 and foo_whsec_bar"}',
      new Headers(),
    );
    expect(multilineErr.rawBody).not.toContain("whsec_live_canary_999");
    expect(multilineErr.rawBody).toContain("foo_whsec_bar");
    expect(JSON.parse(multilineErr.rawBody)).toEqual({
      detail: "Webhook failed:\n[REDACTED] and foo_whsec_bar",
    });

    // Unicode case-expansion 'İ' (U+0130) must NOT drift spans or drop redactions
    const istanbulErr = buildApiError(
      401,
      '{"detail":"Merchant İstanbul failed auth: sk_live_abc%2bdef%3d%3d","trace_id":"tr_123"}',
      new Headers(),
      ["sk_live_abc+def=="],
    );
    expect(JSON.parse(istanbulErr.rawBody)).toEqual({
      detail: "Merchant İstanbul failed auth: [REDACTED]",
      trace_id: "tr_123",
    });

    const multiIstanbul = new PaymosError(
      `whsec_leaked_999 ${"İ".repeat(40)} pk_live_key_123456 sk_live_secret%2B1%3D%3D`,
      { secrets: ["sk_live_secret+1==", "pk_live_key_123456"] },
    );
    expect(multiIstanbul.message).toBe(`[REDACTED] ${"İ".repeat(40)} [REDACTED] [REDACTED]`);

    // Malformed lone UTF-16 surrogate in secrets MUST NOT throw URIError from encodeURIComponent!
    const loneSurrogateSecret = "bad_\uD800_secret";
    expect(() =>
      redactSecrets(`prefix ${loneSurrogateSecret} suffix`, [loneSurrogateSecret]),
    ).not.toThrow();
    expect(redactSecrets(`prefix ${loneSurrogateSecret} suffix`, [loneSurrogateSecret])).toBe(
      "prefix [REDACTED] suffix",
    );

    // HIGH-1: C1 control escapes (\u0080..\u009f, \x80..\x9f, %80..%9f) and Unicode line/paragraph
    // separators (\u2028, \u2029, %E2%80%A8, %E2%80%A9) immediately before credentials MUST redact!
    const c1BoundaryCases: Array<[string, string]> = [
      ["err \\u0080whsec_live_canary999", "whsec_live_canary999"],
      ["err \\u0085whsec_live_canary999", "whsec_live_canary999"],
      ["err \\u009fsk_live_canary999", "sk_live_canary999"],
      ["err \\u2028whsec_live_canary999", "whsec_live_canary999"],
      ["err \\u2029sk_live_canary999", "sk_live_canary999"],
      ["err \\x85whsec_live_canary999", "whsec_live_canary999"],
      ["err %85sk_live_canary999", "sk_live_canary999"],
      ["err %E2%80%A8whsec_live_canary999", "whsec_live_canary999"],
      ["err %e2%80%a9sk_live_canary999", "sk_live_canary999"],
    ];
    for (const [sample, canary] of c1BoundaryCases) {
      const out = redactSecrets(sample, []);
      expect(out, sample).not.toContain(canary);
      expect(out, sample).toContain("[REDACTED]");

      const apiBoundaryErr = buildApiError(
        400,
        `{"detail":"${sample.replace(/\\/g, "\\\\")}"}`,
        new Headers(),
      );
      expect(apiBoundaryErr.rawBody, `rawBody ${sample}`).not.toContain(canary);
      expect(apiBoundaryErr.detail ?? "", `detail ${sample}`).not.toContain(canary);
    }

    // Raw JSON with single-backslash \u0085 and \u2028 before whsec_ stays valid parseable JSON!
    const rawC1JsonErr = buildApiError(
      400,
      '{"detail":"Bad:\\u0085whsec_live_canary999 and \\u2028sk_live_canary999 and foo_whsec_bar"}',
      new Headers(),
    );
    expect(rawC1JsonErr.rawBody).not.toContain("whsec_live_canary999");
    expect(rawC1JsonErr.rawBody).not.toContain("sk_live_canary999");
    expect(rawC1JsonErr.rawBody).toContain("foo_whsec_bar");
    expect(JSON.parse(rawC1JsonErr.rawBody)).toEqual({
      detail: "Bad:\u0085[REDACTED] and \u2028[REDACTED] and foo_whsec_bar",
    });

    // MEDIUM-2: Odd & even backslash runs before \uXXXX / \xXX / \u{...} preserve valid JSON and redact cleanly
    const winPathErr = buildApiError(
      400,
      '{"detail":"C:\\\\Users\\\\\\u0073k_live_canarySecret999"}',
      new Headers(),
    );
    expect(winPathErr.rawBody).not.toContain("canarySecret999");
    expect(winPathErr.detail ?? "").not.toContain("canarySecret999");
    expect(JSON.parse(winPathErr.rawBody)).toEqual({ detail: "C:\\Users\\[REDACTED]" });

    const oddWhsecErr = buildApiError(
      400,
      '{"detail":"foo\\\\\\u0077hsec_canarySecret999"}',
      new Headers(),
    );
    expect(oddWhsecErr.rawBody).not.toContain("canarySecret999");
    expect(JSON.parse(oddWhsecErr.rawBody)).toEqual({ detail: "foo\\[REDACTED]" });

    const evenEscapePayloads: Array<[string, string]> = [
      ['{"detail":"foo\\\\u0073k_live_canarySecret999 and foo_whsec_bar"}', "foo[REDACTED] and foo_whsec_bar"],
      ['{"detail":"foo\\u005cu0073k_live_canarySecret999 and foo_whsec_bar"}', "foo[REDACTED] and foo_whsec_bar"],
      ['{"detail":"foo\\\\x73k_live_canarySecret999 and foo_whsec_bar"}', "foo[REDACTED] and foo_whsec_bar"],
      ['{"detail":"foo\\\\u{73}k_live_canarySecret999 and foo_whsec_bar"}', "foo[REDACTED] and foo_whsec_bar"],
    ];
    for (const [rawJson, expectedDetail] of evenEscapePayloads) {
      const err = buildApiError(400, rawJson, new Headers());
      for (const view of [
        err.rawBody,
        err.detail ?? "",
        err.message,
        JSON.stringify(err),
        inspect(err),
      ]) {
        expect(view, rawJson).not.toContain("canarySecret999");
      }
      expect(err.detail, rawJson).toBe(expectedDetail);
      expect(JSON.parse(err.rawBody), rawJson).toEqual({ detail: expectedDetail });
    }

    expect(redactSecrets("foo\\u0073k_live_canarySecret999 and foo_whsec_bar")).toBe(
      "foo[REDACTED] and foo_whsec_bar",
    );

    const oddHexRedacted = redactSecrets("foo\\\\\\x73k_live_canarySecret999");
    expect(oddHexRedacted).not.toContain("canarySecret999");
    expect(oddHexRedacted).toContain("[REDACTED]");

    const oddBracedRedacted = redactSecrets("foo\\\\\\u{73}k_live_canarySecret999");
    expect(oddBracedRedacted).not.toContain("canarySecret999");
    expect(oddBracedRedacted).toContain("[REDACTED]");

    // LOW-1: \0 and \v escapes before credentials redact cleanly while benign foo_whsec_bar stays untouched
    const nulRedacted = redactSecrets("foo\\0sk_live_canarySecret999 and foo_whsec_bar");
    expect(nulRedacted).toBe("foo\\0[REDACTED] and foo_whsec_bar");
    const vtabRedacted = redactSecrets("foo\\vsk_live_canarySecret999 and foo_whsec_bar");
    expect(vtabRedacted).toBe("foo\\v[REDACTED] and foo_whsec_bar");

    // Strictly linear O(N) on 50,000 backslashes (both non-escape and escape tails)
    const startMs = performance.now();
    const pathological = `${"\\".repeat(50_000)}z`;
    expect(redactSecrets(pathological, [])).toBe(pathological);
    const pathologicalEscape = `${"\\".repeat(50_000)}\\u0073k_live_canarySecret999`;
    expect(redactSecrets(pathologicalEscape, [])).not.toContain("canarySecret999");
    expect(performance.now() - startMs).toBeLessThan(250);

    // Object.create(null) cause safety
    const nullProtoCause = Object.create(null) as unknown;
    const errWithNullProto = new PaymosError("failed", { cause: nullProtoCause });
    expect((errWithNullProto.cause as Error).message).toBe("[Unserializable error cause]");
  });

  it("enforces strict key prefixes, secret environment parity, printable ASCII, live HTTPS-only, and path safety", async () => {
    for (const badApiKey of [
      "rk_test_payout_in_payment_slot",
      "sk_test_secret_as_key",
      "whsec_webhook_as_key",
      "rs_test_legacy",
      "pk_test_emoji_🚀",
      "pk_test_has:colon",
      "pk_test_has space",
    ]) {
      expect(
        () => new PaymosClient({ apiKey: badApiKey, apiSecret: "sk_test_valid" }),
        badApiKey,
      ).toThrow(PaymosConfigurationError);
    }

    for (const badSecret of [
      "rs_test_forbidden",
      "pk_test_key_as_secret",
      "rk_test_key_as_secret",
      "whsec_webhook_as_secret",
      " sk_test_leading",
      "sk_test_trailing ",
      "sk_test_",
      "sk_live_",
      "sk_test_emoji_🚀",
      "sk_live_mismatched_for_test_key",
    ]) {
      expect(
        () => new PaymosClient({ apiKey: "pk_test_valid", apiSecret: badSecret }),
        badSecret,
      ).toThrow(PaymosConfigurationError);
    }

    // Live keys require HTTPS even on loopback
    expect(
      () =>
        new PaymosClient({
          apiKey: "pk_live_prod",
          apiSecret: "sk_live_prod",
          baseUrl: "http://127.0.0.1:8080",
        }),
    ).toThrow(PaymosConfigurationError);

    expect(
      () =>
        new PaymosClient({
          payoutApiKey: "rk_live_prod",
          payoutApiSecret: "sk_live_prod",
          baseUrl: "http://localhost:8080",
        }),
    ).toThrow(PaymosConfigurationError);

    // Rejects non-ASCII and traversal paths before signing or fetching
    let fetchCalled = false;
    const client = new PaymosClient({
      apiKey: "pk_test_path",
      apiSecret: "sk_test_path",
      baseUrl: "https://api.paymos.io",
      fetch: async () => {
        fetchCalled = true;
        return new Response("{}");
      },
    });
    await expect(client.request("GET", "/v1/invoices/🚀")).rejects.toThrow(
      PaymosConfigurationError,
    );
    await expect(client.request("GET", "/v1/../secret")).rejects.toThrow(PaymosConfigurationError);
    expect(fetchCalled).toBe(false);
  });

  it("retries safe GET on transient mid-body drops, does NOT retry overflow or POST, and refuses opaqueredirect", async () => {
    let getCalls = 0;
    let postCalls = 0;
    let overflowCalls = 0;

    const customFetch: typeof globalThis.fetch = async (input, init) => {
      const urlStr = String(input);
      if (urlStr.endsWith("/v1/invoices/inv_midbody_drop")) {
        getCalls += 1;
        if (getCalls === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"invoice_id":'));
              controller.error(new Error("ECONNRESET mid-body"));
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response(
          JSON.stringify({
            invoice_id: "inv_midbody_drop",
            project_id: "prj_1",
            status: "paid",
            is_final: true,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_midbody_drop",
            order: { external_id: "ord-1", amount: "10.00", currency: "USD" },
            created_at: 1700000000,
            updated_at: 1700000000,
          }),
          { status: 200 },
        );
      }

      if (urlStr.endsWith("/v1/invoices/inv_overflow")) {
        overflowCalls += 1;
        return new Response("x".repeat(512), { status: 200 });
      }

      if (urlStr.endsWith("/v1/invoices/inv_opaque")) {
        return {
          type: "opaqueredirect",
          status: 0,
          ok: false,
          headers: new Headers(),
          body: null,
        } as unknown as Response;
      }

      if (init?.method === "POST") {
        postCalls += 1;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"invoice_id":'));
            controller.error(new Error("ECONNRESET mid-body on POST"));
          },
        });
        return new Response(stream, { status: 200 });
      }

      return new Response("{}", { status: 404 });
    };

    const client = new PaymosClient({
      apiKey: "pk_test_stream",
      apiSecret: "sk_test_stream",
      baseUrl: "https://api.paymos.io",
      maxResponseBytes: 384,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      fetch: customFetch,
      sleep: async () => undefined,
    });

    const recovered = await client.getInvoice("inv_midbody_drop");
    expect(recovered.invoice_id).toBe("inv_midbody_drop");
    expect(getCalls).toBe(2);

    await expect(client.getInvoice("inv_overflow")).rejects.toThrow(/maxResponseBytes/);
    expect(overflowCalls).toBe(1);

    await expect(client.getInvoice("inv_opaque")).rejects.toThrow(/redirect/i);

    await expect(
      client.createInvoice({
        project_id: "prj_1",
        amount: "10.00",
        currency: "USD",
        external_order_id: "ord-post-drop",
      }),
    ).rejects.toThrow(PaymosError);
    expect(postCalls).toBe(1);
  });
});
