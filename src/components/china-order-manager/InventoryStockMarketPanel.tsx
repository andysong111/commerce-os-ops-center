"use client";
import { useEffect, useRef, useState } from "react";
import type { Handling, MarketView, MarketCommand } from "@/lib/inventoryStockMarketStore";
import type { Group } from "@/lib/inventoryStockMarketFollowup";
import { reasons, type Cause } from "@/lib/inventoryStockMarketLabels";

const endpoint = "/api/inventory-stock-control/market-check";
const groups = { manual: "직접 조치", auto: "자동 재조회", verified: "반영 확인", excluded: "운영 제외" };
const colors = {
  manual: "bg-amber-50 text-amber-950",
  auto: "bg-sky-50 text-sky-950",
  verified: "bg-emerald-50 text-emerald-950",
  excluded: "bg-slate-100 text-slate-600",
};
const when = (v: number | string) =>
  new Date(v).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const button =
  "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50";
const groupKeys = Object.keys(groups) as Group[];
const due = (v: MarketView) => ["links", "list", "public"].includes(v.step.kind);
function list(keys: string[]) {
  return new Promise<NonNullable<MarketCommand["list"]>>((resolve) => {
    if (document.documentElement.dataset.stockMarketCheck !== "109") {
      resolve({ error: "extension" });
      return;
    }
    const nonce = crypto.randomUUID(),
      type = "STOCK_MARKET_CHECK_109";
    function finish(value: NonNullable<MarketCommand["list"]>) {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      resolve(value);
    }
    function receive(event: MessageEvent) {
      if (
        event.source === window &&
        event.origin === location.origin &&
        event.data?.type === type + "_RESULT" &&
        event.data?.nonce === nonce
      )
        finish(event.data.result ?? { error: "scope" });
    }
    const timer = window.setTimeout(() => finish({ error: "scope" }), 35000);
    window.addEventListener("message", receive);
    window.postMessage({ type, keys, nonce }, location.origin);
  });
}
async function send(item: MarketView, command: Pick<MarketCommand, "action" | "link" | "state" | "list">) {
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "x-stock-check": "1" },
    body: JSON.stringify({ id: item.id, barcode: item.barcode, revision: item.revision, ...command }),
    cache: "no-store",
  });
  if (r.status === 409) return null;
  const json = await r.json();
  if (!r.ok || !json.ok) throw Error("마켓 점검 저장 실패");
  return json.item as MarketView;
}

