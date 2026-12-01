import { Err, Ok } from "slang-ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNylonPay } from "./create-nylon-pay";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
} from "./sdk.config";
import { createTransport } from "./transport";
import type { Transaction } from "./types";

vi.mock("./transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./transport")>();
  return {
    // Keep the real parseError + createSdkError so categorized errors round-trip;
    // only the network-bound transport factory is stubbed.
    ...actual,
    createTransport: vi.fn(() => ({
      send: vi.fn(),
      parseError: actual.parseError,
    })),
  };
});

const mockTransaction: Transaction = {
  id: "txn-123",
  reference: "test-ref",
  amount: 1000,
  currency: "UGX",
  status: "successful",
  type: "collection",
  method: "mobileMoney",
  description: "Test",
  phone: "+256700000000",
  email: null,
  failureReason: null,
  metadata: {},
  mode: "test",
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:01Z",
};

describe("createNylonPay", () => {
  let mockSend: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockSend = vi.fn();
    vi.mocked(createTransport).mockReturnValue({
      send: mockSend,
      parseError: vi.fn((error: string) => ({
        reason: "INTERNAL" as const,
        category: "internal" as const,
        message: error,
      })),
    });
  });

  describe("config validation", () => {
    it("creates SDK instance with valid config", () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });
      expect(sdk).toBeDefined();
      expect(typeof sdk.collectPayment).toBe("function");
      expect("on" in sdk).toBe(false);
      expect("once" in sdk).toBe(false);
      expect("off" in sdk).toBe(false);
    });

    it("passes the global onError handler to the transport", () => {
      const onError = vi.fn();

      createNylonPay({
        apiKey: "npk_on_error",
        apiSecret: "nps_on_error",
        force: true,
        onError,
      });

      const calls = vi.mocked(createTransport).mock.calls;
      expect(calls.at(-1)?.[0]).toMatchObject({ onError });
    });

    it("throws when apiKey is missing", () => {
      expect(() =>
        createNylonPay({ apiKey: "", apiSecret: "nps_test" }),
      ).toThrow("apiKey is required");
    });

    it("throws when apiKey lacks npk_ prefix", () => {
      expect(() =>
        createNylonPay({ apiKey: "invalid_key", apiSecret: "nps_test" }),
      ).toThrow('apiKey must start with "npk_"');
    });

    it("throws when apiSecret is missing", () => {
      expect(() =>
        createNylonPay({ apiKey: "npk_test", apiSecret: "" }),
      ).toThrow("apiSecret is required");
    });

    it("throws when apiSecret lacks nps_ prefix", () => {
      expect(() =>
        createNylonPay({ apiKey: "npk_test", apiSecret: "invalid_secret" }),
      ).toThrow('apiSecret must start with "nps_"');
    });

    it("applies default values correctly", () => {
      createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      expect(createTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: DEFAULT_BASE_URL,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxRetries: DEFAULT_MAX_RETRIES,
        }),
      );
    });
  });

  describe("instance caching", () => {
    it("returns the same instance for the same key + secret + url", () => {
      const a = createNylonPay({ apiKey: "npk_cache", apiSecret: "nps_v1" });
      const b = createNylonPay({ apiKey: "npk_cache", apiSecret: "nps_v1" });
      expect(a).toBe(b);
    });

    it("returns a fresh instance when the secret is rotated", () => {
      const a = createNylonPay({ apiKey: "npk_rotate", apiSecret: "nps_v1" });
      const b = createNylonPay({ apiKey: "npk_rotate", apiSecret: "nps_v2" });
      expect(a).not.toBe(b);
    });
  });

  describe("operation happy paths", () => {
    it("collectPayment returns PaymentInstance with correct reference", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test payment",
      });

      expect(instance.reference).toBe("test-ref");
    });

    it("collectPayment auto-generates reference when omitted", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "auto-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test payment",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.reference).toBeDefined();
      expect(typeof request.payload.reference).toBe("string");
      expect(request.payload.reference.length).toBeGreaterThan(0);
    });

    it("collectPaymentAndResolve returns Transaction on success", async () => {
      mockSend.mockResolvedValue(Ok(mockTransaction));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.collectPaymentAndResolve({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test payment",
      });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.reference).toBe("test-ref");
      }
    });

    it("collectPaymentAndResolve continues polling when server returns pending", async () => {
      vi.useFakeTimers();
      mockSend.mockImplementation(({ action }) => {
        if (action === "sdk-collect-payment-and-resolve") {
          return Promise.resolve(
            Ok({ ...mockTransaction, status: "pending" as const }),
          );
        }
        if (action === "sdk-get-status") {
          return Promise.resolve(
            Ok({
              reference: "test-ref",
              status: "successful" as const,
              amount: 1000,
              currency: "UGX" as const,
              updatedAt: "2024-01-01T00:00:02Z",
            }),
          );
        }
        if (action === "sdk-get-transaction") {
          return Promise.resolve(Ok(mockTransaction));
        }
        return Promise.resolve(Err("unexpected action"));
      });

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        maxPollIntervalMs: 10,
      });

      const resultPromise = sdk.collectPaymentAndResolve({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test payment",
      });

      await vi.advanceTimersByTimeAsync(10);
      const result = await resultPromise;

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.status).toBe("successful");
      }
      vi.useRealTimers();
    });

    it("makePayout returns PaymentInstance", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.makePayout({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout",
      });

      expect(instance.reference).toBe("payout-ref");
    });

    it("makePayoutAndResolve returns Transaction on success", async () => {
      const payoutTx = { ...mockTransaction, type: "payout" as const };
      mockSend.mockResolvedValue(Ok(payoutTx));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.makePayoutAndResolve({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout",
      });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.type).toBe("payout");
      }
    });

    it("payBill sends the bill action", async () => {
      mockSend.mockResolvedValue(
        Ok({
          reference: "bill-ref",
          status: "successful",
          transactionId: "txn-bill",
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.payBill({
        amount: 5000,
        meterNumber: "12345",
        phone: "+256700000000",
        utilityCode: "LIGHT",
      });

      expect(result.isOk).toBe(true);
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sdk-pay-bill",
          payload: expect.objectContaining({
            reference: expect.stringMatching(
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
            ),
          }),
        }),
      );
    });

    it("buyAirtime sends the airtime action", async () => {
      mockSend.mockResolvedValue(
        Ok({
          reference: "air-ref",
          status: "successful",
          transactionId: "txn-air",
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.buyAirtime({
        amount: 1000,
        phone: "+256700000000",
        purchaseType: "airtime",
      });

      expect(result.isOk).toBe(true);
      expect(mockSend).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sdk-buy-airtime",
          payload: expect.objectContaining({
            reference: expect.stringMatching(
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
            ),
          }),
        }),
      );
    });

    it("getStatus returns StatusResponse", async () => {
      mockSend.mockResolvedValue(
        Ok({
          reference: "test-ref",
          status: "pending",
          amount: 1000,
          currency: "UGX",
          updatedAt: "2024-01-01T00:00:00Z",
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.getStatus({ reference: "test-ref" });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.reference).toBe("test-ref");
      }
    });

    it("getTransaction returns Transaction", async () => {
      mockSend.mockResolvedValue(Ok(mockTransaction));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.getTransaction({ id: "txn-123" });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.id).toBe("txn-123");
      }
    });

    it("verifyPhone returns PhoneVerification", async () => {
      mockSend.mockResolvedValue(
        Ok({
          phoneNumber: "+256700000000",
          customerName: "Test User",
          verified: true,
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.verifyPhone({ phoneNumber: "+256700000000" });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.verified).toBe(true);
      }
    });

    it("createInvoice returns InvoiceResponse", async () => {
      mockSend.mockResolvedValue(
        Ok({
          id: "inv-123",
          invoiceNumber: "INV-ABCDEFGHIJKL",
          paymentLink:
            "https://nylonpay.nilesquad.com/invoices/INV-ABCDEFGHIJKL",
          amount: "1000",
          currency: "UGX",
          status: "issued",
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.createInvoice({
        amount: 1000,
        currency: "UGX",
        customerEmail: "customer@example.com",
        description: "Test invoice",
      });

      expect(result.isOk).toBe(true);
      if (result.isOk) {
        expect(result.value.paymentLink).toContain("/invoices/");
        expect(result.value.invoiceNumber).toBe("INV-ABCDEFGHIJKL");
      }
    });

    it("verifyWebhookSignature delegates to standalone function", () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const payload = JSON.stringify({ event: "test" });
      const secret = "whsec_test";
      const signature = "invalid";

      const result = sdk.verifyWebhookSignature({ payload, signature, secret });
      expect(typeof result).toBe("boolean");
    });
  });

  describe("phone normalization", () => {
    it("collectPayment sends normalized phone to transport", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "0768499027" },
        description: "Test payment",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.customer.phoneNumber).toBe("256768499027");
    });

    it("collectPaymentAndResolve sends normalized phone to transport", async () => {
      mockSend.mockResolvedValue(Ok(mockTransaction));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPaymentAndResolve({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "0768499027" },
        description: "Test payment",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.customer.phoneNumber).toBe("256768499027");
    });

    it("makePayout sends normalized phone to transport", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.makePayout({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "0768499027" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.customer.phoneNumber).toBe("256768499027");
    });

    it("makePayoutAndResolve sends normalized phone to transport", async () => {
      const payoutTx = { ...mockTransaction, type: "payout" as const };
      mockSend.mockResolvedValue(Ok(payoutTx));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.makePayoutAndResolve({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "0768499027" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.customer.phoneNumber).toBe("256768499027");
    });

    it("verifyPhone sends normalized phone to transport", async () => {
      mockSend.mockResolvedValue(
        Ok({
          phoneNumber: "+256700000000",
          customerName: "Test User",
          verified: true,
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.verifyPhone({ phoneNumber: "0768499027" });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.phoneNumber).toBe("256768499027");
    });

    it("verifyPhone sends an international Kenya number unchanged", async () => {
      mockSend.mockResolvedValue(
        Ok({
          phoneNumber: "254710000000",
          customerName: "Jane",
          verified: true,
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.verifyPhone({ phoneNumber: "+254710000000" });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.phoneNumber).toBe("254710000000");
    });

    it("leaves already-normalized phones unchanged", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256768499027" },
        description: "Test payment",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.customer.phoneNumber).toBe("256768499027");
    });
  });

  describe("input validation", () => {
    it("throws on zero amount for collectPayment", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 0,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "Test",
        }),
      ).rejects.toThrow("amount must be a positive integer");
    });

    it("throws on negative amount for collectPayment", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: -100,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "Test",
        }),
      ).rejects.toThrow("amount must be a positive integer");
    });

    it("throws when customer.phoneNumber is empty", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 1000,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "" },
          description: "Test",
        }),
      ).rejects.toThrow("customer.phoneNumber is required");
    });

    it("throws when description is empty", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 1000,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "",
        }),
      ).rejects.toThrow("description is required");
    });

    it("accepts a valid UUID v4 reference", async () => {
      mockSend.mockResolvedValue(
        Ok({
          reference: "550e8400-e29b-41d4-a716-446655440000",
          status: "pending",
        }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test",
        reference: "550e8400-e29b-41d4-a716-446655440000",
      });

      expect(instance.reference).toBe("550e8400-e29b-41d4-a716-446655440000");
    });

    it("throws when a supplied reference is not a valid UUID", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 1000,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "Test",
          reference: "short",
        }),
      ).rejects.toThrow("reference must be a valid UUID");
    });

    it("throws when method is bank without bank details", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 1000,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "Test",
          method: "bank",
        }),
      ).rejects.toThrow('bank details are required when method is "bank"');
    });

    it("throws when getTransaction has neither id nor reference", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(sdk.getTransaction({})).rejects.toThrow(
        "id or reference is required",
      );
    });

    it("throws when createInvoice has more than 50 items", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const items = Array.from({ length: 51 }, (_, i) => ({
        name: `Item ${i}`,
        quantity: 1,
        unitPrice: 100,
      }));

      await expect(
        sdk.createInvoice({
          amount: 1000,
          currency: "UGX",
          customerEmail: "customer@example.com",
          description: "Test",
          items,
        }),
      ).rejects.toThrow("items must not exceed 50");
    });

    it("throws when createInvoice has negative item quantity", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.createInvoice({
          amount: 1000,
          currency: "UGX",
          customerEmail: "customer@example.com",
          description: "Test",
          items: [{ name: "Item", quantity: -1, unitPrice: 100 }],
        }),
      ).rejects.toThrow("item quantity must be a positive integer");
    });

    it("throws when createInvoice has zero item unitPrice", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.createInvoice({
          amount: 1000,
          currency: "UGX",
          customerEmail: "customer@example.com",
          items: [{ name: "Item", quantity: 1, unitPrice: 0 }],
        }),
      ).rejects.toThrow("item unitPrice must be a positive integer");
    });

    it("throws when createInvoice has empty customerEmail", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.createInvoice({
          amount: 1000,
          currency: "UGX",
          customerEmail: "",
        }),
      ).rejects.toThrow("customerEmail");
    });

    it("throws when createInvoice amount is below minimum", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.createInvoice({
          amount: 499,
          currency: "UGX",
          customerEmail: "customer@example.com",
        }),
      ).rejects.toThrow("at least 500");
    });

    it("collectPayment rejects amount < 500", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 499,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          description: "Test",
        }),
      ).rejects.toThrow("Collection amount must be at least 500 UGX");
    });

    it("collectPayment accepts a Kenya amount below the Uganda 500 floor", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPayment({
        amount: 10,
        currency: "KES",
        customer: { name: "Test", phoneNumber: "+254710000000" },
        description: "Test",
      });

      expect(mockSend).toHaveBeenCalled();
    });

    it("collectPayment takes a Republic of Congo amount below the Uganda 500 floor and keeps the number's 0", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await sdk.collectPayment({
        amount: 100,
        currency: "XAF",
        customer: { name: "Test", phoneNumber: "06 123 4567" },
        description: "Test",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.amount).toBe(100);
      expect(request.payload.customer.phoneNumber).toBe("242061234567");
    });

    it("collectPayment accepts amount = 500", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.collectPayment({
        amount: 500,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        description: "Test",
      });

      expect(instance.reference).toBe("test-ref");
    });

    it("makePayout rejects amount < 5000", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.makePayout({
          amount: 4999,
          currency: "UGX",
          customer: { name: "Test", phoneNumber: "+256700000000" },
          destination: {
            accountHolderName: "Test",
            accountNumber: "1234567890",
            phone: "+256700000000",
          },
          description: "Test",
        }),
      ).rejects.toThrow("Payout amount must be at least 5000 UGX");
    });

    it("makePayout accepts amount = 5000", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.makePayout({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test",
      });

      expect(instance.reference).toBe("payout-ref");
    });

    it("makePayout returns reference as idempotency key for retries", async () => {
      const idempotencyKey = "550e8400-e29b-41d4-a716-446655440000";
      mockSend.mockResolvedValue(
        Ok({ reference: idempotencyKey, status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.makePayout({
        amount: 10000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout",
        reference: idempotencyKey,
      });

      // The reference is the idempotency key: retrying with the same reference
      // never creates two payouts.
      expect(instance.reference).toBe(idempotencyKey);
    });

    it("makePayout treats on_hold as non-terminal status", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "on_hold" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.makePayout({
        amount: 50000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Test",
          accountNumber: "1234567890",
          phone: "0768499027",
        },
        description: "Test payout under review",
      });

      // on_hold is non-terminal; the instance should poll for terminal state
      expect(instance.status).toBe("on_hold");
      expect(instance.reference).toBe("payout-ref");
    });

    // VULN-002: malformed phone numbers must fail the cheap client-side check
    // before a network round-trip, not pass through normalizePhone unchanged.
    it.each([
      ["not-a-phone", "non-numeric"],
      ["123", "too short"],
      ["07684", "partial local format"],
      ["0000000000000000", "16 digits, too long"],
    ])("collectPayment throws on invalid phone %s (%s)", async (phoneNumber) => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.collectPayment({
          amount: 1000,
          currency: "UGX",
          customer: { name: "Test", phoneNumber },
          description: "Test",
        }),
      ).rejects.toThrow("must be a valid phone number");
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("verifyPhone throws on an invalid phone before sending", async () => {
      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      await expect(
        sdk.verifyPhone({ phoneNumber: "not-a-phone" }),
      ).rejects.toThrow("must be a valid phone number");
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("hooks", () => {
    const baseCollectInput = {
      amount: 1000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      description: "Test payment",
    };
    const basePayoutInput = {
      amount: 5000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      destination: {
        accountHolderName: "Test",
        accountNumber: "1234567890",
        phone: "+256700000000",
      },
      description: "Test payout",
    };

    const noop = () => {};

    it("beforeCollect is called with the payload before sending", async () => {
      const beforeCollect = vi.fn((input) => input);
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { beforeCollect: { fn: beforeCollect, onError: noop } },
      });

      await sdk.collectPayment(baseCollectInput);

      expect(beforeCollect).toHaveBeenCalledOnce();
      expect(beforeCollect.mock.calls[0][0]).toMatchObject({
        amount: 1000,
        description: "Test payment",
      });
    });

    it("beforeCollect mutated return value is sent to transport", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: (input) => ({ ...input, metadata: { enriched: "true" } }),
            onError: noop,
          },
        },
      });

      await sdk.collectPayment(baseCollectInput);

      const sentPayload = mockSend.mock.calls[0][0].payload;
      expect(sentPayload.metadata).toEqual({ enriched: "true" });
    });

    it("afterCollect is called with Ok result on success", async () => {
      const afterCollect = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterCollect: { fn: afterCollect, onError: noop } },
      });

      await sdk.collectPayment(baseCollectInput);

      expect(afterCollect).toHaveBeenCalledOnce();
      const [result] = afterCollect.mock.calls[0];
      expect(result.isOk).toBe(true);
      expect(result.value.reference).toBe("test-ref");
    });

    it("afterCollect fires with Err, then collectPayment returns an instance that emits an error event on init failure", async () => {
      const afterCollect = vi.fn();
      mockSend.mockResolvedValue(
        Err('{"category":"auth","message":"API key was not found"}'),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterCollect: { fn: afterCollect, onError: noop } },
      });

      const instance = await sdk.collectPayment(baseCollectInput);
      const result = await instance.wait();
      expect(result).toBeNull();

      expect(afterCollect).toHaveBeenCalledOnce();
      const [hookResult] = afterCollect.mock.calls[0];
      expect(hookResult.isErr).toBe(true);
    });

    it("a throwing hook routes to onError and never bubbles into the call", async () => {
      const onError = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          afterCollect: {
            fn: () => {
              throw new Error("merchant hook blew up");
            },
            onError,
          },
        },
      });

      // The payment call resolves normally. The hook crash is contained.
      const instance = await sdk.collectPayment(baseCollectInput);
      expect(instance).toBeDefined();
      expect(onError).toHaveBeenCalledOnce();
    });

    it("a rejecting async hook routes to onError", async () => {
      const onError = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          afterCollect: {
            fn: async () => {
              throw new Error("async boom");
            },
            onError,
          },
        },
      });

      await sdk.collectPayment(baseCollectInput);
      expect(onError).toHaveBeenCalledOnce();
    });

    it("a faulty onError cannot crash the payment flow", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          afterCollect: {
            fn: () => {
              throw new Error("hook boom");
            },
            onError: () => {
              throw new Error("onError boom too");
            },
          },
        },
      });

      const instance = await sdk.collectPayment(baseCollectInput);
      expect(instance).toBeDefined();
    });

    it("enabled:false skips the hook entirely", async () => {
      const fn = vi.fn((input) => input);
      const onError = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { beforeCollect: { enabled: false, fn, onError } },
      });

      await sdk.collectPayment(baseCollectInput);

      expect(fn).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    });

    it("beforeCollect throwing proceeds with the original payload", async () => {
      const onError = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: () => {
              throw new Error("before boom");
            },
            onError,
          },
        },
      });

      await sdk.collectPayment(baseCollectInput);

      expect(onError).toHaveBeenCalledOnce();
      const sentPayload = mockSend.mock.calls[0][0].payload;
      expect(sentPayload).toMatchObject({ amount: 1000 });
    });

    it("makePayout returns an instance that emits an error event on init failure", async () => {
      mockSend.mockResolvedValue(
        Err(
          '{"category":"limit","message":"Transaction exceeds account limits"}',
        ),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const instance = await sdk.makePayout({
        amount: 5000,
        currency: "UGX",
        customer: { name: "Jane", phoneNumber: "+256700000000" },
        destination: {
          accountHolderName: "Jane Doe",
          accountNumber: "123456",
          phone: "+256700000000",
        },
        description: "Refund",
      });

      const errorData = await new Promise<Record<string, unknown>>(
        (resolve) => {
          instance.on("error", (data) =>
            resolve(data as Record<string, unknown>),
          );
        },
      );
      expect(errorData.reason).toBe("LIMIT");
      expect(errorData.category).toBe("limit");
      expect(errorData.error).toBe("Transaction exceeds account limits");
    });

    it("afterCollect fires for collectPaymentAndResolve too", async () => {
      const afterCollect = vi.fn();
      mockSend.mockResolvedValue(Ok(mockTransaction));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterCollect: { fn: afterCollect, onError: noop } },
      });

      await sdk.collectPaymentAndResolve(baseCollectInput);

      expect(afterCollect).toHaveBeenCalledOnce();
    });

    it("beforePayout mutated return value is sent to transport", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforePayout: {
            fn: (input) => ({ ...input, metadata: { source: "api" } }),
            onError: noop,
          },
        },
      });

      await sdk.makePayout(basePayoutInput);

      const sentPayload = mockSend.mock.calls[0][0].payload;
      expect(sentPayload.metadata).toEqual({ source: "api" });
    });

    it("afterPayout is called with Ok result on success", async () => {
      const afterPayout = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterPayout: { fn: afterPayout, onError: noop } },
      });

      await sdk.makePayout(basePayoutInput);

      expect(afterPayout).toHaveBeenCalledOnce();
      const [result] = afterPayout.mock.calls[0];
      expect(result.isOk).toBe(true);
      expect(result.value.reference).toBe("payout-ref");
    });

    it("afterPayout fires for makePayoutAndResolve too", async () => {
      const afterPayout = vi.fn();
      const payoutTx = { ...mockTransaction, type: "payout" as const };
      mockSend.mockResolvedValue(Ok(payoutTx));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterPayout: { fn: afterPayout, onError: noop } },
      });

      await sdk.makePayoutAndResolve(basePayoutInput);

      expect(afterPayout).toHaveBeenCalledOnce();
    });

    it("async beforeCollect is awaited before transport send", async () => {
      const order: string[] = [];
      mockSend.mockImplementation(async () => {
        order.push("transport");
        return Ok({ reference: "test-ref", status: "pending" });
      });

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: async (input) => {
              order.push("beforeCollect");
              return input;
            },
            onError: noop,
          },
        },
      });

      await sdk.collectPayment(baseCollectInput);

      expect(order).toEqual(["beforeCollect", "transport"]);
    });

    // VULN-003: a before* hook runs after validation but must NOT be able to
    // smuggle invalid values past it (spec invariant #12). The mutated payload
    // is re-validated; a bad reference/amount throws and nothing is sent.
    it("re-validates a beforeCollect hook that sets an invalid reference", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: (input) => ({ ...input, reference: "X" }),
            onError: noop,
          },
        },
      });

      await expect(sdk.collectPayment(baseCollectInput)).rejects.toThrow(
        "reference must be a valid UUID",
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("re-validates a beforeCollect hook that sets a sub-minimum amount", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: (input) => ({ ...input, amount: 1 }),
            onError: noop,
          },
        },
      });

      await expect(sdk.collectPayment(baseCollectInput)).rejects.toThrow(
        "Collection amount must be at least 500 UGX",
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("re-validates a beforePayout hook that sets an invalid reference", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "payout-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforePayout: {
            fn: (input) => ({ ...input, reference: "X" }),
            onError: noop,
          },
        },
      });

      await expect(sdk.makePayout(basePayoutInput)).rejects.toThrow(
        "reference must be a valid UUID",
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("re-normalizes a phone mutated by a beforeCollect hook", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: {
          beforeCollect: {
            fn: (input) => ({
              ...input,
              customer: { ...input.customer, phoneNumber: "0768499027" },
            }),
            onError: noop,
          },
        },
      });

      await sdk.collectPayment(baseCollectInput);

      const sent = mockSend.mock.calls[0][0].payload;
      expect(sent.customer.phoneNumber).toBe("256768499027");
    });

    // VULN-004: after* hooks receive the sent payload as `input`, plus the
    // untouched original merchant input as `input.raw`.
    it("afterCollect receives the transformed payload and the raw original input", async () => {
      const afterCollect = vi.fn();
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
        hooks: { afterCollect: { fn: afterCollect, onError: noop } },
      });

      // Local phone, no reference supplied: both are transformed internally.
      await sdk.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer: { name: "Test", phoneNumber: "0768499027" },
        description: "Test payment",
      });

      const [, input] = afterCollect.mock.calls[0];
      // `input` is the sent payload: phone normalized, reference auto-generated.
      expect(input.customer.phoneNumber).toBe("256768499027");
      expect(input.reference).toHaveLength(36);
      // `input.raw` is exactly what the merchant passed.
      expect(input.raw.customer.phoneNumber).toBe("0768499027");
      expect(input.raw.reference).toBeUndefined();
    });
  });

  describe("error handling", () => {
    it("returns Err result on transport error instead of throwing", async () => {
      mockSend.mockResolvedValue(Err("Server unavailable"));

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.getStatus({ reference: "test-ref" });

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(result.error).toContain("Server unavailable");
      }
    });

    it("returns parsed error for server error response", async () => {
      mockSend.mockResolvedValue(
        Err(
          JSON.stringify({
            code: "RATE_LIMITED",
            message: "Too many requests",
          }),
        ),
      );

      const sdk = createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });

      const result = await sdk.getStatus({ reference: "test-ref" });

      expect(result.isErr).toBe(true);
      if (result.isErr) {
        expect(result.error).toContain("RATE_LIMITED");
      }
    });
  });

  describe("testOutcome (sandbox forced outcome)", () => {
    const collectBase = {
      amount: 1000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      description: "Test payment",
    };
    const payoutBase = {
      amount: 5000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      destination: {
        accountHolderName: "Test",
        accountNumber: "123456",
        phone: "+256700000000",
      },
      description: "Test payout",
    };

    function testSdk() {
      return createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });
    }

    it("collectPayment forwards testOutcome fail on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment({ ...collectBase, testOutcome: "fail" });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.testOutcome).toBe("fail");
    });

    it("collectPaymentAndResolve forwards testOutcome success on the wire", async () => {
      mockSend.mockResolvedValue(Ok(mockTransaction));

      await testSdk().collectPaymentAndResolve({
        ...collectBase,
        testOutcome: "success",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.testOutcome).toBe("success");
    });

    it("makePayout and makePayoutAndResolve forward testOutcome on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().makePayout({ ...payoutBase, testOutcome: "fail" });
      expect(mockSend.mock.calls[0][0].payload.testOutcome).toBe("fail");

      mockSend.mockClear();
      mockSend.mockResolvedValue(Ok({ ...mockTransaction, type: "payout" }));
      await testSdk().makePayoutAndResolve({
        ...payoutBase,
        testOutcome: "success",
      });
      expect(mockSend.mock.calls[0][0].payload.testOutcome).toBe("success");
    });

    it("omitted testOutcome is absent from the wire payload", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment(collectBase);

      const request = mockSend.mock.calls[0][0];
      expect("testOutcome" in request.payload).toBe(false);
    });

    it("collectPayment forwards a Nylon failure-code testOutcome on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment({
        ...collectBase,
        testOutcome: "insufficient_balance",
      });

      const request = mockSend.mock.calls[0][0];
      expect(request.payload.testOutcome).toBe("insufficient_balance");
    });

    it("invalid testOutcome throws a validation error before any network call", async () => {
      const sdk = testSdk();

      await expect(
        sdk.collectPayment({
          ...collectBase,
          testOutcome: "sometimes" as unknown as "fail",
        }),
      ).rejects.toThrow(
        'testOutcome must be "success", "fail", or a Nylon failure code',
      );
      await expect(
        sdk.makePayout({
          ...payoutBase,
          testOutcome: "sometimes" as unknown as "fail",
        }),
      ).rejects.toThrow(
        'testOutcome must be "success", "fail", or a Nylon failure code',
      );
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("prompt (sandbox PIN gate)", () => {
    const collectBase = {
      amount: 1000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      description: "Test payment",
    };
    const payoutBase = {
      amount: 5000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      destination: {
        accountHolderName: "Test",
        accountNumber: "123456",
        phone: "+256700000000",
      },
      description: "Test payout",
    };

    function testSdk() {
      return createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });
    }

    it("collectPayment and collectPaymentAndResolve forward prompt pin on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment({ ...collectBase, prompt: "pin" });
      expect(mockSend.mock.calls[0][0].payload.prompt).toBe("pin");

      mockSend.mockClear();
      mockSend.mockResolvedValue(Ok(mockTransaction));
      await testSdk().collectPaymentAndResolve({
        ...collectBase,
        prompt: "pin",
      });
      expect(mockSend.mock.calls[0][0].payload.prompt).toBe("pin");
    });

    it("makePayout and makePayoutAndResolve forward prompt pin on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().makePayout({ ...payoutBase, prompt: "pin" });
      expect(mockSend.mock.calls[0][0].payload.prompt).toBe("pin");

      mockSend.mockClear();
      mockSend.mockResolvedValue(Ok({ ...mockTransaction, type: "payout" }));
      await testSdk().makePayoutAndResolve({ ...payoutBase, prompt: "pin" });
      expect(mockSend.mock.calls[0][0].payload.prompt).toBe("pin");
    });

    it("omitted prompt is absent from the wire payload", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment(collectBase);

      const request = mockSend.mock.calls[0][0];
      expect("prompt" in request.payload).toBe(false);
    });

    it("invalid prompt throws a validation error before any network call", async () => {
      const sdk = testSdk();

      await expect(
        sdk.collectPayment({
          ...collectBase,
          prompt: "later" as unknown as "pin",
        }),
      ).rejects.toThrow('prompt must be "pin"');
      await expect(
        sdk.makePayout({
          ...payoutBase,
          prompt: "later" as unknown as "pin",
        }),
      ).rejects.toThrow('prompt must be "pin"');
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("sms (custom text on success)", () => {
    const collectBase = {
      amount: 1000,
      currency: "UGX" as const,
      customer: { name: "Test", phoneNumber: "+256700000000" },
      description: "Test payment",
    };

    function testSdk() {
      return createNylonPay({
        apiKey: "npk_test",
        apiSecret: "nps_test",
        force: true,
      });
    }

    it("collectPayment and collectPaymentAndResolve forward the trimmed sms on the wire", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment({
        ...collectBase,
        sms: { message: "  Thanks. Your loan balance is UGX 40,000.  " },
      });
      expect(mockSend.mock.calls[0][0].payload.sms).toEqual({
        message: "Thanks. Your loan balance is UGX 40,000.",
      });

      mockSend.mockClear();
      mockSend.mockResolvedValue(Ok(mockTransaction));
      await testSdk().collectPaymentAndResolve({
        ...collectBase,
        sms: { message: "Thanks for paying." },
      });
      expect(mockSend.mock.calls[0][0].payload.sms).toEqual({
        message: "Thanks for paying.",
      });
    });

    it("omitted sms is absent from the wire payload", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment(collectBase);

      expect("sms" in mockSend.mock.calls[0][0].payload).toBe(false);
    });

    it("accepts a message of exactly 160 characters", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );

      await testSdk().collectPayment({
        ...collectBase,
        sms: { message: "a".repeat(160) },
      });

      expect(mockSend.mock.calls[0][0].payload.sms.message).toHaveLength(160);
    });

    it("counts the message length in UTF-16 units, so an emoji counts as two", async () => {
      mockSend.mockResolvedValue(
        Ok({ reference: "test-ref", status: "pending" }),
      );
      const sdk = testSdk();

      await sdk.collectPayment({
        ...collectBase,
        sms: { message: "\u{1F600}".repeat(80) },
      });
      expect(mockSend).toHaveBeenCalledTimes(1);

      await expect(
        sdk.collectPayment({
          ...collectBase,
          sms: { message: "\u{1F600}".repeat(81) },
        }),
      ).rejects.toThrow("sms.message is too long for one SMS");
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    it("an empty or blank message throws a validation error before any network call", async () => {
      const sdk = testSdk();

      await expect(
        sdk.collectPayment({ ...collectBase, sms: { message: "" } }),
      ).rejects.toThrow("sms.message cannot be empty");
      await expect(
        sdk.collectPaymentAndResolve({
          ...collectBase,
          sms: { message: "   " },
        }),
      ).rejects.toThrow("sms.message cannot be empty");
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("a message over 160 characters throws a validation error before any network call", async () => {
      const sdk = testSdk();

      await expect(
        sdk.collectPayment({
          ...collectBase,
          sms: { message: "a".repeat(161) },
        }),
      ).rejects.toThrow("sms.message is too long for one SMS");
      expect(mockSend).not.toHaveBeenCalled();
    });
  });
});
