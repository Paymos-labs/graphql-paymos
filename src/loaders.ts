import { PaymosClient, type RequestCallOptions } from "./client.js";
import { PaymosConfigurationError } from "./errors.js";
import type {
  Invoice,
  PaymentChannel,
  PaymentChannelDeposit,
  Refund,
  Withdrawal,
} from "./types.js";

export const DEFAULT_LOADER_MAX_ENTRIES = 500;

export interface PaymosLoaderLoadOptions {
  /** Optional per-call `AbortSignal` honored alongside any loader-level signal. */
  readonly signal?: AbortSignal | undefined;
}

export interface PaymosLoader<K, V> {
  /**
   * Loads `key`, coalescing concurrent in-flight requests and memoizing fulfilled results
   * within the current GraphQL request. Failed fetches are immediately evicted so retries work.
   */
  load(key: K, options?: PaymosLoaderLoadOptions): Promise<V>;
  /** Primes the request-scoped cache with an already-fetched value (bounded by `maxEntries`). */
  prime(key: K, value: V): void;
  /** Removes a single key from the cache (for example after a mutation). */
  clear(key: K): void;
  /** Clears every cached entry from this loader. */
  clearAll(): void;
  /** Current number of cached/in-flight entries tracked by this loader. */
  readonly size: number;
}

