# @paymos/graphql

Official **[GraphQL](https://graphql.org)** integration for **[Paymos](https://paymos.io)** — modular GraphQL SDL, opt-in resolvers with RBAC authorization guards, request-scoped DataLoaders, standalone `graphql-js` executable schema builder, canonical HMAC-SHA256 Merchant API client, and Web Fetch webhook handler (`crypto.timingSafeEqual` + RFC 9457 `application/problem+json`).

Zero runtime dependencies (peer dependency `graphql@^16.8.0` only) — works out of the box with **Apollo Server v4**, **GraphQL Yoga v5**, **Envelop**, **Mercurius**, and raw **`graphql-js`**.

Paymos is a custodial crypto payment processor accepting **4 stablecoins** (`USDT`, `USDC`, `USD1`, `DAI`) and **1 gold-backed asset** (`XAUT`) across **13 mainnet deposit networks** (`TRC20`, `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX`, `SOL`, `NEAR`, `SUI`, `PLASMA`) and **11 withdrawal networks** (`NEAR` and `SUI` are deposit-only), with **45 fiat pricing currencies** and unified double-entry merchant balances per asset.

- Website: [paymos.io](https://paymos.io)
- Server SDKs: [paymos.io/docs/server-sdks](https://paymos.io/docs/server-sdks)
- Webhook Verification: [paymos.io/docs/webhooks/verify](https://paymos.io/docs/webhooks/verify)
- Sandbox Testing: [paymos.io/docs/testing](https://paymos.io/docs/testing)
- Pricing: `1.0%` standard incoming processing fee (`0.3%` on request for high-volume merchants), zero Paymos withdrawal commission (standard network fee only)

## Security-First Design

- **Mandatory auth-first resolver guards:** `authorize(action, context, info)` is **required** (omitting it throws `PaymosConfigurationError` at construction), alongside optional per-tier `authorizeRefund`, `authorizePayout`, and `authorizeSandbox` hooks. Guards execute **before** input validation and **before** every root query, mutation, and nested relational field resolver. Returning `false` or throwing an arbitrary `Error` fails closed to a static `FORBIDDEN` `GraphQLError` without leaking `err.message`.
- **Dangerous operations strictly opt-in:** Refunds (`enableRefunds`), payouts & balances (`enablePayouts`), and sandbox simulations (`enableSandbox`) are **excluded by default** from both the generated SDL and the resolver map.
- **Payment vs. Payout key boundary:** Enabling `enablePayouts: true` requires a separate `payoutClient` or dedicated `payoutApiKey` / `payoutApiSecret` (`rk_test_*` / `rk_live_*` + `sk_test_*` / `sk_live_*`) matching the payment client's environment. Sandbox simulations fail closed if live keys (`pk_live_*` / `rk_live_*`) are configured.
- **Request-scoped DataLoaders (`PaymosLoaders`):** Eliminates N+1 upstream calls on nested relations (`PaymosPaymentChannelDeposit.paymentChannel`, `PaymosRefund.invoice`, `PaymosInvoiceListItem.invoice`, `PaymosWithdrawalListItem.withdrawal`) with bounded cardinality (`maxEntries`, default `500`) and immediate negative-cache eviction on rejection.
- **Zero secret or upstream body leakage:** `mapPaymosErrorToGraphQLError()` maps every `PaymosApiError` HTTP status (`400 -> BAD_USER_INPUT`, `401 -> UNAUTHENTICATED`, `403 -> FORBIDDEN`, `404/410 -> NOT_FOUND`, `409 -> CONFLICT`, `429 -> TOO_MANY_REQUESTS`, `503 -> SERVICE_UNAVAILABLE`, `5xx -> INTERNAL_SERVER_ERROR`) to static client-safe messages and standardized `extensions: { code, http: { status } }` with zero `originalError`, stack traces, raw bodies, or credentials.
- **Hardened `PaymosClient`:** Canonical `HMAC-SHA256` signing (`Authorization: HMAC-SHA256 {api_key}:{sig}` + `X-Request-Timestamp`), single canonical origin `https://api.paymos.io` (HTTPS required for live keys even on loopback; loopback HTTP allowed only for test keys), `redirect: "manual"` with 3xx / opaque-redirect refusal, streaming `maxResponseBytes` cap (10 MiB default), per-attempt `AbortController` total deadline, and safe-method (`GET`/`HEAD`/`OPTIONS`) retry only.
- **Standalone `./sdl` & `./webhooks` subpaths:** `@paymos/graphql/sdl` has zero `node:*` and zero `graphql` runtime imports (safe for browsers and GraphQL Codegen); `@paymos/graphql/webhooks` has zero `graphql` runtime dependency.

## Installation

```bash
npm install @paymos/graphql graphql
```

Requires `graphql@^16.8.0` and Node.js `>=20.0.0`.

## Quick Start

### 1. Apollo Server v4 (Modular `typeDefs` + `resolvers`)

```ts
import { ApolloServer } from "@apollo/server";
import { startStandaloneServer } from "@apollo/server/standalone";
import { GraphQLError } from "graphql";
import {
  PaymosClient,
  createPaymosGraphQLContext,
  createPaymosResolvers,
  createPaymosTypeDefs,
  type PaymosGraphQLContext,
} from "@paymos/graphql";

interface AppContext extends PaymosGraphQLContext {
  userId: string | null;
  role: "anonymous" | "merchant" | "finance";
}

const paymentClient = new PaymosClient({
  apiKey: process.env.PAYMOS_API_KEY!, // pk_live_* or pk_test_*
  apiSecret: process.env.PAYMOS_API_SECRET!, // sk_live_* or sk_test_*
});

const payoutClient = new PaymosClient({
  payoutApiKey: process.env.PAYMOS_PAYOUT_API_KEY!, // rk_live_* or rk_test_*
  payoutApiSecret: process.env.PAYMOS_PAYOUT_API_SECRET!, // sk_live_* or sk_test_*
});

const server = new ApolloServer<AppContext>({
  typeDefs: createPaymosTypeDefs({
    enableRefunds: true,
    enablePayouts: true,
  }),
  resolvers: createPaymosResolvers<AppContext>({
    client: paymentClient,
    payoutClient,
    enableRefunds: true,
    enablePayouts: true,
    authorize: (_action, ctx) => {
      if (!ctx.userId) {
        throw new GraphQLError("Authentication required.", {
          extensions: { code: "UNAUTHENTICATED" },
        });
      }
      if (ctx.role !== "merchant" && ctx.role !== "finance") {
        throw new GraphQLError("Merchant or finance role required.", {
          extensions: { code: "FORBIDDEN" },
        });
      }
    },
    authorizeRefund: (_action, ctx) => {
      if (ctx.role !== "finance") {
        throw new GraphQLError("Finance role required for refunds.", {
          extensions: { code: "FORBIDDEN" },
        });
      }
    },
    authorizePayout: (_action, ctx) => {
      if (ctx.role !== "finance") {
        throw new GraphQLError("Finance role required for payouts.", {
          extensions: { code: "FORBIDDEN" },
        });
      }
    },
    onError: (err, action) => {
      console.error(`Paymos GraphQL error on ${action.parentType}.${action.fieldName}:`, err);
    },
  }),
});

await startStandaloneServer(server, {
  context: async ({ req }) => {
    // Resolve userId and role from your verified server session/JWT, never from raw client headers
    const session = await verifySession(req);
    return {
      userId: session?.userId ?? null,
      role: session?.role ?? "anonymous",
      ...createPaymosGraphQLContext({
        client: paymentClient,
        payoutClient,
        enableRefunds: true,
        enablePayouts: true,
      }),
    };
  },
});
```

> Tip: Merging Paymos into an existing GraphQL schema that already defines `type Query` and `type Mutation`? Pass `createPaymosTypeDefs({ extendRootTypes: true, ... })`!

### 2. GraphQL Yoga v5 (Zero-Extra-Dep Executable Schema)

```ts
import { createServer } from "node:http";
import { createYoga } from "graphql-yoga";
import {
  PaymosClient,
  createPaymosExecutableSchema,
  createPaymosGraphQLContext,
} from "@paymos/graphql";

const paymentClient = new PaymosClient({
  apiKey: process.env.PAYMOS_API_KEY!,
  apiSecret: process.env.PAYMOS_API_SECRET!,
});

const schema = createPaymosExecutableSchema<AppContext>({
  client: paymentClient,
  enableRefunds: true,
  authorize: (_action, ctx) => {
    if (!ctx.userId || (ctx.role !== "merchant" && ctx.role !== "finance")) {
      throw new GraphQLError("Forbidden.", { extensions: { code: "FORBIDDEN" } });
    }
  },
  authorizeRefund: (_action, ctx) => {
    if (ctx.role !== "finance") {
      throw new GraphQLError("Finance role required for refunds.", { extensions: { code: "FORBIDDEN" } });
    }
  },
});

const yoga = createYoga({
  schema,
  context: async ({ request }) => {
    const session = await verifySession(request);
    return {
      userId: session?.userId ?? null,
      role: session?.role ?? "anonymous",
      ...createPaymosGraphQLContext({
        client: paymentClient,
        enableRefunds: true,
        signal: request.signal,
      }),
    };
  },
});

createServer(yoga).listen(4000);
```

### 3. Raw `graphql-js`

```ts
import { GraphQLError, graphql } from "graphql";
import {
  PaymosClient,
  createPaymosExecutableSchema,
  createPaymosGraphQLContext,
  type PaymosGraphQLContext,
} from "@paymos/graphql";

interface AppContext extends PaymosGraphQLContext {
  userId: string | null;
  role: "anonymous" | "merchant";
}

const paymentClient = new PaymosClient({
  apiKey: process.env.PAYMOS_API_KEY!,
  apiSecret: process.env.PAYMOS_API_SECRET!,
});

const schema = createPaymosExecutableSchema<AppContext>({
  client: paymentClient,
  authorize: (_action, ctx) => {
    if (!ctx.userId) {
      throw new GraphQLError("Authentication required.", {
        extensions: { code: "UNAUTHENTICATED" },
      });
    }
    if (ctx.role !== "merchant") {
      throw new GraphQLError("Merchant role required.", {
        extensions: { code: "FORBIDDEN" },
      });
    }
  },
});

const result = await graphql({
  schema,
  contextValue: {
    userId: "usr_1",
    role: "merchant",
    ...createPaymosGraphQLContext({ client: paymentClient }),
  },
  source: `
    mutation CreateInvoice($input: CreatePaymosInvoiceInput!) {
      createPaymosInvoice(input: $input) {
        invoiceId
        status
        paymentUrl
      }
    }
  `,
  variableValues: {
    input: {
      projectId: "prj_1",
      amount: "49.00",
      currency: "USD",
      externalOrderId: "order-2026-001",
    },
  },
});
```

### 4. Standalone Web Fetch Webhook Handler (`@paymos/graphql/webhooks`)

Zero runtime dependency on `graphql` — mount cleanly alongside GraphQL Yoga, Apollo Server, Next.js App Router, Hono, Cloudflare Workers (with `nodejs_compat`), Bun, or Node.js:

```ts
import { createPaymosWebhookHandler } from "@paymos/graphql/webhooks";

export const POST = createPaymosWebhookHandler({
  secret: process.env.PAYMOS_WEBHOOK_SECRET!, // whsec_*
  toleranceSeconds: 300, // default replay window (0..86400s)
  maxBodyBytes: 1024 * 1024, // 1 MiB default
  onEvent: async (event) => {
    switch (event.event_type) {
      case "invoice.paid":
      case "invoice.paid_over":
        // Fulfill order
        break;
      case "payment_channel.deposit.confirmed":
        // Credit customer only on confirmed + is_final
        break;
      case "withdrawal.completed":
        // Mark payout or refund completed
        break;
    }
  },
});
```

### 5. Pure SDL & Canonical Constants (`@paymos/graphql/sdl`)

Browser-, edge-, and GraphQL-Codegen-safe — zero `node:*` and zero `graphql` runtime imports:

```ts
import {
  createPaymosTypeDefs,
  paymosBaseTypeDefs,
  PAYMOS_STABLECOINS,
  PAYMOS_ASSETS,
  PAYMOS_DEPOSIT_NETWORKS,
  PAYMOS_WITHDRAWAL_NETWORKS,
  PAYMOS_FIAT_CURRENCIES,
  PAYMOS_WEBHOOK_EVENTS,
} from "@paymos/graphql/sdl";
```

## GraphQL Operations

| Field | Type | Opt-in Flag | Credential | Paymos Endpoint |
| --- | --- | --- | --- | --- |
| `paymosServerTime` | Query | — | Unauthenticated | `GET /v1/time` |
| `paymosInvoice(id)` | Query | — | Payment (`pk_*`) | `GET /v1/invoices/{id}` |
| `paymosInvoices(filter)` | Query | — | Payment (`pk_*`) | `GET /v1/invoices` |
| `createPaymosInvoice(input)` | Mutation | — | Payment (`pk_*`) | `POST /v1/invoices` |
| `cancelPaymosInvoice(input)` | Mutation | — | Payment (`pk_*`) | `POST /v1/invoices/{id}/cancel` |
| `confirmPaymosInvoicePayment(input)` | Mutation | — | Payment (`pk_*`) | `POST /v1/invoices/{id}/confirm-payment` |
| `paymosPaymentChannel(id)` | Query | — | Payment (`pk_*`) | `GET /v1/payment-channels/{id}` |
| `paymosPaymentChannels(filter)` | Query | — | Payment (`pk_*`) | `GET /v1/payment-channels` |
| `createPaymosPaymentChannel(input)` | Mutation | — | Payment (`pk_*`) | `POST /v1/payment-channels` |
| `blockPaymosPaymentChannel(id)` | Mutation | — | Payment (`pk_*`) | `POST /v1/payment-channels/{id}/block` |
| `unblockPaymosPaymentChannel(id)` | Mutation | — | Payment (`pk_*`) | `POST /v1/payment-channels/{id}/unblock` |
| `paymosPaymentChannelDeposit(id)` | Query | — | Payment (`pk_*`) | `GET /v1/payment-channel-deposits/{id}` |
| `paymosPaymentChannelDeposits(filter)` | Query | — | Payment (`pk_*`) | `GET /v1/payment-channel-deposits` |
| `paymosRefund(id)` | Query | `enableRefunds` | Payment (`pk_*`) | `GET /v1/refunds/{id}` |
| `paymosRefunds(filter)` | Query | `enableRefunds` | Payment (`pk_*`) | `GET /v1/refunds` |
| `createPaymosRefund(input)` | Mutation | `enableRefunds` | Payment (`pk_*`) | `POST /v1/refunds` |
| `paymosBalances` | Query | `enablePayouts` | Payout (`rk_*`) | `GET /v1/balances` |
| `paymosWithdrawal(id)` | Query | `enablePayouts` | Payout (`rk_*`) | `GET /v1/withdrawals/{id}` |
| `paymosWithdrawals(filter)` | Query | `enablePayouts` | Payout (`rk_*`) | `GET /v1/withdrawals` |
| `createPaymosWithdrawal(input)` | Mutation | `enablePayouts` | Payout (`rk_*`) | `POST /v1/withdrawals` |
| `cancelPaymosWithdrawal(input)` | Mutation | `enablePayouts` | Payout (`rk_*`) | `POST /v1/withdrawals/{id}/cancel` |
| `simulatePaymosInvoicePayment(input)` | Mutation | `enableSandbox` | Payment (`pk_test_*`) | `POST /v1/sandbox/invoices/{id}/simulate-payment` |
| `simulatePaymosPaymentChannelDeposit(input)` | Mutation | `enableSandbox` | Payment (`pk_test_*`) | `POST /v1/sandbox/payment-channels/{id}/simulate-deposit` |
| `simulatePaymosRefund(input)` | Mutation | `enableSandbox` + `enableRefunds` | Payment (`pk_test_*`) | `POST /v1/sandbox/refunds/{id}/simulate` |
| `simulatePaymosWithdrawalCompletion(input)` | Mutation | `enableSandbox` + `enablePayouts` | Payout (`rk_test_*`) | `POST /v1/sandbox/withdrawals/{id}/simulate-completion` |

## Canonical Network & Asset Enums

- **4 Stablecoins (`PaymosStablecoin`):** `USDT`, `USDC`, `USD1`, `DAI`.
- **5 Accepted Assets (`PaymosAsset`):** 4 stablecoins plus 1 gold-backed asset (`XAUT`).
- **13 Deposit Networks (`PaymosDepositNetwork`):** `TRC20` (Tron), `ERC20` (Ethereum), `BEP20` (BNB Smart Chain), `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX` (Avalanche C-Chain), `SOL` (Solana), `NEAR`, `SUI`, `PLASMA`.
- **11 Withdrawal Networks (`PaymosWithdrawalNetwork`):** Same set excluding `NEAR` and `SUI`, which are deposit-only.

## License

MIT — Copyright (c) 2026 Paymos Labs
