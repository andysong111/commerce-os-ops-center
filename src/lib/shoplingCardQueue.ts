export type CardKind = "stock" | "receipt" | "price" | "preview" | "market";
export type CardTicket = { id: string; secret: string; key: string; label: string; kind: CardKind };
type Entry = CardTicket & { seen: number; armed?: boolean };
export type CardQueue = { revision: number; active: Entry | null; waiting: Entry[]; retired?: { id: string; at: number }[] };
export type CardRequest = CardTicket & { action: "take" | "arm" | "leave" };
export type CardReply = { state: "active" | "waiting" | "released" | "duplicate"; position: number; ahead?: string; blocker?: string };
const heartbeatMs = 30_000;
const disconnectedMs = 180_000;
export const emptyCardQueue = (): CardQueue => ({ revision: 0, active: null, waiting: [] });

// An unarmed request cannot send. Once armed, a sender can outlive its page and must reconcile before release.
export function advanceCardQueue(current: CardQueue, req: CardRequest, now: number) {
  const abandoned = current.active && !current.active.armed && now - current.active.seen > disconnectedMs ? current.active : null;
  let active = abandoned ? null : current.active;
  const waiting = current.waiting.filter(entry => now - entry.seen <= disconnectedMs);
  let changed = !!abandoned || waiting.length !== current.waiting.length;
  const existing = active?.id === req.id ? active : waiting.find(entry => entry.id === req.id);
  if (existing && (existing.secret !== req.secret || existing.key !== req.key || existing.kind !== req.kind))
    throw new Error("대기 요청의 소유자나 업무가 변경됐습니다.");
  let retired = current.retired ?? [];
  if (abandoned) retired = [...retired.filter(entry => now - entry.at < disconnectedMs), { id: abandoned.id, at: now }].slice(-1024);
  let reply: CardReply;
  if (req.action === "leave") {
    if (existing) {
      if (active === existing) active = null;
      else waiting.splice(waiting.indexOf(existing), 1);
      changed = true;
    }
    if (!retired.some(entry => entry.id === req.id)) {
      retired = [...retired.filter(entry => now - entry.at < disconnectedMs), { id: req.id, at: now }].slice(-1024);
      changed = true;
    }
    reply = { state: "released", position: 0 };
  } else if (req.action === "arm") {
    if (!active || active.id !== req.id) reply = { state: "released", position: 0 };
    else {
      if (!active.armed) { active = { ...active, armed: true }; changed = true; }
      reply = { state: "active", position: 0 };
    }
  } else if (retired.some(entry => entry.id === req.id)) {
    reply = { state: "released", position: 0 };
  } else if (!existing && [active, ...waiting].some(entry => entry?.kind === req.kind && entry.key === req.key)) {
    reply = { state: "duplicate", position: 0, blocker: [active, ...waiting].find(entry => entry?.kind === req.kind && entry.key === req.key)!.id };
  } else if (active?.id === req.id) {
    if (!active.armed && now - active.seen >= heartbeatMs) { active = { ...active, seen: now }; changed = true; }
    reply = { state: "active", position: 0 };
  } else {
    if (!existing) {
      if (waiting.length >= 512) throw new Error("샵플링 대기열이 가득 찼습니다.");
      waiting.push({ id: req.id, secret: req.secret, key: req.key, label: req.label, kind: req.kind, seen: now });
      changed = true;
    } else if (now - existing.seen >= heartbeatMs) {
      waiting[waiting.indexOf(existing)] = { ...existing, seen: now };
      changed = true;
    }
    const index = waiting.findIndex(entry => entry.id === req.id);
    if (!active && index === 0) {
      active = { ...waiting.shift()!, seen: now, armed: req.kind === "market" };
      changed = true;
      reply = { state: "active", position: 0 };
    } else {
      reply = { state: "waiting", position: index + (active ? 1 : 0), ahead: (active ?? waiting[0]).label, blocker: (active ?? waiting[0]).id };
    }
  }
  return { queue: changed ? { revision: current.revision + 1, active, waiting, retired } : current, reply };
}

export function parseCardRequest(raw: Partial<CardRequest>): CardRequest {
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  if (!raw || !["take","arm","leave"].includes(raw.action ?? "") || !uuid.test(String(raw.id)) || !uuid.test(String(raw.secret)) ||
    !["stock","receipt","price","preview"].includes(raw.kind ?? "") || typeof raw.key !== "string" || !raw.key || raw.key.length > 600 ||
    typeof raw.label !== "string" || !raw.label.trim() || raw.label.length > 100) throw new Error("샵플링 대기 요청을 확인하세요.");
  return raw as CardRequest;
}
