"use client";
import { useEffect, useRef, useState } from "react";
import type { Handling, MarketView, MarketCommand } from "@/lib/inventoryStockMarketStore";
import type { Group } from "@/lib/inventoryStockMarketFollowup";
import type { SheetMatch } from "@/lib/inventoryStockMarketSheet";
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
  const [fetchedAt, setFetchedAt] = useState(0);
  const [showReceipts, setShowReceipts] = useState(false);
  const [market, setMarket] = useState("");
  const [sheet, setSheet] = useState<SheetMatch[]>([]);
  const [sheetMessage, setSheetMessage] = useState("");
  const [readingSheet, setReadingSheet] = useState(false);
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
        setFetchedAt(Date.now());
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
  const includeReceipts = showReceipts || !!query || recent.length === deliveries;
  const all = recent
    .filter((v) => !v.delivery || includeReceipts)
    .flatMap((item) => item.rows.map((row) => ({ item, row })));
  const risks = all.filter(({ row }) => row.cause === "mismatch");
  const markets = [...new Set(all.map(({ row }) => row.mall).filter(Boolean))].sort();
  const inGroup = all.filter(
    ({ row }) => (!market || market === row.mall) && (group === "all" || row.group === group),
  );
  const needsLogin = recent.filter((v) => !v.delivery && v.issue === "샵플링 로그인 필요");
  const resumable = needsLogin.filter(
    (v) =>
      v.revision &&
      v.products &&
      ["done", "wait"].includes(v.step.kind) &&
      !v.rows.some((r) => r.mark) &&
      fetchedAt >= Date.parse(v.started_at) &&
      fetchedAt - Date.parse(v.started_at) <= 86400000,
  );
  async function resumeChecks() {
    if (manual.current || working) return;
    manual.current = true;
    setBusy(true);
    let n = 0;
    try {
      for (const v of resumable) {
        const saved = await send(v, { action: "recheck" });
        if (!saved) continue;
        setItems((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
        n++;
      }
      setFeedback("조회 " + n + "건 시작 · 변경 또는 점검 중 " + (resumable.length - n) + "건 제외");
    } catch {
      setFeedback(n + "건 조회 시작 · 기록 연결이 중단됐습니다. 남은 건을 확인하세요.");
    } finally {
      manual.current = false;
      setBusy(false);
      setTick((t) => t + 1);
    }
  }
  const valid = sheet.filter((hit) => items.some((v) => v.id === hit.command && v.revision === hit.revision));
  async function compare(files: File[]) {
    if (!files.length || readingSheet) return;
    setReadingSheet(true);
    setSheet([]);
    setSheetMessage("파일 대조 중");
    try {
      const { compareSellerSheets } = await import("@/lib/inventoryStockMarketSheet");
      const matches = await compareSellerSheets(recent, files);
      setSheet(matches);
      setSheetMessage(
        matches.length ? "" : "일치하는 단품이 없습니다. 계정·번호·파일 시각과 중복 여부를 확인하세요.",
      );
    } catch (e) {
      setSheetMessage(e instanceof Error ? e.message : "파일 형식을 확인하세요.");
    } finally {
      setReadingSheet(false);
    }
  }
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
            전송 결과와 판매자·상품·대상 옵션이 일치해야 반영 확인으로 집계합니다. 재전송·재등록·수집은
            실행하지 않습니다.
          </p>
        </div>
        <form
          className="flex flex-wrap gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(focus.trim().toUpperCase());
            setMarket("");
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
                setMarket("");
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
      {risks.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-6 text-red-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>
              판매글 상태 불일치 {risks.length}건 ·{" "}
              {Array.from(new Set(risks.map((x) => x.row.mall))).join(" · ")}
            </strong>
            <button
              className={button}
              onClick={() => {
                setMarket("");
                setGroup("all");
                setCause("mismatch");
                setReviewed(true);
                setPage(0);
              }}
            >
              불일치만 보기
            </button>
          </div>
          {risks.slice(0, 4).map(({ item, row }) => (
            <div key={item.id + ":" + row.id}>
              {item.barcode} · {row.mall} {row.code} · 요청 {item.target === "SOLD_OUT" ? "품절" : "판매중"} /{" "}
              {row.offer} {row.checked && "· " + when(row.checked)}
            </div>
          ))}
          <div>
            일괄 재전송은 보류하세요. 판매자센터에서 같은 상품·옵션을 확인하세요. 원장이 이미 요청 상태라면
            검색 노출을 다시 확인하세요.
          </div>
        </div>
      )}
      {needsLogin.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-xs">
          <b>샵플링 전송 내역 확인 필요 {needsLogin.length}건</b>
          <span>
            이 Chrome 프로필에서 샵플링에 로그인한 뒤 관리창을 열어 두세요. 확장 연결과 로그인은 별개입니다.
          </span>
          <a
            className={button}
            href="https://kt.shopling.co.kr/prodlinkage/goods_prod_join_list.phtml"
            target="_blank"
            rel="noopener noreferrer"
          >
            샵플링 관리창 열기
          </a>
          {resumable.length > 0 && (
            <button type="button" className={button} disabled={busy || !!working} onClick={resumeChecks}>
              로그인 후 조회 재개 · {resumable.length}건
            </button>
          )}
          <span>24시간 이내 접수 중 표시를 남기지 않은 건만 새로 조회합니다. 재전송은 없습니다.</span>
        </div>
      )}
      {deliveries > 0 && (
        <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
          원본 접수 확인 필요 · B코드 {deliveries}건 {includeReceipts ? "목록 포함" : "별도 보관"}
          {!query && recent.length > deliveries && (
            <button
              className={button}
              onClick={() => {
                setShowReceipts(!showReceipts);
                setMarket("");
                setGroup("manual");
                setCause("");
                setPage(0);
              }}
            >
              {showReceipts ? "접수 건 숨기기" : "접수 건도 보기"}
            </button>
          )}
        </div>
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
                {v.rows.filter((r) => r.id).length} · A21{" "}
                {v.issue === "샵플링 로그인 필요" || v.rows.every((r) => !r.id || r.result === "미조회") ? (
                  "미조회"
                ) : (
                  <>
                    성공 {v.rows.filter((r) => r.result.endsWith("성공")).length} / 실패{" "}
                    {v.rows.filter((r) => r.result.endsWith("실패")).length} / 목록 누락{" "}
                    {v.rows.filter((r) => r.result === "목록 없음").length}
                  </>
                )}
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
      {all.some((x) => x.row.listing) && (
        <p className="text-xs leading-5 text-slate-700">
          구매 화면 판독 · 판매중 {all.filter((x) => x.row.listing === "selling").length}건 · 품절{" "}
          {all.filter((x) => x.row.listing === "sold").length}건 · 판매 중단{" "}
          {all.filter((x) => x.row.listing === "ended").length}건 · 회원 전용{" "}
          {all.filter((x) => x.row.listing === "members").length}건 · 검색 결과 없음{" "}
          {all.filter((x) => x.row.listing === "missing").length}건 · 상충{" "}
          {all.filter((x) => x.row.listing === "disputed").length}건
          <br />
          구매 화면의 문구만으로는 반영 확인에 포함하지 않습니다.
        </p>
      )}
      <details className="rounded-lg border border-slate-200 p-3 text-xs leading-6">
        <summary className="cursor-pointer font-bold">
          판매자센터 엑셀 대조 · 공개 화면을 읽을 수 없는 상품
        </summary>
        <p>
          접수 이후 최근 24시간 내에 내려받은 단일 시트 .xlsx를 선택하세요. ESM(사이트·ID·상품번호·판매상태),
          GS SHOP, 롯데ON 자료를 지원합니다.
        </p>
        <p>
          이 브라우저에서만 대조합니다. 중복·옵션은 제외하고 점검 기록이 바뀌면 결과를 숨깁니다. 파일 수정
          시각은 참고용이며 반영 확인 수에 포함하지 않습니다.
        </p>
        <input
          type="file"
          multiple
          accept=".xlsx"
          aria-label="판매자 상품 목록"
          disabled={readingSheet}
          onChange={(e) => {
            void compare(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <div role="status">{sheetMessage}</div>
        {sheet.length > 0 && (
          <div>
            <b>
              단품 {valid.length}건 대조 · 요청과 불일치 {valid.filter((x) => x.conflict).length}건 · 점검
              변경 등 제외 {sheet.length - valid.length}건
            </b>
            <div className="max-h-48 overflow-auto">
              {valid.map((x) => (
                <div key={x.command + ":" + x.id} className={x.conflict ? "font-bold text-red-800" : ""}>
                  {x.barcode} · {x.mall} {x.code} · 판매자 자료 {x.status} {x.conflict && "· 상태 확인 필요"}
                </div>
              ))}
            </div>
          </div>
        )}
      </details>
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
              setMarket("");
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
            setMarket("");
            setCause("");
            setPage(0);
          }}
        >
          전체 목록
        </button>
        <select
          aria-label="마켓 선택"
          className={button}
          value={market}
          onChange={(e) => {
            setMarket(e.target.value);
            setCause("");
            setPage(0);
          }}
        >
          <option value="">마켓 전체</option>
          {markets.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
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
                {[
                  "B코드 / 상품",
                  "마켓 / 연동번호",
                  "A21 최종 결과",
                  "판매글",
                  "원인과 다음 조치",
                  "관리",
                ].map((h) => (
                  <th className="p-2" key={h}>
                    {h}
                  </th>
                ))}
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
                    {r.filters && (
                      <div className="flex flex-wrap gap-2 text-indigo-700">
                        <a
                          className="underline"
                          href={r.filters.selling}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          판매중 검색
                        </a>
                        <a
                          className="underline"
                          href={r.filters.stopped}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          품절·단종 검색
                        </a>
                      </div>
                    )}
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
                    {r.group === "auto"
                      ? "결과를 다시 읽습니다. 재전송하지 마세요."
                      : r.listing === "disputed"
                        ? "표시가 서로 다릅니다. 상태를 변경하지 말고 공급사 원장과 검색 노출을 다시 대조하세요."
                        : r.filters && r.cause === "mismatch" && !r.supplierStatus
                          ? "도매의신 공급사센터에서 TS 상품번호로 조회하세요. 원장이 요청 상태면 검색 노출만 재확인하고, 실제 상태가 다를 때만 기존 글의 상태 변경을 검토하세요."
                          : reasons[r.cause][1]}
                    {r.supplierStatus && (
                      <b className="block">
                        공급사 원장 · {{ selling: "판매중", sold: "품절", ended: "단종" }[r.supplierStatus]}
                      </b>
                    )}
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
