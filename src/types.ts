import type { Result } from "slang-ts";

/**
 * Lifecycle states a transaction can occupy. Merchants use these to drive
 * fulfillment logic: trigger order completion on "successful", notify
 * customer on "failed", release inventory on "cancelled".
 *
 * Non-terminal statuses: "pending", "processing", "on_hold" (review-stage payouts).
 * Terminal statuses: "successful", "failed", "cancelled".
 */
export type TransactionStatus =
  | "pending"
  | "processing"
  | "on_hold"
  | "successful"
  | "failed"
  | "cancelled";

/**
 * Broad transaction categories. Distinguishes collections from payouts
 * so merchants can route webhooks and reports to the right subsystems.
 */
export type TransactionType =
  | "collection"
  | "payout"
  | "transfer"
  | "escrow"
  | "refund"
  | "reversal"
  | "charge"
  | "chargeback";

/**
 * Supported payment rails. Mobile money is the default for most East African
 * integrations; bank transfers are used for larger-ticket collections or
 * payouts to corporate accounts.
 */
export type PaymentMethod = "mobileMoney" | "bank";

/**
 * Transaction execution mode. Test transactions are routed through sandbox
 * providers and do not deduct real funds. Live transactions use production
 * provider credentials.
 */
export type TransactionMode = "test" | "live";

/** Merchant choice when a payment is flagged delayed but still pending. */
export type OnDelayedBehavior = "wait" | "return";

/** Nylon-owned transaction failure category after we resolve the outcome. */
export type FailureCategory =
  | "provider"
  | "customer"
  | "internal"
  | "validation";

