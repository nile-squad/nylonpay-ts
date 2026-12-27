/**
 * SDK instance providing all merchant-facing payment operations.
 * Created via createNylonPay factory and returned as NylonPaySdk.
 */

import { randomUUID } from "node:crypto";
import { Err, Ok, type Result, safeTry } from "slang-ts";
import { createPaymentInstance } from "./payment";
import { isValidPhoneFormat, normalizePhone } from "./phone";
import { isTerminalTransactionStatus } from "./poll-interval";
import { pollUntilTerminal } from "./poll-until-terminal";
import { SDK_ACTIONS } from "./sdk.config";
import { buildSdkError } from "./sdk-error";
import { createSdkError, createTransport, parseError } from "./transport";
import {
  type BuyAirtimeInput,
  type CollectPaymentInput,
  type CollectSms,
  type CreateInvoiceInput,
  type GetStatusInput,
  type GetTransactionInput,
  type InvoiceResponse,
  type ListTransactionsInput,
  type ListTransactionsResponse,
  type MakePayoutInput,
  type NylonPaySdk,
  type PayBillInput,
  type PaymentInstance,
  type PhoneVerification,
  SANDBOX_PROMPTS,
  SANDBOX_TEST_OUTCOMES,
  type SdkErrorHandler,
  type SdkHook,
  type SdkHooks,
  type StatusResponse,
  type Transaction,
  type TransactionStatus,
  type UtilityPaymentResponse,
  type VerifyPhoneInput,
  type VerifyWebhookInput,
} from "./types";
import { verifyWebhookSignature } from "./verify-webhook";

export type { NylonPaySdk } from "./types";

