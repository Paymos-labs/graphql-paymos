import { GraphQLError } from "graphql";
import {
  PaymosApiError,
  PaymosConfigurationError,
  PaymosError,
  PaymosValidationError,
  redactSecrets,
} from "./errors.js";

export type PaymosGraphQLErrorCode =
  | "BAD_USER_INPUT"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TOO_MANY_REQUESTS"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_SERVER_ERROR";

interface SafeGraphQLMapping {
  readonly code: PaymosGraphQLErrorCode;
  readonly status: number;
  readonly message: string;
}

const MAX_ORIGINAL_ERROR_UNWRAP_DEPTH = 4;
const SAFE_GRAPHQL_ERROR_CODE_RE = /^[A-Za-z0-9_:-]{1,64}$/;
const EMBEDDED_CREDENTIAL_PREFIX_RE = /(?:(?:pk|rk|sk)_(?:live|test)_|whsec_)/i;

const HTTP_STATUS_TO_GRAPHQL: Readonly<Record<number, SafeGraphQLMapping>> = {
  400: {
    code: "BAD_USER_INPUT",
    status: 400,
    message: "Paymos rejected the request parameters.",
  },
  401: {
    code: "UNAUTHENTICATED",
    status: 401,
    message: "Paymos API authentication failed.",
  },
  403: {
    code: "FORBIDDEN",
    status: 403,
    message: "Paymos API denied access to this resource.",
  },
  404: {
    code: "NOT_FOUND",
    status: 404,
    message: "Paymos resource was not found.",
  },
  409: {
    code: "CONFLICT",
    status: 409,
    message: "Paymos resource conflict.",
  },
  410: {
    code: "NOT_FOUND",
    status: 410,
    message: "Paymos resource is no longer available.",
  },
  429: {
    code: "TOO_MANY_REQUESTS",
    status: 429,
    message: "Paymos API rate limit exceeded. Retry later.",
  },
  503: {
    code: "SERVICE_UNAVAILABLE",
    status: 503,
    message: "Paymos API is temporarily unavailable.",
  },
};

function createSafeGraphQLError(
  message: string,
  code: PaymosGraphQLErrorCode | string,
  status: number,
  extraExtensions?: Record<string, unknown>,
): GraphQLError {
  // NEVER attach `originalError` so GraphQL servers cannot expose stack traces,
  // raw upstream bodies, or internal causes to clients.
  return new GraphQLError(message, {
    extensions: {
      ...(extraExtensions ?? {}),
      code,
      http: { status },
    },
  });
}

function invokeObserverSafely(onError: ((error: unknown) => void) | undefined, error: unknown): void {
  if (!onError) return;
  try {
    onError(error);
  } catch {
    // Never allow observer errors to interfere with safe GraphQLError mapping.
  }
}

function extractSafeHttpStatus(extensions: Record<string, unknown> | undefined, fallback: number): number {
  const http = extensions?.http;
  if (http && typeof http === "object" && !Array.isArray(http)) {
    const status = (http as Record<string, unknown>).status;
    if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) {
      return status;
    }
  }
  return fallback;
}

/**
 * Validates and redacts a GraphQL `extensions.code` token so secrets or arbitrary strings
 * can never be exfiltrated through `extensions.code`.
 */
export function sanitizeGraphQLErrorCode(
  raw: unknown,
  fallback: PaymosGraphQLErrorCode,
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  if (EMBEDDED_CREDENTIAL_PREFIX_RE.test(trimmed)) return fallback;
  const redacted = redactSecrets(trimmed);
  if (
    redacted !== trimmed ||
    redacted.includes("[REDACTED]") ||
    !SAFE_GRAPHQL_ERROR_CODE_RE.test(redacted)
  ) {
    return fallback;
  }
  return redacted;
}

