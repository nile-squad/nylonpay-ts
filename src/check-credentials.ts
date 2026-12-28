/**
 * The checks every client runs on its key pair before it sends anything.
 *
 * WHY shared: the payment client and the metrics client take keys that look
 * alike, so one set of checks keeps them from disagreeing about what a
 * well-formed key is. The server decides what a key may do.
 *
 * @internal
 */

type Credentials = { apiKey: string; apiSecret: string };

export function checkCredentials({ apiKey, apiSecret }: Credentials): void {
  if (!apiKey) {
    throw new Error("apiKey is required");
  }
  if (!apiKey.startsWith("npk_")) {
    throw new Error('apiKey must start with "npk_"');
  }
  if (!apiSecret) {
    throw new Error("apiSecret is required");
  }
  if (!apiSecret.startsWith("nps_")) {
    throw new Error('apiSecret must start with "nps_"');
  }
}
