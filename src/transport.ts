/**
 * HTTP transport layer for SDK communication with the Nylon Pay backend.
 * Handles the Nile.js envelope format, HMAC request signing, response
 * signature verification, retries, and timeouts.
 *
 * @internal
 */

import { Err, Ok, type Result, safeTry } from "slang-ts";
import { generateFingerprint } from "./fingerprint";
import { generateNonce } from "./nonce";
import {
  classifyHttpStatus,
  classifyUnreachable,
  createReachabilityTracker,
  GATEWAY_DOWN_STATUSES,
  unreachableSdkError,
} from "./reachability";
import { readBoundedBody } from "./read-bounded-body";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  REACHABILITY_PROBE_TIMEOUT_MS,
  RETRYABLE_STATUS_CODES,
  SDK_SERVICE,
} from "./sdk.config";
import { buildSdkError } from "./sdk-error";
import { createSignature, createTimestamp } from "./signature";
import type {
  SdkError,
  SdkErrorCategory,
  SdkErrorHandler,
  SdkErrorReason,
  TransportRequest,
  UnreachableReason,
} from "./types";
import { verifyResponseSignature } from "./verify-response";

/** Cached fingerprint for this server instance. */
const CACHED_FINGERPRINT = generateFingerprint();

/**
 * Wire features this SDK understands, sent on every request.
 *
 * `error-code` says `parseError` can read the optional ` -- error-code: <code>`
 * tail. Every release before this one parsed the category with a regex anchored
 * at the end of the message, so a code appended after it left them with no
 * match, category silently downgraded to `internal`, and the raw suffixes
 * shown to the user as part of the message. The backend only appends a code for
 * clients listed here.
 */
const CLIENT_FEATURES = ["error-code"] as const;

/** Known failure categories the server tags onto error messages. */
const KNOWN_CATEGORIES = new Set<SdkErrorCategory>([
  "auth",
  "validation",
  "limit",
  "rate_limit",
  "account",
  "provider",
  "duplicate",
  "not_found",
  "internal",
  "network",
  "timeout",
]);

/** HTTP status → reason for errors that aren't server-tagged. */
const STATUS_REASON: Record<number, SdkErrorReason> = {
  408: "TIMEOUT",
  429: "RATE_LIMIT",
};

/** Matches ` -- error-type: <category>` plus optional ` -- error-code: <code>`. */
const ERROR_TYPE_SUFFIX =
  /^(.*?)\s*--\s*error-type:\s*([a-z_]+)(?:\s*--\s*error-code:\s*([a-z0-9_]+))?\s*$/is;

/**
 * Split the server's tagged category off an error message. The backend appends
 * ` -- error-type: <category>` to every SDK error (the only channel available:
 * Nile returns 200/400 only and drops the response `data` on failures). The
 * leading `[logId]` and human text are preserved as the message.
 */
function parseCategoryFromMessage(message: string): {
  category: SdkErrorCategory | null;
  code?: string;
  message: string;
} {
  const match = ERROR_TYPE_SUFFIX.exec(message);
  if (match?.[2] && KNOWN_CATEGORIES.has(match[2] as SdkErrorCategory)) {
    return {
      category: match[2] as SdkErrorCategory,
      ...(match[3] ? { code: match[3] } : {}),
      message: match[1] ?? message,
    };
  }
  return { category: null, message };
}

/** Build a structured SdkError from an HTTP error body's message + status. */
function buildHttpError(params: {
  message: string;
  statusCode: number;
}): SdkError {
  const parsed = parseCategoryFromMessage(params.message);
  const reason: SdkErrorReason =
    STATUS_REASON[params.statusCode] ??
    (params.statusCode >= 500 ? "INTERNAL" : "VALIDATION");
  return buildSdkError({
    category: parsed.category ?? undefined,
    reason: parsed.category ? undefined : reason,
    message: parsed.message,
    retryable: RETRYABLE_STATUS_CODES.has(params.statusCode),
    code: parsed.code,
  });
}

/**
 * Convert a structured SdkError into a throwable Error that still carries
 * `reason` (and the deprecated aliases). Used by operations that throw on
 * initiation failure so merchants can `catch (e)` and read `e.reason`.
 */
