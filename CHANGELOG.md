# Changelog

## 2.4.0

Upgrading from 2.3.1.

### Added

- `createNylonMetrics({ apiKey, apiSecret })` returns a client with one operation, `getMetrics()`: every wallet in your business with its balance, totals, average processing times, monthly limit and accounts, the same figures as the balance card on your dashboard. It takes a key of the type **Metrics (read only)**, created under API Settings. Nylon Pay answers once every 5 minutes for each business; sooner returns `RATE_LIMIT`. Amounts are decimal strings. New exported types: `NylonMetrics`, `NylonMetricsConfig`, `MerchantMetrics`, `WalletMetrics`, `AccountBalance`, `MonthlyLimit` and `AverageProcessingTime`.
- `verifyWebhookSignature` accepts the longer HMAC-SHA-512 signature (128 lowercase hex characters) that every webhook carries in `x-nylon-signature-v2`, beside the one in `x-nylon-signature`. Response checks accept both lengths too.

### Fixed

- `verifyWebhookSignature` returns `false` when `secret` is empty, so a webhook secret you forgot to set never accepts a webhook.

## 2.3.1

Upgrading from 2.3.0.

### Fixed

- The package manifest now says `node >=22`. The 2.3.0 changelog already
  required Node.js 22, but 2.3.0 was packaged before that landed in
  `package.json`, so the published 2.3.0 manifest still read `node >=18`.
  No code changed.

## 2.3.0

Upgrading from 2.2.0.

### Changed

- Requires Node.js 22 or newer (package.json `engines`). Node 18 reached end of
  life in April 2025 and Node 20 in April 2026; neither gets security fixes any
  more, and this SDK carries payment credentials. (The manifest line ships in
  2.3.1; 2.3.0 was packaged just before it landed.)

### Added

- `sms: { message }` on `collectPayment` and `collectPaymentAndResolve` sends your own text to the payer when the payment succeeds. The text is 1 to 160 characters after trimming, else a `validation` error. Each SMS costs 50 UGX from your main UGX wallet. If the wallet is short or SMS is unavailable for your account, the SMS is skipped and nothing is charged. With SMS Notifications on, your text replaces the standard success SMS. Sandbox payments never send. New exported type `CollectSms`.
- `"XAF"` in `Currency` for the Republic of Congo, on MTN and Airtel. Amounts are whole francs. `XAF` has no Nylon minimum, the same as `KES`, `TZS`, `RWF` and `CDF`.

### Fixed

- A `200` answer that is not valid JSON is now an `INTERNAL` error after one try, with `retryable: false`. Before, it was reported as Nylon being down and the request was sent again.
- The 10 MB response limit now counts the bytes as they arrive. Before, only the `Content-Length` header was checked, so a chunked response had no limit.
- A response signature must be exactly 64 lowercase hex characters. Uppercase, or extra characters after a valid signature, are now refused.
- `testOutcome` accepts `pin_invalid` and `prompt_expired`, the two sandbox outcomes the server already accepted. `FAILURE_CODES` and `SANDBOX_TEST_OUTCOMES` list them, so a transaction that failed with either now has a code your types know.
- `collectPaymentAndResolve` with `sms` now sends the text. The server ignored it before (needs the matching Nylon Pay server release).
- README: `wait()` returns `null` when a payment does not succeed, so the example no longer reads `.value` of it. The webhook example uses your webhook secret. Supported currencies list the six that move money.

- `normalizePhone` gives a local `XAF` number the Republic of Congo dial code `242` and keeps its leading `0`: `06 123 4567` becomes `242061234567`. `+242 06 123 4567` passes through as `242061234567`.

## 2.2.0

Upgrading from 2.1.1.

### Added

- Sandbox-only `prompt: "pin"` on `collectPayment`, `collectPaymentAndResolve`, `makePayout` and `makePayoutAndResolve`. With a sandbox key the payment waits until the merchant types the customer's 5-digit PIN on the dashboard phone simulator (up to about 2 minutes, 3 tries). The PIN is one per merchant and works with every sandbox key of that merchant. Order when several sandbox options are set: `testOutcome` forces the result and `prompt` is ignored; `prompt` alone waits for the PIN; neither lets the sandbox decide on its own.

## 2.1.1

Upgrading from 2.1.0.

### Fixed

- The README's `on_hold` payout status no longer names internal review reasons or claims `statusText` explains why a payout is held. It now matches what a merchant sees: a payout on `on_hold` is waiting on review and completes on its own, and `statusText` carries the review sentence, for example "This payout is being reviewed and will complete shortly."
- The README's `processing` payout status no longer describes provider internals.

## 2.1.0

Upgrading from 2.0.1.

### Added