export function InventoryStockMarketPanel() {
  const [items, setItems] = useState<MarketView[]>([]),
    [notice, setNotice] = useState("접수 기록 조회 중");
  const [focus, setFocus] = useState(""),
    [query, setQuery] = useState(""),
    [tick, setTick] = useState(0);
  const [group, setGroup] = useState<Group | "all">("manual"),
    [cause, setCause] = useState<Cause | "">("");
  const [working, setWorking] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(0);
  const [includeReviewed, setReviewed] = useState(false);
  const manual = useRef(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let stop = false,
      timer: number;
    const schedule = (ms: number) => {
      if (!stop) timer = window.setTimeout(run, ms);
    };
    async function run() {
      if (manual.current) {
        schedule(2500);
        return;
      }
      try {
        const res = await fetch(endpoint + (query ? "?barcode=" + encodeURIComponent(query) : ""), {
          cache: "no-store",
        });
        const json = await res.json();
        if (stop) return;
        if (!res.ok || !json.ok) {
          setNotice(json.message || "원장 조회 실패");
          schedule(30000);
          return;
        }
        const current: MarketView[] = json.items;
        setItems(current);
        setNotice("");
        const task = current.find(due);
        if (!task || manual.current) {
          setWorking("");
          schedule(20000);
          return;
        }
        setWorking(task.barcode);
        const action = async () => {
          const result = task.step.kind === "list" ? await list(task.step.keys ?? []) : undefined;
          if (stop || manual.current) return;
          const item = await send(task, { action: "advance", list: result });
          if (item && !stop) setItems((prev) => prev.map((v) => (v.id === item.id ? item : v)));
        };
        if (navigator.locks)
          await navigator.locks.request("stock-market-check", { ifAvailable: true }, (lock) =>
            lock ? action() : undefined,
          );
        else await action();
        if (!stop) {
          setWorking("");
          schedule(2200);
        }
      } catch {
        if (!stop) {
          setWorking("");
          setNotice("점검 기록 연결이 지연됩니다. 30초 뒤에 이어서 조회합니다.");
          schedule(30000);
        }
      }
    }
    void run();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [query, tick]);

  async function change(item: MarketView, link?: string, state?: Handling) {
    if (manual.current) return;
    manual.current = true;
    setBusy(true);
    try {
      const saved = await send(item, link ? { action: "mark", link, state } : { action: "recheck" });
      if (saved) {
        setItems((prev) => prev.map((v) => (v.id === saved.id ? saved : v)));
        setFeedback(saved.barcode + (link ? " · 확인 표시를 저장했습니다." : " · 새 점검을 시작합니다."));
      } else setFeedback("점검 중이거나 최신 지시가 바뀌었습니다. 15초 뒤 다시 확인하세요.");
    } catch {
      setFeedback("점검 기록을 저장하지 못했습니다. 기존 지시는 유지됩니다.");
    } finally {
      manual.current = false;
      setBusy(false);
      setTick((t) => t + 1);
    }
  }

  const recent = items.filter((v) => v.delivery || v.revision || v.step.kind !== "held" || query);
  const deliveries = recent.filter((v) => v.delivery).length;
  const all = recent.flatMap((item) => item.rows.map((row) => ({ item, row })));
  const inGroup = all.filter(({ row }) => group === "all" || row.group === group);
  const counts = new Map<Cause, number>();
  for (const { row } of inGroup) counts.set(row.cause, (counts.get(row.cause) ?? 0) + 1);
  const filtered = inGroup.filter(
    ({ row }) => (!cause || row.cause === cause) && (includeReviewed || row.mark?.state !== "reviewed"),
  );
  const last = Math.max(0, Math.ceil(filtered.length / 20) - 1),
    start = Math.min(last, page) * 20;
  const incomplete = recent.filter((v) => !["done", "held"].includes(v.step.kind)).length;
  const next = recent.filter((v) => v.step.at).map((v) => v.step.at!);
  return (
    <section
      id="market-review"
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-800 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-950">마켓 반영 점검</h2>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            최근 30일 B코드별 최신 지시를 표시합니다. 24시간 이내 접수 건은 접수 1분 뒤부터 이 화면에서 자동
            조회합니다. 창을 닫아도 기록은 유지됩니다.
          </p>
          <p className="text-xs leading-5 text-slate-600">
            전송 결과와 판매자·상품·대상 옵션이 일치해야 반영 확인으로 집계합니다. 재전송·재등록·수집은 실행하지
            않습니다.
          </p>
        </div>
        <form
          className="flex flex-wrap gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(focus.trim().toUpperCase());
            setPage(0);
            setCause("");
            setTick((t) => t + 1);
          }}
        >
          <input
            aria-label="점검할 B코드"
            placeholder="B코드 검색"
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            pattern="[bB][a-zA-Z]{1,2}[0-9]+-[0-9]+"
            className="w-32 rounded-lg border border-slate-300 px-2 text-xs"
          />
          <button className={button}>조회</button>
          {query && (
            <button
              type="button"
              className={button}
              onClick={() => {
                setFocus("");
                setQuery("");
                setCause("");
                setPage(0);
              }}
            >
              전체 보기
            </button>
          )}
        </form>
      </div>
      <div aria-live="polite" className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold">
        {notice ||
          (working
            ? working + " 확인 중"
            : incomplete
              ? incomplete + "건 점검 대기" + (next.length ? " · 다음 조회 " + when(Math.min(...next)) : "")
              : !items.length
                ? "점검 가능한 최근 접수 기록이 없습니다."
                : "조회한 연동 " +
                  all.filter((x) => x.row.id).length +
                  "건 · 연결 없는 상품 " +
                  all.filter((x) => !x.item.delivery && !x.row.id).length +
                  "건")}
        {query && " · " + query + "만 조회 중"}
      </div>
      {feedback && (
        <p role="status" className="text-xs font-semibold text-indigo-800">
          {feedback}
        </p>
      )}
      {deliveries > 0 && (
        <p className="text-xs font-bold text-amber-900">
          원본 접수 확인이 필요한 B코드 {deliveries}건은 직접 조치 목록에서 따로 관리합니다. 연동 건수에서는
          제외합니다.
        </p>
      )}
      {recent
        .filter((v) => !v.delivery)
        .map((v) => (
          <div
            key={v.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 pb-2 text-xs"
          >
            <strong>
              {v.barcode} {v.target === "ON_SALE" ? "판매중" : "품절"}
            </strong>
            <span>{when(v.started_at)} 접수</span>
            {!!v.products && (
              <span>
                상품 {v.checked}/{v.products} · 전송 대상 {v.submitted} · 연동{" "}
                {v.rows.filter((r) => r.id).length} · A21 성공{" "}
                {v.rows.filter((r) => r.result.endsWith("성공")).length} / 실패{" "}
                {v.rows.filter((r) => r.result.endsWith("실패")).length} / 목록 누락{" "}
                {v.rows.filter((r) => r.result === "목록 없음").length}
              </span>
            )}
            {v.warnings > 0 && <span className="font-bold text-red-800">원본 경고 {v.warnings}건</span>}
            {v.issue && <strong className="text-amber-900">{v.issue}</strong>}
            {v.issue?.includes("확장") && (
              <a className="underline" href="/api/shopling-stock-state-sync/download-hf109">
                확장 다운로드
              </a>
            )}
            {["done", "held", "wait"].includes(v.step.kind) && (v.products > 0 || !v.revision) && (
              <button
                type="button"
                className={button + " ml-auto"}
                disabled={busy || !!working || (!v.revision && v.step.kind === "wait")}
                onClick={() => change(v)}
              >
                상태 다시 조회
              </button>
            )}
          </div>
        ))}
      {items.length > recent.length && (
        <details className="text-xs">
          <summary className="cursor-pointer font-bold">
            하루 지난 미점검 접수 {items.length - recent.length}건
          </summary>
          <p className="my-2">지금 조회한 상태는 과거 전송 시점의 결과와 다를 수 있습니다.</p>
          {items
            .filter((v) => !recent.includes(v))
            .map((v) => (
              <button
                className={button + " mr-2 mt-1"}
                key={v.id}
                disabled={busy || !!working}
                onClick={() => change(v)}
              >
                {v.barcode} · {when(v.started_at)} 현재 상태 조회
              </button>
            ))}
        </details>
      )}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {groupKeys.map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={group === k}
            className={
              "rounded-xl border p-3 text-left " +
              colors[k] +
              (group === k ? " border-slate-800 ring-1 ring-slate-800" : " border-transparent")
            }
            onClick={() => {
              setGroup(k);
              setCause("");
              setPage(0);
            }}
          >
            <span className="text-xs font-bold">{groups[k]}</span>
            <strong className="mt-1 block text-xl">{all.filter((x) => x.row.group === k).length}건</strong>
            {k === "manual" && (
              <span className="text-xs">
                직접 확인 표시 {all.filter((x) => x.row.mark?.state === "reviewed").length}건 포함
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          className={button}
          onClick={() => {
            setGroup("all");
            setCause("");
            setPage(0);
          }}
        >
          전체 목록
        </button>
        <select
          aria-label="점검 원인"
          className={button}
          value={cause}
          onChange={(e) => {
            setCause(e.target.value as Cause | "");
            setPage(0);
          }}
        >
          <option value="">원인 전체</option>
          {[...counts].map(([k, n]) => (
            <option value={k} key={k}>
              {reasons[k][0]} {n}건
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={includeReviewed}
            onChange={(e) => {
              setReviewed(e.target.checked);
              setPage(0);
            }}
          />{" "}
          직접 확인한 건 포함
        </label>
        <strong className="ml-auto">
          {group === "all" ? "전체" : groups[group]} · {filtered.length}건
        </strong>
      </div>
      {filtered.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-left text-xs leading-5">
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                {["B코드 / 상품", "마켓 / 연동번호", "A21 최종 결과", "판매글", "원인과 다음 조치", "관리"].map(
                  (h) => (
                    <th className="p-2" key={h}>
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {filtered.slice(start, start + 20).map(({ item: v, row: r }) => (
                <tr key={v.id + "-" + r.id + "-" + r.key} className="border-b border-slate-200 align-top">
                  <td className="p-2">
                    <b>{v.barcode}</b>
                    <br />
                    {r.key} · {v.target === "SOLD_OUT" ? "품절" : "판매중"}
                  </td>
                  <td className="p-2">
                    {r.mall} {r.accountGroup && "· " + r.accountGroup}
                    <br />
                    {r.url ? (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-bold text-indigo-700 underline"
                      >
                        {r.code}
                      </a>
                    ) : (
                      r.code || (v.delivery ? "" : "상품번호 없음")
                    )}
                    <br />
                    {r.id && "연동 " + r.id}
                  </td>
                  <td className="p-2">
                    {r.result} {r.sale && "· " + r.sale}
                    <br />
                    {!!r.sent && when(r.sent)}
                  </td>
                  <td className="max-w-40 break-all p-2">
                    {r.offer}
                    <br />
                    {r.checked && when(r.checked)}
                    <br />
                    {r.note}
                  </td>
                  <td className="max-w-72 p-2">
                    <b className={"rounded px-1 " + colors[r.group]}>{reasons[r.cause][0]}</b>
                    <br />
                    {r.group === "auto" ? "결과를 다시 읽습니다. 재전송하지 마세요." : reasons[r.cause][1]}
                    {r.group === "manual" && r.offer === (v.target === "SOLD_OUT" ? "품절" : "판매중") && (
                      <b className="block">판매글은 이미 요청 상태입니다. 중복 전송 주의</b>
                    )}
                  </td>
                  <td className="p-2">
                    {r.group === "manual" ? (
                      <select
                        aria-label={v.barcode + " " + r.id + " 처리 상태"}
                        className={button}
                        disabled={busy || v.barcode === working}
                        value={r.mark?.state ?? "open"}
                        onChange={(e) => change(v, r.id || "key-" + r.key, e.target.value as Handling)}
                      >
                        <option value="open">조치 필요</option>
                        <option value="working">확인 중</option>
                        <option value="reviewed">직접 확인함</option>
                      </select>
                    ) : (
                      groups[r.group]
                    )}
                    {r.mark && <div>{when(r.mark.at)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {last > 0 && (
            <div className="mt-2 flex items-center justify-end gap-3 text-xs">
              <button className={button} onClick={() => setPage(Math.min(page, last) - 1)} disabled={!start}>
                이전
              </button>
              {Math.min(page, last) + 1} / {last + 1}
              <button className={button} onClick={() => setPage(page + 1)} disabled={page >= last}>
                다음
              </button>
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-slate-600">
        A21은 가장 최근 전송만 표시합니다. 직접 확인 표시는 별도로 기록하며 반영 확인 수에 포함하지 않습니다.
        재조회 시 이전 기록은 보관하고 새 점검을 시작합니다.
      </p>
    </section>
  );
}
