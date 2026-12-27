import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withRealResponses } from "../tests/helpers/as-real-response";
import { createCanonicalPayload } from "./signature";
import { createTransport, parseError } from "./transport";

function signResponse(payload: unknown, secret: string): string {
  return createHmac("sha256", secret)
    .update(createCanonicalPayload(payload))
    .digest("hex");
}

const mockFetch = vi.fn();
const fakeFetch = withRealResponses(mockFetch);

/**
 * Mimic the backend: echo the request's nonce inside the SIGNED data. The SDK
 * requires it — that echo is what proves a response answers THIS request
 * rather than being an older one replayed onto it.
 */
function respondOnceSigned(data: Record<string, unknown> = {}) {
  mockFetch.mockImplementationOnce((_url: string, options: RequestInit) => {
    const nonce = (options.headers as Record<string, string>)["x-nylon-nonce"];
    const bound = { ...data, _requestNonce: nonce };
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          status: true,
          message: "OK",
          data: {
            ...bound,
            _responseSignature: signResponse(bound, "nps_test"),
          },
        }),
    });
  });
}

describe("createTransport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const createTestTransport = () =>
    createTransport({
      apiKey: "npk_test",
      apiSecret: "nps_test",
      baseUrl: "https://test.api",
      timeoutMs: 5000,
      maxRetries: 3,
      fetch: fakeFetch,
    });

  describe("envelope format", () => {
    it("sends request with correct envelope structure", async () => {
      respondOnceSigned();

      const transport = createTestTransport();
      await transport.send({
        action: "sdk-collect-payment",
        payload: { amount: 1000 },
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse(options.body as string);

      expect(body).toEqual({
        intent: "execute",
        service: "sdk",
        action: "sdk-collect-payment",
        payload: expect.objectContaining({ amount: 1000 }),
      });
    });

    it("injects _fingerprint into payload", async () => {
      respondOnceSigned();

      const transport = createTestTransport();
      await transport.send({
        action: "sdk-collect-payment",
        payload: { amount: 1000 },
      });

      const [, options] = mockFetch.mock.calls[0];
      const body = JSON.parse(options.body as string);

      expect(body.payload._fingerprint).toMatch(/^[a-f0-9]{64}$/);
    });

    it("includes auth headers", async () => {
      respondOnceSigned();

      const transport = createTestTransport();
      await transport.send({ action: "sdk-collect-payment", payload: {} });

      const [, options] = mockFetch.mock.calls[0];
      const headers = options.headers as Record<string, string>;

      expect(headers["x-nylon-key"]).toBe("npk_test");
      expect(headers["x-nylon-nonce"]).toMatch(/^[a-f0-9]{32}$/);
      expect(headers["x-nylon-timestamp"]).toMatch(/^\d+$/);
      expect(headers["x-nylon-signature"]).toMatch(/^[a-f0-9]{64}$/);
      expect(headers["content-type"]).toBe("application/json");
      // Opts this client into wire additions the backend withholds from
      // releases that cannot parse them. Without it the server keeps sending
      // the older message shape.
      expect(headers["x-nylon-features"]).toBe("error-code");
    });
  });

  describe("response parsing", () => {
    it("returns Ok(data) when status is true and strips _responseSignature", async () => {
      const data = { reference: "ref-123", status: "pending" };
      respondOnceSigned(data);

      const transport = createTestTransport();
      const result = await transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value).toEqual(data);
        expect(
          "_responseSignature" in (result.value as Record<string, unknown>),
        ).toBe(false);
      }
    });

    it("derives the category from a tagged HTTP 400 error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        json: () =>
          Promise.resolve({
            status: false,
            message: "[log_1] API key was not found -- error-type: auth",
            data: {},
          }),
      });

      const transport = createTestTransport();
      const result = await transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        const error = parseError(result.error);
        expect(error.reason).toBe("AUTH");
        expect(error.category).toBe("auth");
        expect(error.message).toBe("[log_1] API key was not found");
        expect(error.retryable).toBe(false);
      }
    });

    it("returns error when response missing status field", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            message: "OK",
            data: { _responseSignature: signResponse({}, "nps_test") },
          }),
      });

      const transport = createTestTransport();
      const result = await transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        const error = parseError(result.error);
        expect(error.reason).toBe("INTERNAL");
      }
    });

    it("returns error for tampered response signature", async () => {
      const data = { reference: "ref-123", status: "pending" };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            message: "OK",
            data: {
              ...data,
              _responseSignature: signResponse(
                { reference: "tampered" },
                "nps_test",
              ),
            },
          }),
      });

      const transport = createTestTransport();
      const result = await transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        const error = parseError(result.error);
        expect(error.reason).toBe("INTERNAL");
      }
    });
  });

  describe("a response Nylon answered with but we cannot use", () => {
    const sendOnce = async () => {
      const transport = createTestTransport();
      const sendPromise = transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });
      await vi.advanceTimersByTimeAsync(10_000);
      return sendPromise;
    };

    it("treats a 200 that is not JSON as a bad response: INTERNAL, sent once, never 'Nylon is down'", async () => {
      mockFetch.mockResolvedValue(
        new Response("<html>Bad gateway page</html>", { status: 200 }),
      );

      const result = await sendOnce();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.isErr).toBe(true);
      if (result.isErr) {
        const error = parseError(result.error);
        expect(error.reason).toBe("INTERNAL");
        expect(error.retryable).toBe(false);
      }
    });

    it("stops reading a body that grows past the limit even with no Content-Length", async () => {
      // A chunked answer has no Content-Length, so only counting the bytes
      // actually received can stop it. 2 chunks of 6 MB pass 10 MB together.
      const chunk = new Uint8Array(6 * 1024 * 1024).fill(32);
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += 1;
          controller.enqueue(chunk);
          if (sent >= 50) {
            controller.close();
          }
        },
      });
      mockFetch.mockResolvedValue(new Response(stream, { status: 200 }));

      const result = await sendOnce();

      expect(sent).toBeLessThan(5);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(parseError(result.error).reason).toBe("INTERNAL");
      }
    });
  });

  describe("response replay binding", () => {
    it("rejects a correctly-signed response that does not echo the request nonce", async () => {
      const data = { status: "successful" };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            status: true,
            message: "OK",
            data: {
              ...data,
              _responseSignature: signResponse(data, "nps_test"),
            },
          }),
      });

      const transport = createTestTransport();
      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });

      expect(result.isErr).toBe(true);
    });

    it("rejects a genuine response replayed onto a later request", async () => {
      // The real attack: capture one legitimately-signed response and replay
      // it. The HMAC still verifies — only the nonce binding catches it.
      const data = { status: "successful" };
      let captured: Record<string, unknown> | null = null;

      mockFetch.mockImplementation((_url: string, options: RequestInit) => {
        if (!captured) {
          const nonce = (options.headers as Record<string, string>)[
            "x-nylon-nonce"
          ];
          const bound = { ...data, _requestNonce: nonce };
          captured = {
            ...bound,
            _responseSignature: signResponse(bound, "nps_test"),
          };
        }
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ status: true, message: "OK", data: captured }),
        });
      });

      const transport = createTestTransport();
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
      mockFetch.mockReset();
    });
  });

  describe("retry behavior", () => {
    /**
     * Helper: start a send() call and advance fake timers to flush backoff delays.
     * The transport uses delay() with exponential backoff, which relies on setTimeout.
     * With fake timers, we must advance time to let the retries fire.
     */
    async function sendWithTimerFlush(
      transport: ReturnType<typeof createTestTransport>,
    ) {
      const sendPromise = transport.send({
        action: "sdk-collect-payment",
        payload: {},
      });
      // Flush enough time for all possible retry backoffs (2^0*1000 + 2^1*1000 + 2^2*1000 + jitter ≈ 8000ms)
      await vi.advanceTimersByTimeAsync(10_000);
      return sendPromise;
    }

    it.each([
      408, 429, 500, 502, 503, 504,
    ])("retries on HTTP %i", async (statusCode) => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: statusCode,
        statusText: "Error",
        json: () => Promise.resolve({}),
      });
      respondOnceSigned();

      const transport = createTestTransport();
      const result = await sendWithTimerFlush(transport);

      expect(result.isOk).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it.each([
      400, 401, 403, 404, 422,
    ])("does not retry on HTTP %i", async (statusCode) => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: statusCode,
        statusText: "Error",
        json: () => Promise.resolve({ message: "Client error" }),
      });

      const transport = createTestTransport();
      const result = await sendWithTimerFlush(transport);

      expect(result.isErr).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("retries on network error", async () => {
      mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      respondOnceSigned();

      const transport = createTestTransport();
      const result = await sendWithTimerFlush(transport);

      expect(result.isOk).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("retries on timeout (AbortError)", async () => {
      const abortError = new DOMException(
        "The operation was aborted",
        "AbortError",
      );
      mockFetch.mockRejectedValueOnce(abortError);
      respondOnceSigned();

      const transport = createTestTransport();
      const result = await sendWithTimerFlush(transport);

      expect(result.isOk).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("respects max retries", async () => {
      mockFetch.mockRejectedValue(new Error("Network error"));

      const transport = createTestTransport();
      const result = await sendWithTimerFlush(transport);

      expect(result.isErr).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(4); // initial + 3 retries
    });

    // The body (payload + reference idempotency key) is constant across
    // attempts, but each attempt is signed fresh: a new nonce, timestamp, and
    // signature. This keeps a post-backoff retry inside the backend's
    // timestamp-freshness window and avoids self-rejection as a nonce replay.
    // Idempotency is carried by the constant reference (D18), not the nonce.
    it("reuses the body but signs fresh headers on each retry", async () => {
      mockFetch
        .mockRejectedValueOnce(new Error("Network error"))
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              status: true,
              message: "OK",
              data: { _responseSignature: signResponse({}, "nps_test") },
            }),
        });

      const transport = createTestTransport();
      await sendWithTimerFlush(transport);

      expect(mockFetch).toHaveBeenCalledTimes(2);

      const [, firstCall] = mockFetch.mock.calls[0];
      const [, secondCall] = mockFetch.mock.calls[1];

      // Same request body — identity (reference) is unchanged.
      expect(firstCall.body).toBe(secondCall.body);
      // Same API key, but a fresh nonce and signature per attempt.
      expect(firstCall.headers["x-nylon-key"]).toBe(
        secondCall.headers["x-nylon-key"],
      );
      expect(firstCall.headers["x-nylon-nonce"]).not.toBe(
        secondCall.headers["x-nylon-nonce"],
      );
      expect(firstCall.headers["x-nylon-signature"]).not.toBe(
        secondCall.headers["x-nylon-signature"],
      );
    });
  });

  describe("reachability", () => {
    it("reports Nylon-down and skips the next signed call after retries exhaust", async () => {
      vi.useRealTimers();
      const onError = vi.fn();
      mockFetch.mockRejectedValue(
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        }),
      );

      const transport = createTransport({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        baseUrl: "https://test.api",
        timeoutMs: 50,
        maxRetries: 0,
        fetch: fakeFetch,
        onError,
      });

      const first = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(first.isErr).toBe(true);
      if (first.isOk) throw new Error("expected network error");
      const parsed = parseError(first.error);
      expect(parsed.reason).toBe("SERVICES_DOWN");
      expect(parsed.category).toBe("network");
      expect(parsed.message).toBe("Nylon Pay services seem to be down");
      expect(parsed.code).toBe("unreachable");
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toBe(
        "Nylon Pay services seem to be down",
      );

      mockFetch.mockClear();
      const second = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(second.isErr).toBe(true);
      if (second.isOk) throw new Error("expected skip");
      expect(parseError(second.error).reason).toBe("SERVICES_DOWN");
      expect(parseError(second.error).code).toBe("unreachable");
      expect(onError).toHaveBeenCalledTimes(2);
    });

    it("reports host-offline for a DNS failure", async () => {
      vi.useRealTimers();
      const onError = vi.fn();
      mockFetch.mockRejectedValue(
        Object.assign(new Error("fetch failed"), {
          cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.test"), {
            code: "ENOTFOUND",
          }),
        }),
      );

      const transport = createTransport({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        baseUrl: "https://test.api",
        timeoutMs: 50,
        maxRetries: 0,
        fetch: fakeFetch,
        onError,
      });

      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(result.isErr).toBe(true);
      if (result.isOk) throw new Error("expected network error");
      expect(parseError(result.error).reason).toBe("NETWORK");
      expect(parseError(result.error).message).toBe(
        "host has no internet connection",
      );
      expect(onError.mock.calls[0][0].message).toBe(
        "host has no internet connection",
      );
    });

    it("reports HTTP errors without classifying them as unreachable", async () => {
      vi.useRealTimers();
      const onError = vi.fn();
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        json: () => Promise.resolve({ message: "Invalid key" }),
      });

      const transport = createTransport({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        baseUrl: "https://test.api",
        timeoutMs: 50,
        maxRetries: 0,
        fetch: fakeFetch,
        onError,
      });

      const result = await transport.send({
        action: "sdk-get-status",
        payload: {},
      });
      expect(result.isErr).toBe(true);
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0].reason).toBe("VALIDATION");
      expect(onError.mock.calls[0][0].category).toBe("validation");
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});

