import {
  PAYMOS_ASSETS,
  PAYMOS_CRYPTO_ASSETS,
  PAYMOS_CURRENCIES,
  PAYMOS_DEPOSIT_NETWORKS,
  PAYMOS_DEPOSIT_ONLY_NETWORKS,
  PAYMOS_FIAT_CURRENCIES,
  PAYMOS_GOLD_BACKED_ASSETS,
  PAYMOS_INVOICE_STATUSES,
  PAYMOS_PAYMENT_CHANNEL_DEPOSIT_STATUSES,
  PAYMOS_PAYMENT_CHANNEL_NETWORK_STATUSES,
  PAYMOS_PAYMENT_CHANNEL_STATUSES,
  PAYMOS_REFUND_MODES,
  PAYMOS_REFUND_STATUSES,
  PAYMOS_SIMULATE_DEPOSIT_STAGES,
  PAYMOS_SIMULATE_INVOICE_STAGES,
  PAYMOS_SIMULATE_REFUND_STATUSES,
  PAYMOS_STABLECOINS,
  PAYMOS_WEBHOOK_EVENTS,
  PAYMOS_WEBHOOK_EVENT_SET,
  PAYMOS_WITHDRAWAL_NETWORKS,
  PAYMOS_WITHDRAWAL_STATUSES,
} from "./constants.js";

export * from "./constants.js";

function formatEnum(values: readonly string[], uppercase = false): string {
  return values.map((v) => `  ${uppercase ? v.toUpperCase() : v}`).join("\n");
}

