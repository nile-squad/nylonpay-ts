/**
 * Test helper: turns the plain `{ ok, status, json }` objects the transport
 * tests use as fake fetch answers into real `Response` objects, because the
 * transport reads the body as a stream (to cap its size) and a plain object has
 * no stream. A real `Response` passes through unchanged.
 */

type FakeAnswer = {
  json: () => Promise<unknown>;
  ok: boolean;
  status?: number;
  statusText?: string;
};

export async function asRealResponse(
  answer: FakeAnswer | Response,
): Promise<Response> {
  if (answer instanceof Response) {
    return answer;
  }
  return new Response(JSON.stringify(await answer.json()), {
    status: answer.status ?? (answer.ok ? 200 : 500),
    statusText: answer.statusText ?? "",
  });
}

/** Wraps a fake fetch so every answer it gives reaches the transport as a real `Response`. */
export function withRealResponses(
  fake: (...args: never[]) => unknown,
): typeof globalThis.fetch {
  return ((...args: Parameters<typeof globalThis.fetch>) =>
    Promise.resolve((fake as (...a: unknown[]) => unknown)(...args)).then(
      (answer) => asRealResponse(answer as FakeAnswer | Response),
    )) as typeof globalThis.fetch;
}
