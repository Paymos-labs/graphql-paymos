import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { GraphQLError, graphql, validateSchema } from "graphql";
import { createSchema, createYoga } from "graphql-yoga";
import { afterEach, describe, expect, it } from "vitest";
import {
  PaymosApiError,
  PaymosClient,
  PaymosConfigurationError,
  createPaymosExecutableSchema,
  createPaymosGraphQLContext,
  createPaymosLoaders,
  createPaymosResolvers,
  createPaymosTypeDefs,
  mapPaymosErrorToGraphQLError,
  type PaymosGraphQLAction,
  type PaymosGraphQLContext,
} from "../src/index.js";

const servers: Server[] = [];
const allowAll = () => true;

async function startHttpServer(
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

function createMockPaymosApi() {
  const requests: Array<{ method: string; url: string; auth: string | undefined; body: string }> = [];
  let flakyInvoiceAttempts = 0;

  return {
    requests,
    async start() {
      return startHttpServer((req, res, rawBody) => {
        const method = req.method ?? "GET";
        const url = req.url ?? "/";
        requests.push({ method, url, auth: req.headers.authorization, body: rawBody });
        res.setHeader("content-type", "application/json");

        if (method === "GET" && url === "/v1/time") {
          res.end(JSON.stringify({ server_time: 1_700_000_000 }));
          return;
        }

        if (method === "POST" && url === "/v1/invoices") {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              invoice_id: "inv_created_1",
              project_id: parsed.project_id,
              status: "awaiting_client",
              is_final: false,
              is_test: true,
              payment_url: "https://pay.paymos.io/i/inv_created_1",
              order: {
                external_id: parsed.external_order_id,
                client_id: parsed.client_id ?? null,
                amount: parsed.amount,
                currency: parsed.currency,
                network: parsed.network ?? null,
                products: parsed.products ?? null,
              },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/invoices/inv_flaky")) {
          flakyInvoiceAttempts += 1;
          if (flakyInvoiceAttempts === 1) {
            res.statusCode = 404;
            res.end(JSON.stringify({ title: "Not Found", status: 404, detail: "transient miss" }));
            return;
          }
          res.end(
            JSON.stringify({
              invoice_id: "inv_flaky",
              project_id: "prj_1",
              status: "paid",
              is_final: true,
              is_test: true,
              payment_url: "https://pay.paymos.io/i/inv_flaky",
              order: { external_id: "ord-flaky", amount: "12.00", currency: "USD" },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/invoices/inv_err_")) {
          const status = Number(url.slice("/v1/invoices/inv_err_".length));
          res.statusCode = status;
          res.end(
            JSON.stringify({
              type: "about:blank",
              title: "Upstream Error",
              status,
              code: "internal_upstream_code",
              detail: "SUPER_SECRET_UPSTREAM_BODY_LEAK_CANARY sk_test_canary_999",
              trace_id: "trace_secret_xyz",
            }),
          );
          return;
        }

        if (method === "GET" && /^\/v1\/invoices\/inv_/.test(url)) {
          const id = url.slice("/v1/invoices/".length);
          res.end(
            JSON.stringify({
              invoice_id: id,
              project_id: "prj_1",
              status: "paid",
              is_final: true,
              is_test: true,
              payment_url: `https://pay.paymos.io/i/${id}`,
              order: { external_id: `ord-${id}`, amount: "49.00", currency: "USD" },
              payment: {
                currency: "USDT",
                network: "TRC20",
                chain_id: 728126428,
                expected: "49.00",
                paid: "49.00",
                fee: "0.49",
                net: "48.51",
              },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_010,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/invoices")) {
          res.end(
            JSON.stringify({
              items: [
                {
                  invoice_id: "inv_list_1",
                  project_id: "prj_1",
                  external_order_id: "ord-list-1",
                  status: "paid",
                  is_final: true,
                  is_test: true,
                  amount: "10.00",
                  currency: "USD",
                  created_at: 1_700_000_000,
                },
              ],
              next_cursor: "cur_inv_2",
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/invoices\/inv_[^/]+\/cancel$/.test(url)) {
          const id = url.split("/")[3]!;
          res.end(
            JSON.stringify({
              invoice_id: id,
              project_id: "prj_1",
              status: "cancelled",
              is_final: true,
              is_test: true,
              payment_url: `https://pay.paymos.io/i/${id}`,
              order: { external_id: "ord-cancel", amount: "10.00", currency: "USD" },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_020,
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/invoices\/inv_[^/]+\/confirm-payment$/.test(url)) {
          const id = url.split("/")[3]!;
          const parsed = JSON.parse(rawBody) as { currency: string; network: string };
          res.end(
            JSON.stringify({
              invoice_id: id,
              project_id: "prj_1",
              status: "awaiting_payment",
              is_final: false,
              is_test: true,
              payment_url: `https://pay.paymos.io/i/${id}`,
              order: { external_id: "ord-confirm", amount: "10.00", currency: "USD" },
              payment: {
                currency: parsed.currency,
                network: parsed.network,
                expected: "10.00",
              },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_020,
            }),
          );
          return;
        }

        if (method === "POST" && url === "/v1/payment-channels") {
          const parsed = JSON.parse(rawBody) as { project_id: string; external_id: string };
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              id: "pc_1",
              project_id: parsed.project_id,
              external_id: parsed.external_id,
              status: "active",
              is_accepting_payments: true,
              is_fully_provisioned: true,
              is_test: true,
              applied_fee_percent: 1.0,
              customer_fee_percent: 0,
              networks: [
                {
                  network: "TRC20",
                  status: "active",
                  address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
                  tokens: [{ symbol: "USDT", minimum_deposit: "1.00" }],
                },
              ],
              created_at: 1_700_000_000,
              updated_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && /^\/v1\/payment-channels\/pc_/.test(url)) {
          const id = url.slice("/v1/payment-channels/".length);
          res.end(
            JSON.stringify({
              id,
              project_id: "prj_1",
              external_id: `cust-${id}`,
              status: "active",
              is_accepting_payments: true,
              is_fully_provisioned: true,
              is_test: true,
              applied_fee_percent: 1.0,
              customer_fee_percent: 0,
              networks: [],
              created_at: 1_700_000_000,
              updated_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/payment-channels")) {
          res.end(JSON.stringify({ items: [], next_cursor: null }));
          return;
        }

        if (method === "POST" && /^\/v1\/payment-channels\/pc_[^/]+\/(block|unblock)$/.test(url)) {
          const parts = url.split("/");
          const id = parts[3]!;
          const action = parts[4]!;
          res.end(
            JSON.stringify({
              id,
              project_id: "prj_1",
              external_id: `cust-${id}`,
              status: action === "block" ? "blocked" : "active",
              is_accepting_payments: action !== "block",
              is_fully_provisioned: true,
              is_test: true,
              applied_fee_percent: 1.0,
              customer_fee_percent: 0,
              networks: [],
              created_at: 1_700_000_000,
              updated_at: 1_700_000_005,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/payment-channel-deposits/pcd_")) {
          const id = url.slice("/v1/payment-channel-deposits/".length);
          res.end(
            JSON.stringify({
              id,
              payment_channel_id: "pc_1",
              project_id: "prj_1",
              payment_channel_external_id: "cust-pc_1",
              status: "confirmed",
              is_final: true,
              is_test: true,
              currency: "USDT",
              network: "TRC20",
              gross: "100.00",
              fee: "1.00",
              net: "99.00",
              tx_hash: "0xabc",
              destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              created_at: 1_700_000_000,
              updated_at: 1_700_000_010,
              confirmed_at: 1_700_000_010,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/payment-channel-deposits")) {
          // 4 deposits across ONLY 2 unique payment channels (pc_1 x3, pc_2 x1) to prove N+1 deduplication!
          const makeDeposit = (id: string, pcId: string) => ({
            id,
            payment_channel_id: pcId,
            project_id: "prj_1",
            payment_channel_external_id: `cust-${pcId}`,
            status: "confirmed",
            is_final: true,
            is_test: true,
            currency: "USDT",
            network: "TRC20",
            gross: "25.00",
            fee: "0.25",
            net: "24.75",
            tx_hash: `tx_${id}`,
            destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
            created_at: 1_700_000_000,
            updated_at: 1_700_000_010,
            confirmed_at: 1_700_000_010,
          });
          res.end(
            JSON.stringify({
              items: [
                makeDeposit("pcd_1", "pc_1"),
                makeDeposit("pcd_2", "pc_1"),
                makeDeposit("pcd_3", "pc_2"),
                makeDeposit("pcd_4", "pc_1"),
              ],
              next_cursor: "cur_dep_next",
              blocked: null,
            }),
          );
          return;
        }

        if (method === "POST" && url === "/v1/refunds") {
          const parsed = JSON.parse(rawBody) as {
            invoice_id: string;
            mode: string;
            external_order_id: string;
          };
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              withdrawal_id: "wdr_ref_1",
              invoice_id: parsed.invoice_id,
              project_id: "prj_1",
              type: "refund",
              mode: parsed.mode,
              external_order_id: parsed.external_order_id,
              status: "created",
              is_final: false,
              is_test: true,
              amount: "49.00",
              currency: "USDT",
              network: "TRC20",
              destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              first_sender: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              created_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/refunds/wdr_")) {
          const id = url.slice("/v1/refunds/".length);
          res.end(
            JSON.stringify({
              withdrawal_id: id,
              invoice_id: "inv_1",
              project_id: "prj_1",
              type: "refund",
              mode: "full",
              external_order_id: "ref-1",
              status: "completed",
              is_final: true,
              is_test: true,
              amount: "49.00",
              currency: "USDT",
              network: "TRC20",
              destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              first_sender: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              created_at: 1_700_000_000,
              completed_at: 1_700_000_020,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/refunds")) {
          // 3 refunds all pointing to the same invoice inv_shared_1 to prove DataLoader N+1 dedup!
          const makeRefund = (wdrId: string) => ({
            withdrawal_id: wdrId,
            invoice_id: "inv_shared_1",
            project_id: "prj_1",
            type: "refund",
            mode: "overpayment",
            external_order_id: `ext-${wdrId}`,
            status: "completed",
            is_final: true,
            is_test: true,
            amount: "1.50",
            currency: "USDT",
            network: "TRC20",
            destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
            first_sender: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
            created_at: 1_700_000_000,
            completed_at: 1_700_000_010,
          });
          res.end(
            JSON.stringify({
              items: [makeRefund("wdr_r1"), makeRefund("wdr_r2"), makeRefund("wdr_r3")],
              next_cursor: null,
            }),
          );
          return;
        }

        if (method === "GET" && url === "/v1/balances") {
          res.end(
            JSON.stringify([
              { currency: "USDT", available: "1250.50" },
              { currency: "XAUT", available: "0.75" },
            ]),
          );
          return;
        }

        if (method === "POST" && url === "/v1/withdrawals") {
          const parsed = JSON.parse(rawBody) as {
            destination_address: string;
            network: string;
            currency: string;
            amount: string;
            external_order_id: string;
          };
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              withdrawal_id: "wdr_pay_1",
              external_order_id: parsed.external_order_id,
              status: "created",
              is_final: false,
              is_test: true,
              amount: parsed.amount,
              currency: parsed.currency,
              network: parsed.network,
              destination_address: parsed.destination_address,
              created_at: 1_700_000_000,
            }),
          );
          return;
        }

        if (method === "GET" && /^\/v1\/withdrawals\/wdr_/.test(url)) {
          const id = url.slice("/v1/withdrawals/".length);
          res.end(
            JSON.stringify({
              withdrawal_id: id,
              external_order_id: "payout-1",
              status: "completed",
              is_final: true,
              is_test: true,
              amount: "25.00",
              currency: "USDC",
              network: "BASE",
              destination_address: "0x000000000000000000000000000000000000dEaD",
              tx_hash: "0xdeadbeef",
              created_at: 1_700_000_000,
              completed_at: 1_700_000_010,
            }),
          );
          return;
        }

        if (method === "GET" && url.startsWith("/v1/withdrawals")) {
          res.end(
            JSON.stringify({
              items: [
                {
                  withdrawal_id: "wdr_pay_1",
                  external_order_id: "payout-1",
                  status: "completed",
                  is_final: true,
                  is_test: true,
                  amount: "25.00",
                  currency: "USDC",
                  network: "BASE",
                  destination_address: "0x000000000000000000000000000000000000dEaD",
                  created_at: 1_700_000_000,
                },
              ],
              next_cursor: null,
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/withdrawals\/wdr_[^/]+\/cancel$/.test(url)) {
          const id = url.split("/")[3]!;
          res.end(
            JSON.stringify({
              withdrawal_id: id,
              external_order_id: "payout-1",
              status: "cancelled",
              is_final: true,
              is_test: true,
              amount: "25.00",
              currency: "USDC",
              network: "BASE",
              destination_address: "0x000000000000000000000000000000000000dEaD",
              created_at: 1_700_000_000,
              cancelled_at: 1_700_000_015,
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/sandbox\/invoices\/inv_[^/]+\/simulate-payment$/.test(url)) {
          const id = url.split("/")[4]!;
          res.end(
            JSON.stringify({
              invoice_id: id,
              project_id: "prj_1",
              status: "paid",
              is_final: true,
              is_test: true,
              payment_url: `https://pay.paymos.io/i/${id}`,
              order: { external_id: "ord-sim", amount: "10.00", currency: "USD" },
              created_at: 1_700_000_000,
              updated_at: 1_700_000_030,
              completed_at: 1_700_000_030,
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/sandbox\/payment-channels\/pc_[^/]+\/simulate-deposit$/.test(url)) {
          const id = url.split("/")[4]!;
          res.end(
            JSON.stringify({
              id: "pcd_sim_1",
              payment_channel_id: id,
              project_id: "prj_1",
              payment_channel_external_id: `cust-${id}`,
              status: "confirmed",
              is_final: true,
              is_test: true,
              currency: "USDT",
              network: "TRC20",
              gross: "10.50",
              fee: "0.11",
              net: "10.39",
              tx_hash: "tx_sim_1",
              destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              created_at: 1_700_000_000,
              updated_at: 1_700_000_001,
              confirmed_at: 1_700_000_001,
            }),
          );
          return;
        }

        if (method === "POST" && /^\/v1\/sandbox\/refunds\/wdr_[^/]+\/simulate$/.test(url)) {
          const id = url.split("/")[4]!;
          res.end(
            JSON.stringify({
              withdrawal_id: id,
              invoice_id: "inv_1",
              project_id: "prj_1",
              type: "refund",
              mode: "full",
              external_order_id: "ref-sim",
              status: "completed",
              is_final: true,
              is_test: true,
              amount: "49.00",
              currency: "USDT",
              network: "TRC20",
              destination_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              first_sender: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
              created_at: 1_700_000_000,
              completed_at: 1_700_000_005,
            }),
          );
          return;
        }

        if (
          method === "POST" &&
          /^\/v1\/sandbox\/withdrawals\/wdr_[^/]+\/simulate-completion$/.test(url)
        ) {
          const id = url.split("/")[4]!;
          res.end(
            JSON.stringify({
              withdrawal_id: id,
              external_order_id: "wdr-sim",
              status: "completed",
              is_final: true,
              is_test: true,
              amount: "25.00",
              currency: "USDC",
              network: "BASE",
              destination_address: "0x000000000000000000000000000000000000dEaD",
              created_at: 1_700_000_000,
              completed_at: 1_700_000_005,
            }),
          );
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ title: "Not Found", status: 404, detail: "unknown route" }));
      });
    },
  };
}

describe("Paymos GraphQL executable schema, resolvers, DataLoaders, RBAC, and GraphQL Yoga HTTP", () => {
  it("executes queries, mutations, nested relations, and proves N+1 DataLoader deduplication via graphql-js", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();

    const paymentClient = new PaymosClient({
      apiKey: "pk_test_gql",
      apiSecret: "sk_test_gql",
      baseUrl: url,
      retry: false,
    });
    const payoutClient = new PaymosClient({
      payoutApiKey: "rk_test_gql",
      payoutApiSecret: "sk_test_gql",
      baseUrl: url,
      retry: false,
    });

    const schema = createPaymosExecutableSchema({
      client: paymentClient,
      payoutClient,
      enableRefunds: true,
      enablePayouts: true,
      enableSandbox: true,
      authorize: allowAll,
    });
    expect(validateSchema(schema)).toEqual([]);

    const ctx = createPaymosGraphQLContext({
      client: paymentClient,
      payoutClient,
      enableRefunds: true,
      enablePayouts: true,
    });

    // 1. Server time + create invoice (with products) + confirm + cancel + simulate
    const createRes = await graphql({
      schema,
      contextValue: ctx,
      source: `
        mutation CreateInv($input: CreatePaymosInvoiceInput!) {
          createPaymosInvoice(input: $input) {
            invoiceId
            status
            paymentUrl
            order {
              externalId
              amount
              currency
              products {
                title
                quantity
                unitAmount
              }
            }
          }
        }
      `,
      variableValues: {
        input: {
          projectId: "prj_1",
          amount: "47.00",
          currency: "USD",
          externalOrderId: "order-gql-1",
          products: [{ title: "Studio Pro", quantity: 2, unitAmount: "23.50" }],
        },
      },
    });
    expect(createRes.errors).toBeUndefined();
    expect((createRes.data as any).createPaymosInvoice.invoiceId).toBe("inv_created_1");
    expect((createRes.data as any).createPaymosInvoice.status).toBe("AWAITING_CLIENT");

    // 2. N+1 deduplication proof on PaymosPaymentChannelDeposit.paymentChannel:
    //    4 deposits referencing 2 unique channels (pc_1 x3, pc_2 x1) -> MUST fire ONLY 2 GET /v1/payment-channels/{id}!
    mock.requests.length = 0;
    const depositCtx = createPaymosGraphQLContext({
      client: paymentClient,
      payoutClient,
      enableRefunds: true,
      enablePayouts: true,
    });

    const depositsRes = await graphql({
      schema,
      contextValue: depositCtx,
      source: `
        query DepositsWithChannels {
          paymosPaymentChannelDeposits(filter: { projectId: "prj_1", limit: 10 }) {
            nextCursor
            items {
              id
              paymentChannelId
              gross
              paymentChannel {
                id
                externalId
                status
              }
            }
          }
        }
      `,
    });
    expect(depositsRes.errors).toBeUndefined();
    const depItems = (depositsRes.data as any).paymosPaymentChannelDeposits.items;
    expect(depItems).toHaveLength(4);
    expect(depItems[0].paymentChannel.id).toBe("pc_1");
    expect(depItems[2].paymentChannel.id).toBe("pc_2");
    const channelFetches = mock.requests.filter(
      (r) => r.method === "GET" && r.url.startsWith("/v1/payment-channels/"),
    );
    expect(channelFetches).toHaveLength(2);

    // 3. N+1 deduplication proof on PaymosRefund.invoice:
    //    3 refunds referencing the same inv_shared_1 -> MUST fire ONLY 1 GET /v1/invoices/inv_shared_1!
    mock.requests.length = 0;
    const refundsRes = await graphql({
      schema,
      contextValue: depositCtx,
      source: `
        query RefundsWithInvoice {
          paymosRefunds(filter: { createdFrom: "2026-12-01T00:00:00Z", createdTo: "2026-12-31T00:00:00Z" }) {
            items {
              withdrawalId
              mode
              invoice {
                invoiceId
                status
              }
            }
          }
        }
      `,
    });
    expect(refundsRes.errors).toBeUndefined();
    const refundItems = (refundsRes.data as any).paymosRefunds.items;
    expect(refundItems).toHaveLength(3);
    expect(refundItems[0].invoice.invoiceId).toBe("inv_shared_1");
    const invoiceFetches = mock.requests.filter(
      (r) => r.method === "GET" && r.url === "/v1/invoices/inv_shared_1",
    );
    expect(invoiceFetches).toHaveLength(1);

    // 4. Payouts (balances + withdrawal + nested withdrawal + sandbox completion) use Payout key rk_*!
    mock.requests.length = 0;
    const payoutRes = await graphql({
      schema,
      contextValue: depositCtx,
      source: `
        query Payouts {
          paymosBalances {
            currency
            available
          }
          paymosWithdrawals {
            items {
              withdrawalId
              network
              withdrawal {
                txHash
              }
            }
          }
        }
      `,
    });
    expect(payoutRes.errors).toBeUndefined();
    expect((payoutRes.data as any).paymosBalances).toHaveLength(2);
    expect((payoutRes.data as any).paymosWithdrawals.items[0].withdrawal.txHash).toBe("0xdeadbeef");
    for (const req of mock.requests) {
      expect(req.auth).toMatch(/^HMAC-SHA256 rk_test_gql:/);
    }

    // 5. All 4 sandbox mutations execute cleanly under test keys
    const simRes = await graphql({
      schema,
      contextValue: depositCtx,
      source: `
        mutation SimulateAll {
          inv: simulatePaymosInvoicePayment(input: { invoiceId: "inv_1", stage: PAID }) {
            invoiceId
            status
          }
          dep: simulatePaymosPaymentChannelDeposit(
            input: { paymentChannelId: "pc_1", amount: "10.50", currency: USDT, network: TRC20, stage: CONFIRMED }
          ) {
            id
            status
          }
          ref: simulatePaymosRefund(input: { refundId: "wdr_ref_1", status: COMPLETED }) {
            withdrawalId
            status
          }
          wdr: simulatePaymosWithdrawalCompletion(input: { withdrawalId: "wdr_pay_1" }) {
            withdrawalId
            status
          }
        }
      `,
    });
    expect(simRes.errors).toBeUndefined();
    expect((simRes.data as any).inv.status).toBe("PAID");
    expect((simRes.data as any).dep.status).toBe("CONFIRMED");
    expect((simRes.data as any).ref.status).toBe("COMPLETED");
    expect((simRes.data as any).wdr.status).toBe("COMPLETED");
  });

  it("runs live HTTP POST /graphql through real GraphQL Yoga v5 (both createPaymosExecutableSchema and createSchema({ typeDefs, resolvers }))", async () => {
    const mock = createMockPaymosApi();
    const { url: paymosUrl } = await mock.start();

    const paymentClient = new PaymosClient({
      apiKey: "pk_test_yoga",
      apiSecret: "sk_test_yoga",
      baseUrl: paymosUrl,
      retry: false,
    });
    const payoutClient = new PaymosClient({
      payoutApiKey: "rk_test_yoga",
      payoutApiSecret: "sk_test_yoga",
      baseUrl: paymosUrl,
      retry: false,
    });

    // Mode A: GraphQL Yoga with createPaymosExecutableSchema (zero @graphql-tools needed)
    const executableSchema = createPaymosExecutableSchema({
      client: paymentClient,
      payoutClient,
      enableRefunds: true,
      enablePayouts: true,
      authorize: allowAll,
    });

    const yogaA = createYoga({
      schema: executableSchema,
      context: ({ request }) =>
        createPaymosGraphQLContext({
          client: paymentClient,
          payoutClient,
          enableRefunds: true,
          enablePayouts: true,
          signal: request.signal,
        }),
    });

    const serverA = createServer(yogaA);
    await new Promise<void>((resolve) => serverA.listen(0, "127.0.0.1", resolve));
    servers.push(serverA);
    const addrA = serverA.address() as AddressInfo;

    const httpResA = await fetch(`http://127.0.0.1:${addrA.port}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `
          query YogaLive {
            paymosServerTime { serverTime }
            paymosBalances { currency available }
          }
        `,
      }),
    });
    expect(httpResA.status).toBe(200);
    const jsonA = (await httpResA.json()) as { data?: any; errors?: unknown[] };
    expect(jsonA.errors).toBeUndefined();
    expect(jsonA.data.paymosServerTime.serverTime).toBe(1_700_000_000);
    expect(jsonA.data.paymosBalances[0]).toEqual({ currency: "USDT", available: "1250.50" });

    // Mode B: GraphQL Yoga createSchema({ typeDefs, resolvers }) — identical to Apollo Server / Mercurius composition!
    const yogaB = createYoga({
      schema: createSchema<PaymosGraphQLContext>({
        typeDefs: createPaymosTypeDefs({ enableRefunds: true }),
        resolvers: createPaymosResolvers<PaymosGraphQLContext>({
          client: paymentClient,
          enableRefunds: true,
          authorize: allowAll,
        }),
      }),
      context: () => createPaymosGraphQLContext({ client: paymentClient, enableRefunds: true }),
    });

    const resB = await yogaB.fetch("http://localhost/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `
          mutation CreateRefundViaYoga {
            createPaymosRefund(input: { invoiceId: "inv_1", mode: FULL, externalOrderId: "yoga-ref-1" }) {
              withdrawalId
              mode
              invoice { invoiceId status }
            }
          }
        `,
      }),
    });
    expect(resB.status).toBe(200);
    const jsonB = (await resB.json()) as { data?: any; errors?: unknown[] };
    expect(jsonB.errors).toBeUndefined();
    expect(jsonB.data.createPaymosRefund.withdrawalId).toBe("wdr_ref_1");
    expect(jsonB.data.createPaymosRefund.invoice.invoiceId).toBe("inv_1");
  });

  it("evicts failed entries from PaymosLoaders (negative-cache eviction) and enforces hard maxEntries bound", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();

    const paymentClient = new PaymosClient({
      apiKey: "pk_test_loader",
      apiSecret: "sk_test_loader",
      baseUrl: url,
      retry: false,
    });

    const loaders = createPaymosLoaders({ client: paymentClient, maxEntries: 2 });

    // First load fails (404) -> must NOT stay cached!
    await expect(loaders.invoiceById.load("inv_flaky")).rejects.toThrow(PaymosApiError);
    expect(loaders.invoiceById.size).toBe(0);

    // Second load retries cleanly and succeeds!
    const recovered = await loaders.invoiceById.load("inv_flaky");
    expect(recovered.invoice_id).toBe("inv_flaky");
    expect(loaders.invoiceById.size).toBe(1);

    // Bounded maxEntries: loading 3 distinct keys never exceeds size 2
    await loaders.invoiceById.load("inv_2");
    await loaders.invoiceById.load("inv_3");
    expect(loaders.invoiceById.size).toBeLessThanOrEqual(2);

    // Invalid maxEntries throws PaymosConfigurationError
    expect(() => createPaymosLoaders({ client: paymentClient, maxEntries: 0 })).toThrow(
      PaymosConfigurationError,
    );
  });

  it("enforces authorize & per-tier RBAC hooks BEFORE validation/upstream calls and masks internal auth errors", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();

    const paymentClient = new PaymosClient({
      apiKey: "pk_test_auth",
      apiSecret: "sk_test_auth",
      baseUrl: url,
      retry: false,
    });
    const payoutClient = new PaymosClient({
      payoutApiKey: "rk_test_auth",
      payoutApiSecret: "sk_test_auth",
      baseUrl: url,
      retry: false,
    });

    interface AppCtx extends PaymosGraphQLContext {
      role: "anonymous" | "merchant" | "finance" | "crash_auth";
    }

    const observedActions: PaymosGraphQLAction[] = [];
    const schema = createPaymosExecutableSchema<AppCtx>({
      client: paymentClient,
      payoutClient,
      enablePayouts: true,
      authorize: (action, ctx) => {
        observedActions.push(action);
        if (ctx.role === "anonymous") {
          throw new GraphQLError("Login required.", {
            extensions: { code: "UNAUTHENTICATED" },
          });
        }
        if (ctx.role === "crash_auth") {
          throw new Error("POSTGRES_PASSWORD=super_secret_auth_leak");
        }
      },
      authorizePayout: (_action, ctx) => {
        if (ctx.role !== "finance") {
          throw new GraphQLError("Finance role required for payouts.", {
            extensions: { code: "FORBIDDEN" },
          });
        }
      },
    });

    const mkCtx = (role: AppCtx["role"]): AppCtx => ({
      role,
      ...createPaymosGraphQLContext({
        client: paymentClient,
        payoutClient,
        enablePayouts: true,
      }),
    });

    // 1. Anonymous caller blocked with UNAUTHENTICATED (401) BEFORE input validation (even on bad id!) and ZERO HTTP calls
    const anonRes = await graphql({
      schema,
      contextValue: mkCtx("anonymous"),
      source: `query { paymosInvoice(id: "BAD_PREFIX") { invoiceId } }`,
    });
    expect(anonRes.errors).toHaveLength(1);
    expect(anonRes.errors![0]!.message).toBe("Login required.");
    expect(anonRes.errors![0]!.extensions).toEqual({
      code: "UNAUTHENTICATED",
      http: { status: 401 },
    });
    expect(mock.requests).toHaveLength(0);

    // 2. Merchant role allowed for payment query, blocked for payout query via authorizePayout
    const merchantInv = await graphql({
      schema,
      contextValue: mkCtx("merchant"),
      source: `query { paymosInvoice(id: "inv_1") { invoiceId } }`,
    });
    expect(merchantInv.errors).toBeUndefined();

    const merchantPayout = await graphql({
      schema,
      contextValue: mkCtx("merchant"),
      source: `query { paymosBalances { currency available } }`,
    });
    expect(merchantPayout.errors).toHaveLength(1);
    expect(merchantPayout.errors![0]!.extensions).toEqual({
      code: "FORBIDDEN",
      http: { status: 403 },
    });

    // 3. Raw Error thrown inside authorize() MUST NOT leak internal message!
    const crashRes = await graphql({
      schema,
      contextValue: mkCtx("crash_auth"),
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(crashRes.errors).toHaveLength(1);
    const crashJson = JSON.stringify(crashRes);
    expect(crashJson).not.toContain("POSTGRES_PASSWORD");
    expect(crashJson).not.toContain("super_secret_auth_leak");
    expect(crashRes.errors![0]!.message).toBe("Not authorized to perform this Paymos operation.");
    expect(crashRes.errors![0]!.extensions).toEqual({
      code: "FORBIDDEN",
      http: { status: 403 },
    });
  });

  it("enforces opt-in schema/resolver isolation, separate payoutClient, and fail-closed live-key sandbox refusal", async () => {
    const paymentTest = new PaymosClient({ apiKey: "pk_test_1", apiSecret: "sk_test_1" });
    const paymentLive = new PaymosClient({ apiKey: "pk_live_1", apiSecret: "sk_live_1" });
    const payoutLive = new PaymosClient({ payoutApiKey: "rk_live_1", payoutApiSecret: "sk_live_1" });

    // 1. Default schema excludes refunds, payouts, and sandbox
    const defaultSchema = createPaymosExecutableSchema({
      client: paymentTest,
      authorize: allowAll,
    });
    const unmountedRes = await graphql({
      schema: defaultSchema,
      source: `query { paymosBalances { currency } }`,
    });
    expect(unmountedRes.errors?.[0]?.message).toMatch(/Cannot query field "paymosBalances"/);

    // 2. enablePayouts without payoutClient fails closed
    expect(() =>
      createPaymosExecutableSchema({
        client: paymentTest,
        enablePayouts: true,
        authorize: allowAll,
      }),
    ).toThrow(PaymosConfigurationError);

    // 3. enablePayouts reusing same client instance fails closed
    const dualClient = new PaymosClient({
      apiKey: "pk_test_1",
      apiSecret: "sk_test_1",
      payoutApiKey: "rk_test_1",
      payoutApiSecret: "sk_test_1",
    });
    expect(() =>
      createPaymosExecutableSchema({
        client: dualClient,
        payoutClient: dualClient,
        enablePayouts: true,
        authorize: allowAll,
      }),
    ).toThrow(PaymosConfigurationError);

    // 4. Mismatched test payment + live payout fails closed
    expect(() =>
      createPaymosExecutableSchema({
        client: paymentTest,
        payoutClient: payoutLive,
        enablePayouts: true,
        authorize: allowAll,
      }),
    ).toThrow(PaymosConfigurationError);

    // 5. enableSandbox with live keys FAILS CLOSED!
    expect(() =>
      createPaymosExecutableSchema({
        client: paymentLive,
        enableSandbox: true,
        authorize: allowAll,
      }),
    ).toThrow(PaymosConfigurationError);
    expect(() =>
      createPaymosExecutableSchema({
        client: paymentLive,
        payoutClient: payoutLive,
        enablePayouts: true,
        enableSandbox: true,
        authorize: allowAll,
      }),
    ).toThrow(PaymosConfigurationError);

    // 6. Static GraphQL schema rejects deposit-only NEAR/SUI on withdrawals & forbidden fields on refunds
    const fullSchema = createPaymosExecutableSchema({
      client: paymentTest,
      payoutClient: new PaymosClient({ payoutApiKey: "rk_test_1", payoutApiSecret: "sk_test_1" }),
      enableRefunds: true,
      enablePayouts: true,
      authorize: allowAll,
    });

    const nearRes = await graphql({
      schema: fullSchema,
      source: `
        mutation {
          createPaymosWithdrawal(
            input: {
              destinationAddress: "alice.near"
              network: NEAR
              currency: USDT
              amount: "10.00"
              externalOrderId: "wdr-near"
            }
          ) { withdrawalId }
        }
      `,
    });
    expect(nearRes.errors?.[0]?.message).toMatch(/NEAR.*PaymosWithdrawalNetwork/);

    const badRefundRes = await graphql({
      schema: fullSchema,
      source: `
        mutation {
          createPaymosRefund(
            input: { invoiceId: "inv_1", mode: FULL, externalOrderId: "ref-1", amount: "1.00" }
          ) { withdrawalId }
        }
      `,
    });
    expect(badRefundRes.errors?.[0]?.message).toMatch(/Field "amount" is not defined/);
  });

  it("maps every Paymos HTTP status and validation error safely with ZERO err.message, raw body, or secret leakage", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();

    const paymentClient = new PaymosClient({
      apiKey: "pk_test_err",
      apiSecret: "sk_test_err",
      baseUrl: url,
      retry: false,
    });

    const observedErrors: unknown[] = [];
    const schema = createPaymosExecutableSchema({
      client: paymentClient,
      enableRefunds: true,
      authorize: allowAll,
      onError: (err) => observedErrors.push(err),
    });

    const cases: Array<[number, string, number]> = [
      [400, "BAD_USER_INPUT", 400],
      [401, "UNAUTHENTICATED", 401],
      [403, "FORBIDDEN", 403],
      [404, "NOT_FOUND", 404],
      [409, "CONFLICT", 409],
      [410, "NOT_FOUND", 410],
      [429, "TOO_MANY_REQUESTS", 429],
      [500, "INTERNAL_SERVER_ERROR", 502],
      [503, "SERVICE_UNAVAILABLE", 503],
    ];

    for (const [httpStatus, expectedCode, expectedHttpStatus] of cases) {
      const res = await graphql({
        schema,
        source: `query { paymosInvoice(id: "inv_err_${httpStatus}") { invoiceId } }`,
      });
      expect(res.errors, `HTTP ${httpStatus}`).toHaveLength(1);
      const err = res.errors![0]!;
      const serialized = JSON.stringify(res);
      expect(serialized, `HTTP ${httpStatus}`).not.toContain("SUPER_SECRET_UPSTREAM_BODY_LEAK_CANARY");
      expect(serialized, `HTTP ${httpStatus}`).not.toContain("sk_test_canary_999");
      expect(serialized, `HTTP ${httpStatus}`).not.toContain("trace_secret_xyz");
      expect(err.extensions).toEqual({
        code: expectedCode,
        http: { status: expectedHttpStatus },
      });
    }

    expect(observedErrors).toHaveLength(cases.length);
    expect(observedErrors[0]).toBeInstanceOf(PaymosApiError);

    // Validation errors -> BAD_USER_INPUT (400): fiat + network, invalid RFC 3339 date
    const fiatNetRes = await graphql({
      schema,
      source: `
        mutation {
          createPaymosInvoice(
            input: {
              projectId: "prj_1"
              amount: "10.00"
              currency: USD
              network: TRC20
              externalOrderId: "ord-fiat-net"
            }
          ) { invoiceId }
        }
      `,
    });
    expect(fiatNetRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "network",
    });

    const badDateRes = await graphql({
      schema,
      source: `
        query {
          paymosRefunds(filter: { createdFrom: "2026-02-30T00:00:00Z" }) {
            items { withdrawalId }
          }
        }
      `,
    });
    expect(badDateRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "createdFrom",
    });

    // Direct mapPaymosErrorToGraphQLError check: strips originalError and masks unknown Error.message
    const timeoutErr = new Error("socket timed out sk_live_should_not_leak");
    timeoutErr.name = "TimeoutError";
    const mappedTimeout = mapPaymosErrorToGraphQLError(timeoutErr);
    expect(mappedTimeout.message).toBe("Paymos API request timed out.");
    expect(mappedTimeout.originalError).toBeUndefined();
    expect(mappedTimeout.extensions).toEqual({
      code: "SERVICE_UNAVAILABLE",
      http: { status: 504 },
    });

    const rawUnknown = new Error("INTERNAL_DB_URL=postgres://user:pass@host/db");
    const mappedUnknown = mapPaymosErrorToGraphQLError(rawUnknown);
    expect(mappedUnknown.message).not.toContain("INTERNAL_DB_URL");
    expect(mappedUnknown.originalError).toBeUndefined();
    expect(mappedUnknown.extensions).toEqual({
      code: "INTERNAL_SERVER_ERROR",
      http: { status: 500 },
    });
  });

  it("fails closed when authorize or tier hooks return false (sync or async) across queries, mutations, nested fields, and GraphQL Yoga (MEDIUM-1)", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();
    const paymentClient = new PaymosClient({
      apiKey: "pk_test_bool_auth",
      apiSecret: "sk_test_bool_auth",
      baseUrl: url,
      retry: false,
    });
    const payoutClient = new PaymosClient({
      payoutApiKey: "rk_test_bool_auth",
      payoutApiSecret: "sk_test_bool_auth",
      baseUrl: url,
      retry: false,
    });

    interface BoolCtx extends PaymosGraphQLContext {
      allowBase: boolean | "async_false";
      allowPayout: boolean | "async_false";
      allowNested: boolean;
    }

    const schema = createPaymosExecutableSchema<BoolCtx>({
      client: paymentClient,
      payoutClient,
      enablePayouts: true,
      authorize: async (action, ctx) => {
        if (action.parentType === "PaymosPaymentChannelDeposit") {
          return ctx.allowNested;
        }
        if (ctx.allowBase === "async_false") {
          await Promise.resolve();
          return false;
        }
        return ctx.allowBase;
      },
      authorizePayout: async (_action, ctx) => {
        if (ctx.allowPayout === "async_false") {
          await Promise.resolve();
          return false;
        }
        return ctx.allowPayout;
      },
    });

    const mkCtx = (allowBase: BoolCtx["allowBase"], allowPayout: BoolCtx["allowPayout"], allowNested = true): BoolCtx => ({
      allowBase,
      allowPayout,
      allowNested,
      ...createPaymosGraphQLContext({ client: paymentClient, payoutClient, enablePayouts: true }),
    });

    // 1. Sync false on root query -> FORBIDDEN (403) + zero upstream calls
    const syncRes = await graphql({
      schema,
      contextValue: mkCtx(false, true),
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(syncRes.errors).toHaveLength(1);
    expect(syncRes.errors![0]!.extensions).toEqual({ code: "FORBIDDEN", http: { status: 403 } });
    expect(mock.requests).toHaveLength(0);

    // 2. Async false on root mutation -> FORBIDDEN (403) + zero upstream calls
    const asyncMutRes = await graphql({
      schema,
      contextValue: mkCtx("async_false", true),
      source: `mutation { blockPaymosPaymentChannel(id: "pc_1") { id } }`,
    });
    expect(asyncMutRes.errors).toHaveLength(1);
    expect(asyncMutRes.errors![0]!.extensions).toEqual({ code: "FORBIDDEN", http: { status: 403 } });
    expect(mock.requests).toHaveLength(0);

    // 3. Async false on authorizePayout via live GraphQL Yoga -> HTTP 403 + FORBIDDEN (Yoga consumes extensions.http.status)
    const yoga = createYoga({
      schema,
      context: () => mkCtx(true, "async_false"),
    });
    const yogaRes = await yoga.fetch("http://localhost/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: `query { paymosBalances { currency available } }` }),
    });
    expect(yogaRes.status).toBe(403);
    const yogaJson = (await yogaRes.json()) as { errors?: Array<{ extensions?: unknown }> };
    expect(yogaJson.errors).toHaveLength(1);
    expect(yogaJson.errors![0]!.extensions).toEqual({ code: "FORBIDDEN" });
    expect(mock.requests).toHaveLength(0);

    // 4. Nested field authorize returning false -> FORBIDDEN (403) on paymentChannel without calling GET /v1/payment-channels/*
    const nestedRes = await graphql({
      schema,
      contextValue: mkCtx(true, true, false),
      source: `query { paymosPaymentChannelDeposit(id: "pcd_1") { id paymentChannel { id } } }`,
    });
    expect(nestedRes.errors).toHaveLength(1);
    expect(nestedRes.errors![0]!.extensions).toEqual({ code: "FORBIDDEN", http: { status: 403 } });
    expect(
      mock.requests.filter((r) => r.url.startsWith("/v1/payment-channels/")),
    ).toHaveLength(0);
  });

  it("rejects oversized cursor, unbounded RFC 3339 fractional digits, and C1 control characters before hitting PaymosClient (MEDIUM-2)", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();
    const paymentClient = new PaymosClient({
      apiKey: "pk_test_val",
      apiSecret: "sk_test_val",
      baseUrl: url,
      retry: false,
    });
    const schema = createPaymosExecutableSchema({
      client: paymentClient,
      enableRefunds: true,
      enableSandbox: true,
      authorize: allowAll,
    });

    // 1. 200k-char cursor -> BAD_USER_INPUT
    const bigCursorRes = await graphql({
      schema,
      source: `query ($c: String!) { paymosInvoices(filter: { cursor: $c }) { items { invoiceId } } }`,
      variableValues: { c: "a".repeat(200_000) },
    });
    expect(bigCursorRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "cursor",
    });

    // 2. 200k-digit RFC 3339 fractional seconds -> BAD_USER_INPUT
    const bigFracRes = await graphql({
      schema,
      source: `query ($d: String!) { paymosRefunds(filter: { createdFrom: $d }) { items { withdrawalId } } }`,
      variableValues: { d: `2026-12-01T00:00:00.${"1".repeat(200_000)}Z` },
    });
    expect(bigFracRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "createdFrom",
    });

    // 3. C1 control character \u0085 in externalOrderId & cursor -> BAD_USER_INPUT
    const c1OrderRes = await graphql({
      schema,
      source: `mutation ($o: String!) { createPaymosInvoice(input: { projectId: "prj_1", amount: "10.00", currency: USD, externalOrderId: $o }) { invoiceId } }`,
      variableValues: { o: "order\u0085bad" },
    });
    expect(c1OrderRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "externalOrderId",
    });

    const c1CursorRes = await graphql({
      schema,
      source: `query ($c: String!) { paymosInvoices(filter: { cursor: $c }) { items { invoiceId } } }`,
      variableValues: { c: "cur\u0085bad" },
    });
    expect(c1CursorRes.errors?.[0]?.extensions).toMatchObject({
      code: "BAD_USER_INPUT",
      http: { status: 400 },
      field: "cursor",
    });

    expect(mock.requests).toHaveLength(0);

    // LOW-2: EXPIRE sandbox stage is accepted and sends { stage: "expire" }
    const expireRes = await graphql({
      schema,
      source: `mutation { simulatePaymosInvoicePayment(input: { invoiceId: "inv_1", stage: EXPIRE }) { invoiceId status } }`,
    });
    expect(expireRes.errors).toBeUndefined();
    expect(JSON.parse(mock.requests[0]!.body)).toEqual({ stage: "expire" });
  });

  it("handles circular GraphQLError.originalError safely and redacts/sanitizes extensions.code (MEDIUM-3)", async () => {
    // 1. Self-referencing circular originalError MUST NOT throw RangeError
    const selfCycle = new GraphQLError("cycle");
    Object.defineProperty(selfCycle, "originalError", { value: selfCycle, configurable: true });
    const mappedSelf = mapPaymosErrorToGraphQLError(selfCycle);
    expect(mappedSelf.extensions).toEqual({ code: "INTERNAL_SERVER_ERROR", http: { status: 500 } });

    // 2. 2-node mutual cycle MUST NOT throw RangeError
    const nodeA = new GraphQLError("a");
    const nodeB = new GraphQLError("b");
    Object.defineProperty(nodeA, "originalError", { value: nodeB, configurable: true });
    Object.defineProperty(nodeB, "originalError", { value: nodeA, configurable: true });
    const mappedMutual = mapPaymosErrorToGraphQLError(nodeA);
    expect(mappedMutual.extensions).toEqual({ code: "INTERNAL_SERVER_ERROR", http: { status: 500 } });

    // 3. Secret embedded inside extensions.code MUST be scrubbed to fallback code!
    const leakyCodeErr = new GraphQLError("Access denied", {
      extensions: { code: "ERR_sk_live_leaked_in_code_999" },
    });
    const mappedLeaky = mapPaymosErrorToGraphQLError(leakyCodeErr);
    expect(JSON.stringify(mappedLeaky)).not.toContain("sk_live_leaked_in_code_999");
    expect(mappedLeaky.extensions).toEqual({ code: "INTERNAL_SERVER_ERROR", http: { status: 500 } });

    // 4. Same check via live authorize() hook
    const paymentClient = new PaymosClient({ apiKey: "pk_test_code", apiSecret: "sk_test_code" });
    const schema = createPaymosExecutableSchema({
      client: paymentClient,
      authorize: () => {
        throw new GraphQLError("Denied", {
          extensions: { code: "ERR_sk_live_leaked_in_code_999" },
        });
      },
    });
    const authRes = await graphql({
      schema,
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(JSON.stringify(authRes)).not.toContain("sk_live_leaked_in_code_999");
    expect(authRes.errors?.[0]?.extensions).toEqual({ code: "FORBIDDEN", http: { status: 403 } });
  });

  it("tolerates partial/throwing paymosLoaders on committed mutations and non-EventTarget paymosSignal (MEDIUM-4)", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();
    const paymentClient = new PaymosClient({
      apiKey: "pk_test_partial",
      apiSecret: "sk_test_partial",
      baseUrl: url,
      retry: false,
    });
    const schema = createPaymosExecutableSchema({
      client: paymentClient,
      authorize: allowAll,
    });

    // 1. Partial paymosLoaders missing prime() and other loaders -> createPaymosInvoice succeeds cleanly!
    const partialRes = await graphql({
      schema,
      contextValue: {
        paymosLoaders: { invoiceById: { load: () => Promise.resolve(null) } },
      } as unknown as PaymosGraphQLContext,
      source: `
        mutation {
          createPaymosInvoice(
            input: { projectId: "prj_1", amount: "10.00", currency: USD, externalOrderId: "ord-partial" }
          ) { invoiceId status }
        }
      `,
    });
    expect(partialRes.errors).toBeUndefined();
    expect((partialRes.data as any).createPaymosInvoice.invoiceId).toBe("inv_created_1");

    // 2. Throwing prime() inside loaders -> createPaymosInvoice STILL succeeds cleanly!
    const throwingLoaders = createPaymosLoaders({ client: paymentClient });
    throwingLoaders.invoiceById.prime = () => {
      throw new Error("cache backend unavailable");
    };
    const throwingPrimeRes = await graphql({
      schema,
      contextValue: { paymosLoaders: throwingLoaders },
      source: `
        mutation {
          createPaymosInvoice(
            input: { projectId: "prj_1", amount: "10.00", currency: USD, externalOrderId: "ord-prime-throw" }
          ) { invoiceId }
        }
      `,
    });
    expect(throwingPrimeRes.errors).toBeUndefined();
    expect((throwingPrimeRes.data as any).createPaymosInvoice.invoiceId).toBe("inv_created_1");

    // 3. Non-EventTarget paymosSignal: { aborted: false } -> paymosServerTime succeeds instead of 500!
    const badSignalRes = await graphql({
      schema,
      contextValue: {
        paymosSignal: { aborted: false },
      } as unknown as PaymosGraphQLContext,
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(badSignalRes.errors).toBeUndefined();
    expect((badSignalRes.data as any).paymosServerTime.serverTime).toBe(1_700_000_000);
  });

  it("enforces separate payoutClient in createPaymosLoaders() and honors getSignal AbortSignal on loader-backed reads (MEDIUM-5)", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();
    const dualClient = new PaymosClient({
      apiKey: "pk_test_dual",
      apiSecret: "sk_test_dual",
      payoutApiKey: "rk_test_dual",
      payoutApiSecret: "sk_test_dual",
      baseUrl: url,
      retry: false,
    });

    // 1. Reusing same client as payoutClient in createPaymosLoaders with enablePayouts: true MUST fail closed
    expect(() =>
      createPaymosLoaders({
        client: dualClient,
        payoutClient: dualClient,
        enablePayouts: true,
      }),
    ).toThrow(PaymosConfigurationError);

    // 2. Already-aborted getSignal fails fast on loader-backed paymosInvoice with ZERO outbound HTTP requests
    const paymentClient = new PaymosClient({
      apiKey: "pk_test_abort",
      apiSecret: "sk_test_abort",
      baseUrl: url,
      retry: false,
    });
    const controller = new AbortController();
    controller.abort();

    const schema = createPaymosExecutableSchema<{ customSignal: AbortSignal; paymosLoaders: ReturnType<typeof createPaymosLoaders> }>({
      client: paymentClient,
      authorize: allowAll,
      getSignal: (ctx) => ctx.customSignal,
    });

    const loaders = createPaymosLoaders({ client: paymentClient });
    const abortedRes = await graphql({
      schema,
      contextValue: { customSignal: controller.signal, paymosLoaders: loaders },
      source: `query { paymosInvoice(id: "inv_1") { invoiceId } }`,
    });
    expect(abortedRes.errors).toHaveLength(1);
    expect(abortedRes.errors![0]!.extensions).toEqual({
      code: "SERVICE_UNAVAILABLE",
      http: { status: 504 },
    });
    expect(mock.requests).toHaveLength(0);

    // Direct loader.load(id, { signal }) also fails fast with zero outbound requests
    await expect(loaders.invoiceById.load("inv_1", { signal: controller.signal })).rejects.toThrow(
      /aborted/i,
    );
    expect(mock.requests).toHaveLength(0);

    // LOW-2: malformed { aborted: true } (missing EventTarget methods) behaves identically across defaultGetSignal and custom getSignal
    const customSchemaBadSig = createPaymosExecutableSchema<{ customSignal: unknown }>({
      client: paymentClient,
      authorize: allowAll,
      getSignal: (ctx) => ctx.customSignal as AbortSignal,
    });
    const customBadSigRes = await graphql({
      schema: customSchemaBadSig,
      contextValue: { customSignal: { aborted: true } },
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(customBadSigRes.errors).toBeUndefined();
    expect((customBadSigRes.data as any).paymosServerTime.serverTime).toBe(1_700_000_000);
  });

  it("isolates per-call AbortSignal on coalesced loads, aborts shared fetch on loader-level signal, and supports duck-typed AbortSignal without AbortSignal.any() crash (Round-2 MEDIUM-1)", async () => {
    // 1. Concurrent Caller A (ctrlA) + Caller B (ctrlB) on same key:
    //    ctrlA.abort() rejects ONLY Caller A while Caller B still resolves cleanly (fetchCount === 1, fetchAborted === false)
    let fetchCount = 0;
    let fetchAborted = false;
    let releaseUpstream!: () => void;
    let upstreamStarted!: () => void;
    const upstreamStartedPromise = new Promise<void>((resolve) => {
      upstreamStarted = resolve;
    });
    const upstreamGate = new Promise<void>((resolve) => {
      releaseUpstream = resolve;
    });

    const slowClient = new PaymosClient({
      apiKey: "pk_test_coalesce",
      apiSecret: "sk_test_coalesce",
      retry: false,
      fetch: async (_input, init) => {
        fetchCount += 1;
        init?.signal?.addEventListener("abort", () => {
          fetchAborted = true;
        });
        upstreamStarted();
        await upstreamGate;
        if (init?.signal?.aborted) {
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        }
        return new Response(
          JSON.stringify({
            invoice_id: "inv_123",
            project_id: "prj_1",
            status: "paid",
            is_final: true,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_123",
            order: { external_id: "ord-123", amount: "10.00", currency: "USD" },
            created_at: 1_700_000_000,
            updated_at: 1_700_000_000,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const loaders = createPaymosLoaders({ client: slowClient });
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();

    const pA = loaders.invoiceById.load("inv_123", { signal: ctrlA.signal });
    const pB = loaders.invoiceById.load("inv_123", { signal: ctrlB.signal });
    await upstreamStartedPromise;

    ctrlA.abort();
    await expect(pA).rejects.toThrow(/aborted/i);

    releaseUpstream();
    const resB = await pB;
    expect(resB.invoice_id).toBe("inv_123");
    expect(fetchCount).toBe(1);
    expect(fetchAborted).toBe(false);

    // 2. Loader-level options.signal aborts the shared upstream fetch and rejects BOTH A & B!
    let sharedAborted = false;
    let sharedStarted!: () => void;
    const sharedStartedPromise = new Promise<void>((resolve) => {
      sharedStarted = resolve;
    });
    const sharedAbortClient = new PaymosClient({
      apiKey: "pk_test_shared_abort",
      apiSecret: "sk_test_shared_abort",
      retry: false,
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          sharedStarted();
          init?.signal?.addEventListener(
            "abort",
            () => {
              sharedAborted = true;
              const err = new Error("shared aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        }),
    });

    const baseCtrl = new AbortController();
    const sharedLoaders = createPaymosLoaders({ client: sharedAbortClient, signal: baseCtrl.signal });
    const sA = sharedLoaders.invoiceById.load("inv_shared");
    const sB = sharedLoaders.invoiceById.load("inv_shared");
    await sharedStartedPromise;
    baseCtrl.abort();
    await expect(sA).rejects.toThrow(/aborted/i);
    await expect(sB).rejects.toThrow(/aborted/i);
    expect(sharedAborted).toBe(true);
    expect(sharedLoaders.invoiceById.size).toBe(0);

    // 3. Duck-typed isAbortSignalLike objects passed as BOTH baseSignal and callSignal succeed with zero TypeError!
    const duckSignal = {
      aborted: false,
      reason: undefined,
      onabort: null,
      throwIfAborted: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    } as unknown as AbortSignal;

    const fastClient = new PaymosClient({
      apiKey: "pk_test_duck",
      apiSecret: "sk_test_duck",
      retry: false,
      fetch: async () =>
        new Response(
          JSON.stringify({
            invoice_id: "inv_duck",
            project_id: "prj_1",
            status: "paid",
            is_final: true,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_duck",
            order: { external_id: "ord-duck", amount: "10.00", currency: "USD" },
            created_at: 1_700_000_000,
            updated_at: 1_700_000_000,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const duckLoaders = createPaymosLoaders({ client: fastClient, signal: duckSignal });
    const duckInv = await duckLoaders.invoiceById.load("inv_duck", { signal: duckSignal });
    expect(duckInv.invoice_id).toBe("inv_duck");
  });

  it("fails closed at construction when authorize is omitted and blocks upstream calls on authorize rejection (Class 1)", async () => {
    const mock = createMockPaymosApi();
    const { url } = await mock.start();
    const paymentClient = new PaymosClient({
      apiKey: "pk_test_fail_closed",
      apiSecret: "sk_test_fail_closed",
      baseUrl: url,
      retry: false,
    });

    // Omitted, undefined, or non-function authorize MUST throw PaymosConfigurationError
    expect(() =>
      createPaymosResolvers({ client: paymentClient } as unknown as Parameters<
        typeof createPaymosResolvers
      >[0]),
    ).toThrow(PaymosConfigurationError);

    expect(() =>
      createPaymosResolvers({
        client: paymentClient,
        authorize: undefined,
      } as unknown as Parameters<typeof createPaymosResolvers>[0]),
    ).toThrow(PaymosConfigurationError);

    expect(() =>
      createPaymosResolvers({
        client: paymentClient,
        authorize: "not-a-function",
      } as unknown as Parameters<typeof createPaymosResolvers>[0]),
    ).toThrow(PaymosConfigurationError);

    expect(() =>
      createPaymosExecutableSchema({ client: paymentClient } as unknown as Parameters<
        typeof createPaymosExecutableSchema
      >[0]),
    ).toThrow(PaymosConfigurationError);

    // Mutating options.authorize post-construction MUST NOT bypass the captured authorize guard
    const mutableOptions: {
      client: PaymosClient;
      authorize: (() => boolean) | undefined;
    } = {
      client: paymentClient,
      authorize: () => false,
    };
    const schemaMut = createPaymosExecutableSchema(
      mutableOptions as Parameters<typeof createPaymosExecutableSchema>[0],
    );
    mutableOptions.authorize = undefined;

    const deniedRes = await graphql({
      schema: schemaMut,
      source: `query { paymosServerTime { serverTime } }`,
    });
    expect(deniedRes.errors).toHaveLength(1);
    expect(deniedRes.errors![0]!.extensions).toEqual({
      code: "FORBIDDEN",
      http: { status: 403 },
    });
    expect(mock.requests).toHaveLength(0);

    // Throwing arbitrary Error in authorize() fails closed without leaking internal message or calling upstream
    const schemaThrow = createPaymosExecutableSchema({
      client: paymentClient,
      authorize: () => {
        throw new Error("INTERNAL_JWT_SECRET_LEAK_CANARY");
      },
    });
    const throwRes = await graphql({
      schema: schemaThrow,
      source: `mutation { createPaymosInvoice(input: { projectId: "prj_1", amount: "10.00", currency: USD, externalOrderId: "ord-denied" }) { invoiceId } }`,
    });
    expect(throwRes.errors).toHaveLength(1);
    expect(throwRes.errors![0]!.extensions).toEqual({
      code: "FORBIDDEN",
      http: { status: 403 },
    });
    expect(JSON.stringify(throwRes)).not.toContain("INTERNAL_JWT_SECRET_LEAK_CANARY");
    expect(mock.requests).toHaveLength(0);
  });
});