function buildBaseTypeDefs(extendQuery: boolean, extendMutation: boolean): string {
  const queryDecl = extendQuery ? "extend type Query" : "type Query";
  const mutationDecl = extendMutation ? "extend type Mutation" : "type Mutation";

  return `
"""
Supported Paymos stablecoins (4).
XAUT is a gold-backed asset and is included in PaymosAsset rather than PaymosStablecoin.
"""
enum PaymosStablecoin {
${formatEnum(PAYMOS_STABLECOINS)}
}

"""
All 5 accepted Paymos crypto assets: 4 stablecoins (USDT, USDC, USD1, DAI)
plus 1 gold-backed asset (XAUT).
"""
enum PaymosAsset {
${formatEnum(PAYMOS_ASSETS)}
}

"""
All 13 mainnet networks supported for deposits (invoices and Payment Channels).
Canonical wire codes: TRC20 (Tron), AVAX (Avalanche C-Chain), SOL (Solana).
"""
enum PaymosDepositNetwork {
${formatEnum(PAYMOS_DEPOSIT_NETWORKS)}
}

"""
All 11 mainnet networks supported for withdrawals.
NEAR and SUI are deposit-only on Paymos and are excluded from this enum.
"""
enum PaymosWithdrawalNetwork {
${formatEnum(PAYMOS_WITHDRAWAL_NETWORKS)}
}

"""
Exact 45 ISO-4217 fiat currency codes supported for Paymos invoice pricing.
"""
enum PaymosFiatCurrency {
${formatEnum(PAYMOS_FIAT_CURRENCIES)}
}

"""
All 50 supported Paymos invoice pricing currencies (5 crypto assets + 45 fiat currencies).
"""
enum PaymosCurrency {
${formatEnum(PAYMOS_CURRENCIES)}
}

"""Canonical Paymos invoice lifecycle statuses."""
enum PaymosInvoiceStatus {
${formatEnum(PAYMOS_INVOICE_STATUSES, true)}
}

"""Canonical Paymos Payment Channel statuses."""
enum PaymosPaymentChannelStatus {
${formatEnum(PAYMOS_PAYMENT_CHANNEL_STATUSES, true)}
}

"""Per-network provisioning status on a Paymos Payment Channel."""
enum PaymosPaymentChannelNetworkStatus {
${formatEnum(PAYMOS_PAYMENT_CHANNEL_NETWORK_STATUSES, true)}
}

"""Canonical Paymos Payment Channel deposit statuses."""
enum PaymosPaymentChannelDepositStatus {
${formatEnum(PAYMOS_PAYMENT_CHANNEL_DEPOSIT_STATUSES, true)}
}

"""Unauthenticated Paymos API server time response."""
type PaymosServerTime {
  """Current Paymos server time as Unix seconds."""
  serverTime: Float!
}

"""Line item attached to an invoice order."""
type PaymosInvoiceProduct {
  title: String!
  description: String
  quantity: Int!
  """Non-negative canonical decimal string (for example "24.50")."""
  unitAmount: String!
}

"""Input line item for creating an invoice with product breakdown."""
input PaymosInvoiceProductInput {
  title: String!
  description: String
  quantity: Int!
  """Non-negative canonical decimal string (for example "24.50")."""
  unitAmount: String!
}

"""Merchant order details attached to a Paymos invoice."""
type PaymosInvoiceOrder {
  externalId: String!
  clientId: String
  """Canonical decimal amount string."""
  amount: String!
  currency: PaymosCurrency!
  network: PaymosDepositNetwork
  products: [PaymosInvoiceProduct!]
}

"""On-chain transfer detected toward a Paymos invoice."""
type PaymosInvoiceTransfer {
  txHash: String!
  amount: String!
  status: String!
  createdAt: Float!
  confirmedAt: Float
  requiredConfirmations: Int
  estimatedConfirmationAt: Float
  explorerUrl: String
}

"""Crypto settlement details locked onto a Paymos invoice."""
type PaymosInvoicePayment {
  currency: PaymosAsset!
  network: PaymosDepositNetwork!
  chainId: Float
  contractAddress: String
  expected: String!
  address: String
  exchangeRate: String
  paid: String
  remaining: String
  fee: String
  net: String
  transfers: [PaymosInvoiceTransfer!]
}

"""Paymos checkout invoice (ID prefix: inv_)."""
type PaymosInvoice {
  invoiceId: ID!
  projectId: ID!
  status: PaymosInvoiceStatus!
  isFinal: Boolean!
  isTest: Boolean!
  paymentUrl: String!
  order: PaymosInvoiceOrder!
  payment: PaymosInvoicePayment
  createdAt: Float!
  updatedAt: Float!
  expiresAt: Float
  completedAt: Float
  paidLateAt: Float
}

"""Summary item returned by paymosInvoices."""
type PaymosInvoiceListItem {
  invoiceId: ID!
  projectId: ID!
  externalOrderId: String!
  clientId: String
  status: PaymosInvoiceStatus!
  isFinal: Boolean!
  isTest: Boolean!
  amount: String!
  currency: PaymosCurrency!
  network: PaymosDepositNetwork
  createdAt: Float!
  expiresAt: Float
  completedAt: Float
  paidLateAt: Float
  """Full invoice record fetched through request-scoped PaymosLoaders."""
  invoice: PaymosInvoice
}

"""Cursor-paginated list of Paymos invoices."""
type PaymosInvoiceConnection {
  items: [PaymosInvoiceListItem!]!
  nextCursor: String
}

"""Token accepted on a Payment Channel network."""
type PaymosPaymentChannelToken {
  symbol: PaymosAsset!
  minimumDeposit: String
}

"""Network address and accepted tokens provisioned for a Payment Channel."""
type PaymosPaymentChannelNetwork {
  network: PaymosDepositNetwork!
  status: PaymosPaymentChannelNetworkStatus!
  address: String
  tokens: [PaymosPaymentChannelToken!]!
}

"""Paymos reusable deposit Payment Channel (ID prefix: pc_)."""
type PaymosPaymentChannel {
  id: ID!
  projectId: ID!
  externalId: String!
  status: PaymosPaymentChannelStatus!
  isAcceptingPayments: Boolean!
  isFullyProvisioned: Boolean!
  isTest: Boolean!
  appliedFeePercent: Float!
  customerFeePercent: Float!
  networks: [PaymosPaymentChannelNetwork!]!
  createdAt: Float!
  updatedAt: Float!
}

"""Cursor-paginated list of Paymos Payment Channels."""
type PaymosPaymentChannelConnection {
  items: [PaymosPaymentChannel!]!
  nextCursor: String
}

"""Deposit received on a Paymos Payment Channel (ID prefix: pcd_)."""
type PaymosPaymentChannelDeposit {
  id: ID!
  paymentChannelId: ID!
  projectId: ID!
  paymentChannelExternalId: String!
  status: PaymosPaymentChannelDepositStatus!
  isFinal: Boolean!
  isTest: Boolean!
  currency: PaymosAsset!
  network: PaymosDepositNetwork!
  chainId: Float
  contractAddress: String
  gross: String!
  fee: String!
  net: String!
  appliedFeePercent: Float
  customerFeePercent: Float
  txHash: String!
  transferId: String
  sourceAddress: String
  destinationAddress: String!
  blockHeight: Float
  firstIncludedBlockTimestamp: Float
  explorerUrl: String
  createdAt: Float!
  updatedAt: Float!
  confirmedAt: Float
  """Parent Payment Channel resolved through request-scoped PaymosLoaders."""
  paymentChannel: PaymosPaymentChannel
}

"""Sequential deposit feed head-of-line blockage metadata."""
type PaymosPaymentChannelDepositFeedBlockage {
  depositId: ID!
  reason: String!
}

"""Cursor-paginated deposit feed returned by paymosPaymentChannelDeposits."""
type PaymosPaymentChannelDepositFeed {
  items: [PaymosPaymentChannelDeposit!]!
  nextCursor: String!
  blocked: PaymosPaymentChannelDepositFeedBlockage
}

input CreatePaymosInvoiceInput {
  projectId: ID!
  """Positive canonical decimal string (for example "49.00")."""
  amount: String!
  currency: PaymosCurrency!
  externalOrderId: String!
  """Allowed only when currency is a PaymosAsset; omit for fiat pricing."""
  network: PaymosDepositNetwork
  """Integer percentage from 0 to 100."""
  customerFeePercent: Int
  clientId: String
  """Optional 1 to 50 line items (or explicit null)."""
  products: [PaymosInvoiceProductInput!]
}

input PaymosListInvoicesInput {
  projectId: ID
  limit: Int
  cursor: String
  statuses: [PaymosInvoiceStatus!]
  externalOrderId: String
  createdFrom: Float
  createdTo: Float
}

input CancelPaymosInvoiceInput {
  invoiceId: ID!
  reason: String!
}

input ConfirmPaymosInvoicePaymentInput {
  invoiceId: ID!
  currency: PaymosAsset!
  network: PaymosDepositNetwork!
}

input CreatePaymosPaymentChannelInput {
  projectId: ID!
  externalId: String!
}

input PaymosListPaymentChannelsInput {
  projectId: ID
  externalId: String
  statuses: [PaymosPaymentChannelStatus!]
  limit: Int
  cursor: String
}

input PaymosListDepositsInput {
  projectId: ID
  paymentChannelId: ID
  confirmedFrom: Float
  limit: Int
  cursor: String
}

${queryDecl} {
  paymosServerTime: PaymosServerTime!
  paymosInvoice(id: ID!): PaymosInvoice!
  paymosInvoices(filter: PaymosListInvoicesInput): PaymosInvoiceConnection!
  paymosPaymentChannel(id: ID!): PaymosPaymentChannel!
  paymosPaymentChannels(filter: PaymosListPaymentChannelsInput): PaymosPaymentChannelConnection!
  paymosPaymentChannelDeposit(id: ID!): PaymosPaymentChannelDeposit!
  paymosPaymentChannelDeposits(filter: PaymosListDepositsInput): PaymosPaymentChannelDepositFeed!
}

${mutationDecl} {
  createPaymosInvoice(input: CreatePaymosInvoiceInput!): PaymosInvoice!
  cancelPaymosInvoice(input: CancelPaymosInvoiceInput!): PaymosInvoice!
  confirmPaymosInvoicePayment(input: ConfirmPaymosInvoicePaymentInput!): PaymosInvoice!
  createPaymosPaymentChannel(input: CreatePaymosPaymentChannelInput!): PaymosPaymentChannel!
  blockPaymosPaymentChannel(id: ID!): PaymosPaymentChannel!
  unblockPaymosPaymentChannel(id: ID!): PaymosPaymentChannel!
}
`.trim();
}

