import {
  MAX_PAYMOS_UNIX_TIMESTAMP,
  PAYMOS_CRYPTO_ASSETS,
  PAYMOS_CURRENCIES,
  PAYMOS_DEPOSIT_NETWORKS,
  PAYMOS_INVOICE_STATUSES,
  PAYMOS_PAYMENT_CHANNEL_STATUSES,
  PAYMOS_REFUND_MODES,
  PAYMOS_REFUND_STATUSES,
  PAYMOS_SIMULATE_DEPOSIT_STAGES,
  PAYMOS_SIMULATE_INVOICE_STAGES,
  PAYMOS_SIMULATE_REFUND_STATUSES,
  PAYMOS_WITHDRAWAL_NETWORKS,
  PAYMOS_WITHDRAWAL_STATUSES,
  isPaymosCryptoAsset,
  isPaymosCurrency,
  isPaymosDepositNetwork,
  isPaymosDepositOnlyNetwork,
  isPaymosWithdrawalNetwork,
  type PaymosCryptoAsset,
  type PaymosCurrency,
  type PaymosDepositNetwork,
  type PaymosInvoiceStatus,
  type PaymosPaymentChannelStatus,
  type PaymosRefundMode,
  type PaymosRefundStatus,
  type PaymosSimulateDepositStage,
  type PaymosSimulateInvoiceStage,
  type PaymosSimulateRefundStatus,
  type PaymosWithdrawalNetwork,
  type PaymosWithdrawalStatus,
} from "./constants.js";
import { PaymosValidationError } from "./errors.js";
import { countUnicodeScalars, isWellFormedUtf8String } from "./utf8.js";

const DECIMAL_AMOUNT_RE = /^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/;
const NON_ZERO_DIGIT_RE = /[1-9]/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/;
const MULTILINE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const PRINTABLE_ASCII_NO_SPACE_RE = /^[\x21-\x7e]+$/;
const MAX_CURSOR_LENGTH = 1_024;
const MAX_RFC3339_LENGTH = 64;
const RFC3339_TIMESTAMP_RE =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]{1,9})?(?:([Zz])|([+-])([0-9]{2}):([0-9]{2}))$/;

const INVOICE_STATUS_SET: ReadonlySet<string> = new Set(PAYMOS_INVOICE_STATUSES);
const CHANNEL_STATUS_SET: ReadonlySet<string> = new Set(PAYMOS_PAYMENT_CHANNEL_STATUSES);
const REFUND_STATUS_SET: ReadonlySet<string> = new Set(PAYMOS_REFUND_STATUSES);
const REFUND_MODE_SET: ReadonlySet<string> = new Set(PAYMOS_REFUND_MODES);
const WITHDRAWAL_STATUS_SET: ReadonlySet<string> = new Set(PAYMOS_WITHDRAWAL_STATUSES);
const SIMULATE_INVOICE_STAGE_SET: ReadonlySet<string> = new Set(PAYMOS_SIMULATE_INVOICE_STAGES);
const SIMULATE_DEPOSIT_STAGE_SET: ReadonlySet<string> = new Set(PAYMOS_SIMULATE_DEPOSIT_STAGES);
const SIMULATE_REFUND_STATUS_SET: ReadonlySet<string> = new Set(PAYMOS_SIMULATE_REFUND_STATUSES);

function daysInUtcMonth(year: number, month: number): number {
  switch (month) {
    case 2: {
      const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
      return isLeap ? 29 : 28;
    }
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function isValidRfc3339Timestamp(value: string): boolean {
  if (value.length === 0 || value.length > MAX_RFC3339_LENGTH) return false;
  const match = RFC3339_TIMESTAMP_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInUtcMonth(year, month)) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;

  if (match[7] === undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour < 0 || offsetHour > 23 || offsetMinute < 0 || offsetMinute > 59) {
      return false;
    }
  }

  return !Number.isNaN(Date.parse(value));
}

export function validatePrefixedId(
  value: unknown,
  prefix: "prj" | "inv" | "wdr" | "pc" | "pcd",
  field: string,
): string {
  if (typeof value !== "string") {
    throw new PaymosValidationError(
      `${field} must start with '${prefix}_' followed by 1 to 64 URL-safe identifier characters.`,
      field,
    );
  }
  const pattern = new RegExp(`^${prefix}_[A-Za-z0-9_-]{1,64}$`);
  if (!pattern.test(value)) {
    throw new PaymosValidationError(
      `${field} must start with '${prefix}_' followed by 1 to 64 URL-safe identifier characters.`,
      field,
    );
  }
  return value;
}

