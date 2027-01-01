import { GraphQLError, type GraphQLFieldResolver, type GraphQLResolveInfo } from "graphql";
import { PaymosClient, type PaymosClientTransportOptions } from "./client.js";
import { isPaymosCryptoAsset } from "./constants.js";
import { PaymosConfigurationError, PaymosValidationError } from "./errors.js";
import {
  mapAuthorizationErrorToGraphQLError,
  mapPaymosErrorToGraphQLError,
} from "./graphql-errors.js";
import type { PaymosGraphQLContext, PaymosLoader, PaymosLoaders } from "./loaders.js";
import type {
  Balance,
  CreateInvoiceParams,
  Invoice,
  InvoiceListItem,
  InvoiceListPage,
  InvoiceOrder,
  InvoicePayment,
  InvoiceProduct,
  InvoiceTransfer,
  ListInvoicesParams,
  ListPaymentChannelsParams,
  ListRefundsParams,
  ListWithdrawalsParams,
  PaymentChannel,
  PaymentChannelDeposit,
  PaymentChannelDepositFeedBlockage,
  PaymentChannelDepositFeedPage,
  PaymentChannelListPage,
  PaymentChannelNetwork,
  PaymentChannelToken,
  ReadPaymentChannelDepositsParams,
  Refund,
  RefundListPage,
  ServerTimeResponse,
  SimulatePaymentChannelDepositParams,
  Withdrawal,
  WithdrawalListItem,
  WithdrawalListPage,
} from "./types.js";
import {
  validateBoundedUtf8Text,
  validateCryptoAsset,
  validateCurrency,
  validateCursor,
  validateDepositNetwork,
  validateInvoiceStatuses,
  validateNonNegativeAmount,
  validatePaginationLimit,
  validatePaymentChannelStatuses,
  validatePositiveAmount,
  validatePrefixedId,
  validateProductDescription,
  validateRefundMode,
  validateRefundStatuses,
  validateRfc3339Timestamp,
  validateSimulateDepositStage,
  validateSimulateInvoiceStage,
  validateSimulateRefundStatus,
  validateUnixTimestamp,
  validateWalletAddress,
  validateWithdrawalNetwork,
  validateWithdrawalStatuses,
} from "./validation.js";

export type PaymosGraphQLScope = "payment" | "refund" | "payout" | "sandbox";
export type PaymosGraphQLOperation = "query" | "mutation";
export type PaymosGraphQLParentType =
  | "Query"
  | "Mutation"
  | "PaymosPaymentChannelDeposit"
  | "PaymosInvoiceListItem"
  | "PaymosRefund"
  | "PaymosWithdrawalListItem";

export interface PaymosGraphQLAction {
  readonly fieldName: string;
  readonly parentType: PaymosGraphQLParentType;
  readonly operation: PaymosGraphQLOperation;
  readonly scope: PaymosGraphQLScope;
}

export type PaymosGraphQLAuthorizeFn<TContext = unknown> = (
  action: PaymosGraphQLAction,
  context: TContext,
  info: GraphQLResolveInfo,
) => boolean | void | Promise<boolean | void>;

export interface CreatePaymosResolversOptions<TContext = unknown> {
  /**
   * Pre-configured `PaymosClient` instance with Payment (`pk_*`) credentials.
   * Provide either `client` or `apiKey` + `apiSecret`.
   */
  readonly client?: PaymosClient | undefined;
  /** Paymos Payment API key (`pk_test_*` or `pk_live_*`) when not supplying `client`. */
  readonly apiKey?: string | undefined;
  /** Paymos Payment API secret (`sk_test_*` or `sk_live_*`) paired with `apiKey`. */
  readonly apiSecret?: string | undefined;
  /**
   * Dedicated `PaymosClient` instance configured with Payout (`rk_*`) credentials.
   * Required (or provide `payoutApiKey` + `payoutApiSecret`) whenever `enablePayouts: true`.
   */
  readonly payoutClient?: PaymosClient | undefined;
  /** Dedicated Paymos Payout API key (`rk_test_*` or `rk_live_*`) when `enablePayouts: true`. */
  readonly payoutApiKey?: string | undefined;
  /** Dedicated Paymos Payout API secret (`sk_test_*` or `sk_live_*`) paired with `payoutApiKey`. */
  readonly payoutApiSecret?: string | undefined;
  /** Optional `PaymosClient` transport overrides applied when constructing clients from keys. */
  readonly clientOptions?: PaymosClientTransportOptions | undefined;
  /** Opt-in flag to mount refund resolvers (`paymosRefund`, `paymosRefunds`, `createPaymosRefund`). Defaults to `false`. */
  readonly enableRefunds?: boolean | undefined;
  /** Opt-in flag to mount payout & balance resolvers (`paymosBalances`, `paymosWithdrawal*`, `create/cancelPaymosWithdrawal`). Defaults to `false`. */
  readonly enablePayouts?: boolean | undefined;
  /**
   * Opt-in flag to mount sandbox simulation resolvers.
   * Defaults to `false` and FAILS CLOSED unless all configured clients use test keys (`pk_test_*` / `rk_test_*`).
   */
  readonly enableSandbox?: boolean | undefined;
  /**
   * Required authorization guard invoked BEFORE input validation and BEFORE every Paymos query,
   * mutation, and nested relational field resolver runs.
   *
   * Fails closed at construction (`PaymosConfigurationError`) if omitted or not a function.
   * Return `false` or throw `new GraphQLError("...", { extensions: { code: "UNAUTHENTICATED" | "FORBIDDEN" } })`
   * to reject a request without calling the Paymos API. Arbitrary `Error` exceptions are automatically
   * masked to a static `FORBIDDEN` `GraphQLError` without leaking `err.message`.
   */
  readonly authorize: PaymosGraphQLAuthorizeFn<TContext>;
  /** Optional additional authorization hook invoked for refund operations (in addition to `authorize`). */
  readonly authorizeRefund?: PaymosGraphQLAuthorizeFn<TContext> | undefined;
  /** Optional additional authorization hook invoked for payout/balance operations (in addition to `authorize`). */
  readonly authorizePayout?: PaymosGraphQLAuthorizeFn<TContext> | undefined;
  /** Optional additional authorization hook invoked for sandbox simulation mutations (in addition to `authorize`). */
  readonly authorizeSandbox?: PaymosGraphQLAuthorizeFn<TContext> | undefined;
  /**
   * Extracts request-scoped `PaymosLoaders` from the GraphQL context.
   * Defaults to reading `(context as PaymosGraphQLContext)?.paymosLoaders`.
   */
  readonly getLoaders?: ((context: TContext) => PaymosLoaders | undefined) | undefined;
  /**
   * Extracts a request-scoped `AbortSignal` from the GraphQL context.
   * Defaults to reading `(context as PaymosGraphQLContext)?.paymosSignal`.
   */
  readonly getSignal?: ((context: TContext) => AbortSignal | undefined) | undefined;
  /**
   * Optional server-side observability hook invoked when an authorization hook or upstream Paymos call fails,
   * before conversion into a client-safe `GraphQLError`.
   */
  readonly onError?: ((error: unknown, action: PaymosGraphQLAction) => void) | undefined;
}

export type PaymosFieldResolverMap<TContext = unknown> = Record<
  string,
  GraphQLFieldResolver<any, TContext, any>
>;

export type PaymosResolvers<TContext = unknown> = Record<
  string,
  PaymosFieldResolverMap<TContext>
> & {
  readonly Query: PaymosFieldResolverMap<TContext>;
  readonly Mutation: PaymosFieldResolverMap<TContext>;
  readonly PaymosPaymentChannelDeposit: PaymosFieldResolverMap<TContext>;
  readonly PaymosInvoiceListItem: PaymosFieldResolverMap<TContext>;
};

// ---------------------------------------------------------------------------
// GraphQL Output Types (camelCase + GraphQL UPPER_SNAKE_CASE Enums)
// ---------------------------------------------------------------------------

export interface GraphQLServerTime {
  readonly serverTime: number;
}

