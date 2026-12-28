import type { Result } from "slang-ts";
import type { Currency, SdkErrorHandler } from "./types";

/** Settings for `createNylonMetrics`. */
export type NylonMetricsConfig = {
  /** A metrics key. Every other kind of key is refused by the server. */
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Custom fetch implementation. Defaults to `globalThis.fetch`. */
  fetch?: typeof globalThis.fetch;
  /** Handle structured errors returned by `getMetrics`. */
  onError?: SdkErrorHandler;
};

/** One account under a wallet, with its balance. */
export type AccountBalance = {
  id: string;
  name: string;
  /** "active" or "suspended" today. Treat any other value as not active. */
  status: string;
  currency: Currency;
  /** Decimal string. */
  balance: string;
};

/** How much of a wallet's monthly limit is used. Amounts are decimal strings. */
export type MonthlyLimit = {
  limit: string;
  /** Counted toward the limit so far this month. */
  used: string;
  reached: boolean;
  /** When the count starts again. ISO 8601. */
  resetsAt: string;
};

/**
 * How long payments took to finish, in whole milliseconds. A part is null while
 * no payment has finished that way.
 */
export type AverageProcessingTime = {
  all: number | null;
  successful: number | null;
  failed: number | null;
};

/**
 * One wallet: its balance, its totals and the accounts under it.
 *
 * Amounts are decimal strings in the wallet's own currency, because a balance
 * can carry decimals that a JavaScript number would lose.
 */
export type WalletMetrics = {
  /** ISO 3166 two-letter code of the wallet's country. */
  country: string;
  currency: Currency;
  /** The wallet's balance as the dashboard shows it. */
  balance: string;
  /** What came in, less the fees the merchant paid on it. */
  netCollected: string;
  /** What went out in payouts, with their fees. */
  netPaidOut: string;
  /** What was withdrawn, with its fees. */
  netWithdrawn: string;
  /** Every Nylon Pay fee on the wallet. */
  feesPaid: string;
  averageProcessingTimeMs: AverageProcessingTime;
  /** Null on a wallet that carries no monthly limit. */
  monthlyLimit: MonthlyLimit | null;
  accounts: AccountBalance[];
};

/** Every wallet in the business the metrics key belongs to. */
export type MerchantMetrics = {
  /** When Nylon Pay read these numbers. ISO 8601. */
  readAt: string;
  wallets: WalletMetrics[];
};

/** The read-only client returned by `createNylonMetrics`. */
export type NylonMetrics = {
  /**
   * Read every wallet in the business: balances, totals and accounts.
   *
   * Nylon Pay answers once every 5 minutes for each business. A call inside
   * that time fails with the reason `RATE_LIMIT`, and the message says how long
   * to wait. Each call sends one request.
   *
   * @example
   * ```ts
   * const result = await metrics.getMetrics();
   * if (result.isOk) {
   *   for (const wallet of result.value.wallets) {
   *     console.log(wallet.currency, wallet.balance);
   *   }
   * }
   * ```
   */
  getMetrics: () => Promise<Result<MerchantMetrics, string>>;
};
