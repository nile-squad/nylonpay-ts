/**
 * Factory function to create a read-only metrics client.
 *
 * WHY a separate client: a metrics key reads balances and totals and does
 * nothing else, so the code that holds one gets no payment operation to call.
 */

import { checkCredentials } from "./check-credentials";
import type {
  MerchantMetrics,
  NylonMetrics,
  NylonMetricsConfig,
} from "./metrics-types";
import {
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  SDK_ACTIONS,
} from "./sdk.config";
import { createTransport } from "./transport";

/**
 * The server answers one metrics request every 5 minutes for each business, so
 * a repeat is refused and would hide the first error behind a `RATE_LIMIT`.
 */
const METRICS_RETRIES = 0;

/**
 * Create a metrics client. Returns a new client on every call.
 *
 * Make the key under API Settings on your dashboard, with the type
 * "Metrics (read only)".
 *
 * @param config - A metrics key and its secret
 * @returns A client with one operation, `getMetrics`
 *
 * @throws Error if required config is missing or invalid
 *
 * @example
 * ```ts
 * import { createNylonMetrics } from "@nile-squad/nylonpay-ts";
 *
 * const metrics = createNylonMetrics({
 *   apiKey: process.env.NYLONPAY_METRICS_KEY!,
 *   apiSecret: process.env.NYLONPAY_METRICS_SECRET!,
 * });
 *
 * const result = await metrics.getMetrics();
 * ```
 */
export function createNylonMetrics(config: NylonMetricsConfig): NylonMetrics {
  checkCredentials(config);

  const transport = createTransport({
    apiKey: config.apiKey,
    apiSecret: config.apiSecret,
    baseUrl: config.baseUrl ?? DEFAULT_BASE_URL,
    timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: METRICS_RETRIES,
    fetch: config.fetch ?? globalThis.fetch.bind(globalThis),
    onError: config.onError,
  });

  return {
    getMetrics: () =>
      transport.send<MerchantMetrics>({
        action: SDK_ACTIONS.getMetrics,
        payload: {},
      }),
  };
}