export interface GraphQLInvoiceProduct {
  readonly title: string;
  readonly description: string | null;
  readonly quantity: number;
  readonly unitAmount: string;
}

export interface GraphQLInvoiceOrder {
  readonly externalId: string;
  readonly clientId: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly network: string | null;
  readonly products: GraphQLInvoiceProduct[] | null;
}

export interface GraphQLInvoiceTransfer {
  readonly txHash: string;
  readonly amount: string;
  readonly status: string;
  readonly createdAt: number;
  readonly confirmedAt: number | null;
  readonly requiredConfirmations: number | null;
  readonly estimatedConfirmationAt: number | null;
  readonly explorerUrl: string | null;
}

export interface GraphQLInvoicePayment {
  readonly currency: string;
  readonly network: string;
  readonly chainId: number | null;
  readonly contractAddress: string | null;
  readonly expected: string;
  readonly address: string | null;
  readonly exchangeRate: string | null;
  readonly paid: string | null;
  readonly remaining: string | null;
  readonly fee: string | null;
  readonly net: string | null;
  readonly transfers: GraphQLInvoiceTransfer[] | null;
}

export interface GraphQLInvoice {
  readonly invoiceId: string;
  readonly projectId: string;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly paymentUrl: string;
  readonly order: GraphQLInvoiceOrder;
  readonly payment: GraphQLInvoicePayment | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number | null;
  readonly completedAt: number | null;
  readonly paidLateAt: number | null;
}

export interface GraphQLInvoiceListItem {
  readonly invoiceId: string;
  readonly projectId: string;
  readonly externalOrderId: string;
  readonly clientId: string | null;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly amount: string;
  readonly currency: string;
  readonly network: string | null;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly completedAt: number | null;
  readonly paidLateAt: number | null;
}

export interface GraphQLInvoiceConnection {
  readonly items: GraphQLInvoiceListItem[];
  readonly nextCursor: string | null;
}

export interface GraphQLPaymentChannelToken {
  readonly symbol: string;
  readonly minimumDeposit: string | null;
}

export interface GraphQLPaymentChannelNetwork {
  readonly network: string;
  readonly status: string;
  readonly address: string | null;
  readonly tokens: GraphQLPaymentChannelToken[];
}

