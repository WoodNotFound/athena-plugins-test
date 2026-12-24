import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mock } from "node:test";

/**
 * Saved samples of what Athena and a plugin say to each other, in
 * `sdk/fixtures/requests/`:
 *
 * - `<name>.answer.json`: the events of an answer, as `toResponsesStream`
 *   writes them. `checkAnswer` compares them with the code.
 * - `<name>.request.json`: a request as Athena sends it. Athena's own tests
 *   make it, from the answer of the same name when there is one.
 *
 * To save the answers again, run these tests with `UPDATE_REQUEST_SAMPLES=1`,
 * then `pnpm format`. The requests that follow from them have to be saved again
 * by Athena.
 */
const file = (name: string) => new URL(`../sdk/fixtures/requests/${name}.json`, import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(file(name), "utf8"));

/** A request Athena sends. */
export const readRequest = (name: string): Record<string, any> => read(`${name}.request`);

/**
 * Runs `answer` and asserts that its bytes are the saved answer, which it
 * returns. Until the stream ends, ids count up from one and the clock stands.
 */
export async function checkAnswer(
  name: string,
  answer: () => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>,
): Promise<Record<string, any>[]> {
  const bytes = await withStableIds(async () => new Response(await answer()).text());
  const events = [...bytes.matchAll(/^data: (\{.*)$/gm)].map(([, data]) => JSON.parse(data!));
  if (process.env.UPDATE_REQUEST_SAMPLES === "1")
    writeFileSync(file(`${name}.answer`), `${JSON.stringify(events, null, 2)}\n`);
  const saved: Record<string, any>[] = read(`${name}.answer`);
  assert.deepEqual(events, saved);
  assert.equal(
    bytes,
    saved.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("") +
      "data: [DONE]\n\n",
  );
  return saved;
}

async function withStableIds<T>(run: () => Promise<T>): Promise<T> {
  let count = 0;
  const ids = mock.method(
    crypto,
    "randomUUID",
    () => `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}` as const,
  );
  const clock = mock.method(Date, "now", () => 1_766_460_000_000);
  try {
    return await run();
  } finally {
    ids.mock.restore();
    clock.mock.restore();
  }
}