export function validateBoundedUtf8Text(
  value: unknown,
  field: string,
  maxScalars: number,
  allowMultiline = false,
): string {
  if (typeof value !== "string") {
    throw new PaymosValidationError(`${field} must be a non-empty string.`, field);
  }
  if (!isWellFormedUtf8String(value)) {
    throw new PaymosValidationError(
      `${field} must be valid UTF-8 without lone surrogate code units.`,
      field,
    );
  }
  const disallowed = allowMultiline ? MULTILINE_CONTROL_CHARS_RE : CONTROL_CHARS_RE;
  if (disallowed.test(value)) {
    throw new PaymosValidationError(`${field} must not contain control characters.`, field);
  }
  if (value.trim().length === 0) {
    throw new PaymosValidationError(`${field} must not be empty or whitespace-only.`, field);
  }
  if (countUnicodeScalars(value) > maxScalars) {
    throw new PaymosValidationError(`${field} must be at most ${maxScalars} characters.`, field);
  }
  return value.trim();
}

export function validateProductDescription(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new PaymosValidationError(`${field} must be a string.`, field);
  }
  if (!isWellFormedUtf8String(value) || MULTILINE_CONTROL_CHARS_RE.test(value)) {
    throw new PaymosValidationError(
      `${field} must be valid UTF-8 without disallowed control characters.`,
      field,
    );
  }
  if (countUnicodeScalars(value) > 2_500) {
    throw new PaymosValidationError(`${field} exceeds the maximum allowed length.`, field);
  }
  if (countUnicodeScalars(value.trim()) > 2_000) {
    throw new PaymosValidationError(`${field} must be at most 2000 characters.`, field);
  }
  return value;
}

export function validatePositiveAmount(value: unknown, field: string): string {
  if (typeof value !== "string" || !DECIMAL_AMOUNT_RE.test(value) || !NON_ZERO_DIGIT_RE.test(value)) {
    throw new PaymosValidationError(
      `${field} must be a positive canonical decimal string (for example "10.00").`,
      field,
    );
  }
  return value;
}

export function validateNonNegativeAmount(value: unknown, field: string): string {
  if (typeof value !== "string" || !DECIMAL_AMOUNT_RE.test(value)) {
    throw new PaymosValidationError(
      `${field} must be a non-negative canonical decimal string (for example "0.00" or "24.50").`,
      field,
    );
  }
  return value;
}

export function validateCurrency(value: unknown, field = "currency"): PaymosCurrency {
  if (typeof value !== "string" || !isPaymosCurrency(value)) {
    throw new PaymosValidationError(
      `${field} must be one of the ${PAYMOS_CURRENCIES.length} supported Paymos currencies.`,
      field,
    );
  }
  return value;
}

export function validateCryptoAsset(value: unknown, field = "currency"): PaymosCryptoAsset {
  if (typeof value !== "string" || !isPaymosCryptoAsset(value)) {
    throw new PaymosValidationError(
      `${field} must be one of the accepted Paymos assets (${PAYMOS_CRYPTO_ASSETS.join(", ")}).`,
      field,
    );
  }
  return value;
}

export function validateDepositNetwork(value: unknown, field = "network"): PaymosDepositNetwork {
  if (typeof value !== "string" || !isPaymosDepositNetwork(value)) {
    throw new PaymosValidationError(
      `${field} must be one of the ${PAYMOS_DEPOSIT_NETWORKS.length} supported deposit networks.`,
      field,
    );
  }
  return value;
}

export function validateWithdrawalNetwork(
  value: unknown,
  field = "network",
): PaymosWithdrawalNetwork {
  if (typeof value !== "string") {
    throw new PaymosValidationError(
      `${field} must be one of the ${PAYMOS_WITHDRAWAL_NETWORKS.length} supported withdrawal networks.`,
      field,
    );
  }
  if (isPaymosDepositOnlyNetwork(value)) {
    throw new PaymosValidationError(
      `${field} is deposit-only on Paymos (NEAR and SUI cannot be used for withdrawals).`,
      field,
    );
  }
  if (!isPaymosWithdrawalNetwork(value)) {
    throw new PaymosValidationError(
      `${field} must be one of the ${PAYMOS_WITHDRAWAL_NETWORKS.length} supported withdrawal networks.`,
      field,
    );
  }
  return value;
}

export function validatePaginationLimit(value: unknown, field = "limit"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new PaymosValidationError(`${field} must be an integer between 1 and 100.`, field);
  }
  return value;
}

export function validateCursor(value: unknown, field = "cursor"): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_CURSOR_LENGTH ||
    !isWellFormedUtf8String(value) ||
    CONTROL_CHARS_RE.test(value) ||
    value.trim().length === 0
  ) {
    throw new PaymosValidationError(
      `${field} must be a non-empty string of at most ${MAX_CURSOR_LENGTH} characters without control characters.`,
      field,
    );
  }
  return value;
}