export interface GraphQLPaymentChannel {
  readonly id: string;
  readonly projectId: string;
  readonly externalId: string;
  readonly status: string;
  readonly isAcceptingPayments: boolean;
  readonly isFullyProvisioned: boolean;
  readonly isTest: boolean;
  readonly appliedFeePercent: number;
  readonly customerFeePercent: number;
  readonly networks: GraphQLPaymentChannelNetwork[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GraphQLPaymentChannelConnection {
  readonly items: GraphQLPaymentChannel[];
  readonly nextCursor: string | null;
}

export interface GraphQLPaymentChannelDeposit {
  readonly id: string;
  readonly paymentChannelId: string;
  readonly projectId: string;
  readonly paymentChannelExternalId: string;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly currency: string;
  readonly network: string;
  readonly chainId: number | null;
  readonly contractAddress: string | null;
  readonly gross: string;
  readonly fee: string;
  readonly net: string;
  readonly appliedFeePercent: number | null;
  readonly customerFeePercent: number | null;
  readonly txHash: string;
  readonly transferId: string | null;
  readonly sourceAddress: string | null;
  readonly destinationAddress: string;
  readonly blockHeight: number | null;
  readonly firstIncludedBlockTimestamp: number | null;
  readonly explorerUrl: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly confirmedAt: number | null;
}

export interface GraphQLPaymentChannelDepositFeedBlockage {
  readonly depositId: string;
  readonly reason: string;
}

export interface GraphQLPaymentChannelDepositFeed {
  readonly items: GraphQLPaymentChannelDeposit[];
  readonly nextCursor: string;
  readonly blocked: GraphQLPaymentChannelDepositFeedBlockage | null;
}

export interface GraphQLRefund {
  readonly withdrawalId: string;
  readonly invoiceId: string;
  readonly projectId: string;
  readonly type: string;
  readonly mode: string;
  readonly externalOrderId: string;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly amount: string;
  readonly fee: string | null;
  readonly currency: string;
  readonly network: string;
  readonly destinationAddress: string;
  readonly firstSender: string;
  readonly txHash: string | null;
  readonly explorerUrl: string | null;
  readonly createdAt: number;
  readonly completedAt: number | null;
  readonly failedAt: number | null;
  readonly cancelledAt: number | null;
}

export interface GraphQLRefundConnection {
  readonly items: GraphQLRefund[];
  readonly nextCursor: string | null;
}

export interface GraphQLBalance {
  readonly currency: string;
  readonly available: string;
}

export interface GraphQLWithdrawal {
  readonly withdrawalId: string;
  readonly externalOrderId: string;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly amount: string;
  readonly fee: string | null;
  readonly currency: string;
  readonly network: string;
  readonly destinationAddress: string;
  readonly txHash: string | null;
  readonly explorerUrl: string | null;
  readonly createdAt: number;
  readonly completedAt: number | null;
  readonly failedAt: number | null;
  readonly cancelledAt: number | null;
}

export interface GraphQLWithdrawalListItem {
  readonly withdrawalId: string;
  readonly externalOrderId: string;
  readonly status: string;
  readonly isFinal: boolean;
  readonly isTest: boolean;
  readonly amount: string;
  readonly fee: string | null;
  readonly currency: string;
  readonly network: string;
  readonly destinationAddress: string;
  readonly createdAt: number;
  readonly completedAt: number | null;
  readonly failedAt: number | null;
  readonly cancelledAt: number | null;
}

export interface GraphQLWithdrawalConnection {
  readonly items: GraphQLWithdrawalListItem[];
  readonly nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Wire-to-GraphQL Pure Mappers
// ---------------------------------------------------------------------------

function toEnumValue(value: string): string {
  return value.toUpperCase();
}

function mapServerTime(res: ServerTimeResponse): GraphQLServerTime {
  return { serverTime: res.server_time };
}

function mapInvoiceProduct(p: InvoiceProduct): GraphQLInvoiceProduct {
  return {
    title: p.title,
    description: p.description ?? null,
    quantity: p.quantity,
    unitAmount: p.unit_amount,
  };
}

function mapInvoiceOrder(order: InvoiceOrder): GraphQLInvoiceOrder {
  return {
    externalId: order.external_id,
    clientId: order.client_id ?? null,
    amount: order.amount,
    currency: toEnumValue(order.currency),
    network: order.network ? toEnumValue(order.network) : null,
    products: order.products ? order.products.map(mapInvoiceProduct) : null,
  };
}

function mapInvoiceTransfer(t: InvoiceTransfer): GraphQLInvoiceTransfer {
  return {
    txHash: t.tx_hash,
    amount: t.amount,
    status: t.status,
    createdAt: t.created_at,
    confirmedAt: t.confirmed_at ?? null,
    requiredConfirmations: t.required_confirmations ?? null,
    estimatedConfirmationAt: t.estimated_confirmation_at ?? null,
    explorerUrl: t.explorer_url ?? null,
  };
}

function mapInvoicePayment(p: InvoicePayment): GraphQLInvoicePayment {
  return {
    currency: toEnumValue(p.currency),
    network: toEnumValue(p.network),
    chainId: p.chain_id ?? null,
    contractAddress: p.contract_address ?? null,
    expected: p.expected,
    address: p.address ?? null,
    exchangeRate: p.exchange_rate ?? null,
    paid: p.paid ?? null,
    remaining: p.remaining ?? null,
    fee: p.fee ?? null,
    net: p.net ?? null,
    transfers: p.transfers ? p.transfers.map(mapInvoiceTransfer) : null,
  };
}

function mapInvoice(inv: Invoice): GraphQLInvoice {
  return {
    invoiceId: inv.invoice_id,
    projectId: inv.project_id,
    status: toEnumValue(inv.status),
    isFinal: inv.is_final,
    isTest: inv.is_test,
    paymentUrl: inv.payment_url,
    order: mapInvoiceOrder(inv.order),
    payment: inv.payment ? mapInvoicePayment(inv.payment) : null,
    createdAt: inv.created_at,
    updatedAt: inv.updated_at,
    expiresAt: inv.expires_at ?? null,
    completedAt: inv.completed_at ?? null,
    paidLateAt: inv.paid_late_at ?? null,
  };
}

function mapInvoiceListItem(item: InvoiceListItem): GraphQLInvoiceListItem {
  return {
    invoiceId: item.invoice_id,
    projectId: item.project_id,
    externalOrderId: item.external_order_id,
    clientId: item.client_id ?? null,
    status: toEnumValue(item.status),
    isFinal: item.is_final,
    isTest: item.is_test,
    amount: item.amount,
    currency: toEnumValue(item.currency),
    network: item.network ? toEnumValue(item.network) : null,
    createdAt: item.created_at,
    expiresAt: item.expires_at ?? null,
    completedAt: item.completed_at ?? null,
    paidLateAt: item.paid_late_at ?? null,
  };
}

function mapInvoiceConnection(page: InvoiceListPage): GraphQLInvoiceConnection {
  return {
    items: page.items.map(mapInvoiceListItem),
    nextCursor: page.next_cursor ?? null,
  };
}

function mapPaymentChannelToken(token: PaymentChannelToken): GraphQLPaymentChannelToken {
  return {
    symbol: toEnumValue(token.symbol),
    minimumDeposit: token.minimum_deposit ?? null,
  };
}

function mapPaymentChannelNetwork(net: PaymentChannelNetwork): GraphQLPaymentChannelNetwork {
  return {
    network: toEnumValue(net.network),
    status: toEnumValue(net.status),
    address: net.address ?? null,
    tokens: net.tokens.map(mapPaymentChannelToken),
  };
}

function mapPaymentChannel(ch: PaymentChannel): GraphQLPaymentChannel {
  return {
    id: ch.id,
    projectId: ch.project_id,
    externalId: ch.external_id,
    status: toEnumValue(ch.status),
    isAcceptingPayments: ch.is_accepting_payments,
    isFullyProvisioned: ch.is_fully_provisioned,
    isTest: ch.is_test,
    appliedFeePercent: ch.applied_fee_percent,
    customerFeePercent: ch.customer_fee_percent,
    networks: ch.networks.map(mapPaymentChannelNetwork),
    createdAt: ch.created_at,
    updatedAt: ch.updated_at,
  };
}

function mapPaymentChannelConnection(page: PaymentChannelListPage): GraphQLPaymentChannelConnection {
  return {
    items: page.items.map(mapPaymentChannel),
    nextCursor: page.next_cursor ?? null,
  };
}

function mapPaymentChannelDeposit(dep: PaymentChannelDeposit): GraphQLPaymentChannelDeposit {
  return {
    id: dep.id,
    paymentChannelId: dep.payment_channel_id,
    projectId: dep.project_id,
    paymentChannelExternalId: dep.payment_channel_external_id,
    status: toEnumValue(dep.status),
    isFinal: dep.is_final,
    isTest: dep.is_test,
    currency: toEnumValue(dep.currency),
    network: toEnumValue(dep.network),
    chainId: dep.chain_id ?? null,
    contractAddress: dep.contract_address ?? null,
    gross: dep.gross,
    fee: dep.fee,
    net: dep.net,
    appliedFeePercent: dep.applied_fee_percent ?? null,
    customerFeePercent: dep.customer_fee_percent ?? null,
    txHash: dep.tx_hash,
    transferId: dep.transfer_id ?? null,
    sourceAddress: dep.source_address ?? null,
    destinationAddress: dep.destination_address,
    blockHeight: dep.block_height ?? null,
    firstIncludedBlockTimestamp: dep.first_included_block_timestamp ?? null,
    explorerUrl: dep.explorer_url ?? null,
    createdAt: dep.created_at,
    updatedAt: dep.updated_at,
    confirmedAt: dep.confirmed_at ?? null,
  };
}

function mapDepositBlockage(
  b: PaymentChannelDepositFeedBlockage,
): GraphQLPaymentChannelDepositFeedBlockage {
  return {
    depositId: b.deposit_id,
    reason: b.reason,
  };
}

function mapDepositFeed(page: PaymentChannelDepositFeedPage): GraphQLPaymentChannelDepositFeed {
  return {
    items: page.items.map(mapPaymentChannelDeposit),
    nextCursor: page.next_cursor,
    blocked: page.blocked ? mapDepositBlockage(page.blocked) : null,
  };
}

function mapRefund(ref: Refund): GraphQLRefund {
  return {
    withdrawalId: ref.withdrawal_id,
    invoiceId: ref.invoice_id,
    projectId: ref.project_id,
    type: ref.type,
    mode: toEnumValue(ref.mode),
    externalOrderId: ref.external_order_id,
    status: toEnumValue(ref.status),
    isFinal: ref.is_final,
    isTest: ref.is_test,
    amount: ref.amount,
    fee: ref.fee ?? null,
    currency: toEnumValue(ref.currency),
    network: toEnumValue(ref.network),
    destinationAddress: ref.destination_address,
    firstSender: ref.first_sender,
    txHash: ref.tx_hash ?? null,
    explorerUrl: ref.explorer_url ?? null,
    createdAt: ref.created_at,
    completedAt: ref.completed_at ?? null,
    failedAt: ref.failed_at ?? null,
    cancelledAt: ref.cancelled_at ?? null,
  };
}

function mapRefundConnection(page: RefundListPage): GraphQLRefundConnection {
  return {
    items: page.items.map(mapRefund),
    nextCursor: page.next_cursor ?? null,
  };
}

function mapBalance(b: Balance): GraphQLBalance {
  return {
    currency: toEnumValue(b.currency),
    available: b.available,
  };
}

function mapWithdrawal(w: Withdrawal): GraphQLWithdrawal {
  return {
    withdrawalId: w.withdrawal_id,
    externalOrderId: w.external_order_id,
    status: toEnumValue(w.status),
    isFinal: w.is_final,
    isTest: w.is_test,
    amount: w.amount,
    fee: w.fee ?? null,
    currency: toEnumValue(w.currency),
    network: toEnumValue(w.network),
    destinationAddress: w.destination_address,
    txHash: w.tx_hash ?? null,
    explorerUrl: w.explorer_url ?? null,
    createdAt: w.created_at,
    completedAt: w.completed_at ?? null,
    failedAt: w.failed_at ?? null,
    cancelledAt: w.cancelled_at ?? null,
  };
}

function mapWithdrawalListItem(w: WithdrawalListItem): GraphQLWithdrawalListItem {
  return {
    withdrawalId: w.withdrawal_id,
    externalOrderId: w.external_order_id,
    status: toEnumValue(w.status),
    isFinal: w.is_final,
    isTest: w.is_test,
    amount: w.amount,
    fee: w.fee ?? null,
    currency: toEnumValue(w.currency),
    network: toEnumValue(w.network),
    destinationAddress: w.destination_address,
    createdAt: w.created_at,
    completedAt: w.completed_at ?? null,
    failedAt: w.failed_at ?? null,
    cancelledAt: w.cancelled_at ?? null,
  };
}

function mapWithdrawalConnection(page: WithdrawalListPage): GraphQLWithdrawalConnection {
  return {
    items: page.items.map(mapWithdrawalListItem),
    nextCursor: page.next_cursor ?? null,
  };
}

// ---------------------------------------------------------------------------
// Client Resolution Helpers (strict Payment vs Payout isolation & sandbox fail-closed)
// ---------------------------------------------------------------------------

function pickClientTransportOptions(
  clientOptions: PaymosClientTransportOptions | undefined,
): PaymosClientTransportOptions {
  if (clientOptions === undefined) {
    return {};
  }
  if (typeof clientOptions !== "object" || clientOptions === null || Array.isArray(clientOptions)) {
    throw new PaymosConfigurationError(
      "createPaymosResolvers() clientOptions must be a plain object.",
    );
  }

  let retry: PaymosClientTransportOptions["retry"] = undefined;
  if (clientOptions.retry === false) {
    retry = false;
  } else if (clientOptions.retry !== undefined) {
    if (typeof clientOptions.retry !== "object" || clientOptions.retry === null) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() clientOptions.retry must be false or an object.",
      );
    }
    retry = {
      maxRetries: clientOptions.retry.maxRetries,
      baseDelayMs: clientOptions.retry.baseDelayMs,
      maxRetryDelayMs: clientOptions.retry.maxRetryDelayMs,
    };
  }

  return {
    baseUrl: clientOptions.baseUrl,
    timeoutMs: clientOptions.timeoutMs,
    maxResponseBytes: clientOptions.maxResponseBytes,
    retry,
    fetch: clientOptions.fetch,
    clock: clientOptions.clock,
    sleep: clientOptions.sleep,
  };
}

function resolvePaymentClient<TContext>(
  options: CreatePaymosResolversOptions<TContext>,
): PaymosClient {
  if (options.client !== undefined) {
    if (!(options.client instanceof PaymosClient)) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() client must be an instance of PaymosClient.",
      );
    }
    if (!options.client.hasPaymentCredentials) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() client must be configured with Payment API credentials (pk_test_* or pk_live_*).",
      );
    }
    return options.client;
  }

  if (options.apiKey !== undefined || options.apiSecret !== undefined) {
    const transport = pickClientTransportOptions(options.clientOptions);
    const client = new PaymosClient({
      ...transport,
      apiKey: options.apiKey,
      apiSecret: options.apiSecret,
    });
    if (!client.hasPaymentCredentials) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() apiKey must be a Paymos Payment key (pk_test_* or pk_live_*), not a Payout key (rk_*).",
      );
    }
    return client;
  }

  throw new PaymosConfigurationError(
    "createPaymosResolvers() requires either `client` or `apiKey` + `apiSecret` (Payment key pk_*).",
  );
}

