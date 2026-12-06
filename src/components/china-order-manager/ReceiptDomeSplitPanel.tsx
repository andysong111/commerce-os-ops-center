"use client";
import { useState, useEffect, useCallback, type ReactNode } from "react";
import { ReceiptDomeLocalButton } from "./ReceiptDomeLocalButton";
import type { MappingTarget } from "@/lib/receiptDomeMappingWorkbook";
type Item = MappingTarget & {
  cloneCode: string;
  state: string;
  reason: string;
  peerCount: number;
};
export function ReceiptDomeSplitPanel({
  draftId,
  month,
  disabled,
  children,
}: {
  draftId: string;
  month: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const [items, setItems] = useState<Item[]>([]),
    [busy, setBusy] = useState(false),
    [localBusy,setLocalBusy] = useState(false),
    [status, setStatus] = useState("");
  const url =
    "/api/china-order-manager/receipt-universe/dome-split?" +
    new URLSearchParams({ draftId, month });
  const read = useCallback(
    async (create = false, signal?: AbortSignal) => {
      const r = await fetch(url, {
        method: create ? "POST" : "GET",
        cache: "no-store",
        signal,
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.message ?? "분리 원장 조회 실패");
      return data.items as Item[];
    },
    [url],
  );
  useEffect(() => {
    const ctl = new AbortController();
    read(false, ctl.signal)
      .then((items) => {
        if (!ctl.signal.aborted) setItems(items);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setStatus(e.message);
      });
    return () => ctl.abort();
  }, [read]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try {
      await fn();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "분리 확인 필요");
    } finally {
      setBusy(false);
    }
  }
  const blocked = disabled || busy || localBusy,
    ready = items.length > 0 && items.every((i) => i.state === "ready");
  return (
    <section className="space-y-2 rounded border border-cyan-700 p-2">
      <button
        type="button"
        disabled={blocked}
        className="rounded bg-cyan-300 px-2 py-1 font-bold text-slate-950"
        onClick={() =>
          void run(async () => {
            setItems(await read(!items.length));
          })
        }
      >
        {busy
          ? "원본·전용 코드 확인 중…"
          : items.length
            ? "도매꾹 전용 연결 다시 확인"
            : "도매꾹 옵션 상품 전용 코드 분리"}
      </button>
      {!!items.length && (
        <div>
          전용 연결 확인 {items.filter((x) => x.state === "ready").length}/
          {items.length}건
        </div>
      )}
      {items.some(i=>i.state==="copy" || i.state==="map") && <ReceiptDomeLocalButton
        draftId={draftId} month={month} items={items} disabled={disabled || busy}
        activity={setLocalBusy} refresh={async()=>setItems(await read())} />}
      {!!items.length && <details><summary>상품별 분리 상태와 수동 복구</summary>
      {items.map((i) => (
        <div key={i.link.id} className="border-t border-slate-600 py-1">
          <p>
            {i.link.key} · {i.link.account} · 도매꾹 {i.link.code}
          </p>
          {i.state === "copy" ? (
            <>
              <p>
                상품 복사창의 자사상품코드에{" "}
                <b className="select-all">{i.cloneCode}</b>를 입력하고 중복확인
                후 저장하세요.
              </p>
              <a
                className="underline"
                target="_blank"
                rel="noreferrer"
                href={
                  "https://kt.shopling.co.kr/prod/prodInfo.phtml?mode=copy&opt_mode=modify&popup=Y&prod_id=" +
                  i.link.key
                }
              >
                A4 원본 상품 복사창 열기
              </a>
            </>
          ) : (
            <p>
              {i.reason ||
                (i.state === "map"
                  ? "전용 코드 " + i.clone + " 확인 · A25 연결 대기"
                  : "전용 코드 " +
                    i.clone +
                    " · 기존 상품번호와 나머지 " +
                    i.peerCount +
                    "개 연동 확인")}
            </p>
          )}
        </div>
      ))}
      {items.some((i) => i.state === "map") && (
        <div className="space-y-1">
          <p>
            샵플링 A25에서 아래 연동번호만 조회·체크해 EXCEL 저장 후 이곳에
            넣으세요.
          </p>
          <p className="select-all">
            {items
              .filter((i) => i.state === "map")
              .map((i) => i.link.id)
              .join(",")}
          </p>
          <label>
            방금 저장한 A25 수정용 엑셀{" "}
            <input
              disabled={blocked}
              type="file"
              accept=".xlsx"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void run(async () => {
                  const current = await read();
                  setItems(current);
                  const fresh = current.filter((i) => i.state === "map");
                  if (Date.now() - file.lastModified > 30 * 60_000)
                    throw Error("A25에서 대상 행을 다시 EXCEL 저장하세요.");
                  const { replaceMappingKeys } = await import(
                    "@/lib/receiptDomeMappingWorkbook"
                  );
                  const out = replaceMappingKeys(
                    new Uint8Array(await file.arrayBuffer()),
                    fresh,
                    (xml) =>
                      new DOMParser().parseFromString(xml, "application/xml"),
                  );
                  const href = URL.createObjectURL(
                      new Blob([new Uint8Array(out.bytes)]),
                    ),
                    link = document.createElement("a");
                  link.href = href;
                  link.download = "도매꾹_전용연결_" + out.count + "건.xlsx";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(href), 30000);
                  setStatus(
                    "검증된 " +
                      out.count +
                      "행의 F열만 변경했습니다. A25 수정 업로드 후 전용 연결을 다시 확인하세요.",
                  );
                });
              }}
            />
          </label>
          <a
            className="block underline"
            href="https://kt.shopling.co.kr/prodlinkage/goods_prod_mapping_upload.phtml?mode=bulk_info"
            target="_blank"
            rel="noreferrer"
          >
            A25 수정 파일 업로드 열기
          </a>
        </div>
      )}
      </details>}
      {status && <p role="status">{status}</p>}
      {ready && children}
    </section>
  );
}
