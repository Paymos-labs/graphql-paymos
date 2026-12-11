import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSchema,
  isEnumType,
  isObjectType,
  parse,
  validateSchema,
} from "graphql";
import { describe, expect, it } from "vitest";
import {
  PAYMOS_ASSETS,
  PAYMOS_CURRENCIES,
  PAYMOS_DEPOSIT_NETWORKS,
  PAYMOS_FIAT_CURRENCIES,
  PAYMOS_GOLD_BACKED_ASSETS,
  PAYMOS_SIMULATE_INVOICE_STAGES,
  PAYMOS_STABLECOINS,
  PAYMOS_WEBHOOK_EVENTS,
  PAYMOS_WITHDRAWAL_NETWORKS,
  createPaymosTypeDefs,
  paymosBaseTypeDefs,
  paymosPayoutsTypeDefs,
  paymosRefundsTypeDefs,
  paymosSandboxTypeDefs,
  paymosTypeDefs,
} from "../src/sdl.js";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("Paymos GraphQL SDL & canonical constants (@paymos/graphql/sdl)", () => {
  it("parses and validates all 8 opt-in SDL combinations with zero GraphQL schema errors", () => {
    for (const enableRefunds of [false, true]) {
      for (const enablePayouts of [false, true]) {
        for (const enableSandbox of [false, true]) {
          const label = `refunds=${enableRefunds},payouts=${enablePayouts},sandbox=${enableSandbox}`;
          const sdl = createPaymosTypeDefs({ enableRefunds, enablePayouts, enableSandbox });

          expect(() => parse(sdl), label).not.toThrow();
          const schema = buildSchema(sdl);
          expect(validateSchema(schema), label).toEqual([]);

          const queryType = schema.getQueryType();
          const mutationType = schema.getMutationType();
          expect(queryType, label).toBeDefined();
          expect(mutationType, label).toBeDefined();

          const queryFields = queryType!.getFields();
          const mutationFields = mutationType!.getFields();

          // Base fields always present
          expect(queryFields.paymosServerTime, label).toBeDefined();
          expect(queryFields.paymosInvoice, label).toBeDefined();
          expect(queryFields.paymosInvoices, label).toBeDefined();
          expect(queryFields.paymosPaymentChannel, label).toBeDefined();
          expect(queryFields.paymosPaymentChannels, label).toBeDefined();
          expect(queryFields.paymosPaymentChannelDeposit, label).toBeDefined();
          expect(queryFields.paymosPaymentChannelDeposits, label).toBeDefined();
          expect(mutationFields.createPaymosInvoice, label).toBeDefined();
          expect(mutationFields.cancelPaymosInvoice, label).toBeDefined();
          expect(mutationFields.confirmPaymosInvoicePayment, label).toBeDefined();
          expect(mutationFields.createPaymosPaymentChannel, label).toBeDefined();
          expect(mutationFields.blockPaymosPaymentChannel, label).toBeDefined();
          expect(mutationFields.unblockPaymosPaymentChannel, label).toBeDefined();

          // Refunds opt-in boundary
          expect(Boolean(queryFields.paymosRefund), label).toBe(enableRefunds);
          expect(Boolean(queryFields.paymosRefunds), label).toBe(enableRefunds);
          expect(Boolean(mutationFields.createPaymosRefund), label).toBe(enableRefunds);
          expect(Boolean(schema.getType("PaymosRefund")), label).toBe(enableRefunds);

          // Payouts opt-in boundary
          expect(Boolean(queryFields.paymosBalances), label).toBe(enablePayouts);
          expect(Boolean(queryFields.paymosWithdrawal), label).toBe(enablePayouts);
          expect(Boolean(queryFields.paymosWithdrawals), label).toBe(enablePayouts);
          expect(Boolean(mutationFields.createPaymosWithdrawal), label).toBe(enablePayouts);
          expect(Boolean(mutationFields.cancelPaymosWithdrawal), label).toBe(enablePayouts);
          expect(Boolean(schema.getType("PaymosWithdrawal")), label).toBe(enablePayouts);

          // Sandbox opt-in boundary
          expect(Boolean(mutationFields.simulatePaymosInvoicePayment), label).toBe(enableSandbox);
          expect(Boolean(mutationFields.simulatePaymosPaymentChannelDeposit), label).toBe(
            enableSandbox,
          );
          expect(Boolean(mutationFields.simulatePaymosRefund), label).toBe(
            enableSandbox && enableRefunds,
          );
          expect(Boolean(mutationFields.simulatePaymosWithdrawalCompletion), label).toBe(
            enableSandbox && enablePayouts,
          );
        }
      }
    }
  });

  it("supports extendRootTypes, extendQuery, and extendMutation for merging into existing host schemas (LOW-3)", () => {
    const hostSdl = `
      type Query {
        health: String!
      }
      type Mutation {
        ping: String!
      }
    `;
    const merged = [
      hostSdl,
      createPaymosTypeDefs({
        enableRefunds: true,
        enablePayouts: true,
        enableSandbox: true,
        extendRootTypes: true,
      }),
    ].join("\n\n");

    const schema = buildSchema(merged);
    expect(validateSchema(schema)).toEqual([]);
    expect(schema.getQueryType()?.getFields().health).toBeDefined();
    expect(schema.getQueryType()?.getFields().paymosInvoice).toBeDefined();
    expect(schema.getMutationType()?.getFields().ping).toBeDefined();
    expect(schema.getMutationType()?.getFields().createPaymosWithdrawal).toBeDefined();

    // Host schema with ONLY type Query (no host type Mutation)
    const hostQueryOnly = `
      type Query {
        health: String!
      }
    `;
    const mergedQueryOnly = [
      hostQueryOnly,
      createPaymosTypeDefs({ extendQuery: true, extendMutation: false }),
    ].join("\n\n");
    const queryOnlySchema = buildSchema(mergedQueryOnly);
    expect(validateSchema(queryOnlySchema)).toEqual([]);
    expect(queryOnlySchema.getQueryType()?.getFields().health).toBeDefined();
    expect(queryOnlySchema.getQueryType()?.getFields().paymosInvoice).toBeDefined();
    expect(queryOnlySchema.getMutationType()?.getFields().createPaymosInvoice).toBeDefined();
  });

  it("pins exact canonical Paymos enums (4 stablecoins + XAUT, 13 deposit vs 11 withdrawal networks, 45 fiat currencies, 18 webhooks, EXPIRE stage)", () => {
    expect(PAYMOS_STABLECOINS).toEqual(["USDT", "USDC", "USD1", "DAI"]);
    expect(PAYMOS_GOLD_BACKED_ASSETS).toEqual(["XAUT"]);
    expect(PAYMOS_ASSETS).toEqual(["USDT", "USDC", "USD1", "DAI", "XAUT"]);
    expect(PAYMOS_DEPOSIT_NETWORKS).toEqual([
      "TRC20",
      "ERC20",
      "BEP20",
      "POLYGON",
      "ARBITRUM",
      "OPTIMISM",
      "BASE",
      "TON",
      "AVAX",
      "SOL",
      "NEAR",
      "SUI",
      "PLASMA",
    ]);
    expect(PAYMOS_WITHDRAWAL_NETWORKS).toHaveLength(11);
    expect(PAYMOS_WITHDRAWAL_NETWORKS).not.toContain("NEAR");
    expect(PAYMOS_WITHDRAWAL_NETWORKS).not.toContain("SUI");
    expect(PAYMOS_FIAT_CURRENCIES).toHaveLength(45);
    expect(PAYMOS_CURRENCIES).toHaveLength(50);
    expect(PAYMOS_WEBHOOK_EVENTS).toHaveLength(18);
    expect(PAYMOS_SIMULATE_INVOICE_STAGES).toContain("expire");

    const schema = buildSchema(
      createPaymosTypeDefs({ enableRefunds: true, enablePayouts: true, enableSandbox: true }),
    );

    const enumNames = (name: string): string[] => {
      const t = schema.getType(name);
      expect(isEnumType(t), name).toBe(true);
      return isEnumType(t) ? t.getValues().map((v) => v.name) : [];
    };

    expect(enumNames("PaymosStablecoin")).toEqual(["USDT", "USDC", "USD1", "DAI"]);
    expect(enumNames("PaymosStablecoin")).not.toContain("XAUT");
    expect(enumNames("PaymosAsset")).toEqual(["USDT", "USDC", "USD1", "DAI", "XAUT"]);
    expect(enumNames("PaymosDepositNetwork")).toHaveLength(13);
    expect(enumNames("PaymosDepositNetwork")).toContain("TRC20");
    expect(enumNames("PaymosDepositNetwork")).toContain("NEAR");
    expect(enumNames("PaymosDepositNetwork")).toContain("SUI");
    expect(enumNames("PaymosWithdrawalNetwork")).toHaveLength(11);
    expect(enumNames("PaymosWithdrawalNetwork")).not.toContain("NEAR");
    expect(enumNames("PaymosWithdrawalNetwork")).not.toContain("SUI");
    expect(enumNames("PaymosFiatCurrency")).toHaveLength(45);
    expect(enumNames("PaymosCurrency")).toHaveLength(50);
    expect(enumNames("PaymosSimulateInvoiceStage")).toContain("EXPIRE");

    // Check nested relation fields exist
    const depositType = schema.getType("PaymosPaymentChannelDeposit");
    expect(isObjectType(depositType)).toBe(true);
    expect(isObjectType(depositType) && depositType.getFields().paymentChannel).toBeTruthy();

    const refundType = schema.getType("PaymosRefund");
    expect(isObjectType(refundType)).toBe(true);
    expect(isObjectType(refundType) && refundType.getFields().invoice).toBeTruthy();

    // Base modular exports are non-empty strings and default paymosTypeDefs matches base
    expect(paymosTypeDefs).toBe(paymosBaseTypeDefs);
    expect(paymosRefundsTypeDefs).toContain("type PaymosRefund");
    expect(paymosPayoutsTypeDefs).toContain("type PaymosWithdrawal");
    expect(paymosSandboxTypeDefs).toContain("simulatePaymosInvoicePayment");
  });

  it("keeps src/sdl.ts and src/constants.ts completely free of node:* and graphql imports", () => {
    const forbidden = /from\s+["'](?:node:|graphql)|require\(["'](?:node:|graphql)/;
    for (const rel of ["src/sdl.ts", "src/constants.ts"]) {
      const content = readFileSync(resolve(rootDir, rel), "utf8");
      expect(content, rel).not.toMatch(forbidden);
    }
  });
});