function resolvePayoutClient<TContext>(
  options: CreatePaymosResolversOptions<TContext>,
  paymentClient: PaymosClient,
): PaymosClient {
  if (options.payoutClient !== undefined) {
    if (!(options.payoutClient instanceof PaymosClient)) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() payoutClient must be an instance of PaymosClient.",
      );
    }
    if (options.payoutClient === paymentClient) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() with enablePayouts: true requires a dedicated payoutClient separate from the payment client.",
      );
    }
    if (!options.payoutClient.hasPayoutCredentials) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() payoutClient must be configured with Payout API credentials (rk_test_* or rk_live_*).",
      );
    }
    return options.payoutClient;
  }

  if (options.payoutApiKey !== undefined || options.payoutApiSecret !== undefined) {
    const transport = pickClientTransportOptions(options.clientOptions);
    const payoutClient = new PaymosClient({
      ...transport,
      payoutApiKey: options.payoutApiKey,
      payoutApiSecret: options.payoutApiSecret,
    });
    if (!payoutClient.hasPayoutCredentials) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() payoutApiKey must be a Paymos Payout key (rk_test_* or rk_live_*).",
      );
    }
    return payoutClient;
  }

  throw new PaymosConfigurationError(
    "createPaymosResolvers() with enablePayouts: true requires a separate `payoutClient` or `payoutApiKey` + `payoutApiSecret` (rk_test_* / rk_live_*).",
  );
}

function isLoaderLike<V = unknown>(
  value: PaymosLoader<string, V> | unknown,
): value is PaymosLoader<string, V> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { load?: unknown }).load === "function" &&
    typeof (value as { prime?: unknown }).prime === "function"
  );
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AbortSignal).aborted === "boolean" &&
    typeof (value as AbortSignal).addEventListener === "function" &&
    typeof (value as AbortSignal).removeEventListener === "function"
  );
}

function safePrime<K, V>(loader: PaymosLoader<K, V> | undefined, key: K, value: V): void {
  try {
    if (loader && typeof loader.prime === "function") {
      loader.prime(key, value);
    }
  } catch {
    // Cache priming must never turn a committed mutation or successful list read into an error.
  }
}

function defaultGetLoaders<TContext>(context: TContext): PaymosLoaders | undefined {
  if (!context || typeof context !== "object") return undefined;
  const candidate = (context as Partial<PaymosGraphQLContext>).paymosLoaders;
  if (
    candidate &&
    typeof candidate === "object" &&
    isLoaderLike(candidate.invoiceById) &&
    isLoaderLike(candidate.paymentChannelById) &&
    isLoaderLike(candidate.paymentChannelDepositById)
  ) {
    return candidate;
  }
  return undefined;
}

function defaultGetSignal<TContext>(context: TContext): AbortSignal | undefined {
  if (!context || typeof context !== "object") return undefined;
  const candidate = (context as Partial<PaymosGraphQLContext>).paymosSignal;
  if (isAbortSignalLike(candidate)) {
    return candidate;
  }
  return undefined;
}

/**
 * Creates a modular, security-hardened GraphQL resolver map compatible with Apollo Server v4,
 * GraphQL Yoga v5, Envelop, Mercurius, `@graphql-tools/schema`, and raw `graphql-js`.
 *
 * Security guarantees:
 * - `authorize` is **required** at construction (`PaymosConfigurationError` if omitted) and, together
 *   with optional per-tier hooks (`authorizeRefund`, `authorizePayout`, `authorizeSandbox`), runs
 *   BEFORE input validation and BEFORE every root query, mutation, and nested relational resolver.
 * - Refunds (`enableRefunds`), payouts (`enablePayouts`), and sandbox simulations (`enableSandbox`)
 *   are all **disabled by default** and strictly opt-in.
 * - Enabling payouts requires a dedicated `payoutClient` or Payout keypair (`rk_*` + `sk_*`) matching
 *   the payment client's environment.
 * - Enabling sandbox fails closed unless all configured clients use test keys (`pk_test_*` / `rk_test_*`).
 * - All upstream errors are mapped via `mapPaymosErrorToGraphQLError()` to static client-safe
 *   `GraphQLError` instances without forwarding raw upstream bodies, stack traces, `originalError`, or secrets.
 */
