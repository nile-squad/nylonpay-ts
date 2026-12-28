import { describe, expect, it, vi } from "vitest";
import { sentHeaders, signedAnswer } from "../tests/helpers/signed-answer";
import { createNylonMetrics } from "./create-nylon-metrics";
import { createNylonPay } from "./create-nylon-pay";
import { createSignature } from "./signature";
import { parseError } from "./transport";
import type { SdkError } from "./types";

const API_KEY = "npk_metrics";
const API_SECRET = "nps_metrics";

const METRICS = {
  readAt: "2026-12-27T09:30:00.000Z",
  wallets: [
    {
      country: "UG",
      currency: "UGX",
      balance: "1250000.0001",
      netCollected: "5400000",
      netPaidOut: "3100000",
      netWithdrawn: "1050000",
      feesPaid: "162000.5",
      averageProcessingTimeMs: { all: 14200, successful: 12100, failed: 41000 },
      monthlyLimit: {
        limit: "10000000",
        used: "4200000",
        reached: false,
        resetsAt: "2026-12-31T21:00:00.000Z",
      },
      accounts: [
        {
          id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          name: "Main",
          status: "active",
          currency: "UGX",
          balance: "1250000",
        },
        {
          id: "16fd2706-8baf-433b-82eb-8c7fada847da",
          name: "Shop",
          status: "resting",
          currency: "UGX",
          balance: "0.0001",
        },
      ],
    },
    {
      country: "UG",
      currency: "USD",
      balance: "18.75",
      netCollected: "18.75",
      netPaidOut: "0",
      netWithdrawn: "0",
      feesPaid: "0.6",
      averageProcessingTimeMs: { all: null, successful: null, failed: null },
      monthlyLimit: null,
      accounts: [],
    },
  ],
};

function createClient(params: {
  fetch: typeof globalThis.fetch;
  timeoutMs?: number;
  onError?: (error: SdkError) => void;
}) {
  return createNylonMetrics({
    apiKey: API_KEY,
    apiSecret: API_SECRET,
    baseUrl: "https://unit.test/api/services",
    ...params,
  });
}

function answerWithMetrics() {
  return vi.fn(async (_url: unknown, options?: RequestInit) =>
    signedAnswer({
      data: METRICS,
      secret: API_SECRET,
      options: options as RequestInit,
    }),
  );
}

describe("createNylonMetrics", () => {
  describe("config validation", () => {
    it("asks for the same key pair as createNylonPay", () => {
      expect(() =>
        createNylonMetrics({ apiKey: "", apiSecret: API_SECRET }),
      ).toThrow("apiKey is required");
      expect(() =>
        createNylonMetrics({ apiKey: "bad", apiSecret: API_SECRET }),
      ).toThrow('apiKey must start with "npk_"');
      expect(() =>
        createNylonMetrics({ apiKey: API_KEY, apiSecret: "" }),
      ).toThrow("apiSecret is required");
      expect(() =>
        createNylonMetrics({ apiKey: API_KEY, apiSecret: "bad" }),
      ).toThrow('apiSecret must start with "nps_"');
    });

    it("returns a new client on every call", () => {
      const config = { apiKey: API_KEY, apiSecret: API_SECRET };
      expect(createNylonMetrics(config)).not.toBe(createNylonMetrics(config));
    });
  });

  it("carries getMetrics alone, and the payment client does not carry it", () => {
    const metrics = createClient({ fetch: answerWithMetrics() });
    expect(Object.keys(metrics)).toEqual(["getMetrics"]);

    const nylonpay = createNylonPay({
      apiKey: "npk_payments",
      apiSecret: "nps_payments",
      force: true,
    });
    expect(Object.keys(nylonpay)).not.toContain("getMetrics");
  });

  it("sends a signed request that names nothing but the action", async () => {
    const fetch = answerWithMetrics();
    await createClient({ fetch }).getMetrics();

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(options.body as string);
    expect(url).toBe("https://unit.test/api/services");
    expect(body).toEqual({
      intent: "execute",
      service: "sdk",
      action: "sdk-get-metrics",
      payload: { _fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });

    const headers = sentHeaders(options);
    expect(headers["x-nylon-key"]).toBe(API_KEY);
    expect(headers["x-nylon-signature"]).toBe(
      createSignature({
        fingerprint: body.payload._fingerprint,
        nonce: headers["x-nylon-nonce"] as string,
        timestamp: headers["x-nylon-timestamp"] as string,
        payload: body.payload,
        secret: API_SECRET,
      }),
    );
  });

  it("returns the numbers exactly as the server sent them", async () => {
    const result = await createClient({
      fetch: answerWithMetrics(),
    }).getMetrics();

    if (result.isErr) throw new Error(result.error);
    expect(result.value).toEqual(METRICS);
    const [ugx, usd] = result.value.wallets;
    expect(ugx?.accounts[1]?.balance).toBe("0.0001");
    expect(ugx?.accounts[1]?.status).toBe("resting");
    expect(usd?.balance).toBe("18.75");
    expect(usd?.averageProcessingTimeMs.all).toBeNull();
    expect(usd?.monthlyLimit).toBeNull();
  });

  describe("sends one request, whatever goes wrong", () => {
    it("after a 5xx", async () => {
      const fetch = vi.fn(async () =>
        Response.json(
          { status: false, message: "Something went wrong" },
          { status: 500 },
        ),
      );
      const result = await createClient({ fetch }).getMetrics();

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(parseError(result.error).reason).toBe("INTERNAL");
      }
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("after a dropped connection", async () => {
      const fetch = vi.fn(async () => {
        throw new TypeError("fetch failed");
      });
      const result = await createClient({ fetch }).getMetrics();

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(parseError(result.error).reason).toBe("SERVICES_DOWN");
      }
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("after a timeout", async () => {
      const fetch = vi.fn(
        (_url: unknown, options?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      );
      const result = await createClient({ fetch, timeoutMs: 10 }).getMetrics();

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(parseError(result.error).reason).toBe("TIMEOUT");
      }
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("hands a RATE_LIMIT answer to onError once and returns it", async () => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          status: false,
          message:
            "Metrics can be read once every 5 minutes. Try again in about 3 minutes. -- error-type: rate_limit",
          data: {},
        },
        { status: 400 },
      ),
    );
    const onError = vi.fn();
    const result = await createClient({ fetch, onError }).getMetrics();

    expect(result.isErr).toBe(true);
    if (result.isErr) {
      const error = parseError(result.error);
      expect(error.reason).toBe("RATE_LIMIT");
      expect(error.message).toBe(
        "Metrics can be read once every 5 minutes. Try again in about 3 minutes.",
      );
    }
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ reason: "RATE_LIMIT" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
