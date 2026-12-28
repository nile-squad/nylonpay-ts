import { beforeAll, describe, expect, it } from "vitest";
import {
  adminRefreshTransaction,
  createTestSdk,
  hasAdminCredentials,
  loginIntegrationAdmin,
  TEST_PHONE,
} from "./setup.js";

const RUN_AMOUNT = 1000 + (Date.now() % 8000);
const IN_FLIGHT = ["pending", "processing"] as const;
/** Keeps sandbox poll pending for admin-refresh integration (see sandbox-protocol). */
const INTEGRATION_LONG_PENDING_DESCRIPTION = "integration-long-pending";

describe("orphan refresh lifecycle (live SDK)", () => {
  it("collectPayment creates a pending collection with no failure reason", async () => {
    const sdk = createTestSdk();
    const reference = crypto.randomUUID();

    const payment = await sdk.collectPayment({
      amount: RUN_AMOUNT,
      currency: "UGX",
      customer: { name: "Orphan Refresh Test", phoneNumber: TEST_PHONE },
      // Without this, the sandbox provider resolves fast at random (its normal
      // behavior) and this assertion races it — flaking whenever it resolves
      // to "successful" before the read below. Pin it pending, as the admin
      // refresh test below does.
      description: INTEGRATION_LONG_PENDING_DESCRIPTION,
      reference,
    });

    expect(payment.reference).toBe(reference);

    const tx = await sdk.getTransaction({ reference });
    if (tx.isErr) {
      throw new Error(tx.error);
    }

    expect(IN_FLIGHT).toContain(tx.value.status);
    expect(tx.value.failureReason).toBeNull();
    expect(tx.value.type).toBe("collection");
  });

  it("getStatus and getTransaction agree after a status read", async () => {
    const sdk = createTestSdk();
    const reference = crypto.randomUUID();

    await sdk.collectPayment({
      amount: RUN_AMOUNT + 1,
      currency: "UGX",
      customer: { name: "Orphan Refresh Test", phoneNumber: TEST_PHONE },
      // Pinned pending for the same reason as the test above: the sandbox resolves on
      // a random 800-2500ms delay, so an unpinned transaction can flip between
      // the two reads below and fail a parity check with nothing wrong. What is
      // under test is that the two endpoints AGREE, not which status they agree
      // on, so removing the moving target costs the assertion nothing.
      description: INTEGRATION_LONG_PENDING_DESCRIPTION,
      reference,
    });

    await sdk.getStatus({ reference });

    const [status, tx] = await Promise.all([
      sdk.getStatus({ reference }),
      sdk.getTransaction({ reference }),
    ]);

    if (status.isErr) {
      throw new Error(status.error);
    }
    if (tx.isErr) {
      throw new Error(tx.error);
    }

    expect(status.value.status).toBe(tx.value.status);
    if (tx.value.status === "failed") {
      expect(tx.value.failureReason).toBeTruthy();
      return;
    }
    expect(tx.value.failureReason).toBeNull();
  });
});

describe.skipIf(!hasAdminCredentials)(
  "orphan refresh lifecycle (live SDK + admin refresh)",
  () => {
    let adminSessionToken = "";

    beforeAll(async () => {
      adminSessionToken = await loginIntegrationAdmin();
    }, 60_000);

    it("admin refresh on a young pending collection leaves SDK status pending", async () => {
      const sdk = createTestSdk();
      const reference = crypto.randomUUID();

      await sdk.collectPayment({
        amount: RUN_AMOUNT + 2,
        currency: "UGX",
        customer: { name: "Orphan Refresh Test", phoneNumber: TEST_PHONE },
        description: INTEGRATION_LONG_PENDING_DESCRIPTION,
        reference,
      });

      const before = await sdk.getTransaction({ reference });
      if (before.isErr) {
        throw new Error(before.error);
      }

      if (
        !IN_FLIGHT.includes(before.value.status as (typeof IN_FLIGHT)[number])
      ) {
        return;
      }

      const refresh = await adminRefreshTransaction({
        adminSessionToken,
        transactionId: before.value.id,
      });

      expect(refresh.status).not.toBe("failed");

      const after = await sdk.getTransaction({ id: before.value.id });
      if (after.isErr) {
        throw new Error(after.error);
      }
      expect(after.value.status).toBe(refresh.status);
      expect(after.value.failureReason).toBeNull();

      if (refresh.refreshed) {
        expect(["successful", "pending", "processing"]).toContain(
          refresh.status,
        );
        return;
      }

      expect(IN_FLIGHT).toContain(refresh.status);
    });
  },
);
