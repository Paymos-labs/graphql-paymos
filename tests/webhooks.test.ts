import { describe, expect, it } from "vitest";
import { PaymosConfigurationError } from "../src/errors.js";
import {
  InMemoryWebhookDedupeStore,
  PAYMOS_WEBHOOK_EVENTS,
  PAYMOS_WEBHOOK_EVENT_SET,
  PAYMOS_WEBHOOK_SIGNATURE_HEADER,
  PaymosWebhookPayloadError,
  PaymosWebhookSignatureError,
  buildPaymosWebhookSignatureHeader,
  constructPaymosWebhookEvent,
  createPaymosWebhookHandler,
  verifyPaymosWebhook,
  type PaymosWebhookDedupeStore,
} from "../src/webhooks.js";

const SECRET = "whsec_graphql_test_primary";
const SECONDARY_SECRET = "whsec_graphql_test_rotated";
const NOW = 1_700_000_000;

function makePayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event_id: "evt_001",
    event_type: "invoice.paid",
    version: 1,
    occurred_at: NOW,
    data: {
      invoice_id: "inv_123",
      status: "paid",
      note: "Paid — ありがとう 🚀",
    },
    ...overrides,
  });
}

function makeSignedRequest(
  rawBody: string | Uint8Array,
  options: {
    secret?: string;
    secondarySecret?: string;
    timestamp?: number;
    headerOverride?: string | null;
    method?: string;
    extraHeaders?: Record<string, string>;
  } = {},
): Request {
  const sigHeader =
    options.headerOverride !== undefined
      ? options.headerOverride
      : buildPaymosWebhookSignatureHeader({
          secret: options.secret ?? SECRET,
          secondarySecret: options.secondarySecret,
          timestamp: options.timestamp ?? NOW,
          rawBody,
        });

  const headers = new Headers(options.extraHeaders);
  if (sigHeader !== null) {
    headers.set(PAYMOS_WEBHOOK_SIGNATURE_HEADER, sigHeader);
  }
  headers.set("content-type", "application/json; charset=utf-8");

  return new Request("https://app.example.com/api/webhooks/paymos", {
    method: options.method ?? "POST",
    headers,
    body: typeof rawBody === "string" ? rawBody : new Uint8Array(rawBody),
  });
}

