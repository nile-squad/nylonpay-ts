import { describe, expect, it } from "vitest";
import {
  createNylonMetrics,
  createNylonPay,
  type PaymentInstance,
  parseError,
} from "../../dist/index.js";
import { isLiveMode, TEST_BASE_URL, TEST_PHONE } from "./setup.js";

const METRICS_KEY = process.env.NYLONPAY_METRICS_KEY ?? "";
const METRICS_SECRET = process.env.NYLONPAY_METRICS_SECRET ?? "";
const hasMetricsKey = isLiveMode && Boolean(METRICS_KEY && METRICS_SECRET);

/** Amounts carry at most four decimals, so count in ten-thousandths. */
function toTenThousandths(amount: string): bigint {
  const [whole = "0", decimals = ""] = amount.split(".");
  return BigInt(`${whole}${decimals.padEnd(4, "0")}`);
}

function readErrorReason(payment: PaymentInstance): Promise<string> {
  return new Promise((resolve) => {
    payment.on("error", ({ reason }) => resolve(String(reason)));
  });
}

describe("metrics", () => {
  it("I20: a sandbox payment key cannot read metrics", async () => {
    const metrics = createNylonMetrics({
      apiKey: process.env.NYLONPAY_API_KEY ?? "",
      apiSecret: process.env.NYLONPAY_API_SECRET ?? "",
      baseUrl: TEST_BASE_URL,
    });
    const result = await metrics.getMetrics();

    expect(result.isErr).toBe(true);
    if (result.isErr) expect(parseError(result.error).reason).toBe("AUTH");
  });

  it.skipIf(!hasMetricsKey)(
    "I21: a metrics key reads wallets whose accounts add up (live only)",
    async () => {
      const metrics = createNylonMetrics({
        apiKey: METRICS_KEY,
        apiSecret: METRICS_SECRET,
        baseUrl: TEST_BASE_URL,
      });
      const result = await metrics.getMetrics();

      if (result.isErr) throw new Error(result.error);
      expect(result.value.wallets.length).toBeGreaterThan(0);
      for (const wallet of result.value.wallets) {
        const accountsTotal = wallet.accounts
          .map(({ balance }) => toTenThousandths(balance))
          .reduce((total, balance) => total + balance, 0n);
        expect(accountsTotal).toBe(toTenThousandths(wallet.balance));
      }
    },
  );

  it.skipIf(!hasMetricsKey)(
    "I22: a metrics key moves no money (live only)",
    async () => {
      const nylonpay = createNylonPay({
        apiKey: METRICS_KEY,
        apiSecret: METRICS_SECRET,
        baseUrl: TEST_BASE_URL,
        force: true,
      });
      const customer = { name: "Test", phoneNumber: TEST_PHONE };

      const collection = await nylonpay.collectPayment({
        amount: 1000,
        currency: "UGX",
        customer,
        description: "metrics key",
      });
      expect(await readErrorReason(collection)).toBe("AUTH");

      const payout = await nylonpay.makePayout({
        amount: 5000,
        currency: "UGX",
        customer,
        destination: {
          accountHolderName: "Test",
          accountNumber: TEST_PHONE,
          phone: TEST_PHONE,
        },
        description: "metrics key",
      });
      expect(await readErrorReason(payout)).toBe("AUTH");
    },
  );
});