/** Nylon-owned transaction failure code. Never a provider enum. */
export const FAILURE_CODES = [
  "provider_rejection",
  "customer_timeout",
  "insufficient_balance",
  "invalid_number",
  "internal_error",
  "limit_exceeded",
  "cancelled",
  "pin_invalid",
  "prompt_expired",
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

/**
 * Sandbox-only forced outcome. `"success"` / `"fail"` keep the original
 * behaviour; the Nylon failure-code literals force that labelled fail.
 * Keep this list identical to the backend `SANDBOX_TEST_OUTCOME_VALUES`.
 */
export const SANDBOX_TEST_OUTCOMES = [
  "success",
  "fail",
  ...FAILURE_CODES,
] as const;

export type SandboxTestOutcome = (typeof SANDBOX_TEST_OUTCOMES)[number];

/**
 * Sandbox-only customer PIN gate. `"pin"` holds the payment until the merchant
 * types the customer's PIN on the dashboard phone simulator. Keep this list
 * identical to the backend sandbox prompt values.
 */
export const SANDBOX_PROMPTS = ["pin"] as const;

export type SandboxPrompt = (typeof SANDBOX_PROMPTS)[number];

/**
 * Events emitted by a PaymentInstance as a transaction progresses.
 * Merchants subscribe to these to react to status changes without
 * manually polling.
 */
export type PaymentEvent =
  | "processing"
  | "success"
  | "failed"
  | "cancelled"
  | "error";

/**
 * Why the SDK could not reach Nylon Pay. Used as `SdkError.message` when
 * `reason` is `NETWORK` or `SERVICES_DOWN`.
 */
export type UnreachableReason =
  | "host has no internet connection"
  | "Nylon Pay services seem to be down";

/**
 * Webhook event types delivered to the merchant's configured endpoint.
 * Merchants use these to update internal order state, send customer
 * notifications, and reconcile ledgers without polling.
 */
export type WebhookEventType =
  | "transaction.successful"
  | "transaction.failed"
  | "transaction.processing"
  | "transaction.cancelled";

/**
 * Currencies supported by the platform. Merchants should use the currency
 * matching their settlement account to avoid FX surprises.
 */
export type Currency =
  | "USD"
  | "EUR"
  | "GBP"
  | "KES"
  | "UGX"
  | "TZS"
  | "RWF"
  | "CDF"
  | "XAF";

/**
 * Customer details attached to a payment. The phone number is the primary
 * identity for mobile-money collections; email is optional and used for
 * receipts when available.
 */
export type Customer = {
  name: string;
  phoneNumber: string;
  email?: string;
};

/**
 * Destination account for a payout. The account holder name must match
 * KYC records to reduce reversal risk.
 */
export type Destination = {
  accountHolderName: string;
  accountNumber: string;
  bankName?: string;
  phone: string;
};

/**
 * Line item for an invoice. Merchants use these to render itemized
 * breakdowns on the hosted payment page.
 */
export type InvoiceItem = {
  name: string;
  quantity: number;
  /** Price per unit in the smallest currency unit (e.g. UGX shillings). */
  unitPrice: number;
};

/**
 * Bank account details required when the payment method is "bank".
 */
export type BankDetails = {
  accountNumber: string;
  bankName: string;
};

/**
 * Your own SMS text for the payer, sent when the collection succeeds. One SMS
 * per payment, so the text is capped at one SMS (160 characters).
 */
export type CollectSms = {
  /**
   * The text the payer receives, 1 to 160 characters after trimming. Each SMS
   * costs 50 UGX from your main UGX wallet before it is sent. If the wallet is
   * short or SMS is unavailable for your account, the SMS is skipped, nothing
   * is charged, and the collection is unaffected. A failed collection sends
   * nothing. With "SMS Notifications" on, this text replaces the standard
   * success SMS. Sandbox collections never send or charge.
   */
  message: string;
};

/**
 * Input for initiating a collection. The SDK abstracts provider routing,
 * so the merchant only specifies what to collect, from whom, and how.
 */
export type CollectPaymentInput = {
  amount: number;
  currency: Currency;
  customer: Customer;
  description: string;
  reference?: string;
  method?: PaymentMethod;
  bank?: BankDetails;
  metadata?: Record<string, string>;
  /**
   * Business labels to attach to the transaction. Normalized to lowercase;
   * reserved tags (`"live"`, `"test"`) are managed automatically. Max 10 tags,
   * each up to 50 characters. Useful for grouping payments by campaign, product,
   * team, or any merchant-defined dimension.
   */
  tags?: string[];
  /**
   * Your own SMS to the payer when the collection succeeds. See
   * {@link CollectSms} for the cost and when it is skipped.
   */
  sms?: CollectSms;
  /**
   * Sandbox-only forced outcome: `"success"` always succeeds, `"fail"` always
   * fails, so integration tests can walk both paths on demand. Omit for the
   * default random sandbox behavior. Rejected with a validation error when
   * used with a live key.
   */
  testOutcome?: SandboxTestOutcome;
  /**
   * Sandbox-only customer PIN gate: `"pin"` holds the payment until the
   * merchant types the customer's 5-digit PIN on the dashboard phone simulator.
   * One PIN per merchant, shared by all of that merchant's sandbox keys.
   * The wait is up to 2 minutes with 3 tries; a wrong PIN 3 times, or no answer
   * in 2 minutes, fails it. Ignored when `testOutcome` is also set. Rejected
   * with a validation error when used with a live key. The Resolve variants can
   * wait about 2 minutes, so raise `maxPollDurationMs` above that if you cap it.
   */
  prompt?: SandboxPrompt;
};

/**
 * Input for initiating a payout. Use this to disburse funds to a
 * customer's bank account or mobile-money wallet.
 */
export type MakePayoutInput = {
  amount: number;
  currency: Currency;
  customer: Customer;
  destination: Destination;
  description: string;
  reference?: string;
  metadata?: Record<string, string>;
  /** Business labels, same normalization rules as {@link CollectPaymentInput.tags}. */
  tags?: string[];
  /**
   * Sandbox-only forced outcome: `"success"` always succeeds, `"fail"` always
   * fails, so integration tests can walk both paths on demand. Omit for the
   * default random sandbox behavior. Rejected with a validation error when
   * used with a live key.
   */
  testOutcome?: SandboxTestOutcome;
  /**
   * Sandbox-only customer PIN gate: `"pin"` holds the payment until the
   * merchant types the customer's 5-digit PIN on the dashboard phone simulator.
   * One PIN per merchant, shared by all of that merchant's sandbox keys.
   * The wait is up to 2 minutes with 3 tries; a wrong PIN 3 times, or no answer
   * in 2 minutes, fails it. Ignored when `testOutcome` is also set. Rejected
   * with a validation error when used with a live key. The Resolve variants can
   * wait about 2 minutes, so raise `maxPollDurationMs` above that if you cap it.
   */
  prompt?: SandboxPrompt;
};

/**
 * Input for paying a Uganda bill (electricity, water, DStv, GOtv).
 */
export type PayBillInput = {
  amount: number;
  area?: string;
  bouquetCode?: string;
  meterNumber: string;
  phone: string;
  /** Merchant UUID. Generated when omitted, same as collect/payout. */
  reference?: string;
  utilityCode: "LIGHT" | "NWSC" | "DSTV" | "GOTV";
};

/**
 * Input for buying Uganda airtime or a data bundle.
 */
export type BuyAirtimeInput = {
  amount?: number;
  bundleId?: string;
  phone: string;
  purchaseType: "airtime" | "bundle";
  /** Merchant UUID. Generated when omitted, same as collect/payout. */
  reference?: string;
};

export type UtilityPaymentResponse = {
  reference: string;
  status: TransactionStatus;
  transactionId: string;
};

/**
 * Input for a one-shot status check. Does not start polling; returns
 * the current server-side state of the transaction.
 */
export type GetStatusInput = { reference: string };

/**
 * Input for looking up a full transaction record. At least one of
 * `id` or `reference` must be provided.
 */
export type GetTransactionInput = { id?: string; reference?: string };

/**
 * Input for phone-number pre-validation. Returns the registered name
 * on the account so merchants can confirm customer identity before
 * initiating a collection or payout.
 */
export type VerifyPhoneInput = {
  phoneNumber: string;
  purpose?: "collection" | "payout";
};

/**
 * Input for creating a hosted invoice. The returned payment link can be
 * sent to the customer via email; they open it to complete payment.
 */
export type CreateInvoiceInput = {
  amount: number;
  currency: Currency;
  /** Email address to send the invoice to. Required, invoices are email-first. */
  customerEmail: string;
  customerName?: string;
  customerPhone?: string;
  description?: string;
  dueDate?: string;
  items?: InvoiceItem[];
  merchantReference?: string;
  metadata?: Record<string, string>;
  /** Business labels, same normalization rules as {@link CollectPaymentInput.tags}. */
  tags?: string[];
};

/**
 * Input for verifying a webhook signature. Operates on raw payload bytes
 * to avoid re-serialization altering the signed content.
 */
export type VerifyWebhookInput = {
  payload: string | Uint8Array;
  signature: string;
  secret: string;
  /**
   * Replay-protection window in seconds. After the signature is verified, the
   * timestamp carried inside the signed body must be within this many seconds of
   * now, or verification fails. Defaults to 300 (5 minutes).
   *
   * `0` means a tolerance of zero seconds, maximum strictness, which rejects
   * essentially everything. It does NOT disable the check. To opt out, pass
   * `DISABLE_FRESHNESS_CHECK` deliberately (not recommended, a captured
   * webhook then verifies forever).
   */
  toleranceSeconds?: number;
};

/**
 * Full transaction record returned by lookups, event handlers, and the
 * blocking resolve variants. Contains everything a merchant needs to
 * reconcile without leaking internal provider details.
 */
export type Transaction = {
  id: string;
  reference: string;
  amount: number;
  currency: Currency;
  status: TransactionStatus;
  type: TransactionType;
  method: PaymentMethod;
  description: string;
  /**
   * Present (true) when this response replayed an existing transaction because
   * the reference was already used, same reference, same transaction. No new
   * payment was initiated; use a fresh reference to start a new one.
   */
  duplicate?: boolean;
  /**
   * The underlying operator's (telco's/bank's) own transaction id, what the
   * paying customer sees on their receipt. Use it to cross-validate customer
   * pay claims. Null until the operator reports it (typically at terminal
   * status); may be absent on older backend versions.
   */
  operatorTid?: string | null;
  phone: string;
  email: string | null;
  failureReason: string | null;
  failureCategory?: FailureCategory | null;
  failureCode?: FailureCode | null;
  /**
   * Humanized status description. For `on_hold` statuses, this provides
   * a plain-language explanation (e.g., "Payout is being reviewed and will
   * complete shortly"). For failed transactions, this is typically the same
   * as `failureReason`. Populated by the backend when available.
   */
  statusText?: string;
  metadata: Record<string, string>;
  mode: TransactionMode;
  /** True when the payment has been pending longer than the delayed threshold. */
  delayed?: boolean;
  createdAt: string;
  updatedAt: string;
};

/**
 * Lightweight status response for quick checks. Use when you only need
 * the current state, not the full transaction record.
 */
export type StatusResponse = {
  reference: string;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  id: string;
  operatorTid: string | null;
  failureReason: string | null;
  failureCategory?: FailureCategory | null;
  failureCode?: FailureCode | null;
  /**
   * Humanized status description. For `on_hold` statuses, this provides
   * a plain-language explanation (e.g., "Payout is being reviewed and will
   * complete shortly"). Populated by the backend when available.
   */
  statusText?: string;
  /** True when the payment has been pending longer than the delayed threshold. */
  delayed?: boolean;
  updatedAt: string;
};

/**
 * Result of a phone verification call. `verified` is true when the
 * provider confirms the number is active and the returned name matches
 * expectations.
 */
export type PhoneVerification = {
  phoneNumber: string;
  customerName: string;
  verified: boolean;
};

/**
 * Response from creating an invoice. `paymentLink` is the page to share
 * with the customer; `id` tells one invoice from another.
 */
export type InvoiceResponse = {
  id: string;
  /** Hosted payment links do not mint an invoice number today. */
  invoiceNumber: string | null;
  /** Direct payment URL, share this with the customer. */
  paymentLink: string;
  /** Deprecated alias of `paymentLink`, kept this window. */
  url?: string;
  amount: string;
  currency: string;
  /** `"initiated"` when created. A webhook tells you when the customer pays. */
  status: string;
};

/**
 * Merchant-facing transaction record delivered inside a webhook payload.
 * Field names match the wire JSON exactly (camelCase), merchants type
 * the `JSON.parse(req.body)` output against this directly. It is NOT
 * passed through the SDK's snake_case ↔ camelCase wire conversion.
 */
export type WebhookTransactionSnapshot = {
  transactionId: string;
  reference: string;
  /**
   * Decimal-string amount (matches backend wire JSON). Null in the rare case
   * where the backend could not read the transaction record while dispatching;
   * `transactionId` and `status` are always present, so reconcile with
   * `getStatus()` if you see one.
   */
  amount: string | null;
  currency: string | null;
  status: TransactionStatus;
  previousStatus: TransactionStatus;
  /**
   * These three are `null` whenever the backend has no value stored for the
   * transaction (older rows especially). It sends the key with an explicit
   * null rather than omitting it.
   */
  type: TransactionType | null;
  method: PaymentMethod | null;
  mode: TransactionMode | null;
  failureReason: string | null;
  failureCategory?: FailureCategory | null;
  failureCode?: FailureCode | null;
  /**
   * Present only while we deprecate the DB word `charge` on collections.
   * Read `type` (`collection`) going forward; match `legacyType` if your
   * handler still keys off `charge`.
   */
  legacyType?: "charge";
  operatorTid: string | null;
};

/**
 * Structured payload delivered to the merchant's webhook endpoint.
 * Merchants should verify the `x-nylon-signature` header before trusting
 * the data, the signature does NOT live in the body.
 */
export type WebhookPayload = {
  /** Backend delivery id (`buildDeliveryBody` field name; snake_case on the wire). */
  delivery_id: string;
  event: WebhookEventType;
  payload: WebhookTransactionSnapshot;
  timestamp: string;
};

/**
 * Called before a collect or payout payload is sent to the server.
 * Receives the full input (reference already set). Return a mutated copy to
 * override the payload, or return void/undefined to leave it unchanged.
 * Async hooks are awaited before the transport call proceeds.
 */
export type BeforeCollectHook = (
  input: CollectPaymentInput,
) => CollectPaymentInput | undefined | Promise<CollectPaymentInput | undefined>;

/**
 * The input handed to an `after*` hook. It is the final wire payload, reference
 * resolved, phone normalized, and any `before*`-hook mutations applied, so a
 * hook observes exactly what was sent. The `raw` property additionally carries
 * the untouched original merchant input (pre-normalization, pre-`before*`-hook),
 * so audit logs can record both what the merchant typed and what hit the wire.
 */
export type AfterHookInput<TInput> = TInput & { raw: TInput };

/**
 * Called after every collect call (both fire-and-forget and resolve variants)
 * regardless of outcome. Use for logging, analytics, or side-effects.
 * The result is normalized to `{ reference, status }` across both variants.
 * `input` is the sent payload; `input.raw` is the original merchant input.
 * Return value is ignored.
 */
export type AfterCollectHook = (
  result: Result<{ reference: string; status: string }, string>,
  input: AfterHookInput<CollectPaymentInput>,
) => void | Promise<void>;

/**
 * Called before a payout payload is sent to the server.
 * Same semantics as {@link BeforeCollectHook}.
 */
export type BeforePayoutHook = (
  input: MakePayoutInput,
) => MakePayoutInput | undefined | Promise<MakePayoutInput | undefined>;

/**
 * Called after every payout call (both fire-and-forget and resolve variants)
 * regardless of outcome.
 * Same semantics as {@link AfterCollectHook}.
 */
export type AfterPayoutHook = (
  result: Result<{ reference: string; status: string }, string>,
  input: AfterHookInput<MakePayoutInput>,
) => void | Promise<void>;

/**
 * Wrapper applied to every lifecycle hook. The SDK runs `fn` inside `safeTry`,
 * so a throw or rejection in merchant code never bubbles into the payment flow,
 * it is routed to `onError` instead.
 *
 * WHY `onError` is required: an unhandled hook failure in a payments SDK is the
 * worst kind of silent bug (the payment "succeeds" while a wallet credit or
 * fulfillment side-effect was lost). Forcing the merchant to declare what
 * happens on failure replaces both the old "throw and maybe crash" behaviour and
 * a silent `catch {}` with an explicit, type-enforced decision.
 */
export type SdkHook<TFn> = {
  /** Set `false` to disable this hook without removing its config. Default: true. */
  enabled?: boolean;
  /** The hook implementation. */
  fn: TFn;
  /**
   * Required. Receives the thrown/rejected value if `fn` fails. Runs inside
   * `safeTry` too, so an error here is contained as well.
   */
  onError: (error: unknown) => void | Promise<void>;
};

/**
 * Lifecycle hooks registered once at SDK creation. Each hook fires on every
 * matching operation, use them for cross-cutting concerns like logging,
 * audit trails, and payload enrichment. Every hook is wrapped in {@link SdkHook}
 * so merchant code can never crash the payment flow.
 */
export type SdkHooks = {
  beforeCollect?: SdkHook<BeforeCollectHook>;
  afterCollect?: SdkHook<AfterCollectHook>;
  beforePayout?: SdkHook<BeforePayoutHook>;
  afterPayout?: SdkHook<AfterPayoutHook>;
};

/**
 * SDK configuration supplied by the merchant at initialization.
 * All timeouts and retry limits are configurable for different
 * network environments.
 *
 * Test vs. live mode is determined by the API key, not by config, a sandbox
 * key routes to test providers, a live key processes real money.
 */
export type NylonPayConfig = {
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxPollIntervalMs?: number;
  /** Optional cap, omit to wait until the payment reaches a terminal state. */
  maxPollDurationMs?: number;
  /** Optional cap, omit to wait until the payment reaches a terminal state. */
  maxPollAttempts?: number;
  /** When a payment is flagged delayed, keep waiting (default) or return it pending. */
  onDelayed?: OnDelayedBehavior;
  fetch?: typeof globalThis.fetch;
  /** Force a new instance even if one already exists for this key+url pair. */
  force?: boolean;
  /** Lifecycle hooks for cross-cutting concerns (logging, enrichment, etc.). */
  hooks?: SdkHooks;
  /** Handle structured errors from operations on this SDK instance. */
  onError?: SdkErrorHandler;
};

/**
 * Auth headers sent with every signed request. The backend uses these
 * to verify identity, freshness, and request integrity.
 * @internal
 */
export type SdkAuthHeaders = {
  "x-nylon-key": string;
  "x-nylon-nonce": string;
  "x-nylon-signature": string;
  "x-nylon-timestamp": string;
};

/**
 * Why an SDK operation failed. Branch on these exact strings.
 *
 * - `AUTH`, invalid, missing, revoked, or expired key, bad signature, replay, scope.
 * - `VALIDATION`, input the server rejected.
 * - `LIMIT`, account or KYC transaction limits exceeded.
 * - `RATE_LIMIT`, too many requests.
 * - `ACCOUNT`, merchant account missing or not active.
 * - `PROVIDER`, payment provider rejected the operation.
 * - `DUPLICATE`, the reference belongs to another account. Retry with a new
 *   reference. Reusing a reference you own replays that transaction.
 * - `NOT_FOUND`, referenced transaction does not exist.
 * - `INTERNAL`, unexpected server-side failure.
 * - `NETWORK`, this machine is offline.
 * - `SERVICES_DOWN`, Nylon Pay did not complete the request.
 * - `TIMEOUT`, request exceeded the configured timeout.
 */
export type SdkErrorReason =
  | "AUTH"
  | "VALIDATION"
  | "LIMIT"
  | "RATE_LIMIT"
  | "ACCOUNT"
  | "PROVIDER"
  | "DUPLICATE"
  | "NOT_FOUND"
  | "INTERNAL"
  | "NETWORK"
  | "SERVICES_DOWN"
  | "TIMEOUT";

/**
 * @deprecated Use {@link SdkErrorReason}. Lowercase wire alias kept this release.
 */
export type SdkErrorCategory =
  | "auth"
  | "validation"
  | "limit"
  | "rate_limit"
  | "account"
  | "provider"
  | "duplicate"
  | "not_found"
  | "internal"
  | "network"
  | "timeout";

/**
 * Structured error returned by SDK operations. `reason` is the field to
 * branch on. `message` is for logs and alerts. `retryable` says whether
 * the same request may succeed on re-invocation.
 */
export type SdkError = {
  reason: SdkErrorReason;
  message: string;
  retryable?: boolean;
  /**
   * @deprecated Use `reason`. Lowercase wire category kept this release.
   */
  category: SdkErrorCategory;
  /**
   * @deprecated Use `reason`. String label kept for git-main installers.
   */
  code?: string;
};

/**
 * Global error handler registered when the SDK instance is created.
 * The SDK contains handler failures so they cannot change the operation result.
 */
export type SdkErrorHandler = (error: SdkError) => void | Promise<void>;

/**
 * Transport-level request envelope before wrapping in the Nile.js payload.
 * @internal
 */
export type TransportRequest = {
  action: string;
  payload: unknown;
};

/**
 * Result of a transport call. Because slang-ts only supports string errors
 * at the constructor level, the transport layer returns `Result<T, string>`
 * and callers use `parseError` to obtain a structured `SdkError`.
 * @internal
 */
export type TransportResult<T> = Result<T, string>;

/**
 * Data passed to every payment event handler. `reference` is always present;
 * `transaction` is populated for terminal status events (`success`, `failed`,
 * `cancelled`), the `processing` event can fire before the full record is
 * fetched, so use `reference` there. `error` is populated for the `"error"`
 * event (network failure, timeout, reference mismatch). `reason` is the
 * stable label to branch on.
 *
 * Note: The `processing` event fires for all non-terminal statuses, including
 * `on_hold` (review-stage payouts). Use `transaction?.statusText` for
 * human-readable status details when available.
 *
 * @example
 * ```ts
 * payment.on("success", (data: EventData) => {
 *   console.log(data.reference);              // "550e8400-e29b-41d4-a716-446655440000"
 *   console.log(data.transaction?.id);
 *   console.log(data.timestamp);              // "2026-05-30T12:00:00.000Z"
 * });
 * ```
 */
export type EventData = {
  /** The event that triggered this handler. */
  event: PaymentEvent;
  /**
   * The transaction reference. Always present, available on every event,
   * including lifecycle events fired before the full transaction record
   * has been fetched.
   */
  reference: string;
  /** Full transaction record. Present for terminal status events. */
  transaction?: Transaction;
  /** Error message. Present for the `"error"` event. */
  error?: string;
  /** Why the `"error"` event fired. Present when the failure carries a reason. */
  reason?: SdkErrorReason;
  /**
   * @deprecated Use `reason`. Lowercase wire category kept this release.
   */
  category?: SdkErrorCategory;
  /**
   * @deprecated Use `reason`. String label kept for git-main installers.
   */
  code?: string;
  /**
   * Whether re-invoking the same operation may succeed. Present for the
   * `"error"` event when known.
   */
  retryable?: boolean;
  /** ISO 8601 timestamp of when the event was emitted. */
  timestamp: string;
};

/**
 * Callback signature for {@link PaymentInstance} event handlers.
 * Receives an {@link EventData} object with the event type, transaction
 * data (if available), and timestamp.
 */
export type PaymentEventHandler = (data: EventData) => void;

/**
 * Lightweight transaction summary returned by `listTransactions`. Carries the
 * fields needed for listing and aggregation without the full provider detail
 * that `getTransaction` exposes. `tags` is included so merchants can see which
 * labels a row carries while paginating.
 */
export type TransactionSummary = {
  id: string;
  reference: string;
  amount: number;
  currency: Currency;
  status: TransactionStatus;
  type: TransactionType;
  method: string | null;
  mode: TransactionMode;
  /** Smart tags on the transaction (system + developer). */
  tags: string[];
  createdAt: string;
  updatedAt: string;
};

/**
 * Input for listing and filtering transactions. All fields are optional,
 * omitting filters returns the most recent transactions for the calling
 * key's account and mode.
 */
export type ListTransactionsInput = {
  /** Filter to transactions carrying ALL of these tags (AND semantics). */
  tags?: string[];
  status?: TransactionStatus;
  type?: TransactionType;
  /** Maximum number of results (1–100, default 20). */
  limit?: number;
  /** Zero-based offset for pagination (default 0). */
  offset?: number;
  /** ISO 8601 datetime, only transactions created at or after this time. */
  createdAfter?: string;
  /** ISO 8601 datetime, only transactions created at or before this time. */
  createdBefore?: string;
};

/**
 * Response from `listTransactions`. Includes the page of summaries, the count
 * returned, and the effective pagination/filter parameters so callers can build
 * pagination UIs without round-tripping for metadata.
 */
export type ListTransactionsResponse = {
  transactions: TransactionSummary[];
  /** Number of transactions in this page (≤ limit). */
  count: number;
  limit: number;
  offset: number;
  /** The normalized tags that were applied as filters (empty if no tag filter). */
  tags: string[];
};

/**
 * SDK instance returned by the factory. Provides all payment operations
 * and the webhook verification utility.
 *
 * Using an interface here because it defines a contract of methods
 * that an object must satisfy, which is the idiomatic use of interface
 * per project conventions.
 */
export interface NylonPaySdk {
  /**
   * Initiate a payment collection from a customer's phone or bank account.
   * Returns a {@link PaymentInstance} that polls for status updates and emits
   * events (`processing`, `success`, `failed`, `cancelled`, `error`).
   *
   * Auto-generates an idempotency `reference` if omitted. Throws *synchronously*
   * only on invalid input (zero amount, empty phone, bank method without bank
   * details, an empty or over-long `sms.message`), programmer errors caught before any network call. A server-side
   * initiation rejection (auth, limit, provider, network, timeout) does **not**
   * throw: the returned instance emits an `"error"` event carrying `reason`
   * and `retryable`, and `wait()` resolves `null`.
   *
   * @example
   * ```ts
   * const payment = await nylonpay.collectPayment({
   *   amount: 10000,
   *   currency: "UGX",
   *   customer: { name: "Jane", phoneNumber: "+256700000000" },
   *   description: "Order #1234",
   * });
   *
   * payment.on("success", ({ transaction }) => fulfillOrder(transaction));
   * payment.on("failed", ({ error }) => notifyCustomer(error));
   * payment.on("error", ({ error, reason }) => log.error(reason, error));
   * ```
   */
  collectPayment(input: CollectPaymentInput): Promise<PaymentInstance>;

  /**
   * Initiate a collection and block until the transaction reaches a terminal
   * state. The server polls internally, this is a single request/response
   * call, not client-side polling. Use for CLI tools, serverless functions,
   * or simple scripts that don't need event-driven updates.
   *
   * @example
   * ```ts
   * const result = await nylonpay.collectPaymentAndResolve({
   *   amount: 5000,
   *   currency: "UGX",
   *   customer: { name: "Jane", phoneNumber: "+256700000000" },
   *   description: "Quick payment",
   * });
   *
   * if (result.isOk) console.log("Paid:", result.value.reference);
   * ```
   */
  collectPaymentAndResolve(
    input: CollectPaymentInput,
  ): Promise<Result<Transaction, string>>;

  /**
   * Initiate a disbursement to a destination account (bank or mobile money).
   * Returns a {@link PaymentInstance} that polls for status updates and emits
   * events as the payout progresses.
   *
   * Auto-generates an idempotency `reference` if omitted. Same error semantics
   * as {@link collectPayment}: throws synchronously on invalid input, but a
   * server-side initiation rejection surfaces as an `"error"` event (with
   * `reason`/`retryable`) rather than a throw.
   *
   * @example
   * ```ts
   * const payout = await nylonpay.makePayout({
   *   amount: 50000,
   *   currency: "UGX",
   *   customer: { name: "Jane", phoneNumber: "+256700000000" },
   *   destination: { accountHolderName: "Jane Doe", accountNumber: "123456", phone: "+256700000000" },
   *   description: "Refund for order #1234",
   * });
   *
   * const tx = await payout.wait();
   * ```
   */
  makePayout(input: MakePayoutInput): Promise<PaymentInstance>;

  /**
   * Initiate a disbursement and block until the payout reaches a terminal
   * state. The server polls internally, single request/response call.
   *
   * @example
   * ```ts
   * const result = await nylonpay.makePayoutAndResolve({
   *   amount: 50000,
   *   currency: "UGX",
   *   customer: { name: "Jane", phoneNumber: "+256700000000" },
   *   destination: { accountHolderName: "Jane Doe", accountNumber: "123456", phone: "+256700000000" },
   *   description: "Refund",
   * });
   * ```
   */
  makePayoutAndResolve(
    input: MakePayoutInput,
  ): Promise<Result<Transaction, string>>;

  /**
   * Pay a Uganda bill (electricity, water, DStv, or GOtv) from the merchant wallet.
   */
  payBill(input: PayBillInput): Promise<Result<UtilityPaymentResponse, string>>;

  /**
   * Buy Uganda airtime or a data bundle from the merchant wallet.
   */
  buyAirtime(
    input: BuyAirtimeInput,
  ): Promise<Result<UtilityPaymentResponse, string>>;

  /**
   * One-shot status check for a transaction. Does not poll, returns the
   * current server-side state. Use for lightweight checks or when you
   * already have the reference from a webhook or previous call.
   *
   * @example
   * ```ts
   * const result = await nylonpay.getStatus({ reference: payment.reference });
   * if (result.isOk) console.log(result.value.status); // "successful"
   * ```
   */
  getStatus(input: GetStatusInput): Promise<Result<StatusResponse, string>>;

  /**
   * Look up a full transaction record by `id` or `reference`. At least one
   * must be provided. Returns the complete transaction including failure
   * reason, metadata, and timestamps.
   *
   * @example
   * ```ts
   * const result = await nylonpay.getTransaction({ reference: payment.reference });
   * if (result.isOk) console.log(result.value.failureReason);
   * ```
   */
  getTransaction(
    input: GetTransactionInput,
  ): Promise<Result<Transaction, string>>;

  /**
   * Pre-validate a phone number with the payment provider. Returns the
   * registered name on the account so you can confirm customer identity
   * before initiating a collection or payout.
   *
   * @example
   * ```ts
   * const result = await nylonpay.verifyPhone({ phoneNumber: "+256700000000" });
   * if (result.isOk && result.value.verified) {
   *   console.log("Registered to:", result.value.customerName);
   * }
   * ```
   */
  verifyPhone(
    input: VerifyPhoneInput,
  ): Promise<Result<PhoneVerification, string>>;

  /**
   * Create an invoice and email it to the customer. The customer receives
   * a PDF invoice plus a payment link they open to pay via mobile money.
   * Supports optional line items (max 50) for itemized breakdowns.
   * A receipt email is sent automatically after successful payment.
   *
   * Auto-generates `reference` if omitted.
   *
   * @example
   * ```ts
   * const result = await nylonpay.createInvoice({
   *   amount: 25000,
   *   currency: "UGX",
   *   customerEmail: "jane@example.com",
   *   description: "Monthly subscription",
   *   items: [{ name: "Pro Plan", quantity: 1, unitPrice: 25000 }],
   * });
   *
   * if (result.isOk) sendEmail(result.value.paymentLink);
   * ```
   */
  createInvoice(
    input: CreateInvoiceInput,
  ): Promise<Result<InvoiceResponse, string>>;

  /**
   * List transactions for the calling key's account, with optional filtering.
   * Returns lightweight summaries, use `getTransaction` for full detail.
   *
   * Tag filters use AND semantics: `tags: ["vip", "promo"]` returns only
   * transactions tagged with BOTH labels. Tags are normalized (lowercase) before
   * matching, so `"VIP"` and `"vip"` match the same rows.
   *
   * @example
   * ```ts
   * // All transactions tagged "vip" from the last week
   * const result = await nylonpay.listTransactions({
   *   tags: ["vip"],
   *   createdAfter: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
   * });
   * if (result.isOk) console.log(result.value.transactions);
   * ```
   */
  listTransactions(
    input?: ListTransactionsInput,
  ): Promise<Result<ListTransactionsResponse, string>>;

  /**
   * Convenience wrapper around `listTransactions` that filters by a single tag.
   * Equivalent to `listTransactions({ tags: [tag], ...options })`.
   *
   * @example
   * ```ts
   * const result = await nylonpay.getTransactionsByTag("campaign-q2");
   * if (result.isOk) {
   *   const total = result.value.transactions.reduce((s, t) => s + t.amount, 0);
   * }
   * ```
   */
  getTransactionsByTag(
    tag: string,
    options?: Omit<ListTransactionsInput, "tags">,
  ): Promise<Result<ListTransactionsResponse, string>>;

  /**
   * Verify that an incoming webhook payload was signed by Nylon Pay.
   * Operates on raw payload bytes (string or Uint8Array), not parsed JSON,
   * to prevent re-serialization from altering the signed content.
   *
   * Call this in your webhook handler before trusting the event data.
   *
   * @example
   * ```ts
   * app.post("/webhooks", (req, res) => {
   *   const isValid = nylonpay.verifyWebhookSignature({
   *     payload: req.rawBody,
   *     signature: req.headers["x-nylon-signature"],
   *     secret: process.env.NYLONPAY_WEBHOOK_SECRET,
   *   });
   *
   *   if (!isValid) return res.status(401).send("Invalid signature");
   *   // Process the verified webhook event
   * });
   * ```
   */
  verifyWebhookSignature(input: VerifyWebhookInput): boolean;
}

/**
 * Event-driven handle for an async payment operation. Subscribe to status
 * transitions with `on`/`once`/`off`, or block until completion with `wait`.
 *
 * Using an interface here because it defines a contract of methods
 * that an object must satisfy, which is the idiomatic use of interface
 * per project conventions.
 */
export interface PaymentInstance {
  /** The transaction reference. Immutable after creation. */
  readonly reference: string;

  /** Current transaction status, set from the initiation response and updated on each status change. */
  readonly status: TransactionStatus;

  /**
   * Register a handler for a payment event. Fires every time the event
   * occurs. Returns the instance for chaining.
   *
   * Events: `"processing"`, `"success"`, `"failed"`, `"cancelled"`, `"error"`
   *
   * @example
   * ```ts
   * payment.on("success", ({ transaction }) => fulfillOrder(transaction));
   * payment.on("error", ({ error }) => log.error(error));
   * ```
   */
  on(event: PaymentEvent, handler: PaymentEventHandler): PaymentInstance;

  /**
   * Register a handler that fires at most once, then auto-unsubscribes.
   * Useful for one-shot terminal event handlers. Returns the instance.
   *
   * @example
   * ```ts
   * payment.once("success", ({ transaction }) => sendReceipt(transaction));
   * ```
   */
  once(event: PaymentEvent, handler: PaymentEventHandler): PaymentInstance;

  /**
   * Remove a previously registered handler. Safe to call for a handler
   * that was never registered. Returns the instance.
   */
  off(event: PaymentEvent, handler: PaymentEventHandler): PaymentInstance;

  /**
   * Block until the transaction reaches a terminal state. Resolves with
   * the full {@link Transaction} on success, or `null` on failure,
   * cancellation, or polling error. Never rejects.
   *
   * @example
   * ```ts
   * const tx = await payment.wait();
   * if (tx) {
   *   console.log("Paid:", tx.amount, tx.currency);
   * } else {
   *   console.error("Payment did not succeed");
   * }
   * ```
   */
  wait(): Promise<Transaction | null>;
}
