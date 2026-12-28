import { createHmac, timingSafeEqual } from "node:crypto";
import { createCanonicalPayload } from "./signature";

const CANONICAL_SIGNATURE_V1 = /^[0-9a-f]{64}$/;
const CANONICAL_SIGNATURE_V2 = /^[0-9a-f]{128}$/;

/**
 * Verify an authenticated backend response body before exposing it to SDK
 * consumers so tampered payloads are rejected consistently.
 * Supports both post-quantum-aligned HMAC-SHA-512 (128 hex chars) and legacy
 * HMAC-SHA-256 (64 hex chars) response signatures.
 *
 * @param data - Response payload without the `_responseSignature` field
 * @param signature - Hex-encoded HMAC-SHA-512 or HMAC-SHA-256 signature from the backend
 * @param secret - API secret used for request authentication
 * @returns True when the signature matches the payload
 */
export function verifyResponseSignature(
  data: unknown,
  signature: string,
  secret: string,
): boolean {
  let algorithm: "sha256" | "sha512";
  if (CANONICAL_SIGNATURE_V2.test(signature)) {
    algorithm = "sha512";
  } else if (CANONICAL_SIGNATURE_V1.test(signature)) {
    algorithm = "sha256";
  } else {
    return false;
  }

  const expectedSignature = createHmac(algorithm, secret)
    .update(createCanonicalPayload(data))
    .digest("hex");

  const providedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expectedSignature, "hex");

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(providedBuffer, expectedBuffer);
}