type ResolvedConfig = {
  apiKey: string;
  apiSecret: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  maxPollIntervalMs: number;
  maxPollDurationMs?: number;
  maxPollAttempts?: number;
  onDelayed: "wait" | "return";
  fetch: typeof globalThis.fetch;
  hooks?: SdkHooks;
  onError?: SdkErrorHandler;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the idempotency reference for a create call: auto-generate a UUID v4
 * when the merchant omits it, otherwise validate their value is a valid UUID
 * (any version) *synchronously* (like validateAmount) so a bad reference throws
 * locally instead of costing a backend round-trip.
 */
function resolveReference(reference?: string): string {
  if (reference === undefined) {
    return randomUUID();
  }
  if (!UUID_REGEX.test(reference)) {
    throwValidation("reference must be a valid UUID");
  }
  return reference;
}

/**
 * Run a lifecycle hook safely. A disabled or unset hook is a no-op. The hook's
 * `fn` runs inside `safeTry` so a throw/rejection in merchant code never bubbles
 * into the payment flow. It is routed to the hook's `onError` (which is itself
 * wrapped, so a faulty handler can't crash us either).
 *
 * Returns the hook's resolved value on success, or `undefined` when the hook was
 * skipped or failed. Callers treat `undefined` as "no override", for before
 * hooks that means the original payload is used unchanged.
 */
async function runHook<TFn extends (...args: never[]) => unknown>(
  hook: SdkHook<TFn> | undefined,
  ...args: Parameters<TFn>
): Promise<Awaited<ReturnType<TFn>> | undefined> {
  if (!hook || hook.enabled === false) return undefined;

  const result = await safeTry(async () => hook.fn(...args));
  // safeTry widens the success value to `unknown` through the generic bound;
  // by construction it is the hook's resolved return type.
  if (result.isOk) return result.value as Awaited<ReturnType<TFn>>;

  await safeTry(async () => hook.onError(result.error));
  return undefined;
}

/**
 * Throw a categorized input-validation error. Keeps thrown errors consistent
 * with transport-init failures so a merchant's `catch (e)` can always read
 * `e.reason` (here always `"VALIDATION"`).
 */
function throwValidation(message: string): never {
  throw createSdkError(buildSdkError({ reason: "VALIDATION", message }));
}

/** Validate collection amount is a positive integer. Uganda keeps 500. */
function validateCollectionAmount(amount: number, currency = "UGX"): void {
  if (!Number.isInteger(amount) || amount <= 0) {
    throwValidation("amount must be a positive integer");
  }
  if (!hasNoNylonFloor(currency) && amount < 500) {
    throwValidation("Collection amount must be at least 500 UGX");
  }
}

/** Validate payout amount is a positive integer. Uganda keeps 5000. */
function validatePayoutAmount(amount: number, currency = "UGX"): void {
  if (!Number.isInteger(amount) || amount <= 0) {
    throwValidation("amount must be a positive integer");
  }
  if (!hasNoNylonFloor(currency) && amount < 5000) {
    throwValidation("Payout amount must be at least 5000 UGX");
  }
}

const NO_NYLON_FLOOR = new Set(["CDF", "KES", "RWF", "TZS", "XAF"]);

function hasNoNylonFloor(currency: string): boolean {
  return NO_NYLON_FLOOR.has(currency.toUpperCase());
}

/**
 * Validate the sandbox-only forced outcome. The type already constrains
 * merchants in TypeScript; this runtime check protects plain-JS callers and
 * `before*` hook mutations (which re-run validation via
 * {@link applyBeforeHookMutation}).
 */
function validateTestOutcome(testOutcome: string | undefined): void {
  if (
    testOutcome !== undefined &&
    !(SANDBOX_TEST_OUTCOMES as readonly string[]).includes(testOutcome)
  ) {
    throwValidation(
      'testOutcome must be "success", "fail", or a Nylon failure code',
    );
  }
}

/**
 * Validate the sandbox-only customer PIN gate. Same role as
 * {@link validateTestOutcome}: the type constrains TypeScript callers, this
 * check covers plain-JS callers and `before*` hook mutations.
 */
function validateSandboxPrompt(prompt: string | undefined): void {
  if (
    prompt !== undefined &&
    !(SANDBOX_PROMPTS as readonly string[]).includes(prompt)
  ) {
    throwValidation('prompt must be "pin"');
  }
}

/** One SMS: the longest custom text we send for a collection. */
const SMS_MESSAGE_MAX_LENGTH = 160;

/**
 * Validate the optional custom SMS and return it trimmed, or `undefined` when
 * the merchant did not ask for one. WHY trim here: the length rule counts the
 * trimmed text, so the wire carries exactly what was counted. Same role as
 * {@link validateTestOutcome}: it also covers plain-JS callers and `before*`
 * hook mutations.
 */
function normalizeSms(sms: CollectSms | undefined): CollectSms | undefined {
  if (sms === undefined) return undefined;
  const message = typeof sms?.message === "string" ? sms.message.trim() : "";
  if (message.length === 0) {
    throwValidation(
      `sms.message cannot be empty. Write the text to send, up to ${SMS_MESSAGE_MAX_LENGTH} characters.`,
    );
  }
  if (message.length > SMS_MESSAGE_MAX_LENGTH) {
    throwValidation(
      `sms.message is too long for one SMS. Use ${SMS_MESSAGE_MAX_LENGTH} characters or fewer.`,
    );
  }
  return { message };
}

/** Validate that a string value is non-empty. */
function validateNonEmpty(value: string, fieldName: string): void {
  if (!value || value.trim() === "") {
    throwValidation(`${fieldName} is required`);
  }
}

/**
 * Validate a normalized phone number's format synchronously, mirroring the
 * backend's cheap check so malformed input (e.g. "not-a-phone", "123") fails
 * before a network round-trip instead of surfacing as an opaque provider error.
 */
function validatePhoneFormat(normalizedPhone: string, fieldName: string): void {
  if (!isValidPhoneFormat(normalizedPhone)) {
    throwValidation(`${fieldName} must be a valid phone number`);
  }
}

/**
 * Validate and normalize a collect input into the wire payload. Runs every
 * synchronous check (reference length, amount, required fields, phone format)
 * and returns the payload with the reference resolved and the phone normalized.
 *
 * WHY a single helper: it is run twice, once on the original input and again on
 * a `before*` hook's mutated output, so a hook can never bypass validation
 * (invariant #12). Sharing one function keeps the two passes identical.
 */
function prepareCollectPayload(
  input: CollectPaymentInput,
): CollectPaymentInput & { reference: string } {
  const reference = resolveReference(input.reference);
  validateCollectionAmount(input.amount, input.currency);
  validateTestOutcome(input.testOutcome);
  validateSandboxPrompt(input.prompt);
  validateNonEmpty(input.customer.name, "customer.name");
  validateNonEmpty(input.customer.phoneNumber, "customer.phoneNumber");
  const normalizedPhone = normalizePhone(
    input.customer.phoneNumber,
    input.currency,
  );
  validatePhoneFormat(normalizedPhone, "customer.phoneNumber");
  validateNonEmpty(input.description, "description");
  if (input.method === "bank" && !input.bank) {
    throwValidation('bank details are required when method is "bank"');
  }
  const sms = normalizeSms(input.sms);

  return {
    ...input,
    reference,
    customer: { ...input.customer, phoneNumber: normalizedPhone },
    ...(sms ? { sms } : {}),
  };
}

/**
 * Validate and normalize a payout input into the wire payload. Payout sibling of
 * {@link prepareCollectPayload}, run on both the original input and any
 * `before*` hook output so hooks cannot bypass validation (invariant #12).
 */
function preparePayoutPayload(
  input: MakePayoutInput,
): MakePayoutInput & { reference: string } {
  const reference = resolveReference(input.reference);
  validatePayoutAmount(input.amount, input.currency);
  validateTestOutcome(input.testOutcome);
  validateSandboxPrompt(input.prompt);
  validateNonEmpty(input.customer.name, "customer.name");
  validateNonEmpty(input.customer.phoneNumber, "customer.phoneNumber");
  const normalizedPhone = normalizePhone(
    input.customer.phoneNumber,
    input.currency,
  );
  validatePhoneFormat(normalizedPhone, "customer.phoneNumber");
  validateNonEmpty(input.description, "description");
  validateNonEmpty(
    input.destination.accountHolderName,
    "destination.accountHolderName",
  );
  validateNonEmpty(
    input.destination.accountNumber,
    "destination.accountNumber",
  );
  validateNonEmpty(input.destination.phone, "destination.phone");
  const destinationPhone = normalizePhone(
    input.destination.phone,
    input.currency,
  );
  validatePhoneFormat(destinationPhone, "destination.phone");

  return {
    ...input,
    reference,
    customer: { ...input.customer, phoneNumber: destinationPhone },
    destination: { ...input.destination, phone: destinationPhone },
  };
}

/**
 * Apply a `before*` hook's mutated output and re-validate it. Returns the
 * re-prepared wire payload. The resolved reference is preserved when the hook
 * omits one (keeps the original idempotency key), and the full validation suite
 * re-runs so the hook cannot smuggle invalid values past the checks.
 */
function applyBeforeHookMutation<TInput extends { reference?: string }>(
  mutated: TInput,
  current: TInput & { reference: string },
  prepare: (input: TInput) => TInput & { reference: string },
): TInput & { reference: string } {
  return prepare({
    ...mutated,
    reference: mutated.reference ?? current.reference,
  });
}

/**
 * Create an SDK instance with resolved configuration.
 * Returns an object implementing the NylonPaySdk interface.
 */
export function createSdkInstance(config: ResolvedConfig): NylonPaySdk {
  const transport = createTransport({
    apiKey: config.apiKey,
    apiSecret: config.apiSecret,
    baseUrl: config.baseUrl,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    fetch: config.fetch,
    onError: config.onError,
  });

  const commonDeps = {
    fetchStatus: (input: GetStatusInput) =>
      transport.send<StatusResponse>({
        action: SDK_ACTIONS.getStatus,
        payload: input,
      }),
    fetchTransaction: (input: GetTransactionInput) =>
      transport.send<Transaction>({
        action: SDK_ACTIONS.getTransaction,
        payload: input,
      }),
    pollIntervalMs: config.maxPollIntervalMs,
    maxPollDuration: config.maxPollDurationMs,
    maxPollAttempts: config.maxPollAttempts,
    onDelayed: config.onDelayed,
  };

  const pollDeps = {
    fetchStatus: commonDeps.fetchStatus,
    fetchTransaction: commonDeps.fetchTransaction,
    maxPollAttempts: config.maxPollAttempts,
    maxPollDurationMs: config.maxPollDurationMs,
    onDelayed: config.onDelayed,
    pollIntervalMs: config.maxPollIntervalMs,
  };

  async function continueResolveIfNeeded(
    transaction: Transaction,
  ): Promise<Result<Transaction, string>> {
    if (isTerminalTransactionStatus(transaction.status)) {
      return Ok(transaction);
    }
    return pollUntilTerminal({
      ...pollDeps,
      reference: transaction.reference,
    });
  }

  /**
   * Initiate a collection payment.
   * Auto-generates reference if omitted. Returns a PaymentInstance
   * that emits events as the transaction progresses.
   */
  async function collectPayment(
    input: CollectPaymentInput,
  ): Promise<PaymentInstance> {
    let payload = prepareCollectPayload(input);
    const mutated = await runHook(config.hooks?.beforeCollect, payload);
    if (mutated != null) {
      payload = applyBeforeHookMutation(
        mutated,
        payload,
        prepareCollectPayload,
      );
    }

    const result = await transport.send<{
      reference: string;
      status: TransactionStatus;
    }>({
      action: SDK_ACTIONS.collectPayment,
      payload,
    });

    await runHook(
      config.hooks?.afterCollect,
      result.isOk
        ? Ok({ reference: result.value.reference, status: result.value.status })
        : Err(result.error),
      { ...payload, raw: input },
    );

    // Initiation failed (invalid key, signature, limit, provider reject). The
    // transaction never started, return a PaymentInstance that emits an
    // "error" event instead of throwing, so merchants handle it via events.
    if (result.isErr) {
      const sdkErr = parseError(result.error);
      return createPaymentInstance(
        { reference: payload.reference, status: "pending" },
        { ...commonDeps, initialError: sdkErr },
      );
    }

    return createPaymentInstance(result.value, commonDeps);
  }

  /**
   * Initiate a collection and block until terminal state.
   * Server polls internally; merchant gets the full transaction record.
   */
  async function collectPaymentAndResolve(
    input: CollectPaymentInput,
  ): Promise<Result<Transaction, string>> {
    let payload = prepareCollectPayload(input);
    const mutated = await runHook(config.hooks?.beforeCollect, payload);
    if (mutated != null) {
      payload = applyBeforeHookMutation(
        mutated,
        payload,
        prepareCollectPayload,
      );
    }

    const result = await transport.send<Transaction>({
      action: SDK_ACTIONS.collectPaymentAndResolve,
      payload,
    });

    await runHook(
      config.hooks?.afterCollect,
      result.isOk
        ? Ok({ reference: result.value.reference, status: result.value.status })
        : Err(result.error),
      { ...payload, raw: input },
    );

    if (result.isOk) {
      return continueResolveIfNeeded(result.value);
    }
    return Err(result.error);
  }

  /**
   * Initiate a payout.
   * Auto-generates reference if omitted. Returns a PaymentInstance
   * that emits events as the transaction progresses.
   */
  async function makePayout(input: MakePayoutInput): Promise<PaymentInstance> {
    let payload = preparePayoutPayload(input);
    const mutated = await runHook(config.hooks?.beforePayout, payload);
    if (mutated != null) {
      payload = applyBeforeHookMutation(mutated, payload, preparePayoutPayload);
    }

    const result = await transport.send<{
      reference: string;
      status: TransactionStatus;
    }>({
      action: SDK_ACTIONS.makePayout,
      payload,
    });

    await runHook(
      config.hooks?.afterPayout,
      result.isOk
        ? Ok({ reference: result.value.reference, status: result.value.status })
        : Err(result.error),
      { ...payload, raw: input },
    );

    // Initiation failed, return a PaymentInstance that emits an "error"
    // event instead of throwing (see collectPayment for rationale).
    if (result.isErr) {
      const sdkErr = parseError(result.error);
      return createPaymentInstance(
        { reference: payload.reference, status: "pending" },
        { ...commonDeps, initialError: sdkErr },
      );
    }

    return createPaymentInstance(result.value, commonDeps);
  }

  /**
   * Initiate a payout and block until terminal state.
   * Server polls internally; merchant gets the full transaction record.
   */
  async function makePayoutAndResolve(
    input: MakePayoutInput,
  ): Promise<Result<Transaction, string>> {
    let payload = preparePayoutPayload(input);
    const mutated = await runHook(config.hooks?.beforePayout, payload);
    if (mutated != null) {
      payload = applyBeforeHookMutation(mutated, payload, preparePayoutPayload);
    }

    const result = await transport.send<Transaction>({
      action: SDK_ACTIONS.makePayoutAndResolve,
      payload,
    });

    await runHook(
      config.hooks?.afterPayout,
      result.isOk
        ? Ok({ reference: result.value.reference, status: result.value.status })
        : Err(result.error),
      { ...payload, raw: input },
    );

    if (result.isOk) {
      return continueResolveIfNeeded(result.value);
    }
    return Err(result.error);
  }

  /**
   * Pay a Uganda bill from the merchant wallet.
   */
  async function payBill(
    input: PayBillInput,
  ): Promise<Result<UtilityPaymentResponse, string>> {
    validateNonEmpty(input.meterNumber, "meterNumber");
    validateNonEmpty(input.phone, "phone");
    const phone = normalizePhone(input.phone);
    validatePhoneFormat(phone, "phone");
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throwValidation("amount must be a positive integer");
    }
    const reference = resolveReference(input.reference);

    const result = await transport.send<UtilityPaymentResponse>({
      action: SDK_ACTIONS.payBill,
      payload: { ...input, phone, reference },
    });
    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Buy Uganda airtime or a data bundle from the merchant wallet.
   */
  async function buyAirtime(
    input: BuyAirtimeInput,
  ): Promise<Result<UtilityPaymentResponse, string>> {
    validateNonEmpty(input.phone, "phone");
    const phone = normalizePhone(input.phone);
    validatePhoneFormat(phone, "phone");
    if (input.purchaseType === "airtime") {
      if (
        input.amount == null ||
        !Number.isInteger(input.amount) ||
        input.amount <= 0
      ) {
        throwValidation("amount must be a positive integer");
      }
    } else if (!input.bundleId || input.bundleId.trim() === "") {
      throwValidation("bundleId is required");
    }
    const reference = resolveReference(input.reference);

    const result = await transport.send<UtilityPaymentResponse>({
      action: SDK_ACTIONS.buyAirtime,
      payload: { ...input, phone, reference },
    });
    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Get the current status of a transaction.
   * Lightweight check that returns only status fields.
   */
  async function getStatus(
    input: GetStatusInput,
  ): Promise<Result<StatusResponse, string>> {
    validateNonEmpty(input.reference, "reference");

    const result = await transport.send<StatusResponse>({
      action: SDK_ACTIONS.getStatus,
      payload: input,
    });

    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Get the full transaction record.
   * Requires at least one of id or reference.
   */
  async function getTransaction(
    input: GetTransactionInput,
  ): Promise<Result<Transaction, string>> {
    if (!input.id && !input.reference) {
      throwValidation("id or reference is required");
    }

    const result = await transport.send<Transaction>({
      action: SDK_ACTIONS.getTransaction,
      payload: input,
    });

    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Verify a phone number with the provider.
   * Returns the registered name for identity confirmation.
   */
  async function verifyPhone(
    input: VerifyPhoneInput,
  ): Promise<Result<PhoneVerification, string>> {
    validateNonEmpty(input.phoneNumber, "phoneNumber");
    const normalizedPhone = normalizePhone(input.phoneNumber);
    validatePhoneFormat(normalizedPhone, "phoneNumber");

    const result = await transport.send<PhoneVerification>({
      action: SDK_ACTIONS.verifyPhone,
      payload: { ...input, phoneNumber: normalizedPhone },
    });

    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Create a hosted invoice.
   * Auto-generates reference if omitted. Returns payment link and token.
   */
  async function createInvoice(
    input: CreateInvoiceInput,
  ): Promise<Result<InvoiceResponse, string>> {
    validateCollectionAmount(input.amount, input.currency);
    validateNonEmpty(input.customerEmail, "customerEmail");

    if (input.items) {
      if (input.items.length > 50) {
        throwValidation("items must not exceed 50");
      }
      for (const item of input.items) {
        if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
          throwValidation("item quantity must be a positive integer");
        }
        if (!Number.isInteger(item.unitPrice) || item.unitPrice <= 0) {
          throwValidation("item unitPrice must be a positive integer");
        }
      }
    }

    const result = await transport.send<InvoiceResponse>({
      action: SDK_ACTIONS.createInvoice,
      payload: input,
    });

    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * List transactions with optional tag/status/type/date filters.
   * Returns lightweight summaries; use getTransaction for full detail.
   */
  async function listTransactions(
    input?: ListTransactionsInput,
  ): Promise<Result<ListTransactionsResponse, string>> {
    const result = await transport.send<ListTransactionsResponse>({
      action: SDK_ACTIONS.listTransactions,
      payload: input ?? {},
    });

    if (result.isOk) {
      return Ok(result.value);
    }
    return Err(result.error);
  }

  /**
   * Convenience: list transactions for a single tag.
   * Delegates to listTransactions with tags: [tag].
   */
  async function getTransactionsByTag(
    tag: string,
    options?: Omit<ListTransactionsInput, "tags">,
  ): Promise<Result<ListTransactionsResponse, string>> {
    return listTransactions({ ...options, tags: [tag] });
  }

  /**
   * Verify a webhook payload signature.
   * Delegates to the standalone verifyWebhookSignature utility.
   */
  function verifyWebhook(input: VerifyWebhookInput): boolean {
    return verifyWebhookSignature(input);
  }

  const sdk: NylonPaySdk = {
    collectPayment,
    collectPaymentAndResolve,
    makePayout,
    makePayoutAndResolve,
    payBill,
    buyAirtime,
    getStatus,
    getTransaction,
    listTransactions,
    getTransactionsByTag,
    verifyPhone,
    createInvoice,
    verifyWebhookSignature: verifyWebhook,
  };

  return sdk;
}