function mapPaymosErrorInternal(
  error: unknown,
  visited: Set<unknown>,
  depth: number,
): GraphQLError {
  if (depth > MAX_ORIGINAL_ERROR_UNWRAP_DEPTH) {
    return createSafeGraphQLError(
      "Paymos integration encountered an unexpected error.",
      "INTERNAL_SERVER_ERROR",
      500,
    );
  }
  if (typeof error === "object" && error !== null) {
    if (visited.has(error)) {
      return createSafeGraphQLError(
        "Paymos integration encountered an unexpected error.",
        "INTERNAL_SERVER_ERROR",
        500,
      );
    }
    visited.add(error);
  }

  if (error instanceof GraphQLError) {
    if (error.originalError != null) {
      return mapPaymosErrorInternal(error.originalError, visited, depth + 1);
    }
    const ext = error.extensions as Record<string, unknown> | undefined;
    const safeCode = sanitizeGraphQLErrorCode(ext?.code, "INTERNAL_SERVER_ERROR");
    const defaultStatus =
      safeCode === "UNAUTHENTICATED"
        ? 401
        : safeCode === "FORBIDDEN"
          ? 403
          : safeCode === "BAD_USER_INPUT"
            ? 400
            : safeCode === "NOT_FOUND"
              ? 404
              : safeCode === "CONFLICT"
                ? 409
                : safeCode === "TOO_MANY_REQUESTS"
                  ? 429
                  : safeCode === "SERVICE_UNAVAILABLE"
                    ? 503
                    : 500;
    const status = extractSafeHttpStatus(ext, defaultStatus);
    const safeMessage = redactSecrets(error.message).trim() || "Paymos operation failed.";
    return createSafeGraphQLError(safeMessage, safeCode, status);
  }

  if (error instanceof PaymosValidationError) {
    return createSafeGraphQLError(
      error.message,
      "BAD_USER_INPUT",
      400,
      error.field !== undefined ? { field: error.field } : undefined,
    );
  }

  if (error instanceof PaymosApiError) {
    const exact = HTTP_STATUS_TO_GRAPHQL[error.status];
    if (exact) {
      return createSafeGraphQLError(exact.message, exact.code, exact.status);
    }
    if (error.status >= 500 && error.status <= 599) {
      return createSafeGraphQLError(
        "Paymos API encountered an upstream error.",
        "INTERNAL_SERVER_ERROR",
        502,
      );
    }
    if (error.status >= 400 && error.status <= 499) {
      return createSafeGraphQLError(
        "Paymos API rejected the request.",
        "BAD_USER_INPUT",
        400,
      );
    }
    return createSafeGraphQLError(
      "Paymos API returned an unexpected status.",
      "INTERNAL_SERVER_ERROR",
      500,
    );
  }

  if (error instanceof PaymosConfigurationError) {
    return createSafeGraphQLError(
      "Paymos integration configuration error.",
      "INTERNAL_SERVER_ERROR",
      500,
    );
  }

  if (error instanceof PaymosError) {
    const causeName = error.cause instanceof Error ? error.cause.name : "";
    if (causeName === "TimeoutError" || causeName === "AbortError") {
      return createSafeGraphQLError(
        "Paymos API request timed out.",
        "SERVICE_UNAVAILABLE",
        504,
      );
    }
    return createSafeGraphQLError(
      "Paymos API request failed.",
      "INTERNAL_SERVER_ERROR",
      500,
    );
  }

  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return createSafeGraphQLError(
      "Paymos API request timed out.",
      "SERVICE_UNAVAILABLE",
      504,
    );
  }

  return createSafeGraphQLError(
    "Paymos integration encountered an unexpected error.",
    "INTERNAL_SERVER_ERROR",
    500,
  );
}

/**
 * Safely maps any Paymos error into a `GraphQLError` with static client-safe messages and
 * standardized `extensions: { code, http: { status } }`.
 *
 * Security guarantee: NEVER forwards raw upstream HTTP bodies, upstream `detail`/`message`,
 * stack traces, `originalError`, or credentials (including via `extensions.code`) to GraphQL clients,
 * and safely terminates on circular `originalError` chains.
 */
export function mapPaymosErrorToGraphQLError(
  error: unknown,
  onError?: ((error: unknown) => void) | undefined,
): GraphQLError {
  invokeObserverSafely(onError, error);
  return mapPaymosErrorInternal(error, new Set<unknown>(), 0);
}

/**
 * Safely maps an authorization hook rejection into a client-safe `GraphQLError`.
 * Preserves explicit `GraphQLError` instances (without `originalError`, with redacted message and
 * sanitized `extensions.code`), while masking arbitrary internal `Error` messages as `FORBIDDEN` (HTTP 403).
 */
export function mapAuthorizationErrorToGraphQLError(
  error: unknown,
  onError?: ((error: unknown) => void) | undefined,
): GraphQLError {
  invokeObserverSafely(onError, error);

  if (error instanceof GraphQLError && error.originalError == null) {
    const ext = error.extensions as Record<string, unknown> | undefined;
    const safeCode = sanitizeGraphQLErrorCode(ext?.code, "FORBIDDEN");
    const defaultStatus = safeCode === "UNAUTHENTICATED" ? 401 : 403;
    const status = extractSafeHttpStatus(ext, defaultStatus);
    const safeMessage =
      redactSecrets(error.message).trim() || "Not authorized to perform this Paymos operation.";
    return createSafeGraphQLError(safeMessage, safeCode, status);
  }

  return createSafeGraphQLError(
    "Not authorized to perform this Paymos operation.",
    "FORBIDDEN",
    403,
  );
}
