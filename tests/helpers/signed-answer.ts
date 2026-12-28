import { createHmac } from "node:crypto";
import { createCanonicalPayload } from "../../src/signature";

type SignedAnswerInput = {
  data: Record<string, unknown>;
  secret: string;
  options: RequestInit;
};

/** The headers of one captured request, as the plain object the SDK sends. */
export function sentHeaders(options: RequestInit): Record<string, string> {
  return options.headers as Record<string, string>;
}

/** Sign response data the way the backend does. */
export function signData(data: unknown, secret: string): string {
  return createHmac("sha256", secret)
    .update(createCanonicalPayload(data))
    .digest("hex");
}

/** A real answer to this request: its nonce inside the data, all of it signed. */
export function signedAnswer({
  data,
  secret,
  options,
}: SignedAnswerInput): Response {
  const bound = {
    ...data,
    _requestNonce: sentHeaders(options)["x-nylon-nonce"],
  };
  return Response.json({
    status: true,
    message: "OK",
    data: { ...bound, _responseSignature: signData(bound, secret) },
  });
}