- `SdkError` uses ALL-CAPS `reason` (`AUTH`, `NETWORK`, `SERVICES_DOWN`, …). `NETWORK` means this machine is offline. `SERVICES_DOWN` means Nylon Pay did not complete the request. `category` and string `code` remain deprecated aliases this release.
- `onError` in `createNylonPay` receives final structured operation errors for the SDK instance. A successful call skips further down-checks for about 5 minutes. If the last check is older than that, it checks again rather than treating Nylon as still down. After a failure, the next operation is checked before it is attempted.
- `getStatus` now returns `id`, `operatorTid`, `failureReason`, `failureCategory`, `failureCode`, `statusText`, and `delayed`.
- Transaction and webhook snapshots carry Nylon `failureCategory` / `failureCode`. Webhook collections send `type: "collection"` plus `legacyType: "charge"`.
- `testOutcome` accepts Nylon failure-code literals. `parseError` reads an optional `-- error-code:` suffix onto `SdkError.code`.
- Requests now send `x-nylon-features`, declaring what this client can parse. The backend withholds wire additions from clients that do not list them, so older releases keep receiving the message shape they were built against.
- `InvoiceResponse.invoiceNumber` may be `null`; `url` is a deprecated alias of `paymentLink`.
- `on_hold` is a non-terminal status. Review-stage payouts keep polling; `statusText` explains why.

### Changed

- The default API address is now `https://api.nylonpay.com/api/services`. The original address, `https://api.nylonpay.nilesquad.com/api/services`, is still served; pass it as `baseUrl` to keep using it. Both are exported as `DEFAULT_BASE_URL` and `LEGACY_BASE_URL`. Earlier releases keep working unchanged.
- `normalizePhone` gives a 9-digit local number typed without its leading `0` the dial code for the payment currency (`712345678` with `TZS` becomes `255712345678`).
- `wait()` `onDelayed: "return"` now fires when the backend marks a pending payment delayed (default remains `"wait"`).

### Fixed

- Client-side `testOutcome` validation now accepts the same Nylon failure codes the backend does. Types already listed them; the runtime check still rejected anything except `"success"` and `"fail"`.

### Notes

- Invoices need Level 2 verification in every currency. Below Level 2, creating an invoice returns an `account` error that a retry cannot fix.

## 2.0.1

Upgrading from 2.0.0. No API or behavior changes, test coverage only.

### Added

- The spec's canonical signing conformance vectors V1–V7 now ship as a unit test
  (spec requirement S19). This package is the reference implementation, so the
  vectors were generated here and verified against the backend's verifier;
  pinning them keeps the reference from drifting away from the document the
  other SDKs are built against.

## 2.0.0

Upgrading from 1.5.0, the previously published release. (1.6.0 was prepared but
never published; its changes are included here.)

### Security

- **Signed responses are now bound to the request that asked for them.** The
  backend echoes the request's nonce inside the signed payload and the SDK
  requires it to match. Previously any response the backend had ever produced
  stayed validly signed forever, so anyone able to observe one, a compromised
  proxy, request/response logging, a cache, could replay a captured
  "successful" status onto a later poll for the same reference, and the SDK
  could not tell it from a live answer. **Requires a backend that echoes the
  nonce; it is deployed first.**
- **`toleranceSeconds: 0` no longer disables webhook replay protection.** It now
  means a tolerance of zero seconds, maximum strictness. Reaching for `0` to
  mean "strictest" previously turned the freshness check off entirely, silently.
- **The response body size cap is enforced while reading**, so an oversized
  body is never fully materialized in memory.

### Breaking

- **`InvoiceItem.amount` renamed to `unitPrice`.** The backend has always
  required `unitPrice`; the SDK type and the spec both said `amount`, so
  `createInvoice` with line items failed validation for every merchant who
  followed the documented shape. Rename the field in your item objects, the
  value is unchanged (price per unit, smallest currency unit).
- **`toleranceSeconds: 0` flips meaning** (see Security above). If you passed
  `0` to disable the freshness check, import and pass `DISABLE_FRESHNESS_CHECK`
  instead, otherwise stale webhooks start being rejected.
- **`WebhookTransactionSnapshot` field types now match what the backend
  actually sends.** `amount` and `currency` are `string | null`; `type`,
  `method`, and `mode` are `T | null`. These fields could always arrive null, the old types promised otherwise, so code that compiled was not necessarily
  correct. Add null handling where you read them. `transactionId` and `status`
  are always present, so use them to reconcile with `getStatus()`.
- **`WebhookTransactionSnapshot.statusText` removed.** The webhook payload never
  carried it. It remains on the `Transaction` shape, where it is genuinely sent.
- **`verifyWebhookSignature` rejects non-canonical signatures.** Signatures have
  one form on the wire: lowercase hex. An uppercased signature of the same value
  now returns `false`. Nylon Pay only ever emits lowercase, so this affects you
  only if your code re-cases the `x-nylon-signature` header before verifying, pass it through unmodified.

### Fixed

- **Byte payloads are hashed exactly as supplied.** `verifyWebhookSignature`
  previously decoded a `Uint8Array` to a string and re-encoded it before
  hashing, which rewrites any sequence that is not valid UTF-8 and fails a
  payload that is genuinely authentic.
- **Numeric-string timestamps are accepted**, matching the Python SDK. Both
  SDKs now agree on every timestamp shape.

### Added

- Webhook events, payload shape, and the `on_hold` / `under_review` statuses are
  documented in the published spec. Note that a payout parked for review emits
  no webhook until it resolves.

## 1.6.0

Prepared but never published. Additive `on_hold` / `under_review` statuses and
`statusText` on `Transaction`. Folded into 2.0.0.
