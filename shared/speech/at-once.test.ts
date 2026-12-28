import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtOnce } from "./at-once";

const calm = () => new Promise(setImmediate);
const never = new AbortController().signal;

/** A vendor whose answers the test gives, and the limit in front of it. */
function vendor(delays?: readonly number[]) {
  const asked: {
    name: string;
    answer(response: Response): Promise<void>;
    fail(error: Error): Promise<void>;
  }[] = [];
  const atOnce = createAtOnce({
    first: 2,
    mostOf: (headers) => Number(headers.get("most")) || undefined,
    ...(delays && { delays }),
  });
  const ask = (name: string, signal = never, lane = "a") => {
    const answer = atOnce(
      lane,
      signal,
      () =>
        new Promise<Response>((resolve, reject) =>
          asked.push({
            name,
            answer: async (response) => (resolve(response), calm()),
            fail: async (error) => (reject(error), calm()),
          }),
        ),
    );
    answer.catch(() => {});
    return answer;
  };
  return { ask, asked, names: () => asked.map(({ name }) => name).join("") };
}

/** Sound that is still being made. */
function sound(headers: Record<string, string> = {}) {
  let made!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => void (made = controller),
  });
  return { response: new Response(body, { headers }), made };
}

test("no more are asked at once than may be, and the next goes when a sound is whole", async () => {
  const v = vendor();
  const first = v.ask("1");
  for (const name of ["2", "3", "4"]) void v.ask(name);
  await calm();
  assert.equal(v.names(), "12");
  const { response, made } = sound();
  await v.asked[0]!.answer(response);
  // Answered, and still being made: it counts.
  assert.equal(v.names(), "12");
  made.enqueue(new Uint8Array([1, 2]));
  made.close();
  assert.deepEqual(new Uint8Array(await (await first).arrayBuffer()), new Uint8Array([1, 2]));
  await calm();
  assert.equal(v.names(), "123");
});

test("one that failed, was refused, broke off or is no longer read makes room", async () => {
  const v = vendor();
  const answers = ["1", "2", "3", "4", "5", "6"].map((name) => v.ask(name));
  await calm();
  await v.asked[0]!.fail(new Error("fetch failed"));
  await assert.rejects(answers[0]!, { message: "fetch failed" });
  assert.equal(v.names(), "123");
  await v.asked[1]!.answer(Response.json({ no: true }, { status: 400 }));
  assert.deepEqual(await (await answers[1]!).json(), { no: true });
  assert.equal(v.names(), "1234");
  const broken = sound();
  await v.asked[2]!.answer(broken.response);
  broken.made.error(new Error("lost"));
  await assert.rejects((await answers[2]!).arrayBuffer(), { message: "lost" });
  await calm();
  assert.equal(v.names(), "12345");
  await v.asked[3]!.answer(sound().response);
  await (await answers[3]!).body!.cancel();
  await calm();
  assert.equal(v.names(), "123456");
});

test("who gives up leaves the queue, or the place they had", async () => {
  const v = vendor();
  const [has, waits] = [new AbortController(), new AbortController()];
  void v.ask("1", has.signal);
  void v.ask("2");
  const gone = v.ask("3", waits.signal);
  void v.ask("4");
  await calm();
  waits.abort(new Error("late"));
  await assert.rejects(gone, { message: "late" });
  await v.asked[0]!.answer(sound().response);
  assert.equal(v.names(), "12");
  // Nobody reads its sound any more.
  has.abort();
  await calm();
  assert.equal(v.names(), "124");
  const before = v.ask("5", AbortSignal.abort(new Error("over")));
  await assert.rejects(before, { message: "over" });
});

test("the vendor says how many may be asked at once", async () => {
  const v = vendor();
  for (const name of ["1", "2", "3", "4", "5"]) void v.ask(name);
  await calm();
  await v.asked[0]!.answer(sound({ most: "4" }).response);
  assert.equal(v.names(), "1234");
  // Each kind of model has a limit of its own.
  void v.ask("x", never, "b");
  await calm();
  assert.equal(v.names(), "1234x");
});

test("a request that was one too many is asked again, and told when that does not help", async () => {
  const v = vendor([1, 1]);
  const answer = v.ask("1");
  const again = async () => {
    const count = v.asked.length;
    await v.asked.at(-1)!.answer(new Response("{}", { status: 429 }));
    while (v.asked.length === count) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  await calm();
  await again();
  await v.asked.at(-1)!.answer(new Response("sound"));
  assert.equal(await (await answer).text(), "sound");
  const refused = v.ask("2");
  await calm();
  await again();
  await again();
  await v.asked.at(-1)!.answer(new Response("why", { status: 429 }));
  assert.equal((await refused).status, 429);
  assert.equal(await (await refused).text(), "why");
  assert.equal(v.names(), "11222");
});

test("a limit that stays is told while a caller still waits for the answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const v = vendor();
  let status = 0;
  void v.ask("1").then((response) => (status = response.status));
  // A call waits ten seconds for the first sound (`say.ts`).
  for (let second = 0; second < 5 && !status; second += 0.5) {
    await calm();
    await v.asked.at(-1)!.answer(new Response("{}", { status: 429 }));
    t.mock.timers.tick(500);
  }
  await calm();
  assert.equal(status, 429);
  assert.equal(v.names(), "1111");
});

test("who gives up while it waits to ask again is not kept", async () => {
  const v = vendor([60_000]);
  const stop = new AbortController();
  const answer = v.ask("1", stop.signal);
  await calm();
  await v.asked[0]!.answer(new Response("{}", { status: 429 }));
  stop.abort(new Error("late"));
  await assert.rejects(answer, { message: "late" });
  void v.ask("2");
  void v.ask("3");
  await calm();
  assert.equal(v.names(), "123");
});