export function validateUnixTimestamp(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_PAYMOS_UNIX_TIMESTAMP
  ) {
    throw new PaymosValidationError(
      `${field} must be a non-negative integer Unix timestamp in seconds.`,
      field,
    );
  }
  return value;
}

export function validateRfc3339Timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !isValidRfc3339Timestamp(value)) {
    throw new PaymosValidationError(
      `${field} must be a valid RFC 3339 date-time with timezone.`,
      field,
    );
  }
  return value;
}

export function validateWalletAddress(value: unknown, field = "destinationAddress"): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    !PRINTABLE_ASCII_NO_SPACE_RE.test(value)
  ) {
    throw new PaymosValidationError(
      `${field} must be a non-empty printable ASCII wallet address of at most 256 characters.`,
      field,
    );
  }
  return value;
}

function validateUniqueWireEnumList<T extends string>(
  values: unknown,
  allowed: ReadonlySet<string>,
  field: string,
): T[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw new PaymosValidationError(`${field} must be a non-empty list when provided.`, field);
  }
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of values) {
    if (typeof item !== "string") {
      throw new PaymosValidationError(`${field} contains an invalid status value.`, field);
    }
    const wire = item.toLowerCase();
    if (!allowed.has(wire)) {
      throw new PaymosValidationError(`${field} contains an unsupported status value.`, field);
    }
    if (seen.has(wire)) {
      throw new PaymosValidationError(`${field} must not contain duplicate status values.`, field);
    }
    seen.add(wire);
    out.push(wire as T);
  }
  return out;
}

export function validateInvoiceStatuses(values: unknown): PaymosInvoiceStatus[] {
  return validateUniqueWireEnumList<PaymosInvoiceStatus>(values, INVOICE_STATUS_SET, "statuses");
}

export function validatePaymentChannelStatuses(values: unknown): PaymosPaymentChannelStatus[] {
  return validateUniqueWireEnumList<PaymosPaymentChannelStatus>(
    values,
    CHANNEL_STATUS_SET,
    "statuses",
  );
}

export function validateRefundStatuses(values: unknown): PaymosRefundStatus[] {
  return validateUniqueWireEnumList<PaymosRefundStatus>(values, REFUND_STATUS_SET, "statuses");
}

export function validateWithdrawalStatuses(values: unknown): PaymosWithdrawalStatus[] {
  return validateUniqueWireEnumList<PaymosWithdrawalStatus>(
    values,
    WITHDRAWAL_STATUS_SET,
    "statuses",
  );
}

export function validateRefundMode(value: unknown): PaymosRefundMode {
  if (typeof value !== "string") {
    throw new PaymosValidationError("mode must be FULL or OVERPAYMENT.", "mode");
  }
  const wire = value.toLowerCase();
  if (!REFUND_MODE_SET.has(wire)) {
    throw new PaymosValidationError("mode must be FULL or OVERPAYMENT.", "mode");
  }
  return wire as PaymosRefundMode;
}

export function validateSimulateInvoiceStage(value: unknown): PaymosSimulateInvoiceStage {
  if (typeof value !== "string") {
    throw new PaymosValidationError("stage must be a valid invoice simulation stage.", "stage");
  }
  const wire = value.toLowerCase();
  if (!SIMULATE_INVOICE_STAGE_SET.has(wire)) {
    throw new PaymosValidationError("stage must be a valid invoice simulation stage.", "stage");
  }
  return wire as PaymosSimulateInvoiceStage;
}

export function validateSimulateDepositStage(value: unknown): PaymosSimulateDepositStage {
  if (typeof value !== "string") {
    throw new PaymosValidationError("stage must be a valid deposit simulation stage.", "stage");
  }
  const wire = value.toLowerCase();
  if (!SIMULATE_DEPOSIT_STAGE_SET.has(wire)) {
    throw new PaymosValidationError("stage must be a valid deposit simulation stage.", "stage");
  }
  return wire as PaymosSimulateDepositStage;
}

export function validateSimulateRefundStatus(value: unknown): PaymosSimulateRefundStatus {
  if (typeof value !== "string") {
    throw new PaymosValidationError("status must be COMPLETED, FAILED, or CANCELLED.", "status");
  }
  const wire = value.toLowerCase();
  if (!SIMULATE_REFUND_STATUS_SET.has(wire)) {
    throw new PaymosValidationError("status must be COMPLETED, FAILED, or CANCELLED.", "status");
  }
  return wire as PaymosSimulateRefundStatus;
}