export function createSdkError(error: SdkError): Error & SdkError {
  return Object.assign(new Error(error.message), {
    reason: error.reason,
    category: error.category,
    retryable: error.retryable,
    ...(error.code ? { code: error.code } : {}),
  });
}

/** Calculate exponential backoff delay with jitter. */
function calculateBackoff(attempt: number): number {
  const base = 2 ** attempt * 1000;
  const jitter = Math.random() * 500;
  return base + jitter;
}

/** Promise-based delay. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Strip _responseSignature from a payload and return it separately. */
function stripResponseSignature<T>(payload: T): {
  data: T;
  responseSignature: string | null;
} {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("_responseSignature" in payload)
  ) {
    return { data: payload, responseSignature: null };
  }

  const { _responseSignature, ...rest } = payload as Record<string, unknown>;

  return {
    data: rest as T,
    responseSignature:
      typeof _responseSignature === "string" ? _responseSignature : null,
  };
}

/**
 * Pull the echoed request nonce out of a verified payload and return the data
 * without it.
 *
 * The backend signs this nonce into the response, so it is as trustworthy as
 * the signature itself once the HMAC verifies. Comparing it against the nonce
 * we just sent is what makes a response answer THIS request: without it, a
 * captured response stays validly signed forever and can be replayed to a
 * later call for the same reference.
 */
function stripRequestNonce<T>(payload: T): {
  data: T;
  requestNonce: string | null;
} {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("_requestNonce" in payload)
  ) {
    return { data: payload, requestNonce: null };
  }

  const { _requestNonce, ...rest } = payload as Record<string, unknown>;

  return {
    data: rest as T,
    requestNonce: typeof _requestNonce === "string" ? _requestNonce : null,
  };
}

/** Build the Nile.js request envelope. */
function buildEnvelope({
  action,
  payload,
}: TransportRequest): Record<string, unknown> {
  return {
    intent: "execute",
    service: SDK_SERVICE,
    action,
    payload: {
      ...(payload as Record<string, unknown>),
      _fingerprint: CACHED_FINGERPRINT,
    },
  };
}

/**
 * Build auth headers for a request.
 *
 * The signature is computed over the inner `payload` (the operation input plus
 * `_fingerprint`), NOT the full Nile envelope. This matches the server, which
 * verifies the signature against the raw request payload, see the Transport
 * Contract in the Nylon Pay SDK Spec (https://github.com/nile-squad/specs).
 */
function buildAuthHeaders({
  apiKey,
  apiSecret,
  payload,
}: {
  apiKey: string;
  apiSecret: string;
  payload: unknown;
}): Record<string, string> {
  const nonce = generateNonce();
  const timestamp = createTimestamp();
  const signature = createSignature({
    fingerprint: CACHED_FINGERPRINT,
    nonce,
    timestamp,
    payload,
    secret: apiSecret,
  });

  return {
    "content-type": "application/json",
    // Declares what this client can parse. The backend withholds anything not
    // listed here, so a version that predates a wire addition keeps receiving
    // the shape it was written against. Not covered by the signature (which is
    // fingerprint + nonce + timestamp + payload), so it is free to change.
    "x-nylon-features": CLIENT_FEATURES.join(","),
    "x-nylon-key": apiKey,
    "x-nylon-nonce": nonce,
    "x-nylon-signature": signature,
    "x-nylon-timestamp": timestamp,
  };
}

/** Create an AbortController with a timeout. Returns cleanup to clear the timer. */
function withTimeout(timeoutMs: number): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  return { controller, cleanup: () => clearTimeout(timeoutId) };
}

/**
 * Create the transport layer for SDK requests.
 *
 * @param config - Resolved SDK configuration
 * `onError` receives the final structured error for each failed operation.
 * @returns Transport functions
 *
 * @internal
 */
