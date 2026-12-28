import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCanonicalPayload, createSignatureV2 } from "./signature";
import { verifyResponseSignature } from "./verify-response";
import { verifyWebhookSignature } from "./verify-webhook";

describe("createCanonicalPayload (RFC 8785 / JCS)", () => {
  it("sorts object keys by Unicode code point, not locale collation", () => {
    // Under localeCompare these reorder (lowercase-first); code point keeps
    // uppercase (and `_`) ahead of lowercase per UTF-16 order.
    expect(createCanonicalPayload({ a: 1, B: 2, _id: 3, Z: 4 })).toBe(
      '{"B":2,"Z":4,"_id":3,"a":1}',
    );
  });

  it("is key-insertion-order independent (nested)", () => {
    const a = createCanonicalPayload({ b: { y: 1, x: 2 }, a: 3 });
    const b = createCanonicalPayload({ a: 3, b: { x: 2, y: 1 } });
    expect(a).toBe(b);
    expect(a).toBe('{"a":3,"b":{"x":2,"y":1}}');
  });

  it("preserves array order (arrays are not sorted)", () => {
    expect(createCanonicalPayload({ items: [3, 1, 2] })).toBe(
      '{"items":[3,1,2]}',
    );
  });

  it("orders non-BMP and CJK keys by code unit", () => {
    // 'A' (U+0041) < '名' (U+540D) < '🚀' (surrogate high U+D83D).
    expect(createCanonicalPayload({ "🚀": 1, 名: 2, A: 3 })).toBe(
      '{"A":3,"名":2,"🚀":1}',
    );
  });

  it("supports v2 HMAC-SHA-512 signing and response/webhook verification", () => {
    const secret = "nps_v2_pq_secret";
    const sig = createSignatureV2({
      fingerprint: "f".repeat(64),
      nonce: "n1",
      payload: { amount: 5000, currency: "UGX" },
      secret,
      timestamp: "1718976000000",
    });
    expect(sig).toHaveLength(128);

    const responseData = { ok: true, amount: 5000 };
    const responseSigV2 = createHmac("sha512", secret)
      .update(createCanonicalPayload(responseData))
      .digest("hex");
    expect(verifyResponseSignature(responseData, responseSigV2, secret)).toBe(
      true,
    );
    expect(
      verifyResponseSignature(
        responseData,
        responseSigV2.toUpperCase(),
        secret,
      ),
    ).toBe(false);

    const webhookBody = JSON.stringify({
      event: "payout.completed",
      timestamp: new Date().toISOString(),
    });
    const webhookSigV2 = createHmac("sha512", secret)
      .update(webhookBody)
      .digest("hex");
    expect(
      verifyWebhookSignature({
        payload: webhookBody,
        secret,
        signature: webhookSigV2,
      }),
    ).toBe(true);
  });
});