describe("parseError", () => {
  it("parses a JSON SdkError envelope", () => {
    const error = parseError(
      '{"category":"not_found","message":"Not found","retryable":false}',
    );
    expect(error.reason).toBe("NOT_FOUND");
    expect(error.category).toBe("not_found");
    expect(error.message).toBe("Not found");
    expect(error.retryable).toBe(false);
  });

  it("extracts the reason from a tagged raw message", () => {
    const error = parseError("Transaction not found -- error-type: not_found");
    expect(error.reason).toBe("NOT_FOUND");
    expect(error.category).toBe("not_found");
    expect(error.message).toBe("Transaction not found");
  });

  it("falls back to the category reason when the wire code is unrecognized", () => {
    const error = parseError(
      "The payout could not start -- error-type: account -- error-code: payout_gate",
    );
    expect(error.reason).toBe("ACCOUNT");
    expect(error.category).toBe("account");
    expect(error.code).toBe("payout_gate");
    expect(error.message).toBe("The payout could not start");
  });

  it("parses the DUPLICATE reason for reused references", () => {
    const error = parseError(
      "Duplicate reference — a transaction with this reference already exists. References must be unique per transaction: retry with a new reference, or fetch the existing transaction by reference instead. -- error-type: duplicate",
    );
    expect(error.reason).toBe("DUPLICATE");
    expect(error.category).toBe("duplicate");
    expect(error.message).toContain("retry with a new reference");
  });

  it("falls back to INTERNAL for an untagged message", () => {
    const error = parseError("some random error");
    expect(error.reason).toBe("INTERNAL");
    expect(error.category).toBe("internal");
    expect(error.message).toBe("some random error");
  });

  it("prefers reason on a JSON envelope", () => {
    const error = parseError(
      '{"reason":"SERVICES_DOWN","category":"network","message":"Nylon Pay services seem to be down","code":"unreachable","retryable":true}',
    );
    expect(error.reason).toBe("SERVICES_DOWN");
    expect(error.category).toBe("network");
  });
});