/** Base Paymos GraphQL SDL (invoices, Payment Channels, deposits, server time). */
export const paymosBaseTypeDefs: string = buildBaseTypeDefs(false, false);

/** Opt-in Paymos Refunds GraphQL SDL (`enableRefunds: true`, signed with Payment key `pk_*`). */
export const paymosRefundsTypeDefs: string = `
"""Server-calculated Paymos invoice refund mode."""
enum PaymosRefundMode {
${formatEnum(PAYMOS_REFUND_MODES, true)}
}

"""Canonical Paymos refund lifecycle statuses."""
enum PaymosRefundStatus {
${formatEnum(PAYMOS_REFUND_STATUSES, true)}
}

"""Server-calculated Paymos invoice refund (ID prefix: wdr_)."""
type PaymosRefund {
  withdrawalId: ID!
  invoiceId: ID!
  projectId: ID!
  type: String!
  mode: PaymosRefundMode!
  externalOrderId: String!
  status: PaymosRefundStatus!
  isFinal: Boolean!
  isTest: Boolean!
  amount: String!
  fee: String
  currency: PaymosAsset!
  network: PaymosDepositNetwork!
  destinationAddress: String!
  firstSender: String!
  txHash: String
  explorerUrl: String
  createdAt: Float!
  completedAt: Float
  failedAt: Float
  cancelledAt: Float
  """Associated invoice fetched through request-scoped PaymosLoaders."""
  invoice: PaymosInvoice
}

"""Cursor-paginated list of Paymos refunds."""
type PaymosRefundConnection {
  items: [PaymosRefund!]!
  nextCursor: String
}

"""
Strict refund creation input.
Refund amount, currency, network, and destination are always server-calculated by Paymos.
"""
input CreatePaymosRefundInput {
  invoiceId: ID!
  mode: PaymosRefundMode!
  externalOrderId: String!
}

input PaymosListRefundsInput {
  invoiceId: ID
  statuses: [PaymosRefundStatus!]
  """RFC 3339 date-time with timezone (for example "2026-12-01T00:00:00Z")."""
  createdFrom: String
  """RFC 3339 date-time with timezone (for example "2026-12-31T23:59:59Z")."""
  createdTo: String
  cursor: String
  limit: Int
}

extend type Query {
  paymosRefund(id: ID!): PaymosRefund!
  paymosRefunds(filter: PaymosListRefundsInput): PaymosRefundConnection!
}

extend type Mutation {
  createPaymosRefund(input: CreatePaymosRefundInput!): PaymosRefund!
}
`.trim();

