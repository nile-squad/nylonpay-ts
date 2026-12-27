/**
 * Reads a response body while counting bytes, and stops the moment the count
 * passes the limit. A `Content-Length` header alone is not enough: a chunked
 * response has none, and a hostile server can lie about it, so the only safe
 * cap is one on the bytes actually received (spec: Response Size Bounds).
 *
 * @internal
 */

export type BoundedBody = { ok: true; text: string } | { ok: false };

/**
 * @param response - The fetch response whose body is read once.
 * @param maxBytes - Most bytes accepted; one byte over returns `{ ok: false }`.
 */
export async function readBoundedBody(
  response: Response,
  maxBytes: number,
): Promise<BoundedBody> {
  const reader = response.body?.getReader();
  if (!reader) {
    return { ok: true, text: "" };
  }

  const decoder = new TextDecoder();
  let received = 0;
  let text = "";

  let chunk = await reader.read();
  while (!chunk.done) {
    received += chunk.value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      return { ok: false };
    }
    text += decoder.decode(chunk.value, { stream: true });
    chunk = await reader.read();
  }

  return { ok: true, text: text + decoder.decode() };
}
