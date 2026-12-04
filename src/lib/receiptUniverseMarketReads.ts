import type {
  StorefrontLink,
  StorefrontObservation,
} from "./receiptMarketObservation";

type MarketQueue = { links: StorefrontLink[]; lastReadAt: number };
type Observation = StorefrontObservation;

// Only public read operations enter this pool. Shopling writes and transmissions use their own serial runner.
export async function readMarketSlice(
  queues: MarketQueue[],
  read: (link: StorefrontLink) => Promise<Observation>,
  save: (observations: Observation[]) => Promise<void>,
  { intervalMs = 750, budgetMs = 15000, maxReads = 72 } = {},
) {
  const start = Date.now(),
    deadline = start + budgetMs;
  const waiting = queues
    .filter((q) => q.links.length)
    .map((q) => ({
      links: q.links,
      next: 0,
      readyAt: Math.min(q.lastReadAt, start) + intervalMs,
    }));
  let issued = 0,
    stopped = false;
  let buffer: Observation[] = [],
    lastFlush = start;
  let writing = Promise.resolve();
  function flush() {
    if (!buffer.length) return writing;
    const batch = buffer;
    buffer = [];
    lastFlush = Date.now();
    writing = writing.then(() => save(batch));
    return writing;
  }
  async function worker() {
    try {
      while (!stopped && waiting.length && issued < maxReads) {
        const now = Date.now();
        if (now >= deadline) break;
        const eligible = waiting.findIndex((q) => q.readyAt <= now);
        if (eligible === -1) {
          const wake = Math.min(deadline, ...waiting.map((q) => q.readyAt));
          await new Promise((resolve) => setTimeout(resolve, wake - now));
          continue;
        }
        const [queue] = waiting.splice(eligible, 1);
        const link = queue.links[queue.next++];
        issued++;
        const result = await read(link);
        if (
          result.link.id !== link.id ||
          result.link.key !== link.key ||
          result.link.mall !== link.mall ||
          result.link.account !== link.account ||
          result.link.code !== link.code
        )
          throw Error("마켓 조회 결과와 요청한 상품이 다릅니다.");
        const completedAt = Date.now();
        buffer.push(result);
        if (!result.holdMarket && queue.next < queue.links.length) {
          queue.readyAt = completedAt + intervalMs;
          waiting.push(queue);
        }
        if (
          result.holdMarket ||
          buffer.length >= 10 ||
          completedAt - lastFlush >= 2500
        )
          await flush();
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  // Drain started reads and persist their evidence before sending progress to the client.
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(6, waiting.length) }, worker),
  );
  await flush();
  for (const outcome of workers)
    if (outcome.status === "rejected") throw outcome.reason;
  return issued;
}