/** Opt-in Paymos Payouts & Balances GraphQL SDL (`enablePayouts: true`, signed with Payout key `rk_*`). */
export const paymosPayoutsTypeDefs: string = `
"""Canonical Paymos withdrawal lifecycle statuses."""
enum PaymosWithdrawalStatus {
${formatEnum(PAYMOS_WITHDRAWAL_STATUSES, true)}
}

"""Unified merchant balance for a single accepted Paymos crypto asset."""
type PaymosBalance {
  currency: PaymosAsset!
  available: String!
}

"""Paymos payout withdrawal (ID prefix: wdr_)."""
type PaymosWithdrawal {
  withdrawalId: ID!
  externalOrderId: String!
  status: PaymosWithdrawalStatus!
  isFinal: Boolean!
  isTest: Boolean!
  amount: String!
  fee: String
  currency: PaymosAsset!
  network: PaymosWithdrawalNetwork!
  destinationAddress: String!
  txHash: String
  explorerUrl: String
  createdAt: Float!
  completedAt: Float
  failedAt: Float
  cancelledAt: Float
}

"""Summary item returned by paymosWithdrawals."""
type PaymosWithdrawalListItem {
  withdrawalId: ID!
  externalOrderId: String!
  status: PaymosWithdrawalStatus!
  isFinal: Boolean!
  isTest: Boolean!
  amount: String!
  fee: String
  currency: PaymosAsset!
  network: PaymosWithdrawalNetwork!
  destinationAddress: String!
  createdAt: Float!
  completedAt: Float
  failedAt: Float
  cancelledAt: Float
  """Full withdrawal record fetched through request-scoped PaymosLoaders."""
  withdrawal: PaymosWithdrawal
}

"""Cursor-paginated list of Paymos withdrawals."""
type PaymosWithdrawalConnection {
  items: [PaymosWithdrawalListItem!]!
  nextCursor: String
}

"""
Withdrawal creation input.
Strictly enforces the 11 withdrawal networks (NEAR and SUI are deposit-only).
"""
input CreatePaymosWithdrawalInput {
  destinationAddress: String!
  network: PaymosWithdrawalNetwork!
  currency: PaymosAsset!
  """Positive canonical decimal string (for example "25.00")."""
  amount: String!
  externalOrderId: String!
}

input PaymosListWithdrawalsInput {
  limit: Int
  cursor: String
  statuses: [PaymosWithdrawalStatus!]
  externalOrderId: String
  createdFrom: Float
  createdTo: Float
}

input CancelPaymosWithdrawalInput {
  withdrawalId: ID!
  reason: String!
}

extend type Query {
  paymosBalances: [PaymosBalance!]!
  paymosWithdrawal(id: ID!): PaymosWithdrawal!
  paymosWithdrawals(filter: PaymosListWithdrawalsInput): PaymosWithdrawalConnection!
}

extend type Mutation {
  createPaymosWithdrawal(input: CreatePaymosWithdrawalInput!): PaymosWithdrawal!
  cancelPaymosWithdrawal(input: CancelPaymosWithdrawalInput!): PaymosWithdrawal!
}
`.trim();

