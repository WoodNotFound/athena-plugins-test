/**
 * No more requests at once than the vendor takes from one account. The uses of
 * speech ask without knowing of each other: a podcast's lines, a reply read
 * aloud and a call together are soon more than a free account may have.
 */

/**
 * How long after a 429 to ask again. All of it is well within the ten seconds
 * a call waits for a first sound, so that it can still be told the reason.
 */
const DELAYS = [500, 1000, 2000];

interface Lane {
  /** How many the vendor takes at once. */
  most: number;
  busy: number;
  /** Lets each that waits go, in the order they came. */
  readonly waiting: Set<() => void>;
}

export type AtOnce = (
  /** What the vendor counts by itself: the kind of model. */
  lane: string,
  signal: AbortSignal,
  request: () => Promise<Response>,
) => Promise<Response>;

/**
 * A request has its place until its answer is whole, broken off or no longer
 * wanted, since the vendor counts it while it makes the sound. One refused as
 * too many (429) keeps its place and is asked again: other programs may use
 * the same account. The limits hold for whoever uses the plugin on this Mac.
 */
export function createAtOnce({
  first,
  mostOf,
  delays = DELAYS,
}: {
  /** How many until the vendor has said it. */
  first: number;
  /** How many an answer says there may be. */
  mostOf: (headers: Headers) => number | undefined;
  delays?: readonly number[];
}): AtOnce {
  const lanes = new Map<string, Lane>();
  const laneOf = (name: string): Lane => {
    const known = lanes.get(name);
    if (known) return known;
    const lane = { most: first, busy: 0, waiting: new Set<() => void>() };
    lanes.set(name, lane);
    return lane;
  };

  return async (name, signal, request) => {
    const lane = laneOf(name);
    await placeIn(lane, signal);
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      signal.removeEventListener("abort", leave);
      lane.busy -= 1;
      admit(lane);
    };
    try {
      let response = await request();
      for (const delay of delays) {
        if (response.status !== 429) break;
        await response.body?.cancel().catch(() => {});
        await pause(delay, signal);
        response = await request();
      }
      const most = mostOf(response.headers);
      if (most !== undefined && most >= 1) {
        lane.most = most;
        admit(lane);
      }
      if (!response.ok || !response.body) {
        leave();
        return response;
      }
      if (signal.aborted) leave();
      else signal.addEventListener("abort", leave);
      const { status, statusText, headers } = response;
      return new Response(until(response.body, leave), {
        status,
        statusText,
        headers,
      });
    } catch (error) {
      leave();
      throw error;
    }
  };
}

function admit(lane: Lane): void {
  for (const go of lane.waiting) {
    if (lane.busy >= lane.most) return;
    lane.waiting.delete(go);
    lane.busy += 1;
    go();
  }
}

/** Resolves once there is a place, which is then taken. */
function placeIn(lane: Lane, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const giveUp = () => {
      lane.waiting.delete(go);
      reject(signal.reason);
    };
    const go = () => {
      signal.removeEventListener("abort", giveUp);
      resolve();
    };
    signal.addEventListener("abort", giveUp);
    lane.waiting.add(go);
    admit(lane);
  });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const giveUp = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", giveUp);
      resolve();
    }, ms);
    signal.addEventListener("abort", giveUp);
  });
}

/** `body`, and `over` once nothing more is read of it. */
function until(body: ReadableStream<Uint8Array>, over: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) return controller.enqueue(value);
          over();
          controller.close();
        } catch (error) {
          over();
          controller.error(error);
        }
      },
      cancel(reason) {
        over();
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