describe("Paymos webhook verification & Web Fetch handler (@paymos/graphql/webhooks)", () => {
  it("re-exports canonical webhook constants and error classes", () => {
    expect(PAYMOS_WEBHOOK_SIGNATURE_HEADER).toBe("X-Webhook-Signature");
    expect(PAYMOS_WEBHOOK_EVENTS).toHaveLength(18);
    expect(PAYMOS_WEBHOOK_EVENT_SET.has("invoice.paid")).toBe(true);
    expect(PAYMOS_WEBHOOK_EVENT_SET.has("payment_channel.deposit.confirmed")).toBe(true);
  });

  it("verifies valid multibyte UTF-8 payloads and dual-v1 secret rotation", async () => {
    const rawBody = makePayload({ event_id: "evt_utf8_1" });
    const received: string[] = [];

    const handler = createPaymosWebhookHandler({
      secret: SECONDARY_SECRET,
      nowSeconds: NOW,
      onEvent: (event, ctx) => {
        received.push(event.event_id);
        expect(ctx.rawBody).toBe(rawBody);
        expect(ctx.verification.matchedIndex).toBe(1);
        expect(ctx.verification.signatureCount).toBe(2);
      },
    });

    const response = await handler(
      makeSignedRequest(rawBody, { secret: SECRET, secondarySecret: SECONDARY_SECRET }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(received).toEqual(["evt_utf8_1"]);
  });

  it("rejects tampered signature, missing/malformed headers, duplicate t=, and stale timestamps with RFC 9457 401", async () => {
    const rawBody = makePayload();
    let called = false;
    const handler = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      toleranceSeconds: 300,
      onEvent: () => {
        called = true;
      },
    });

    const cases: Array<{ name: string; req: Request; expectedCode: string }> = [
      {
        name: "missing signature",
        req: makeSignedRequest(rawBody, { headerOverride: null }),
        expectedCode: "missing_signature",
      },
      {
        name: "malformed header (spaces around =)",
        req: makeSignedRequest(rawBody, {
          headerOverride: `t = ${NOW}, v1 = ${"a".repeat(64)}`,
        }),
        expectedCode: "malformed_header",
      },
      {
        name: "duplicate t=",
        req: makeSignedRequest(rawBody, {
          headerOverride: `t=${NOW},t=${NOW},v1=${"a".repeat(64)}`,
        }),
        expectedCode: "malformed_header",
      },
      {
        name: "stale timestamp (> 300s)",
        req: makeSignedRequest(rawBody, { timestamp: NOW - 301 }),
        expectedCode: "timestamp_skew",
      },
      {
        name: "future timestamp (> 300s)",
        req: makeSignedRequest(rawBody, { timestamp: NOW + 301 }),
        expectedCode: "timestamp_skew",
      },
      {
        name: "tampered signature",
        req: makeSignedRequest(rawBody, {
          headerOverride: `t=${NOW},v1=${"0".repeat(64)}`,
        }),
        expectedCode: "invalid_signature",
      },
    ];

    for (const tc of cases) {
      const res = await handler(tc.req);
      expect(res.status, tc.name).toBe(401);
      expect(res.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const problem = (await res.json()) as Record<string, unknown>;
      expect(problem.status).toBe(401);
      expect(problem.code).toBe(tc.expectedCode);
      expect(problem.type).toBe(`https://paymos.io/docs/errors/codes#${tc.expectedCode}`);
      expect(problem.error).toBeUndefined();
    }

    expect(called).toBe(false);
  });

  it("rejects oversized bodies with RFC 9457 413 (both Content-Length and chunked stream)", async () => {
    const handler = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      maxBodyBytes: 128,
      onEvent: () => undefined,
    });

    const bigBody = makePayload({ pad: "x".repeat(300) });

    const declaredRes = await handler(
      makeSignedRequest(bigBody, { extraHeaders: { "content-length": String(bigBody.length) } }),
    );
    expect(declaredRes.status).toBe(413);
    expect(declaredRes.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
    expect(((await declaredRes.json()) as { code: string }).code).toBe("payload_too_large");

    const encoded = new TextEncoder().encode(bigBody);
    const sigHeader = buildPaymosWebhookSignatureHeader({
      secret: SECRET,
      timestamp: NOW,
      rawBody: encoded,
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.subarray(0, 64));
        controller.enqueue(encoded.subarray(64));
        controller.close();
      },
    });
    const streamReq = new Request("https://app.example.com/api/webhooks/paymos", {
      method: "POST",
      headers: { [PAYMOS_WEBHOOK_SIGNATURE_HEADER]: sigHeader },
      body: stream,
      duplex: "half",
    } as RequestInit);

    const streamRes = await handler(streamReq);
    expect(streamRes.status).toBe(413);
    expect(((await streamRes.json()) as { code: string }).code).toBe("payload_too_large");
  });

  it("rejects malformed JSON, invalid UTF-8, invalid envelope (400), and non-POST (405) with RFC 9457", async () => {
    const handler = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      onEvent: () => undefined,
    });

    const malformedRes = await handler(makeSignedRequest("{not-valid-json"));
    expect(malformedRes.status).toBe(400);
    expect(((await malformedRes.json()) as { code: string }).code).toBe("invalid_json");

    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
    const utf8Res = await handler(makeSignedRequest(invalidUtf8));
    expect(utf8Res.status).toBe(400);
    expect(((await utf8Res.json()) as { code: string }).code).toBe("invalid_utf8");

    const arrayRes = await handler(makeSignedRequest("[]"));
    expect(arrayRes.status).toBe(400);
    expect(((await arrayRes.json()) as { code: string }).code).toBe("invalid_payload");

    const badEnvelopeRes = await handler(makeSignedRequest('{"event_id":"evt_1"}'));
    expect(badEnvelopeRes.status).toBe(400);
    expect(((await badEnvelopeRes.json()) as { code: string }).code).toBe("invalid_payload");

    const getRes = await handler(
      new Request("https://app.example.com/api/webhooks/paymos", { method: "GET" }),
    );
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(((await getRes.json()) as { code: string }).code).toBe("method_not_allowed");
  });

  it("returns RFC 9457 503 Retry-After for concurrent in_flight deliveries and releases on failure without leaking err.message", async () => {
    const secretLeak = "POSTGRES_PASSWORD=super_secret_98765";
    const store = new InMemoryWebhookDedupeStore();
    let invocations = 0;
    let shouldFailRace = true;
    const observedHandlerErrors: unknown[] = [];

    let releaseFirstHandler!: () => void;
    let firstHandlerStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      firstHandlerStarted = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseFirstHandler = resolve;
    });

    const handler = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      dedupeStore: store,
      onHandlerError: (err) => observedHandlerErrors.push(err),
      onEvent: async (event) => {
        invocations += 1;
        if (event.event_id === "evt_race_fail_then_retry" && shouldFailRace) {
          firstHandlerStarted();
          await gatePromise;
          throw new Error(`Database error: ${secretLeak}`);
        }
      },
    });

    const raceBody = makePayload({ event_id: "evt_race_fail_then_retry" });
    const delivery1Promise = handler(makeSignedRequest(raceBody));
    await startedPromise;

    const delivery2Res = await handler(makeSignedRequest(raceBody));
    expect(delivery2Res.status).toBe(503);
    expect(delivery2Res.headers.get("retry-after")).toBe("5");
    expect(delivery2Res.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
    expect(((await delivery2Res.json()) as { code: string }).code).toBe("event_in_flight");

    releaseFirstHandler();
    const delivery1Res = await delivery1Promise;
    expect(delivery1Res.status).toBe(500);
    const failText = await delivery1Res.text();
    expect(failText).not.toContain(secretLeak);
    expect(failText).not.toContain("Database error");
    expect((JSON.parse(failText) as { code: string }).code).toBe("webhook_handler_error");
    expect(observedHandlerErrors).toHaveLength(1);

    shouldFailRace = false;
    const delivery3Res = await handler(makeSignedRequest(raceBody));
    expect(delivery3Res.status).toBe(200);
    expect(await delivery3Res.json()).toEqual({ received: true });
    expect(invocations).toBe(2);

    const delivery4Res = await handler(
      makeSignedRequest(raceBody, { extraHeaders: { "x-webhook-id": "spoofed_different_id" } }),
    );
    expect(delivery4Res.status).toBe(200);
    expect(await delivery4Res.json()).toEqual({ received: true, duplicate: true });
    expect(invocations).toBe(2);
  });

  it("releases dedupe claim when onEvent returns non-2xx Response and isolates markProcessed errors after 2xx success", async () => {
    let attempt = 0;
    const handler503 = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      onEvent: () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response("downstream busy", { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });

    const body1 = makePayload({ event_id: "evt_non2xx_resp" });
    expect((await handler503(makeSignedRequest(body1))).status).toBe(503);
    expect((await handler503(makeSignedRequest(body1))).status).toBe(202);
    expect(attempt).toBe(2);

    const dup = await handler503(makeSignedRequest(body1));
    expect(dup.status).toBe(200);
    expect(await dup.json()).toEqual({ received: true, duplicate: true });
    expect(attempt).toBe(2);

    let releaseCalled = false;
    const observedMarkErrors: unknown[] = [];
    const flakyStore: PaymosWebhookDedupeStore = {
      tryStart: () => "acquired",
      markProcessed: () => {
        throw new Error("Redis write timeout after fulfillment");
      },
      release: () => {
        releaseCalled = true;
      },
    };

    let fulfilled = 0;
    const handlerFlakyMark = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      dedupeStore: flakyStore,
      onHandlerError: (err) => observedMarkErrors.push(err),
      onEvent: () => {
        fulfilled += 1;
      },
    });

    const res = await handlerFlakyMark(makeSignedRequest(makePayload({ event_id: "evt_mark_err" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(fulfilled).toBe(1);
    expect(releaseCalled).toBe(false);
    expect(observedMarkErrors).toHaveLength(1);
  });

  it("expires abandoned in_flight locks, enforces maxEntries with 503 overloaded, and fails closed on unexpected tryStart()", async () => {
    let nowMs = 1_700_000_000_000;
    const store = new InMemoryWebhookDedupeStore({
      maxEntries: 2,
      ttlMs: 60_000,
      inFlightTtlMs: 5_000,
      clock: () => nowMs,
    });

    expect(store.tryStart("evt_a")).toBe("acquired");
    expect(store.tryStart("evt_b")).toBe("acquired");
    expect(store.tryStart("evt_c")).toBe("overloaded");

    const handler = createPaymosWebhookHandler({
      secret: SECRET,
      nowSeconds: NOW,
      dedupeStore: store,
      onEvent: () => undefined,
    });
    const overloadedRes = await handler(makeSignedRequest(makePayload({ event_id: "evt_c" })));
    expect(overloadedRes.status).toBe(503);
    expect(overloadedRes.headers.get("retry-after")).toBe("5");
    expect(((await overloadedRes.json()) as { code: string }).code).toBe("webhook_overloaded");

    nowMs += 5_001;
    expect(store.tryStart("evt_a")).toBe("acquired");
    expect(store.size).toBe(1);

    expect(() => new InMemoryWebhookDedupeStore(null as unknown as Record<string, never>)).toThrow(
      PaymosConfigurationError,
    );

    // LOW-1: invalid custom dedupeStore rejected at construction time with PaymosConfigurationError
    for (const invalidStore of [
      null,
      {},
      { tryStart: () => "acquired" },
      { tryStart: () => "acquired", markProcessed: () => undefined },
    ]) {
      expect(
        () =>
          createPaymosWebhookHandler({
            secret: SECRET,
            dedupeStore: invalidStore as unknown as PaymosWebhookDedupeStore,
            onEvent: () => undefined,
          }),
        String(invalidStore),
      ).toThrow(PaymosConfigurationError);
    }

    // Unexpected tryStart() return fails closed with 500 without invoking onEvent
    for (const bogusReturn of [false, undefined, "unknown_state"]) {
      let eventInvoked = false;
      const badStore: PaymosWebhookDedupeStore = {
        tryStart: () => bogusReturn as unknown as "acquired",
        markProcessed: () => undefined,
        release: () => undefined,
      };
      const badHandler = createPaymosWebhookHandler({
        secret: SECRET,
        nowSeconds: NOW,
        dedupeStore: badStore,
        onEvent: () => {
          eventInvoked = true;
        },
      });
      const res = await badHandler(makeSignedRequest(makePayload({ event_id: "evt_bad" })));
      expect(res.status, String(bogusReturn)).toBe(500);
      expect(eventInvoked).toBe(false);
    }
  });

  it("rejects unpaired UTF-16 surrogates in string rawBody and exposes direct verification errors", () => {
    const invalid = verifyPaymosWebhook({
      secret: "",
      signatureHeader: `t=${NOW},v1=${"a".repeat(64)}`,
      rawBody: "{}",
      nowSeconds: NOW,
    });
    expect(invalid.valid).toBe(false);
    if (!invalid.valid) expect(invalid.reason).toBe("empty_secret");

    expect(() =>
      constructPaymosWebhookEvent({
        secret: SECRET,
        signatureHeader: `t=${NOW},v1=${"0".repeat(64)}`,
        rawBody: makePayload(),
        nowSeconds: NOW,
      }),
    ).toThrow(PaymosWebhookSignatureError);

    const loneSurrogateBody = `{"event_id":"evt_bad","event_type":"invoice.paid","version":1,"occurred_at":${NOW},"data":{"note":"\uD800"}}`;
    const loneHeader = buildPaymosWebhookSignatureHeader({
      secret: SECRET,
      timestamp: NOW,
      rawBody: loneSurrogateBody,
    });
    let surrogateErr: unknown;
    try {
      constructPaymosWebhookEvent({
        secret: SECRET,
        signatureHeader: loneHeader,
        rawBody: loneSurrogateBody,
        nowSeconds: NOW,
      });
    } catch (err) {
      surrogateErr = err;
    }
    expect(surrogateErr).toBeInstanceOf(PaymosWebhookPayloadError);
    expect((surrogateErr as PaymosWebhookPayloadError).reason).toBe("invalid_utf8");
  });

  it("R10-A5-07: enforces explicit whsec_live_/whsec_test_ prefix vs strict boolean data.is_test BEFORE dedupeStore.tryStart and onEvent", async () => {
    let tryStartCalls = 0;
    let onEventCalls = 0;
    const baseStore = new InMemoryWebhookDedupeStore();
    const spyStore: PaymosWebhookDedupeStore = {
      tryStart(eventId) {
        tryStartCalls += 1;
        return baseStore.tryStart(eventId);
      },
      markProcessed(eventId) {
        return baseStore.markProcessed(eventId);
      },
      release(eventId) {
        return baseStore.release(eventId);
      },
    };

    const liveHandler = createPaymosWebhookHandler({
      secret: "whsec_live_graphql_prod",
      nowSeconds: NOW,
      dedupeStore: spyStore,
      onEvent: () => {
        onEventCalls += 1;
      },
    });

    for (const badData of [
      { invoice_id: "inv_1", is_test: true },
      { invoice_id: "inv_2" },
      { invoice_id: "inv_3", is_test: null },
      { invoice_id: "inv_4", is_test: "false" },
      { invoice_id: "inv_5", is_test: 0 },
      { invoice_id: "inv_6", is_test: 1 },
    ]) {
      const res = await liveHandler(
        makeSignedRequest(makePayload({ data: badData }), { secret: "whsec_live_graphql_prod" }),
      );
      expect(res.status).toBe(403);
      expect(res.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({
        type: "https://paymos.io/docs/errors/codes#environment_mismatch",
        title: "Forbidden",
        status: 403,
        detail: "Webhook event environment does not match the signing secret environment.",
        code: "environment_mismatch",
      });
    }
    expect(tryStartCalls).toBe(0);
    expect(onEventCalls).toBe(0);

    const liveOk = await liveHandler(
      makeSignedRequest(
        makePayload({ event_id: "evt_gql_live_ok", data: { invoice_id: "inv_ok", is_test: false } }),
        { secret: "whsec_live_graphql_prod" },
      ),
    );
    expect(liveOk.status).toBe(200);
    expect(tryStartCalls).toBe(1);
    expect(onEventCalls).toBe(1);

    // whsec_test_* rejects false, missing, "true", 1 BEFORE dedupeStore.tryStart
    let testTryStarts = 0;
    const testHandler = createPaymosWebhookHandler({
      secret: "whsec_test_graphql_sandbox",
      nowSeconds: NOW,
      dedupeStore: {
        tryStart: () => {
          testTryStarts += 1;
          return "acquired";
        },
        markProcessed: () => undefined,
        release: () => undefined,
      },
      onEvent: () => undefined,
    });
    for (const badData of [
      { invoice_id: "inv_1", is_test: false },
      { invoice_id: "inv_2" },
      { invoice_id: "inv_3", is_test: "true" },
      { invoice_id: "inv_4", is_test: 1 },
    ]) {
      const res = await testHandler(
        makeSignedRequest(makePayload({ data: badData }), { secret: "whsec_test_graphql_sandbox" }),
      );
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("environment_mismatch");
    }
    expect(testTryStarts).toBe(0);

    // Rotated secrets array enforces exact matched secret prefix
    let rotEvents = 0;
    const rotHandler = createPaymosWebhookHandler({
      secret: ["whsec_live_gql_new", "whsec_test_gql_old"],
      nowSeconds: NOW,
      onEvent: () => {
        rotEvents += 1;
      },
    });
    const rotMismatch = await rotHandler(
      makeSignedRequest(makePayload({ event_id: "evt_gql_rot_bad", data: { is_test: false } }), {
        secret: "whsec_test_gql_old",
      }),
    );
    expect(rotMismatch.status).toBe(403);
    expect(rotEvents).toBe(0);

    const rotOkTest = await rotHandler(
      makeSignedRequest(makePayload({ event_id: "evt_gql_rot_test_ok", data: { is_test: true } }), {
        secret: "whsec_test_gql_old",
      }),
    );
    expect(rotOkTest.status).toBe(200);
    const rotOkLive = await rotHandler(
      makeSignedRequest(makePayload({ event_id: "evt_gql_rot_live_ok", data: { is_test: false } }), {
        secret: "whsec_live_gql_new",
      }),
    );
    expect(rotOkLive.status).toBe(200);
    expect(rotEvents).toBe(2);

    // Generic unprefixed whsec_* remains backwards compatible without data.is_test
    const genericOk = await createPaymosWebhookHandler({
      secret: "whsec_generic_gql",
      nowSeconds: NOW,
      onEvent: () => undefined,
    })(
      makeSignedRequest(makePayload({ event_id: "evt_gql_gen", data: { invoice_id: "inv_gen" } }), {
        secret: "whsec_generic_gql",
      }),
    );
    expect(genericOk.status).toBe(200);
  });
});
