import { advanceCardQueue, emptyCardQueue, parseCardRequest } from "../../src/lib/shoplingCardQueue.ts";

export function cardQueueFixture() {
  let state = emptyCardQueue();
  return input => {
    const { queue, reply } = advanceCardQueue(state, parseCardRequest(input), Date.now());
    state = queue;
    return reply;
  };
}

export async function serveCardQueue(req, res, update) {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(update(JSON.parse(body))));
}
