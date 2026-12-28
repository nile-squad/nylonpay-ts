# Nylon Pay TypeScript SDK

Server-side SDK for integrating Nylon Pay into merchant applications. Supports TypeScript and JavaScript (ESM and CJS).

This package is the reference implementation of the [Nylon Pay SDK Spec](https://github.com/nile-squad/specs/blob/main/nylonpay-sdk-spec/spec.md), the canonical, language-agnostic contract for building Nylon Pay SDKs in any language.

[Full documentation](https://docs.nylonpay.com/docs)

## Install

```bash
npm install @nile-squad/nylonpay-ts
```

## Quick Start

```ts
import { createNylonPay } from "@nile-squad/nylonpay-ts";

const nylonpay = createNylonPay({
  apiKey: "npk_...",
  apiSecret: "nps_...",
  onError: (error) => {
    if (error.reason === "SERVICES_DOWN") {
      pausePaymentAttempts(error.message);
    }
  },
});

const payment = await nylonpay.collectPayment({
  amount: 10000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  description: "Order #1234",
});

payment.on("success", ({ transaction }) => fulfillOrder(transaction));
payment.on("failed", ({ error }) => notifyCustomer(error));
```

## Configuration

Use your test keys to work in sandbox, or your production keys to go live.

| Option | Required | Default | Description |
|---|---|---|---|
| `apiKey` | Yes | | Must start with `npk_` |
| `apiSecret` | Yes | | Must start with `nps_` |
| `baseUrl` | No | `https://api.nylonpay.com/api/services` | Override for a custom endpoint. `LEGACY_BASE_URL` is the original address, still served |
| `timeoutMs` | No | `90000` | Request timeout in milliseconds |
| `maxRetries` | No | `3` | Retry count for failed requests |
| `maxPollIntervalMs` | No | `2000` | Polling interval for async payments |
| `maxPollDurationMs` | No | *(none)* | Optional cap on total polling time. Omit to wait until terminal. |
| `maxPollAttempts` | No | *(none)* | Optional cap on poll count. Omit to wait until terminal. |
| `onDelayed` | No | `"wait"` | `"return"` hands back a delayed still-pending payment; `"wait"` keeps polling |
| `onError` | No | *(none)* | Global handler for structured operation errors on this SDK instance |

## Operations

### collectPayment

Initiate a payment collection. Returns a `PaymentInstance` with event-driven updates.

```ts
const payment = await nylonpay.collectPayment({
  amount: 10000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  description: "Order #1234",
  method: "mobileMoney",
  reference: crypto.randomUUID(), // one per payment. Save it with the order
});

payment.on("success", ({ transaction }) => { /* ... */ });
payment.on("failed", ({ error }) => { /* ... */ });
```

`reference` is optional and auto-generated if omitted. A supplied reference must be
a valid UUID (any version); the SDK throws a `validation` error otherwise. Omit the
field to auto-generate a UUID v4.

### collectPaymentAndResolve

Block until the collection reaches a terminal state. Single request and response; the server resolves the payment and returns the final state.

```ts
const result = await nylonpay.collectPaymentAndResolve({
  amount: 5000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  description: "Quick payment",
});

if (result.isOk) console.log("Paid:", result.value.reference);
```

### Send your own text to the payer

Add `sms` to `collectPayment` or `collectPaymentAndResolve` to send the payer your own SMS when the payment succeeds.

```ts
const payment = await nylonpay.collectPayment({
  amount: 10000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  description: "Loan repayment",
  sms: { message: "Thanks. Your loan balance is UGX 40,000." },
});
```

- `sms.message` is 1 to 160 characters after trimming, so it fits one SMS. An empty or longer text throws a `validation` error before anything is sent.
- The SMS goes out when the payment succeeds. A failed payment sends nothing.
- Each SMS costs 50 UGX, taken from your main UGX wallet before it is sent. If the wallet is short, or SMS is unavailable for your account, the SMS is skipped and nothing is charged. The payment is never affected.
- With **SMS Notifications** on, your text replaces the standard success SMS, so the payer gets one SMS per payment.
- Sandbox payments never send or charge an SMS.

### makePayout

Send funds to a destination mobile money wallet or bank account. `destination.phone` is required on every payout.

```ts
const payout = await nylonpay.makePayout({
  amount: 50000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  destination: {
    accountHolderName: "Jane Doe",
    accountNumber: "123456",
    phone: "+256700000000",
  },
  description: "Refund for order #1234",
});

const tx = await payout.wait();
```

### makePayoutAndResolve

Block until the payout reaches a terminal state. Single request and response.

```ts
const result = await nylonpay.makePayoutAndResolve({
  amount: 50000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  destination: {
    accountHolderName: "Jane Doe",
    accountNumber: "123456",
    phone: "+256700000000",
  },
  description: "Refund",
});
```

### Sandbox options

With a sandbox key, `collectPayment`, `collectPaymentAndResolve`, `makePayout` and `makePayoutAndResolve` accept two test-only options:

- `testOutcome: "success" | "fail"` (or a failure code) forces the result.
- `prompt: "pin"` holds the payment until the merchant types the customer's 5-digit PIN, shown on the dashboard phone simulator. The wait is up to about 2 minutes with 3 tries. The PIN is one per merchant and works with every sandbox key of that merchant.

If both are set, `testOutcome` wins. With neither, the sandbox decides on its own. A live key rejects both. The `AndResolve` variants can wait about 2 minutes with `prompt`, so raise `maxPollDurationMs` above that if you cap polling.

## Payout Lifecycle

`makePayout` returns immediately with a `reference` for tracking and idempotent retries. The payout status flows through several stages:

- **`pending`**, Payout accepted and queued for processing
- **`processing`**, Payout is being processed
- **`on_hold`**, Payout waiting on review. Polling continues and it finishes on its own as `successful`, `failed`, or `cancelled`.
- **`successful`**, Payout completed; funds sent to destination
- **`failed`**, Payout failed; funds refunded to merchant account
- **`cancelled`**, Payout was cancelled by the merchant

A mobile money payout from a `KES`, `TZS`, `RWF`, `CDF`, or `XAF` wallet goes to a number in that wallet's own country. The SDK refuses a number from another country with the `account` reason; send those from the dashboard, where you confirm the exchange rate.

**Polling and webhooks:** Monitor payout progress by:
1. Subscribing to `"processing"` events (covers `pending`, `processing`, and `on_hold` states)
2. Listening for terminal events: `"success"`, `"failed"`, `"cancelled"`
3. Receiving webhook notifications at your configured endpoint

The SDK keeps polling while a payout is `on_hold` and stops when it reaches a final state. `statusText` carries the review sentence, for example "This payout is being reviewed and will complete shortly."

```ts
const payout = await nylonpay.makePayout({ /* ... */ });

payout.on("processing", ({ reference, transaction }) => {
  // Payout is in flight (pending, processing, or on_hold)
  if (transaction?.status === "on_hold") {
    console.log("Payout under review:", transaction.statusText);
    // "This payout is being reviewed and will complete shortly"
  }
});

payout.on("success", ({ transaction }) => {
  console.log("Payout complete:", transaction?.reference);
});

// Or wait for terminal state
const tx = await payout.wait();
if (tx) {
  console.log("Final status:", tx.status);
}
```

### getStatus

One-shot status check for a transaction. Returns the current server-side state in a single call.

```ts
const result = await nylonpay.getStatus({ reference: "550e8400-e29b-41d4-a716-446655440000" });
if (result.isOk) console.log(result.value.status);
```

### getTransaction

Look up a full transaction record by `id` or `reference`. At least one must be provided.

```ts
const result = await nylonpay.getTransaction({ reference: "550e8400-e29b-41d4-a716-446655440000" });
if (result.isOk) console.log(result.value.failureReason);
```

### verifyPhone

Pre-validate a phone number and get the registered name.

```ts
const result = await nylonpay.verifyPhone({ phoneNumber: "+256700000000" });
if (result.isOk && result.value.verified) {
  console.log("Registered to:", result.value.customerName);
}
```

Kenya, Tanzania, Rwanda, DR Congo, and Republic of Congo numbers work too: pass them
with the country code (`+254710000000`). A Republic of Congo number keeps its `0`
after the code (`+242061234567`). A local number starting with `0` is treated as Uganda.

### createInvoice

Generate a hosted payment link. Card payments run through this hosted flow. Invoices require an approved Level 2 account in every currency.

```ts
const result = await nylonpay.createInvoice({
  amount: 25000,
  currency: "UGX",
  customerEmail: "customer@example.com",
  description: "Monthly subscription",
  items: [{ name: "Pro Plan", quantity: 1, unitPrice: 25000 }],
});

if (result.isOk) sendEmail(result.value.paymentLink);
```

### verifyWebhookSignature

Verify incoming webhook payloads before processing. The signature is the value of the `x-nylon-signature-v2` header, or of `x-nylon-signature`. Use your webhook secret, which is separate from your API secret.

```ts
app.post("/webhooks", (req, res) => {
  const isValid = nylonpay.verifyWebhookSignature({
    payload: req.rawBody,
    signature: req.headers["x-nylon-signature-v2"],
    secret: process.env.NYLONPAY_WEBHOOK_SECRET ?? "",
  });

  if (!isValid) return res.status(401).send("Invalid signature");
});
```

## Metrics

Read your balances and totals from your own system: the same figures as the
balance card on your dashboard. Metrics have their own client and their own kind
of key. Create the key under **API Settings** on your dashboard, with the type
**Metrics (read only)**. Owners and admins can create one, and it is a live key.

```ts
import { createNylonMetrics } from "@nile-squad/nylonpay-ts";

const metrics = createNylonMetrics({
  apiKey: process.env.NYLONPAY_METRICS_KEY!,
  apiSecret: process.env.NYLONPAY_METRICS_SECRET!,
});

const result = await metrics.getMetrics();

if (result.isOk) {
  for (const wallet of result.value.wallets) {
    console.log(wallet.currency, wallet.balance);
  }
}
```

**Read once every 5 minutes.** The limit is shared by every metrics key of your
business. A request inside that time fails with the reason `RATE_LIMIT`, and the
message says how long to wait. Save the answer and show it from your own system
in between.

Each wallet carries:

| Field | Description |
|---|---|
| `country`, `currency` | Which wallet this is |
| `balance` | The balance your dashboard shows for the wallet |
| `netCollected` | What came in, less the fees you paid on it |
| `netPaidOut` | What went out in payouts, with their fees |
| `netWithdrawn` | What you withdrew, with its fees |
| `feesPaid` | Every Nylon Pay fee on the wallet |
| `averageProcessingTimeMs` | `all`, `successful` and `failed`, in milliseconds. `null` while no payment has finished that way |
| `monthlyLimit` | `limit`, `used`, `reached` and `resetsAt`. `null` on a wallet with no monthly limit |
| `accounts` | The accounts under the wallet: `id`, `name`, `status`, `currency`, `balance` |

Amounts are decimal text in the wallet's own currency, for example `"1250000"` or
`"18.75"`. The totals cover the life of the wallet. `readAt` on the answer is
when the figures were read.

`createNylonMetrics` takes `apiKey`, `apiSecret`, `baseUrl`, `timeoutMs` and
`onError`, with the same defaults as `createNylonPay`. `getMetrics` sends one
request and reports the outcome.

## PaymentInstance Events

`collectPayment` and `makePayout` return a `PaymentInstance` with event-driven updates. The SDK automatically polls for status changes and emits events as the transaction progresses.

| Event | Description |
|---|---|
| `processing` | Transaction is being processed (covers `pending`, `processing`, and `on_hold` states) |
| `success` | Transaction completed successfully |
| `failed` | Transaction failed |
| `cancelled` | Transaction was cancelled |
| `error` | Network or polling error |

A payout on `on_hold` is waiting on review and completes on its own. Polling continues automatically; read `transaction?.statusText` for the review sentence.

```ts
payment.on("success", ({ transaction }) => { /* ... */ });
payment.once("success", ({ transaction }) => { /* fires once */ });
payment.off("success", handler);

const tx = await payment.wait();
```

**Delayed payments (v1.5+):** By default `wait()` keeps polling until the payment finishes. After about three minutes in flight, status responses include `delayed: true`. To hand control back early and rely on webhooks instead:

```ts
const nylonpay = createNylonPay({
  apiKey: "npk_...",
  apiSecret: "nps_...",
  onDelayed: "return",
});

const tx = await nylonpay.collectPaymentAndResolve({ /* ... */ });
if (tx.isOk && tx.value.delayed && tx.value.status === "pending") {
  // Payment still in flight, listen for webhooks
}
```

Set `maxPollDurationMs` when you want to bound the total wait time.

`wait()` resolves with the transaction when the payment succeeds and with `null` when it fails, is cancelled or cannot be completed. Listen for `failed` and `error` to learn why:

```ts
const tx = await payment.wait();
if (tx) {
  console.log("paid:", tx.reference);
} else {
  console.log("not paid, see the failed or error event");
}
```

## Error Handling

All operations return `Result<T, string>` from [slang-ts](https://github.com/Hussseinkizz/slang-ts). Use `parseError` to get structured error objects.

```ts
import { parseError } from "@nile-squad/nylonpay-ts";

const result = await nylonpay.getStatus({ reference: "550e8400-e29b-41d4-a716-446655440000" });
if (!result.isOk) {
  const error = parseError(result.error);
  if (error.retryable) {
    // retry
  }
}
```

## Supported Currencies

Payments move in `UGX`, `KES`, `TZS`, `RWF`, `CDF` and `XAF`.

## Links

- [Documentation](https://docs.nylonpay.com/docs)
- [SDK Spec](https://github.com/nile-squad/specs/blob/main/nylonpay-sdk-spec/spec.md)
- [GitHub Repository](https://github.com/nile-squad/nylonpay-ts)
- [Python SDK](https://github.com/nile-squad/nylonpay-py)
- [Nylon Pay](https://nylonpay.com)

## License

MIT