export function createTransport({
  apiKey,
  apiSecret,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  fetch: fetchImpl,
  onError,
}: {
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetch: typeof globalThis.fetch;
  onError?: SdkErrorHandler;
}) {
  async function probeReachability(): Promise<UnreachableReason | null> {
    const { controller, cleanup } = withTimeout(REACHABILITY_PROBE_TIMEOUT_MS);
    try {
      const response = await fetchImpl(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      cleanup();
      return classifyHttpStatus(response.status);
    } catch (error) {
      cleanup();
      return classifyUnreachable(error);
    }
  }

  const reachability = createReachabilityTracker({ probe: probeReachability });

  async function reportError(error: SdkError): Promise<void> {
    if (!onError) return;
    await safeTry(async () => onError(error));
  }

  async function returnError<T>(error: SdkError): Promise<Result<T, string>> {
    await reportError(error);
    return Err(JSON.stringify(error));
  }

  /**
   * Send a request to the backend.
   *
   * The envelope/body is built once (the payload, including the `reference`
   * idempotency key, is constant across attempts), but each attempt is signed
   * fresh: a new nonce, timestamp, and signature per try. This keeps every retry
   * inside the backend's timestamp-freshness window no matter how long the
   * backoff runs, and means a retry is never rejected as a nonce replay. Safety
   * against double-processing rests on the constant `reference` (see D18): the
   * backend replays the existing transaction for a repeated reference rather
   * than charging again, and DB-level reference uniqueness backstops any race.
   */
  async function send<T>(
    request: TransportRequest,
  ): Promise<Result<T, string>> {
    const blocked = await reachability.beforeSend();
    if (blocked) {
      if (blocked.isErr) {
        await reportError(parseError(blocked.error));
      }
      return blocked;
    }

    const envelope = buildEnvelope(request);
    const signedPayload = (envelope as { payload: unknown }).payload;
    const bodyString = JSON.stringify(envelope);

    async function attempt(currentAttempt: number): Promise<Result<T, string>> {
      // Sign per attempt, fresh nonce/timestamp/signature over the constant
      // payload, so a post-backoff retry carries a current timestamp and a
      // distinct nonce. See the send() doc for why this is safe.
      const headers = buildAuthHeaders({
        apiKey,
        apiSecret,
        payload: signedPayload,
      });
      const { controller, cleanup } = withTimeout(timeoutMs);

      try {
        const response = await fetchImpl(baseUrl, {
          method: "POST",
          headers,
          body: bodyString,
          signal: controller.signal,
        });

        // Any HTTP answer except a gateway-down status means Nylon is up.
        if (!GATEWAY_DOWN_STATUSES.has(response.status)) {
          reachability.noteUp();
        }

        // Reject oversized responses before parsing, a compromised
        // server could return a huge body to exhaust memory.
        const contentLength = response.headers?.get("content-length");
        if (contentLength && Number(contentLength) > MAX_RESPONSE_BYTES) {
          cleanup();
          return returnError(
            buildSdkError({
              reason: "INTERNAL",
              message: "Received an invalid response from the server",
              retryable: false,
            }),
          );
        }

        if (!response.ok) {
          const statusCode = response.status;
          const retryable = RETRYABLE_STATUS_CODES.has(statusCode);

          let errorMessage = `HTTP ${statusCode}`;
          try {
            const errorText = await readBoundedBody(
              response,
              MAX_RESPONSE_BYTES,
            );
            if (!errorText.ok) {
              throw new Error("Error body over the size limit");
            }
            const errorBody = JSON.parse(errorText.text);
            if (
              errorBody &&
              typeof errorBody === "object" &&
              "message" in errorBody
            ) {
              errorMessage = String(errorBody.message);
            }
          } catch {
            errorMessage = response.statusText || errorMessage;
          }

          if (retryable && currentAttempt < maxRetries) {
            cleanup();
            await delay(calculateBackoff(currentAttempt));
            return attempt(currentAttempt + 1);
          }

          cleanup();
          const gatewayReason = classifyHttpStatus(statusCode);
          if (gatewayReason) {
            reachability.noteDown(gatewayReason);
            return returnError(unreachableSdkError(gatewayReason));
          }
          return returnError(
            buildHttpError({ message: errorMessage, statusCode }),
          );
        }

        // Nylon answered, so it is up: a body that is too big or not JSON is a
        // bad response, never "unreachable". It is not retried, because the
        // request may already have been acted on.
        const invalidResponse = (): Promise<Result<T, string>> => {
          cleanup();
          return returnError(
            buildSdkError({
              reason: "INTERNAL",
              message: "Received an invalid response from the server",
              retryable: false,
            }),
          );
        };

        const body = await readBoundedBody(response, MAX_RESPONSE_BYTES);
        if (!body.ok) {
          return invalidResponse();
        }
        let responseBody: unknown;
        try {
          responseBody = JSON.parse(body.text);
        } catch {
          return invalidResponse();
        }

        if (
          !responseBody ||
          typeof responseBody !== "object" ||
          !("status" in responseBody)
        ) {
          return invalidResponse();
        }

        const { status, message, data } = responseBody as {
          status: boolean;
          message: string;
          data: unknown;
        };

        if (status === true) {
          const { data: strippedData, responseSignature } =
            stripResponseSignature(data);

          // Fail closed. Every authenticated success response from the backend
          // is signed (see backend signSdkResponse). A missing signature means
          // the response was tampered with, e.g. a MITM stripped the field, or
          // did not originate from the backend. Reject rather than trust
          // unverified data; a prior version skipped verification when the field
          // was absent, which let a stripped-signature response through.
          if (!responseSignature) {
            cleanup();
            return returnError(
              buildSdkError({
                reason: "INTERNAL",
                message: "Could not verify the server response",
                retryable: false,
              }),
            );
          }

          const isValid = verifyResponseSignature(
            strippedData,
            responseSignature,
            apiSecret,
          );
          if (!isValid) {
            cleanup();
            return returnError(
              buildSdkError({
                reason: "INTERNAL",
                message: "Could not verify the server response",
                retryable: false,
              }),
            );
          }

          // Signature proves who produced this; the echoed nonce proves it
          // answers the request we just sent, and not an earlier one replayed.
          const { data: unboundData, requestNonce: echoedNonce } =
            stripRequestNonce(strippedData);

          if (echoedNonce !== headers["x-nylon-nonce"]) {
            cleanup();
            return returnError(
              buildSdkError({
                reason: "INTERNAL",
                message: "Could not verify the server response",
                retryable: false,
              }),
            );
          }

          cleanup();
          return Ok(unboundData as T);
        }

        // status === false
        const parsedError = parseError(message);
        cleanup();
        return returnError(parsedError);
      } catch (error) {
        cleanup();

        const isAbort =
          error instanceof DOMException && error.name === "AbortError";
        const reason = classifyUnreachable(error);
        const sdkError: SdkError = isAbort
          ? buildSdkError({
              reason: "TIMEOUT",
              message: "The request timed out",
              retryable: true,
            })
          : unreachableSdkError(reason);

        if (currentAttempt < maxRetries) {
          await delay(calculateBackoff(currentAttempt));
          return attempt(currentAttempt + 1);
        }

        reachability.noteDown(reason);
        return returnError(sdkError);
      }
    }

    return attempt(0);
  }

  return { send, parseError };
}

/**
 * Parse an error string into a structured SdkError with a `reason`.
 * Tries the JSON envelope first; otherwise pulls the server's
 * ` -- error-type: <category>` suffix off a raw message, falling back to
 * `INTERNAL` when untagged.
 *
 * @example
 * ```ts
 * const result = await sdk.getStatus({ reference: payment.reference });
 * if (!result.isOk) {
 *   const error = parseError(result.error);
 *   console.log(error.reason, error.message);
 * }
 * ```
 */
export function parseError(error: string): SdkError {
  // Sync helper: `safeTry` is async-only. The try/catch is the sync
  // boundary for JSON.parse and stays as-is (mirrors the pre-existing
  // contract that the SDK always exposes `parseError` synchronously).
  try {
    const parsed = JSON.parse(error) as unknown;
    if (parsed && typeof parsed === "object" && "message" in parsed) {
      const rec = parsed as Record<string, unknown>;
      if (typeof rec.message === "string") {
        const hasReason = typeof rec.reason === "string";
        const hasCategory = typeof rec.category === "string";
        if (hasReason || hasCategory) {
          return buildSdkError({
            reason: hasReason ? String(rec.reason) : undefined,
            category: hasCategory ? String(rec.category) : undefined,
            message: rec.message,
            retryable:
              typeof rec.retryable === "boolean" ? rec.retryable : undefined,
            code: typeof rec.code === "string" ? rec.code : undefined,
          });
        }
      }
    }
  } catch {
    // Not our JSON envelope, fall through to suffix parsing.
  }

  const fromSuffix = parseCategoryFromMessage(error);
  return buildSdkError({
    category: fromSuffix.category ?? undefined,
    message: fromSuffix.message,
    code: fromSuffix.code,
  });
}
