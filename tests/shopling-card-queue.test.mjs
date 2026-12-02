import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { advanceCardQueue, emptyCardQueue } from "../src/lib/shoplingCardQueue.ts";
const ticket = (kind, key) => ({ kind, key, id: randomUUID(), secret: randomUUID(), label: key, action: "take" });
test("independent stock, receiving and price cards execute in FIFO order and logical duplicates cannot dispatch", () => {
  let current = emptyCardQueue();
  const call = (t, action = "take", now = 0) => {
    const result = advanceCardQueue(current, {...t, action}, now);
    current = result.queue;
    return result.reply;
  };
  const a = ticket("stock", "soldout:A"), b = ticket("receipt","onsale:B"), c = ticket("price","month");
  assert.equal(call(a).state, "active");
  assert.equal(call(b).position, 1);
  assert.equal(call(c).position, 2);
  assert.equal(call(b).position, 1);
  assert.equal(call(ticket("stock", a.key)).state, "duplicate");
  assert.equal(call(ticket("receipt", b.key)).state, "duplicate");
  assert.throws(() => call({...a, secret:randomUUID()}, "leave"));
  assert.equal(call(a,"leave").state, "released");
  assert.equal(call(c).position, 1);
  assert.equal(call(a).state, "released");
  assert.equal(call(b).state, "active");
  assert.equal(call(c).position, 1);
  assert.equal(call(b,"leave").state, "released");
  assert.equal(call(c).state, "active");
});
test("elapsed time never takes a running sender's turn; only abandoned unsent waiters expire", () => {
  const a=ticket("stock","one"), b=ticket("stock","two"), c=ticket("price","three");
  let q = advanceCardQueue(emptyCardQueue(), a, 0).queue;
  q = advanceCardQueue(q, {...a, action:"arm"},1).queue;
  q = advanceCardQueue(q, b, 10).queue;
  const {queue,reply} = advanceCardQueue(q,c,600_000);
  assert.equal(reply.blocker, a.id);
  assert.equal(queue.active.id, a.id);
  assert.deepEqual(queue.waiting.map(w => w.id),[c.id]);
});

test("a suspended page must reacquire before sending and delayed packets cannot revive retired work", () => {
  const a=ticket("stock","A"), b=ticket("price","B");
  let q=advanceCardQueue(emptyCardQueue(),a,0).queue;
  q=advanceCardQueue(q,b,240_000).queue;
  assert.equal(q.active.id,b.id);
  assert.equal(advanceCardQueue(q,{...a,action:"arm"},240_001).reply.state,"released");
  assert.equal(advanceCardQueue(q,a,240_002).reply.state,"released");
});