/** Opt-in Paymos Sandbox base simulation SDL (`enableSandbox: true`, test keys only). */
export const paymosSandboxTypeDefs: string = `
"""Supported sandbox invoice payment simulation stages."""
enum PaymosSimulateInvoiceStage {
${formatEnum(PAYMOS_SIMULATE_INVOICE_STAGES, true)}
}

"""Supported sandbox Payment Channel deposit simulation stages."""
enum PaymosSimulateDepositStage {
${formatEnum(PAYMOS_SIMULATE_DEPOSIT_STAGES, true)}
}

input SimulatePaymosInvoicePaymentInput {
  invoiceId: ID!
  stage: PaymosSimulateInvoiceStage!
}

input SimulatePaymosPaymentChannelDepositInput {
  paymentChannelId: ID!
  amount: String!
  currency: PaymosAsset!
  network: PaymosDepositNetwork!
  stage: PaymosSimulateDepositStage
}

extend type Mutation {
  simulatePaymosInvoicePayment(input: SimulatePaymosInvoicePaymentInput!): PaymosInvoice!
  simulatePaymosPaymentChannelDeposit(
    input: SimulatePaymosPaymentChannelDepositInput!
  ): PaymosPaymentChannelDeposit!
}
`.trim();

/** Opt-in Paymos Sandbox refund simulation SDL (mounted when both `enableSandbox` and `enableRefunds` are `true`). */
export const paymosSandboxRefundsTypeDefs: string = `
"""Supported sandbox refund simulation terminal statuses."""
enum PaymosSimulateRefundStatus {
${formatEnum(PAYMOS_SIMULATE_REFUND_STATUSES, true)}
}

input SimulatePaymosRefundInput {
  refundId: ID!
  status: PaymosSimulateRefundStatus!
}

extend type Mutation {
  simulatePaymosRefund(input: SimulatePaymosRefundInput!): PaymosRefund!
}
`.trim();

