---
name: nylonpay-ts
description: Use when integrating Nylon Pay into a server-side TypeScript/JavaScript app, collecting payments, sending payouts, checking transaction status, verifying phone numbers, creating hosted invoices, reading balances and totals, or verifying webhook signatures via the @nile-squad/nylonpay-ts SDK.
---

# Nylon Pay TypeScript SDK

Server-side SDK for Nylon Pay. ESM + CJS, Node.js 22+ (the current maintenance
LTS; Node 18 and 20 are end of life and get no security fixes). Published as
`@nile-squad/nylonpay-ts`.

Integration flows (language-agnostic):
[Nylon Pay integration skill](https://docs.nylonpay.com/docs/skills).
This file covers TypeScript setup and syntax. Method names are camelCase.
Hub: [nylonpay-overview](https://github.com/nile-squad/nylonpay-overview).

## Setup

```bash
npm install @nile-squad/nylonpay-ts
```

```ts
import { createNylonPay, parseError } from "@nile-squad/nylonpay-ts";

const nylonpay = createNylonPay({
  apiKey: process.env.NYLONPAY_API_KEY!, // must start with "npk_"
  apiSecret: process.env.NYLONPAY_API_SECRET!, // must start with "nps_"
  onError: (error) => {
    if (error.reason === "SERVICES_DOWN") {
      pausePaymentAttempts(error.message);
    }
  },
});
```

- Server-side only. Never ship `apiSecret` to a browser or mobile client.
- Test vs live mode comes from the **key**. Use your sandbox key for test
  transactions and your live key for real money.
- With a sandbox key, pass `testOutcome: "success"` or `testOutcome: "fail"` on
  `collectPayment`, `collectPaymentAndResolve`, `makePayout` or
  `makePayoutAndResolve` to force the result. Omit it and the sandbox decides at
  random, so a test expecting one outcome becomes flaky. Any other value
  throws a `validation` error, and so does using it with a live key.
- With a sandbox key, `prompt: "pin"` holds a test payment until the merchant
  types the customer's 5-digit PIN, shown on the dashboard phone simulator. The
  PIN is one per merchant and works with every sandbox key of that merchant. The
  wait is up to about 2 minutes with 3 tries. `testOutcome` wins if both are set, and
  a live key rejects it with a `validation` error. The `AndResolve` variants can
  wait about 2 minutes with `prompt`, so raise `maxPollDurationMs` above that if
  you cap polling.
- Amounts are integers in the currency's smallest tracked unit (for example `10000`).
- Payments move in `UGX`, `KES`, `TZS`, `RWF`, `CDF` and `XAF`.

## Result type, read before writing any call

Operations that return data use `Result<T, string>`. **Always branch on `isOk`
before touching `.value`.** Do not wrap these calls in try/catch for business
failures.

```ts
const result = await nylonpay.getStatus({
  reference: "550e8400-e29b-41d4-a716-446655440000",
});
if (!result.isOk) {
  const error = parseError(result.error); // { message, retryable, reason, ... }
  if (error.retryable) {
    /* safe to retry */
  }
  return;
}
console.log(result.value.status);
```

`parseError` is exported from `@nile-squad/nylonpay-ts`.

## Choosing an operation

| Goal | Use | Shape |
|---|---|---|
| Take money, react to live updates | `collectPayment` | `PaymentInstance` (events) |
| Take money, await final state | `collectPaymentAndResolve` | `Result` with the final state |
| Send money, react to live updates | `makePayout` | `PaymentInstance` (`destination.phone` required) |
| Send money, await final state | `makePayoutAndResolve` | `Result` (`destination.phone` required) |
| One-shot status | `getStatus` | `Result` |
| Full transaction record | `getTransaction` | `Result` (`id` or `reference`) |
| Pre-validate a phone / get name | `verifyPhone` | `Result` |
| Hosted payment link (cards, Level 2 KYC) | `createInvoice` | `Result` with `.paymentLink` |
| Authenticate an incoming webhook | `verifyWebhookSignature` | `boolean` |
| Read balances and totals | `getMetrics` on the metrics client | `Result` with `.wallets` |

Prefer `*AndResolve` for simple request/response flows. Use the event-driven
`PaymentInstance` when you need progressive status updates.

## Event-driven flow

```ts
const payment = await nylonpay.collectPayment({
  amount: 10000,
  currency: "UGX",
  customer: { name: "Jane", phoneNumber: "+256700000000" },
  description: "Order #1234",
  method: "mobileMoney",
  reference: crypto.randomUUID(), // one per payment. Save it with the order
});

payment.on("success", ({ transaction }) => fulfillOrder(transaction));
payment.on("failed", ({ error }) => notifyCustomer(error));
const tx = await payment.wait(); // transaction or null, does not throw on failure
```

Events: `processing`, `success`, `failed`, `cancelled`, `error`.
Also: `.on` / `.once` / `.off` / `await .wait()`.

Use `onError` in `createNylonPay` for one handler across all operations. A
`NETWORK` error means this machine is offline. `SERVICES_DOWN` means Nylon Pay did
not complete the request.

## Webhooks

Verify the signature on the **raw request body** before trusting any webhook:

```ts
const isValid = nylonpay.verifyWebhookSignature({
  payload: req.rawBody, // raw bytes/string, not re-serialized JSON
  signature: req.headers["x-nylon-signature-v2"],
  secret: process.env.NYLONPAY_WEBHOOK_SECRET!,
});
if (!isValid) return res.status(401).send("Invalid signature");
```

## Metrics

Balances and totals come from a separate client with its own kind of key, type
**Metrics (read only)** under API Settings on the dashboard:

```ts
import { createNylonMetrics } from "@nile-squad/nylonpay-ts";

const metrics = createNylonMetrics({
  apiKey: process.env.NYLONPAY_METRICS_KEY!,
  apiSecret: process.env.NYLONPAY_METRICS_SECRET!,
});
const result = await metrics.getMetrics();
if (result.isOk) saveBalances(result.value.wallets, result.value.readAt);
```

- Live only. A payment key or a sandbox key on this client returns `AUTH`, and so
  does a metrics key on `createNylonPay`.
- One read every 5 minutes for each business. Sooner returns `RATE_LIMIT`. Read on
  a schedule, save the answer, and show the saved copy.
- Amounts are decimal strings such as `"18.75"`. Keep them as strings or use a
  decimal library; `Number()` can lose cents.
- An account `status` is `"active"` or `"suspended"` today. Treat any other value
  as not active.

## Gotchas

- Use the raw, unparsed body for `verifyWebhookSignature`.
- Card payments only through hosted `createInvoice` (read `.paymentLink`).
- `sms: { message }` on `collectPayment` or `collectPaymentAndResolve` sends your
  own text to the payer when the payment succeeds. The text is 1 to 160
  characters after trimming, else a `validation` error. Each SMS costs 50 UGX from
  the main UGX wallet; with a short wallet the SMS is skipped and nothing is
  charged. Sandbox payments never send.
- Idempotency: pass a stable UUID `reference` you own, or omit it for an
  auto-generated UUID v4. Non-UUID values throw a `validation` error.
- This SDK follows the
  [Nylon Pay SDK Spec](https://github.com/nile-squad/specs/blob/main/nylonpay-sdk-spec/spec.md).

## Other language SDKs

| Language | Package | SDK skill |
|---|---|---|
| Python | [`nylonpay-py`](https://github.com/nile-squad/nylonpay-py) | [SKILL.md](https://github.com/nile-squad/nylonpay-py/blob/main/SKILL.md) |
| PHP | [`nile-squad/nylonpay-php`](https://github.com/nile-squad/nylonpay-php) | [SKILL.md](https://github.com/nile-squad/nylonpay-php/blob/main/SKILL.md) |

Integration skill: [docs](https://docs.nylonpay.com/docs/skills).
Example prompts: [docs](https://docs.nylonpay.com/docs/skills/example-prompts).
Hub: [nylonpay-overview](https://github.com/nile-squad/nylonpay-overview).