interface CacheEntry<V> {
  readonly promise: Promise<V>;
  settled: boolean;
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

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === "AbortError") {
    return reason;
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function raceWithAbort<V>(promise: Promise<V>, signal: AbortSignal): Promise<V> {
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<V>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * Zero-dependency request-scoped single-key coalescing & memoizing DataLoader with:
 * - Strict bounded cardinality (`maxEntries`, default 500)
 * - In-flight request deduplication (eliminates N+1 Paymos API calls within one GraphQL operation)
 * - Per-call and loader-level `AbortSignal` support (fail-fast when already aborted)
 * - Negative-cache eviction on rejection (never caches failed promises)
 * - Prototype-pollution-safe `Map` storage
 */
class PaymosSingleKeyLoader<V> implements PaymosLoader<string, V> {
  readonly #cache = new Map<string, CacheEntry<V>>();
  readonly #fetchFn: (key: string, options?: RequestCallOptions) => Promise<V>;
  readonly #maxEntries: number;
  readonly #baseSignal: AbortSignal | undefined;

  constructor(
    fetchFn: (key: string, options?: RequestCallOptions) => Promise<V>,
    maxEntries: number,
    baseSignal?: AbortSignal,
  ) {
    this.#fetchFn = fetchFn;
    this.#maxEntries = maxEntries;
    this.#baseSignal = baseSignal;
  }

  #evictOneSettled(): boolean {
    for (const [k, entry] of this.#cache) {
      if (entry.settled) {
        this.#cache.delete(k);
        return true;
      }
    }
    return false;
  }

  load(key: string, options?: PaymosLoaderLoadOptions): Promise<V> {
    const callSignal = isAbortSignalLike(options?.signal) ? options.signal : undefined;
    if (callSignal?.aborted) {
      return Promise.reject(createAbortError(callSignal));
    }
    if (this.#baseSignal?.aborted) {
      return Promise.reject(createAbortError(this.#baseSignal));
    }

    if (typeof key !== "string" || key.trim() === "") {
      return Promise.reject(new TypeError("Loader key must be a non-empty string."));
    }
    const normalizedKey = key.trim();
    const existing = this.#cache.get(normalizedKey);
    if (existing !== undefined) {
      return callSignal ? raceWithAbort(existing.promise, callSignal) : existing.promise;
    }

    // Pass ONLY the loader-level shared signal into the upstream fetch so a single caller's
    // per-call abort never cancels or poisons the coalesced promise shared with concurrent callers.
    const fetchOpts = this.#baseSignal !== undefined ? { signal: this.#baseSignal } : undefined;
    const promise = Promise.resolve().then(() => this.#fetchFn(normalizedKey, fetchOpts));

    // Enforce hard maxEntries ceiling without growing unboundedly.
    let canCache = this.#cache.size < this.#maxEntries;
    if (!canCache) {
      canCache = this.#evictOneSettled();
    }

    if (canCache) {
      const entry: CacheEntry<V> = { promise, settled: false };
      this.#cache.set(normalizedKey, entry);

      // Attach a handled continuation so failed fetches evict cleanly without creating
      // an unhandled rejection branch while the caller awaits `promise`.
      void promise.then(
        () => {
          entry.settled = true;
        },
        () => {
          if (this.#cache.get(normalizedKey) === entry) {
            this.#cache.delete(normalizedKey);
          }
        },
      );
    }

    return callSignal ? raceWithAbort(promise, callSignal) : promise;
  }

  prime(key: string, value: V): void {
    if (typeof key !== "string" || key.trim() === "") return;
    const normalizedKey = key.trim();
    if (this.#cache.has(normalizedKey)) {
      this.#cache.delete(normalizedKey);
    } else if (this.#cache.size >= this.#maxEntries && !this.#evictOneSettled()) {
      return;
    }
    this.#cache.set(normalizedKey, {
      promise: Promise.resolve(value),
      settled: true,
    });
  }

  clear(key: string): void {
    if (typeof key !== "string") return;
    this.#cache.delete(key.trim());
  }

  clearAll(): void {
    this.#cache.clear();
  }

  get size(): number {
    return this.#cache.size;
  }
}

export interface PaymosLoaders {
  readonly invoiceById: PaymosLoader<string, Invoice>;
  readonly paymentChannelById: PaymosLoader<string, PaymentChannel>;
  readonly paymentChannelDepositById: PaymosLoader<string, PaymentChannelDeposit>;
  readonly refundById?: PaymosLoader<string, Refund> | undefined;
  readonly withdrawalById?: PaymosLoader<string, Withdrawal> | undefined;
  clearAll(): void;
}

export interface CreatePaymosLoadersOptions {
  /** Payment-scoped `PaymosClient` (`pk_test_*` / `pk_live_*`). */
  readonly client: PaymosClient;
  /** Optional dedicated Payout-scoped `PaymosClient` (`rk_test_*` / `rk_live_*`). Must be separate from `client` when `enablePayouts: true`. */
  readonly payoutClient?: PaymosClient | undefined;
  /** Enable `refundById` loader (backed by Payment `client`). Defaults to `false`. */
  readonly enableRefunds?: boolean | undefined;
  /** Enable `withdrawalById` loader (requires a dedicated `payoutClient` separate from `client`). Defaults to `false`. */
  readonly enablePayouts?: boolean | undefined;
  /** Maximum cached entries per loader. Defaults to `500`. */
  readonly maxEntries?: number | undefined;
  /** Optional per-request `AbortSignal` forwarded to all Paymos API calls made by loaders. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Creates a fresh, request-scoped set of bounded Paymos DataLoaders.
 *
 * Always instantiate once per GraphQL HTTP request (for example inside Apollo Server's
 * `context` function or GraphQL Yoga's `context` factory) — NEVER share a loader instance
 * across independent requests.
 */
export function createPaymosLoaders(options: CreatePaymosLoadersOptions): PaymosLoaders {
  if (!options || typeof options !== "object") {
    throw new PaymosConfigurationError("createPaymosLoaders() options are required.");
  }
  if (!(options.client instanceof PaymosClient)) {
    throw new PaymosConfigurationError(
      "createPaymosLoaders() client must be an instance of PaymosClient.",
    );
  }
  if (!options.client.hasPaymentCredentials) {
    throw new PaymosConfigurationError(
      "createPaymosLoaders() client must be configured with Payment API credentials (pk_test_* or pk_live_*).",
    );
  }
  if (options.signal !== undefined && !isAbortSignalLike(options.signal)) {
    throw new PaymosConfigurationError(
      "createPaymosLoaders() signal must be a valid AbortSignal.",
    );
  }

  const maxEntries = options.maxEntries ?? DEFAULT_LOADER_MAX_ENTRIES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new PaymosConfigurationError(
      "createPaymosLoaders() maxEntries must be a positive integer.",
    );
  }

  const enableRefunds = options.enableRefunds === true;
  const enablePayouts = options.enablePayouts === true;
  const baseSignal = options.signal;

  let payoutClient: PaymosClient | undefined;
  if (enablePayouts || options.payoutClient !== undefined) {
    if (options.payoutClient !== undefined) {
      if (!(options.payoutClient instanceof PaymosClient)) {
        throw new PaymosConfigurationError(
          "createPaymosLoaders() payoutClient must be an instance of PaymosClient.",
        );
      }
      if (enablePayouts && options.payoutClient === options.client) {
        throw new PaymosConfigurationError(
          "createPaymosLoaders() with enablePayouts: true requires a dedicated payoutClient separate from the payment client.",
        );
      }
      if (!options.payoutClient.hasPayoutCredentials) {
        throw new PaymosConfigurationError(
          "createPaymosLoaders() payoutClient must be configured with Payout API credentials (rk_test_* or rk_live_*).",
        );
      }
      if (options.payoutClient.keyEnvironment !== options.client.keyEnvironment) {
        throw new PaymosConfigurationError(
          "createPaymosLoaders() payment client and payout client must belong to the same environment.",
        );
      }
      payoutClient = options.payoutClient;
    } else if (enablePayouts) {
      throw new PaymosConfigurationError(
        "createPaymosLoaders() with enablePayouts: true requires a dedicated payoutClient.",
      );
    }
  }

  const invoiceById = new PaymosSingleKeyLoader<Invoice>(
    (id, callOpts) => options.client.getInvoice(id, callOpts),
    maxEntries,
    baseSignal,
  );
  const paymentChannelById = new PaymosSingleKeyLoader<PaymentChannel>(
    (id, callOpts) => options.client.getPaymentChannel(id, callOpts),
    maxEntries,
    baseSignal,
  );
  const paymentChannelDepositById = new PaymosSingleKeyLoader<PaymentChannelDeposit>(
    (id, callOpts) => options.client.getPaymentChannelDeposit(id, callOpts),
    maxEntries,
    baseSignal,
  );

  const refundById = enableRefunds
    ? new PaymosSingleKeyLoader<Refund>(
        (id, callOpts) => options.client.getRefund(id, callOpts),
        maxEntries,
        baseSignal,
      )
    : undefined;

  const withdrawalById =
    enablePayouts && payoutClient
      ? new PaymosSingleKeyLoader<Withdrawal>(
          (id, callOpts) => payoutClient.getWithdrawal(id, callOpts),
          maxEntries,
          baseSignal,
        )
      : undefined;

  return {
    invoiceById,
    paymentChannelById,
    paymentChannelDepositById,
    ...(refundById ? { refundById } : {}),
    ...(withdrawalById ? { withdrawalById } : {}),
    clearAll(): void {
      invoiceById.clearAll();
      paymentChannelById.clearAll();
      paymentChannelDepositById.clearAll();
      refundById?.clearAll();
      withdrawalById?.clearAll();
    },
  };
}

export interface PaymosGraphQLContext {
  readonly paymosLoaders: PaymosLoaders;
  readonly paymosSignal?: AbortSignal | undefined;
}

export type CreatePaymosGraphQLContextOptions = CreatePaymosLoadersOptions;

/**
 * Convenience helper to construct the per-request Paymos GraphQL context slice
 * (`{ paymosLoaders, paymosSignal? }`). Spread into your host server's context object
 * in Apollo Server, GraphQL Yoga, Envelop, or Mercurius.
 */
export function createPaymosGraphQLContext(
  options: CreatePaymosGraphQLContextOptions,
): PaymosGraphQLContext {
  const paymosLoaders = createPaymosLoaders(options);
  return {
    paymosLoaders,
    ...(options.signal !== undefined ? { paymosSignal: options.signal } : {}),
  };
}