/** Opt-in Paymos Sandbox withdrawal simulation SDL (mounted when both `enableSandbox` and `enablePayouts` are `true`). */
export const paymosSandboxPayoutsTypeDefs: string = `
input SimulatePaymosWithdrawalCompletionInput {
  withdrawalId: ID!
}

extend type Mutation {
  simulatePaymosWithdrawalCompletion(
    input: SimulatePaymosWithdrawalCompletionInput!
  ): PaymosWithdrawal!
}
`.trim();

export interface CreatePaymosTypeDefsOptions {
  /** Mount opt-in refund types, queries, and mutations (`enableRefunds: true`). Defaults to `false`. */
  readonly enableRefunds?: boolean | undefined;
  /** Mount opt-in payout & balance types, queries, and mutations (`enablePayouts: true`). Defaults to `false`. */
  readonly enablePayouts?: boolean | undefined;
  /** Mount opt-in sandbox simulation mutations (`enableSandbox: true`, test keys only). Defaults to `false`. */
  readonly enableSandbox?: boolean | undefined;
  /**
   * Use `extend type Query` and `extend type Mutation` for the base root types so Paymos SDL can
   * be merged directly into an existing GraphQL schema that already defines **both** `type Query`
   * and `type Mutation`. If your host schema defines only one of them, use `extendQuery` or
   * `extendMutation` individually instead. Defaults to `false`.
   */
  readonly extendRootTypes?: boolean | undefined;
  /** Override root `Query` declaration to `extend type Query`. Defaults to `extendRootTypes`. */
  readonly extendQuery?: boolean | undefined;
  /** Override root `Mutation` declaration to `extend type Mutation`. Defaults to `extendRootTypes`. */
  readonly extendMutation?: boolean | undefined;
}

/**
 * Composes valid, modular Paymos GraphQL SDL based on opt-in capability flags.
 *
 * Zero Node.js or `graphql` runtime imports — safe for browsers, edge runtimes, and GraphQL Codegen.
 */
export function createPaymosTypeDefs(options: CreatePaymosTypeDefsOptions = {}): string {
  const enableRefunds = options.enableRefunds === true;
  const enablePayouts = options.enablePayouts === true;
  const enableSandbox = options.enableSandbox === true;
  const extendRootTypes = options.extendRootTypes === true;
  const extendQuery = options.extendQuery ?? extendRootTypes;
  const extendMutation = options.extendMutation ?? extendRootTypes;

  const chunks: string[] = [
    !extendQuery && !extendMutation
      ? paymosBaseTypeDefs
      : buildBaseTypeDefs(extendQuery, extendMutation),
  ];

  if (enableRefunds) {
    chunks.push(paymosRefundsTypeDefs);
  }
  if (enablePayouts) {
    chunks.push(paymosPayoutsTypeDefs);
  }
  if (enableSandbox) {
    chunks.push(paymosSandboxTypeDefs);
    if (enableRefunds) {
      chunks.push(paymosSandboxRefundsTypeDefs);
    }
    if (enablePayouts) {
      chunks.push(paymosSandboxPayoutsTypeDefs);
    }
  }

  return chunks.join("\n\n");
}

/** Default Paymos GraphQL SDL (base payment surface only; refunds, payouts, and sandbox disabled). */
export const paymosTypeDefs: string = createPaymosTypeDefs();

// Explicit references to guarantee tree-shakeable re-export surface matches Paymos canonical constants.
export {
  PAYMOS_ASSETS,
  PAYMOS_CRYPTO_ASSETS,
  PAYMOS_CURRENCIES,
  PAYMOS_DEPOSIT_NETWORKS,
  PAYMOS_DEPOSIT_ONLY_NETWORKS,
  PAYMOS_FIAT_CURRENCIES,
  PAYMOS_GOLD_BACKED_ASSETS,
  PAYMOS_STABLECOINS,
  PAYMOS_WEBHOOK_EVENTS,
  PAYMOS_WEBHOOK_EVENT_SET,
  PAYMOS_WITHDRAWAL_NETWORKS,
};
