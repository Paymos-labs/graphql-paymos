# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `@paymos/graphql`, please email **support@paymos.io** with a detailed description and reproduction steps. Do not open a public GitHub issue for security disclosures.

## Security Best Practices

1. **Always configure `authorize` (and per-tier `authorizeRefund` / `authorizePayout` / `authorizeSandbox`) in production:** Guards run before input validation and before every root query, mutation, and nested relational field resolver.
2. **Create `createPaymosGraphQLContext()` / `createPaymosLoaders()` once per GraphQL request:** Never reuse a `PaymosLoaders` instance across independent HTTP requests or different authenticated users.
3. **Keep Payment (`pk_*`) and Payout (`rk_*`) credentials separate:** Never supply Payout keys to services that only create invoices or verify webhooks. `createPaymosResolvers` and `createPaymosExecutableSchema` require a dedicated `payoutClient` (or `payoutApiKey` / `payoutApiSecret`) whenever `enablePayouts: true`.
4. **Never enable `enableSandbox: true` in Production:** Both `createPaymosResolvers` and `createPaymosExecutableSchema` fail closed if `enableSandbox: true` is paired with live keys (`pk_live_*` / `rk_live_*`).
5. **Verify webhook signatures over exact raw request bytes:** Use `createPaymosWebhookHandler` or `verifyPaymosWebhook` from `@paymos/graphql/webhooks` before decoding JSON, keep replay tolerance bounded (default `300s`), and deduplicate deliveries strictly on the signed `event.event_id` field (never the unsigned `X-Webhook-Id` header).
6. **Use a shared `PaymosWebhookDedupeStore` across horizontally scaled instances:** The built-in `InMemoryWebhookDedupeStore` protects single-process deployments against concurrent delivery races; multi-instance deployments should supply a Redis- or database-backed `PaymosWebhookDedupeStore`.
