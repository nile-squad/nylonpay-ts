/**
 * Canonical SDK security test suite (spec §Security Tests, S1–S22).
 *
 * Every Nylon Pay SDK implementation MUST cover these behaviors. They are the
 * cross-language contract for the SDK's cryptographic surface: request signing,
 * response/webhook verification, nonce entropy, and fail-closed verification.
 * IDs (S1…) are traceable to the Nylon Pay SDK Spec (https://github.com/nile-squad/specs).
 */

import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createNylonMetrics } from "../../src/create-nylon-metrics";
import { createNylonPay } from "../../src/create-nylon-pay";
import { generateFingerprint } from "../../src/fingerprint";
import { generateNonce } from "../../src/nonce";
import { createCanonicalPayload, createSignature } from "../../src/signature";
import { createTransport } from "../../src/transport";
import { verifyResponseSignature } from "../../src/verify-response";
import { verifyWebhookSignature } from "../../src/verify-webhook";
import { withRealResponses } from "../helpers/as-real-response";
import { sentHeaders, signData, signedAnswer } from "../helpers/signed-answer";

const SECRET = "nps_test_secret";

function sign(payload: unknown, secret: string): string {
  return createHmac("sha256", secret)
    .update(createCanonicalPayload(payload))
    .digest("hex");
}

const baseSig = {
  fingerprint: "fp",
  nonce: "n0",
  timestamp: "1700000000000",
  payload: { amount: 1000, reference: "ref-1" },
  secret: SECRET,
};