export function createPaymosResolvers<TContext = PaymosGraphQLContext>(
  options: CreatePaymosResolversOptions<TContext>,
): PaymosResolvers<TContext> {
  if (!options || typeof options !== "object") {
    throw new PaymosConfigurationError("createPaymosResolvers() options are required.");
  }

  if (typeof options.authorize !== "function") {
    throw new PaymosConfigurationError(
      "createPaymosResolvers() requires an explicit `authorize(action, context, info)` function.",
    );
  }

  const authorize = options.authorize;
  const authorizeRefund = options.authorizeRefund;
  const authorizePayout = options.authorizePayout;
  const authorizeSandbox = options.authorizeSandbox;
  const onError = options.onError;

  for (const [hookName, hookFn] of [
    ["authorizeRefund", authorizeRefund],
    ["authorizePayout", authorizePayout],
    ["authorizeSandbox", authorizeSandbox],
    ["getLoaders", options.getLoaders],
    ["getSignal", options.getSignal],
    ["onError", onError],
  ] as const) {
    if (hookFn !== undefined && typeof hookFn !== "function") {
      throw new PaymosConfigurationError(`createPaymosResolvers() ${hookName} must be a function.`);
    }
  }

  const enableRefunds = options.enableRefunds === true;
  const enablePayouts = options.enablePayouts === true;
  const enableSandbox = options.enableSandbox === true;

  const paymentClient = resolvePaymentClient(options);
  const payoutClient = enablePayouts ? resolvePayoutClient(options, paymentClient) : null;

  if (payoutClient) {
    if (
      paymentClient.keyEnvironment === null ||
      payoutClient.keyEnvironment === null ||
      paymentClient.keyEnvironment !== payoutClient.keyEnvironment
    ) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() payment client and payout client must belong to the same environment (both test or both live).",
      );
    }
  }

  if (enableSandbox) {
    const paymentIsTest = paymentClient.keyEnvironment === "test";
    const payoutIsTest = !payoutClient || payoutClient.keyEnvironment === "test";
    if (!paymentIsTest || !payoutIsTest) {
      throw new PaymosConfigurationError(
        "createPaymosResolvers() enableSandbox: true requires test Paymos API keys (pk_test_* / rk_test_*); live or unverified keys are rejected.",
      );
    }
  }

  const getLoaders = options.getLoaders ?? defaultGetLoaders;
  const getSignal = options.getSignal ?? defaultGetSignal;

  async function runGuarded<TResult>(
    action: PaymosGraphQLAction,
    context: TContext,
    info: GraphQLResolveInfo,
    tierHooks: readonly (PaymosGraphQLAuthorizeFn<TContext> | undefined)[],
    fn: (loaders: PaymosLoaders | undefined, signal: AbortSignal | undefined) => Promise<TResult>,
  ): Promise<TResult> {
    const notifyError = onError
      ? (err: unknown) => {
          onError(err, action);
        }
      : undefined;

    // 1. Enforce mandatory authorization FIRST before input validation or upstream API access.
    //    Returning `false` (or any non-boolean/non-undefined value) or throwing fails closed immediately.
    try {
      const baseVerdict = await authorize(action, context, info);
      if (baseVerdict !== true && baseVerdict !== undefined) {
        throw new GraphQLError("Not authorized to perform this Paymos operation.", {
          extensions: { code: "FORBIDDEN" },
        });
      }
      for (const tierHook of tierHooks) {
        if (tierHook) {
          const verdict = await tierHook(action, context, info);
          if (verdict !== true && verdict !== undefined) {
            throw new GraphQLError("Not authorized to perform this Paymos operation.", {
              extensions: { code: "FORBIDDEN" },
            });
          }
        }
      }
    } catch (authError) {
      throw mapAuthorizationErrorToGraphQLError(authError, notifyError);
    }

    // 2. Execute validation + Paymos API call with fail-fast abort handling and zero raw error/secret leakage.
    try {
      const rawLoaders = getLoaders(context);
      const loaders =
        rawLoaders &&
        typeof rawLoaders === "object" &&
        isLoaderLike(rawLoaders.invoiceById) &&
        isLoaderLike(rawLoaders.paymentChannelById) &&
        isLoaderLike(rawLoaders.paymentChannelDepositById)
          ? rawLoaders
          : undefined;
      const rawSignal = getSignal(context);
      const signal = isAbortSignalLike(rawSignal) ? rawSignal : undefined;
      if (signal?.aborted) {
        const abortErr = new Error("The operation was aborted.");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      return await fn(loaders, signal);
    } catch (error) {
      throw mapPaymosErrorToGraphQLError(error, notifyError);
    }
  }

  function callOpts(signal: AbortSignal | undefined) {
    return signal !== undefined ? { signal } : undefined;
  }

  // -------------------------------------------------------------------------
  // Base Query Resolvers
  // -------------------------------------------------------------------------

  const Query: PaymosFieldResolverMap<TContext> = {
    paymosServerTime: (_parent, _args, context, info) =>
      runGuarded(
        { fieldName: "paymosServerTime", parentType: "Query", operation: "query", scope: "payment" },
        context,
        info,
        [],
        async (_loaders, signal) => mapServerTime(await paymentClient.getTime(callOpts(signal))),
      ),

    paymosInvoice: (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        { fieldName: "paymosInvoice", parentType: "Query", operation: "query", scope: "payment" },
        context,
        info,
        [],
        async (loaders, signal) => {
          const invoiceId = validatePrefixedId(args?.id, "inv", "id");
          const invoice = loaders
            ? await loaders.invoiceById.load(invoiceId, callOpts(signal))
            : await paymentClient.getInvoice(invoiceId, callOpts(signal));
          return mapInvoice(invoice);
        },
      ),

    paymosInvoices: (_parent, args: { filter?: Record<string, unknown> | null }, context, info) =>
      runGuarded(
        { fieldName: "paymosInvoices", parentType: "Query", operation: "query", scope: "payment" },
        context,
        info,
        [],
        async (_loaders, signal) => {
          const filter = args?.filter;
          const params: ListInvoicesParams = {};
          if (filter !== undefined && filter !== null) {
            if (filter.projectId !== undefined && filter.projectId !== null) {
              params.project_id = validatePrefixedId(filter.projectId, "prj", "projectId");
            }
            if (filter.limit !== undefined && filter.limit !== null) {
              params.limit = validatePaginationLimit(filter.limit);
            }
            if (filter.cursor !== undefined && filter.cursor !== null) {
              params.cursor = validateCursor(filter.cursor);
            }
            if (filter.statuses !== undefined && filter.statuses !== null) {
              params.status = validateInvoiceStatuses(filter.statuses);
            }
            if (filter.externalOrderId !== undefined && filter.externalOrderId !== null) {
              params.external_order_id = validateBoundedUtf8Text(
                filter.externalOrderId,
                "externalOrderId",
                128,
              );
            }
            if (filter.createdFrom !== undefined && filter.createdFrom !== null) {
              params.created_from = validateUnixTimestamp(filter.createdFrom, "createdFrom");
            }
            if (filter.createdTo !== undefined && filter.createdTo !== null) {
              params.created_to = validateUnixTimestamp(filter.createdTo, "createdTo");
            }
            if (
              params.created_from !== undefined &&
              params.created_to !== undefined &&
              params.created_from >= params.created_to
            ) {
              throw new PaymosValidationError(
                "createdTo must be greater than createdFrom.",
                "createdTo",
              );
            }
          }
          return mapInvoiceConnection(await paymentClient.listInvoices(params, callOpts(signal)));
        },
      ),

    paymosPaymentChannel: (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        {
          fieldName: "paymosPaymentChannel",
          parentType: "Query",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const channelId = validatePrefixedId(args?.id, "pc", "id");
          const channel = loaders
            ? await loaders.paymentChannelById.load(channelId, callOpts(signal))
            : await paymentClient.getPaymentChannel(channelId, callOpts(signal));
          return mapPaymentChannel(channel);
        },
      ),

    paymosPaymentChannels: (
      _parent,
      args: { filter?: Record<string, unknown> | null },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "paymosPaymentChannels",
          parentType: "Query",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const filter = args?.filter;
          const params: ListPaymentChannelsParams = {};
          if (filter !== undefined && filter !== null) {
            if (filter.projectId !== undefined && filter.projectId !== null) {
              params.project_id = validatePrefixedId(filter.projectId, "prj", "projectId");
            }
            if (filter.externalId !== undefined && filter.externalId !== null) {
              params.external_id = validateBoundedUtf8Text(filter.externalId, "externalId", 128);
            }
            if (filter.statuses !== undefined && filter.statuses !== null) {
              params.status = validatePaymentChannelStatuses(filter.statuses);
            }
            if (filter.limit !== undefined && filter.limit !== null) {
              params.limit = validatePaginationLimit(filter.limit);
            }
            if (filter.cursor !== undefined && filter.cursor !== null) {
              params.cursor = validateCursor(filter.cursor);
            }
          }
          const page = await paymentClient.listPaymentChannels(params, callOpts(signal));
          if (loaders) {
            for (const item of page.items) {
              safePrime(loaders.paymentChannelById, item.id, item);
            }
          }
          return mapPaymentChannelConnection(page);
        },
      ),

    paymosPaymentChannelDeposit: (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        {
          fieldName: "paymosPaymentChannelDeposit",
          parentType: "Query",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const depositId = validatePrefixedId(args?.id, "pcd", "id");
          const deposit = loaders
            ? await loaders.paymentChannelDepositById.load(depositId, callOpts(signal))
            : await paymentClient.getPaymentChannelDeposit(depositId, callOpts(signal));
          return mapPaymentChannelDeposit(deposit);
        },
      ),

    paymosPaymentChannelDeposits: (
      _parent,
      args: { filter?: Record<string, unknown> | null },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "paymosPaymentChannelDeposits",
          parentType: "Query",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const filter = args?.filter;
          const params: ReadPaymentChannelDepositsParams = {};
          if (filter !== undefined && filter !== null) {
            if (filter.projectId !== undefined && filter.projectId !== null) {
              params.project_id = validatePrefixedId(filter.projectId, "prj", "projectId");
            }
            if (filter.paymentChannelId !== undefined && filter.paymentChannelId !== null) {
              params.payment_channel_id = validatePrefixedId(
                filter.paymentChannelId,
                "pc",
                "paymentChannelId",
              );
            }
            if (filter.confirmedFrom !== undefined && filter.confirmedFrom !== null) {
              params.confirmed_from = validateUnixTimestamp(filter.confirmedFrom, "confirmedFrom");
            }
            if (filter.limit !== undefined && filter.limit !== null) {
              params.limit = validatePaginationLimit(filter.limit);
            }
            if (filter.cursor !== undefined && filter.cursor !== null) {
              params.cursor = validateCursor(filter.cursor);
            }
          }
          const page = await paymentClient.readPaymentChannelDeposits(params, callOpts(signal));
          if (loaders) {
            for (const item of page.items) {
              safePrime(loaders.paymentChannelDepositById, item.id, item);
            }
          }
          return mapDepositFeed(page);
        },
      ),
  };

  // -------------------------------------------------------------------------
  // Base Mutation Resolvers
  // -------------------------------------------------------------------------

  const Mutation: PaymosFieldResolverMap<TContext> = {
    createPaymosInvoice: (_parent, args: { input?: Record<string, unknown> }, context, info) =>
      runGuarded(
        {
          fieldName: "createPaymosInvoice",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Invoice input is required.", "input");
          }
          const projectId = validatePrefixedId(input.projectId, "prj", "projectId");
          const amount = validatePositiveAmount(input.amount, "amount");
          const currency = validateCurrency(input.currency, "currency");
          const externalOrderId = validateBoundedUtf8Text(
            input.externalOrderId,
            "externalOrderId",
            128,
          );

          const params: CreateInvoiceParams = {
            project_id: projectId,
            amount,
            currency,
            external_order_id: externalOrderId,
          };

          if (input.network !== undefined && input.network !== null) {
            const network = validateDepositNetwork(input.network, "network");
            if (!isPaymosCryptoAsset(currency)) {
              throw new PaymosValidationError(
                "network is only allowed for crypto currencies (USDT, USDC, USD1, DAI, XAUT); omit network when pricing in fiat.",
                "network",
              );
            }
            params.network = network;
          }

          if (input.customerFeePercent !== undefined && input.customerFeePercent !== null) {
            const feePct = input.customerFeePercent;
            if (typeof feePct !== "number" || !Number.isInteger(feePct) || feePct < 0 || feePct > 100) {
              throw new PaymosValidationError(
                "customerFeePercent must be an integer between 0 and 100.",
                "customerFeePercent",
              );
            }
            params.customer_fee_percent = feePct;
          }

          if (input.clientId !== undefined && input.clientId !== null) {
            params.client_id = validateBoundedUtf8Text(input.clientId, "clientId", 200);
          }

          if (input.products !== undefined) {
            if (input.products === null) {
              params.products = null;
            } else if (Array.isArray(input.products)) {
              if (input.products.length < 1 || input.products.length > 50) {
                throw new PaymosValidationError(
                  "products must contain between 1 and 50 items when provided.",
                  "products",
                );
              }
              const mappedProducts: InvoiceProduct[] = input.products.map((rawItem, idx) => {
                if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
                  throw new PaymosValidationError(
                    `products[${idx}] must be a valid product object.`,
                    "products",
                  );
                }
                const item = rawItem as Record<string, unknown>;
                const title = validateBoundedUtf8Text(item.title, "products.title", 200);
                const quantity = item.quantity;
                if (
                  typeof quantity !== "number" ||
                  !Number.isInteger(quantity) ||
                  quantity < 1 ||
                  quantity > 2_147_483_647
                ) {
                  throw new PaymosValidationError(
                    "Product quantity must be a positive 32-bit integer.",
                    "products.quantity",
                  );
                }
                const unitAmount = validateNonNegativeAmount(item.unitAmount, "products.unitAmount");
                const product: InvoiceProduct = {
                  title,
                  quantity,
                  unit_amount: unitAmount,
                };
                if (item.description !== undefined && item.description !== null) {
                  product.description = validateProductDescription(
                    item.description,
                    "products.description",
                  );
                }
                return product;
              });
              params.products = mappedProducts;
            } else {
              throw new PaymosValidationError("products must be a list or null.", "products");
            }
          }

          const invoice = await paymentClient.createInvoice(params, callOpts(signal));
          safePrime(loaders?.invoiceById, invoice.invoice_id, invoice);
          return mapInvoice(invoice);
        },
      ),

    cancelPaymosInvoice: (_parent, args: { input?: Record<string, unknown> }, context, info) =>
      runGuarded(
        {
          fieldName: "cancelPaymosInvoice",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Cancel invoice input is required.", "input");
          }
          const invoiceId = validatePrefixedId(input.invoiceId, "inv", "invoiceId");
          const reason = validateBoundedUtf8Text(input.reason, "reason", 500);
          const invoice = await paymentClient.cancelInvoice(invoiceId, reason, callOpts(signal));
          safePrime(loaders?.invoiceById, invoice.invoice_id, invoice);
          return mapInvoice(invoice);
        },
      ),

    confirmPaymosInvoicePayment: (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "confirmPaymosInvoicePayment",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Confirm invoice payment input is required.", "input");
          }
          const invoiceId = validatePrefixedId(input.invoiceId, "inv", "invoiceId");
          const currency = validateCryptoAsset(input.currency, "currency");
          const network = validateDepositNetwork(input.network, "network");
          const invoice = await paymentClient.confirmInvoicePayment(
            invoiceId,
            { currency, network },
            callOpts(signal),
          );
          safePrime(loaders?.invoiceById, invoice.invoice_id, invoice);
          return mapInvoice(invoice);
        },
      ),

    createPaymosPaymentChannel: (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "createPaymosPaymentChannel",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Payment channel input is required.", "input");
          }
          const projectId = validatePrefixedId(input.projectId, "prj", "projectId");
          const externalId = validateBoundedUtf8Text(input.externalId, "externalId", 128);
          const channel = await paymentClient.createPaymentChannel(
            { project_id: projectId, external_id: externalId },
            callOpts(signal),
          );
          safePrime(loaders?.paymentChannelById, channel.id, channel);
          return mapPaymentChannel(channel);
        },
      ),

    blockPaymosPaymentChannel: (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        {
          fieldName: "blockPaymosPaymentChannel",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const channelId = validatePrefixedId(args?.id, "pc", "id");
          const channel = await paymentClient.blockPaymentChannel(channelId, callOpts(signal));
          safePrime(loaders?.paymentChannelById, channel.id, channel);
          return mapPaymentChannel(channel);
        },
      ),

    unblockPaymosPaymentChannel: (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        {
          fieldName: "unblockPaymosPaymentChannel",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          const channelId = validatePrefixedId(args?.id, "pc", "id");
          const channel = await paymentClient.unblockPaymentChannel(channelId, callOpts(signal));
          safePrime(loaders?.paymentChannelById, channel.id, channel);
          return mapPaymentChannel(channel);
        },
      ),
  };

  // -------------------------------------------------------------------------
  // Base Nested Field Resolvers (N+1-free via Request-Scoped PaymosLoaders)
  // -------------------------------------------------------------------------

  const PaymosPaymentChannelDeposit: PaymosFieldResolverMap<TContext> = {
    paymentChannel: (parent: GraphQLPaymentChannelDeposit, _args, context, info) =>
      runGuarded(
        {
          fieldName: "paymentChannel",
          parentType: "PaymosPaymentChannelDeposit",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          if (!parent || typeof parent.paymentChannelId !== "string" || parent.paymentChannelId === "") {
            return null;
          }
          const channelId = validatePrefixedId(parent.paymentChannelId, "pc", "paymentChannelId");
          const channel = loaders
            ? await loaders.paymentChannelById.load(channelId, callOpts(signal))
            : await paymentClient.getPaymentChannel(channelId, callOpts(signal));
          return mapPaymentChannel(channel);
        },
      ),
  };

  const PaymosInvoiceListItem: PaymosFieldResolverMap<TContext> = {
    invoice: (parent: GraphQLInvoiceListItem, _args, context, info) =>
      runGuarded(
        {
          fieldName: "invoice",
          parentType: "PaymosInvoiceListItem",
          operation: "query",
          scope: "payment",
        },
        context,
        info,
        [],
        async (loaders, signal) => {
          if (!parent || typeof parent.invoiceId !== "string" || parent.invoiceId === "") {
            return null;
          }
          const invoiceId = validatePrefixedId(parent.invoiceId, "inv", "invoiceId");
          const invoice = loaders
            ? await loaders.invoiceById.load(invoiceId, callOpts(signal))
            : await paymentClient.getInvoice(invoiceId, callOpts(signal));
          return mapInvoice(invoice);
        },
      ),
  };

  // -------------------------------------------------------------------------
  // Opt-In Refunds Resolvers (`enableRefunds: true`, Payment key pk_*)
  // -------------------------------------------------------------------------

  let PaymosRefund: PaymosFieldResolverMap<TContext> | undefined;

  if (enableRefunds) {
    Query.paymosRefund = (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        { fieldName: "paymosRefund", parentType: "Query", operation: "query", scope: "refund" },
        context,
        info,
        [authorizeRefund],
        async (loaders, signal) => {
          const refundId = validatePrefixedId(args?.id, "wdr", "id");
          const refund = isLoaderLike(loaders?.refundById)
            ? await loaders.refundById.load(refundId, callOpts(signal))
            : await paymentClient.getRefund(refundId, callOpts(signal));
          return mapRefund(refund);
        },
      );

    Query.paymosRefunds = (
      _parent,
      args: { filter?: Record<string, unknown> | null },
      context,
      info,
    ) =>
      runGuarded(
        { fieldName: "paymosRefunds", parentType: "Query", operation: "query", scope: "refund" },
        context,
        info,
        [authorizeRefund],
        async (loaders, signal) => {
          const filter = args?.filter;
          const params: ListRefundsParams = {};
          if (filter !== undefined && filter !== null) {
            if (filter.invoiceId !== undefined && filter.invoiceId !== null) {
              params.invoice_id = validatePrefixedId(filter.invoiceId, "inv", "invoiceId");
            }
            if (filter.statuses !== undefined && filter.statuses !== null) {
              params.status = validateRefundStatuses(filter.statuses);
            }
            if (filter.createdFrom !== undefined && filter.createdFrom !== null) {
              params.created_from = validateRfc3339Timestamp(filter.createdFrom, "createdFrom");
            }
            if (filter.createdTo !== undefined && filter.createdTo !== null) {
              params.created_to = validateRfc3339Timestamp(filter.createdTo, "createdTo");
            }
            if (
              params.created_from !== undefined &&
              params.created_to !== undefined &&
              Date.parse(params.created_from) >= Date.parse(params.created_to)
            ) {
              throw new PaymosValidationError(
                "createdTo must be later than createdFrom.",
                "createdTo",
              );
            }
            if (filter.cursor !== undefined && filter.cursor !== null) {
              params.cursor = validateCursor(filter.cursor);
            }
            if (filter.limit !== undefined && filter.limit !== null) {
              params.limit = validatePaginationLimit(filter.limit);
            }
          }
          const page = await paymentClient.listRefunds(params, callOpts(signal));
          if (loaders?.refundById) {
            for (const item of page.items) {
              safePrime(loaders.refundById, item.withdrawal_id, item);
            }
          }
          return mapRefundConnection(page);
        },
      );

    Mutation.createPaymosRefund = (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "createPaymosRefund",
          parentType: "Mutation",
          operation: "mutation",
          scope: "refund",
        },
        context,
        info,
        [authorizeRefund],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Refund input is required.", "input");
          }
          for (const forbidden of [
            "amount",
            "currency",
            "network",
            "destinationAddress",
            "destination_address",
            "address",
            "parts",
          ]) {
            if (input[forbidden] !== undefined) {
              throw new PaymosValidationError(
                "Refund amounts and destinations are server-calculated and cannot be specified by clients.",
                forbidden,
              );
            }
          }
          const invoiceId = validatePrefixedId(input.invoiceId, "inv", "invoiceId");
          const mode = validateRefundMode(input.mode);
          const externalOrderId = validateBoundedUtf8Text(
            input.externalOrderId,
            "externalOrderId",
            200,
          );
          const refund = await paymentClient.createRefund(
            { invoice_id: invoiceId, mode, external_order_id: externalOrderId },
            callOpts(signal),
          );
          safePrime(loaders?.refundById, refund.withdrawal_id, refund);
          return mapRefund(refund);
        },
      );

    PaymosRefund = {
      invoice: (parent: GraphQLRefund, _args, context, info) =>
        runGuarded(
          {
            fieldName: "invoice",
            parentType: "PaymosRefund",
            operation: "query",
            scope: "refund",
          },
          context,
          info,
          [authorizeRefund],
          async (loaders, signal) => {
            if (!parent || typeof parent.invoiceId !== "string" || parent.invoiceId === "") {
              return null;
            }
            const invoiceId = validatePrefixedId(parent.invoiceId, "inv", "invoiceId");
            const invoice = loaders
              ? await loaders.invoiceById.load(invoiceId, callOpts(signal))
              : await paymentClient.getInvoice(invoiceId, callOpts(signal));
            return mapInvoice(invoice);
          },
        ),
    };
  }

  // -------------------------------------------------------------------------
  // Opt-In Payouts & Balances Resolvers (`enablePayouts: true`, Payout key rk_*)
  // -------------------------------------------------------------------------

  let PaymosWithdrawalListItem: PaymosFieldResolverMap<TContext> | undefined;

  if (enablePayouts && payoutClient) {
    Query.paymosBalances = (_parent, _args, context, info) =>
      runGuarded(
        { fieldName: "paymosBalances", parentType: "Query", operation: "query", scope: "payout" },
        context,
        info,
        [authorizePayout],
        async (_loaders, signal) => {
          const balances = await payoutClient.getBalances(callOpts(signal));
          return balances.map(mapBalance);
        },
      );

    Query.paymosWithdrawal = (_parent, args: { id?: unknown }, context, info) =>
      runGuarded(
        { fieldName: "paymosWithdrawal", parentType: "Query", operation: "query", scope: "payout" },
        context,
        info,
        [authorizePayout],
        async (loaders, signal) => {
          const withdrawalId = validatePrefixedId(args?.id, "wdr", "id");
          const withdrawal = isLoaderLike(loaders?.withdrawalById)
            ? await loaders.withdrawalById.load(withdrawalId, callOpts(signal))
            : await payoutClient.getWithdrawal(withdrawalId, callOpts(signal));
          return mapWithdrawal(withdrawal);
        },
      );

    Query.paymosWithdrawals = (
      _parent,
      args: { filter?: Record<string, unknown> | null },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "paymosWithdrawals",
          parentType: "Query",
          operation: "query",
          scope: "payout",
        },
        context,
        info,
        [authorizePayout],
        async (_loaders, signal) => {
          const filter = args?.filter;
          const params: ListWithdrawalsParams = {};
          if (filter !== undefined && filter !== null) {
            if (filter.limit !== undefined && filter.limit !== null) {
              params.limit = validatePaginationLimit(filter.limit);
            }
            if (filter.cursor !== undefined && filter.cursor !== null) {
              params.cursor = validateCursor(filter.cursor);
            }
            if (filter.statuses !== undefined && filter.statuses !== null) {
              params.status = validateWithdrawalStatuses(filter.statuses);
            }
            if (filter.externalOrderId !== undefined && filter.externalOrderId !== null) {
              params.external_order_id = validateBoundedUtf8Text(
                filter.externalOrderId,
                "externalOrderId",
                200,
              );
            }
            if (filter.createdFrom !== undefined && filter.createdFrom !== null) {
              params.created_from = validateUnixTimestamp(filter.createdFrom, "createdFrom");
            }
            if (filter.createdTo !== undefined && filter.createdTo !== null) {
              params.created_to = validateUnixTimestamp(filter.createdTo, "createdTo");
            }
            if (
              params.created_from !== undefined &&
              params.created_to !== undefined &&
              params.created_from >= params.created_to
            ) {
              throw new PaymosValidationError(
                "createdTo must be greater than createdFrom.",
                "createdTo",
              );
            }
          }
          return mapWithdrawalConnection(
            await payoutClient.listWithdrawals(params, callOpts(signal)),
          );
        },
      );

    Mutation.createPaymosWithdrawal = (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "createPaymosWithdrawal",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payout",
        },
        context,
        info,
        [authorizePayout],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Withdrawal input is required.", "input");
          }
          const destinationAddress = validateWalletAddress(
            input.destinationAddress,
            "destinationAddress",
          );
          const network = validateWithdrawalNetwork(input.network, "network");
          const currency = validateCryptoAsset(input.currency, "currency");
          const amount = validatePositiveAmount(input.amount, "amount");
          const externalOrderId = validateBoundedUtf8Text(
            input.externalOrderId,
            "externalOrderId",
            200,
          );
          const withdrawal = await payoutClient.createWithdrawal(
            {
              destination_address: destinationAddress,
              network,
              currency,
              amount,
              external_order_id: externalOrderId,
            },
            callOpts(signal),
          );
          safePrime(loaders?.withdrawalById, withdrawal.withdrawal_id, withdrawal);
          return mapWithdrawal(withdrawal);
        },
      );

    Mutation.cancelPaymosWithdrawal = (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "cancelPaymosWithdrawal",
          parentType: "Mutation",
          operation: "mutation",
          scope: "payout",
        },
        context,
        info,
        [authorizePayout],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Cancel withdrawal input is required.", "input");
          }
          const withdrawalId = validatePrefixedId(input.withdrawalId, "wdr", "withdrawalId");
          const reason = validateBoundedUtf8Text(input.reason, "reason", 500);
          const withdrawal = await payoutClient.cancelWithdrawal(
            withdrawalId,
            reason,
            callOpts(signal),
          );
          safePrime(loaders?.withdrawalById, withdrawal.withdrawal_id, withdrawal);
          return mapWithdrawal(withdrawal);
        },
      );

    PaymosWithdrawalListItem = {
      withdrawal: (parent: GraphQLWithdrawalListItem, _args, context, info) =>
        runGuarded(
          {
            fieldName: "withdrawal",
            parentType: "PaymosWithdrawalListItem",
            operation: "query",
            scope: "payout",
          },
          context,
          info,
          [authorizePayout],
          async (loaders, signal) => {
            if (!parent || typeof parent.withdrawalId !== "string" || parent.withdrawalId === "") {
              return null;
            }
            const withdrawalId = validatePrefixedId(parent.withdrawalId, "wdr", "withdrawalId");
            const withdrawal = isLoaderLike(loaders?.withdrawalById)
              ? await loaders.withdrawalById.load(withdrawalId, callOpts(signal))
              : await payoutClient.getWithdrawal(withdrawalId, callOpts(signal));
            return mapWithdrawal(withdrawal);
          },
        ),
    };
  }

  // -------------------------------------------------------------------------
  // Opt-In Sandbox Simulation Mutations (`enableSandbox: true`, test keys ONLY)
  // -------------------------------------------------------------------------

  if (enableSandbox) {
    Mutation.simulatePaymosInvoicePayment = (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "simulatePaymosInvoicePayment",
          parentType: "Mutation",
          operation: "mutation",
          scope: "sandbox",
        },
        context,
        info,
        [authorizeSandbox],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Simulate invoice payment input is required.", "input");
          }
          const invoiceId = validatePrefixedId(input.invoiceId, "inv", "invoiceId");
          const stage = validateSimulateInvoiceStage(input.stage);
          const invoice = await paymentClient.simulateInvoicePayment(
            invoiceId,
            stage,
            callOpts(signal),
          );
          safePrime(loaders?.invoiceById, invoice.invoice_id, invoice);
          return mapInvoice(invoice);
        },
      );

    Mutation.simulatePaymosPaymentChannelDeposit = (
      _parent,
      args: { input?: Record<string, unknown> },
      context,
      info,
    ) =>
      runGuarded(
        {
          fieldName: "simulatePaymosPaymentChannelDeposit",
          parentType: "Mutation",
          operation: "mutation",
          scope: "sandbox",
        },
        context,
        info,
        [authorizeSandbox],
        async (loaders, signal) => {
          const input = args?.input;
          if (!input || typeof input !== "object") {
            throw new PaymosValidationError("Simulate deposit input is required.", "input");
          }
          const channelId = validatePrefixedId(input.paymentChannelId, "pc", "paymentChannelId");
          const amount = validatePositiveAmount(input.amount, "amount");
          const currency = validateCryptoAsset(input.currency, "currency");
          const network = validateDepositNetwork(input.network, "network");
          const params: SimulatePaymentChannelDepositParams = {
            amount,
            currency,
            network,
            ...(input.stage !== undefined && input.stage !== null
              ? { stage: validateSimulateDepositStage(input.stage) }
              : {}),
          };
          const deposit = await paymentClient.simulatePaymentChannelDeposit(
            channelId,
            params,
            callOpts(signal),
          );
          safePrime(loaders?.paymentChannelDepositById, deposit.id, deposit);
          return mapPaymentChannelDeposit(deposit);
        },
      );

    if (enableRefunds) {
      Mutation.simulatePaymosRefund = (
        _parent,
        args: { input?: Record<string, unknown> },
        context,
        info,
      ) =>
        runGuarded(
          {
            fieldName: "simulatePaymosRefund",
            parentType: "Mutation",
            operation: "mutation",
            scope: "sandbox",
          },
          context,
          info,
          [authorizeRefund, authorizeSandbox],
          async (loaders, signal) => {
            const input = args?.input;
            if (!input || typeof input !== "object") {
              throw new PaymosValidationError("Simulate refund input is required.", "input");
            }
            const refundId = validatePrefixedId(input.refundId, "wdr", "refundId");
            const status = validateSimulateRefundStatus(input.status);
            const refund = await paymentClient.simulateRefund(refundId, status, callOpts(signal));
            safePrime(loaders?.refundById, refund.withdrawal_id, refund);
            return mapRefund(refund);
          },
        );
    }

    if (enablePayouts && payoutClient) {
      Mutation.simulatePaymosWithdrawalCompletion = (
        _parent,
        args: { input?: Record<string, unknown> },
        context,
        info,
      ) =>
        runGuarded(
          {
            fieldName: "simulatePaymosWithdrawalCompletion",
            parentType: "Mutation",
            operation: "mutation",
            scope: "sandbox",
          },
          context,
          info,
          [authorizePayout, authorizeSandbox],
          async (loaders, signal) => {
            const input = args?.input;
            if (!input || typeof input !== "object") {
              throw new PaymosValidationError(
                "Simulate withdrawal completion input is required.",
                "input",
              );
            }
            const withdrawalId = validatePrefixedId(input.withdrawalId, "wdr", "withdrawalId");
            const withdrawal = await payoutClient.simulateWithdrawalCompletion(
              withdrawalId,
              callOpts(signal),
            );
            safePrime(loaders?.withdrawalById, withdrawal.withdrawal_id, withdrawal);
            return mapWithdrawal(withdrawal);
          },
        );
    }
  }

  const resolverMap: Record<string, PaymosFieldResolverMap<TContext>> = {
    Query,
    Mutation,
    PaymosPaymentChannelDeposit,
    PaymosInvoiceListItem,
  };
  if (PaymosRefund) {
    resolverMap.PaymosRefund = PaymosRefund;
  }
  if (PaymosWithdrawalListItem) {
    resolverMap.PaymosWithdrawalListItem = PaymosWithdrawalListItem;
  }

  return resolverMap as PaymosResolvers<TContext>;
}