describe("SDK security suite", () => {
  describe("S1: request signature integrity", () => {
    it("is deterministic for identical inputs", () => {
      expect(createSignature(baseSig)).toBe(createSignature(baseSig));
    });

    it("changes if the payload is tampered", () => {
      const tampered = {
        ...baseSig,
        payload: { ...baseSig.payload, amount: 9999 },
      };
      expect(createSignature(tampered)).not.toBe(createSignature(baseSig));
    });

    it("changes if the secret differs (forged signature impossible without secret)", () => {
      const wrongSecret = { ...baseSig, secret: "nps_other_secret" };
      expect(createSignature(wrongSecret)).not.toBe(createSignature(baseSig));
    });

    it("changes if nonce or timestamp changes (binds replay context)", () => {
      expect(createSignature({ ...baseSig, nonce: "n1" })).not.toBe(
        createSignature(baseSig),
      );
      expect(
        createSignature({ ...baseSig, timestamp: "1700000000001" }),
      ).not.toBe(createSignature(baseSig));
    });

    it("is a 64-char hex digest", () => {
      expect(createSignature(baseSig)).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe("S2: canonical payload is key-order independent", () => {
    it("signs equal regardless of key insertion order", () => {
      const a = createSignature({
        ...baseSig,
        payload: { amount: 1, b: 2, ref: "x" },
      });
      const b = createSignature({
        ...baseSig,
        payload: { ref: "x", b: 2, amount: 1 },
      });
      expect(a).toBe(b);
    });

    it("nested object key order does not change the signature", () => {
      const a = createSignature({
        ...baseSig,
        payload: { customer: { name: "A", phone: "1" } },
      });
      const b = createSignature({
        ...baseSig,
        payload: { customer: { phone: "1", name: "A" } },
      });
      expect(a).toBe(b);
    });

    it("array order IS significant (not sorted)", () => {
      const a = createSignature({ ...baseSig, payload: { items: [1, 2] } });
      const b = createSignature({ ...baseSig, payload: { items: [2, 1] } });
      expect(a).not.toBe(b);
    });
  });

  describe("S3: nonce entropy and uniqueness", () => {
    it("produces 32 hex chars (16 bytes) by default", () => {
      expect(generateNonce()).toMatch(/^[a-f0-9]{32}$/);
    });

    it("never repeats across many generations", () => {
      const seen = new Set<string>();
      for (let i = 0; i < 10000; i++) seen.add(generateNonce());
      expect(seen.size).toBe(10000);
    });
  });

  describe("S4: fingerprint", () => {
    it("is a stable 64-char hex hash within a process", () => {
      const fp = generateFingerprint();
      expect(fp).toMatch(/^[a-f0-9]{64}$/);
      expect(generateFingerprint()).toBe(fp);
    });
  });

  describe("S5–S7: response signature verification", () => {
    const data = { reference: "ref-1", status: "successful" };

    it("S5: accepts a valid signature", () => {
      expect(verifyResponseSignature(data, sign(data, SECRET), SECRET)).toBe(
        true,
      );
    });

    it("S6: rejects a tampered payload", () => {
      const sig = sign(data, SECRET);
      const forged = { ...data, status: "failed" };
      expect(verifyResponseSignature(forged, sig, SECRET)).toBe(false);
    });

    it("S6: rejects a signature made with the wrong secret", () => {
      expect(
        verifyResponseSignature(data, sign(data, "nps_attacker"), SECRET),
      ).toBe(false);
    });

    it("S7: rejects malformed/short signatures without throwing (length-guarded timingSafeEqual)", () => {
      expect(() =>
        verifyResponseSignature(data, "deadbeef", SECRET),
      ).not.toThrow();
      expect(verifyResponseSignature(data, "deadbeef", SECRET)).toBe(false);
      expect(verifyResponseSignature(data, "", SECRET)).toBe(false);
      expect(verifyResponseSignature(data, "zz", SECRET)).toBe(false);
    });

    it("S7: a one-byte difference is rejected (timing-safe equality is correct)", () => {
      const sig = sign(data, SECRET);
      const flipped = `${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`;
      expect(verifyResponseSignature(data, flipped, SECRET)).toBe(false);
    });
  });

  describe("S8: webhook signature verification", () => {
    const body = JSON.stringify({
      event: "payment.success",
      amount: 10000,
      timestamp: new Date().toISOString(),
    });

    it("accepts a valid signature over the raw body", () => {
      const sig = createHmac("sha256", SECRET).update(body).digest("hex");
      expect(
        verifyWebhookSignature({
          payload: body,
          signature: sig,
          secret: SECRET,
        }),
      ).toBe(true);
    });

    it("rejects a tampered body", () => {
      const sig = createHmac("sha256", SECRET).update(body).digest("hex");
      const tampered = JSON.stringify({
        event: "payment.success",
        amount: 999999,
      });
      expect(
        verifyWebhookSignature({
          payload: tampered,
          signature: sig,
          secret: SECRET,
        }),
      ).toBe(false);
    });

    it("rejects the wrong secret", () => {
      const sig = createHmac("sha256", "nps_attacker")
        .update(body)
        .digest("hex");
      expect(
        verifyWebhookSignature({
          payload: body,
          signature: sig,
          secret: SECRET,
        }),
      ).toBe(false);
    });

    it("rejects malformed signatures without throwing", () => {
      expect(() =>
        verifyWebhookSignature({
          payload: body,
          signature: "nothex",
          secret: SECRET,
        }),
      ).not.toThrow();
    });
  });

  describe("S10–S11: transport verifies responses fail-closed", () => {
    const ok = (data: Record<string, unknown>) => ({
      ok: true,
      json: () => Promise.resolve({ status: true, message: "OK", data }),
    });

    const makeTransport = (fetchImpl: typeof globalThis.fetch) =>
      createTransport({
        apiKey: "npk_test",
        apiSecret: SECRET,
        baseUrl: "https://test.api",
        timeoutMs: 5000,
        maxRetries: 0,
        fetch: withRealResponses(fetchImpl),
      });

    it("S10: rejects a success response with a MISSING signature (no fail-open)", async () => {
      const data = { reference: "r", status: "successful" };
      const transport = makeTransport(vi.fn().mockResolvedValue(ok(data)));
      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(result.isErr).toBe(true);
      // Fail-closed: a missing response signature is rejected as an internal
      // error and the data is never returned. The merchant-facing message stays
      // jargon-free, so assert the category rather than leaked wording.
      if (result.isErr) {
        const err = JSON.parse(result.error) as { category: string };
        expect(err.reason).toBe("INTERNAL");
      }
    });

    it("S11: rejects a success response with an INVALID signature", async () => {
      const data = { reference: "r", status: "successful" };
      const transport = makeTransport(
        vi
          .fn()
          .mockResolvedValue(ok({ ...data, _responseSignature: "deadbeef" })),
      );
      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(result.isErr).toBe(true);
    });

    it("accepts a success response with a VALID signature", async () => {
      const data = { reference: "r", status: "successful" };
      // The response must also echo the nonce the transport sent (S15) —
      // a signature alone no longer satisfies verification.
      const transport = makeTransport(
        vi.fn().mockImplementation((_url: string, options: RequestInit) => {
          const bound = {
            ...data,
            _requestNonce: (options.headers as Record<string, string>)[
              "x-nylon-nonce"
            ],
          };
          return Promise.resolve(
            ok({ ...bound, _responseSignature: sign(bound, SECRET) }),
          );
        }),
      );
      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(result.isOk).toBe(true);
    });

    it("S15: rejects a response replayed from an earlier request", async () => {
      const data = { reference: "r", status: "successful" };
      let captured: Record<string, unknown> | null = null;
      const transport = makeTransport(
        vi.fn().mockImplementation((_url: string, options: RequestInit) => {
          if (!captured) {
            const bound = {
              ...data,
              _requestNonce: (options.headers as Record<string, string>)[
                "x-nylon-nonce"
              ],
            };
            captured = { ...bound, _responseSignature: sign(bound, SECRET) };
          }
          return Promise.resolve(ok(captured));
        }),
      );

      const first = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      const replayed = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });

      expect(first.isOk).toBe(true);
      expect(replayed.isErr).toBe(true);
    });
  });

  describe("S12: config rejects malformed credentials", () => {
    it("rejects an apiKey without the npk_ prefix", () => {
      expect(() =>
        createNylonPay({ apiKey: "bad", apiSecret: "nps_x", force: true }),
      ).toThrow();
    });

    it("rejects an apiSecret without the nps_ prefix", () => {
      expect(() =>
        createNylonPay({ apiKey: "npk_x", apiSecret: "bad", force: true }),
      ).toThrow();
    });
  });

  describe("S13: secret is never exposed on the SDK surface", () => {
    it("the secret does not appear in the serialized SDK instance", () => {
      const secret = "nps_super_secret_do_not_leak";
      const sdk = createNylonPay({
        apiKey: "npk_x",
        apiSecret: secret,
        force: true,
      });
      expect(JSON.stringify(sdk)).not.toContain(secret);
      expect(
        Object.values(sdk).some(
          (v) => typeof v === "string" && v.includes(secret),
        ),
      ).toBe(false);
    });

    it("rotating the secret yields a different instance (cache key is secret-aware)", () => {
      const a = createNylonPay({ apiKey: "npk_rot", apiSecret: "nps_v1" });
      const b = createNylonPay({ apiKey: "npk_rot", apiSecret: "nps_v2" });
      expect(a).not.toBe(b);
    });
  });

  describe("S14: webhook verification is replay-protected", () => {
    const webhookBody = (timestamp: string) =>
      JSON.stringify({ event: "payment.success", amount: 10000, timestamp });
    const signBody = (b: string) =>
      createHmac("sha256", SECRET).update(b).digest("hex");

    it("accepts a fresh, correctly-signed webhook", () => {
      const b = webhookBody(new Date().toISOString());
      expect(
        verifyWebhookSignature({
          payload: b,
          signature: signBody(b),
          secret: SECRET,
        }),
      ).toBe(true);
    });

    it("rejects a correctly-signed but stale webhook (a replay)", () => {
      const b = webhookBody(new Date(Date.now() - 10 * 60_000).toISOString());
      expect(
        verifyWebhookSignature({
          payload: b,
          signature: signBody(b),
          secret: SECRET,
        }),
      ).toBe(false);
    });

    it("fails closed when a valid signature carries no timestamp", () => {
      const b = JSON.stringify({ event: "payment.success", amount: 10000 });
      expect(
        verifyWebhookSignature({
          payload: b,
          signature: signBody(b),
          secret: SECRET,
        }),
      ).toBe(false);
    });

    it("a replayed timestamp cannot be refreshed without the secret", () => {
      const original = webhookBody(
        new Date(Date.now() - 10 * 60_000).toISOString(),
      );
      const signature = signBody(original);
      const refreshed = webhookBody(new Date().toISOString());
      // Swapping in a current timestamp while keeping the captured signature
      // breaks the HMAC — the attacker cannot extend the freshness window.
      expect(
        verifyWebhookSignature({
          payload: refreshed,
          signature,
          secret: SECRET,
        }),
      ).toBe(false);
    });
  });

  describe("S22: the metrics client is held to the same checks", () => {
    const data = {
      readAt: "2026-12-27T09:30:00.000Z",
      wallets: [{ country: "UG", currency: "UGX", balance: "1250000" }],
    };

    const readMetrics = (answer: (options: RequestInit) => Response) =>
      createNylonMetrics({
        apiKey: "npk_metrics",
        apiSecret: SECRET,
        baseUrl: "https://test.api",
        fetch: async (_url, options) => answer(options as RequestInit),
      }).getMetrics();

    const expectRefused = async (
      answer: (options: RequestInit) => Response,
    ): Promise<void> => {
      const result = await readMetrics(answer);
      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(result.error).toContain('"reason":"INTERNAL"');
        expect(result.error).not.toContain("1250000");
      }
    };

    it("accepts a signed answer to this request", async () => {
      const result = await readMetrics((options) =>
        signedAnswer({ data, secret: SECRET, options }),
      );
      expect(result.isOk).toBe(true);
    });

    it("rejects an answer with a missing signature", async () => {
      await expectRefused((options) =>
        Response.json({
          status: true,
          message: "OK",
          data: {
            ...data,
            _requestNonce: sentHeaders(options)["x-nylon-nonce"],
          },
        }),
      );
    });

    it("rejects an answer signed with another secret", async () => {
      await expectRefused((options) =>
        signedAnswer({ data, secret: "nps_attacker", options }),
      );
    });

    it("rejects a signed answer to another request", async () => {
      const older = { ...data, _requestNonce: "0".repeat(32) };
      await expectRefused(() =>
        Response.json({
          status: true,
          message: "OK",
          data: { ...older, _responseSignature: signData(older, SECRET) },
        }),
      );
    });

    it("never shows the secret on its surface", () => {
      const secret = "nps_super_secret_do_not_leak";
      const metrics = createNylonMetrics({
        apiKey: "npk_metrics",
        apiSecret: secret,
      });
      expect(JSON.stringify(metrics)).not.toContain(secret);
      expect(
        Object.values(metrics).some((value) => String(value).includes(secret)),
      ).toBe(false);
    });
  });
});
