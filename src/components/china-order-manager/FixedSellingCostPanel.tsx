"use client";

import { useRef, useState } from "react";
import type { FixedSellingCost } from "@/lib/fixedSellingCostStore";

const endpoint = "/api/china-order-manager/fixed-selling-costs";
const field = "mt-1 block w-full rounded border border-slate-500 bg-slate-950 p-2 text-white";

export function FixedSellingCostPanel({ onSaved, itemId }: { onSaved?: () => Promise<unknown>; itemId?: string }) {
  const url = itemId ? endpoint + "?itemId=" + encodeURIComponent(itemId) : endpoint;
  const [codes, setCodes] = useState<string[]>([]);
  const [rows, setRows] = useState<FixedSellingCost[]>([]);
  const [selected, select] = useState<FixedSellingCost | null>(null);
  const [barcode, setBarcode] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [message, setMessage] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  function edit(row: FixedSellingCost | null, code = "") {
    select(row);
    setBarcode(row?.barcode ?? code);
    setAmount(row ? String(row.unit_cost_krw) : "");
    setConfirmRemove(false);
    setMessage("");
  }
  async function loadRows() {
    const response = await fetch(url, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.message || "목록을 불러오지 못했습니다.");
    if (!Array.isArray(data.rows)) throw new Error("목록을 확인해 주세요.");
    if (itemId) {
      if (!Array.isArray(data.codes)) throw new Error("상품 B코드를 확인해 주세요.");
      const nextCode = data.codes.includes(barcode) ? barcode : data.codes[0] || "";
      setCodes(data.codes);
      edit(data.rows.find((row: FixedSellingCost) => row.barcode === nextCode) ?? null, nextCode);
      if (!nextCode) setMessage("상품에 B코드를 배정하고 저장한 후 다시 열어 주세요.");
    }
    setRows(data.rows);
  }
  async function refresh() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try { await loadRows(); }
    catch { setCodes([]); setMessage("목록을 불러오지 못했습니다. 새로고침해 주세요."); }
    finally { active.current = false; setBusy(false); }
  }
  async function save(remove: boolean) {
    if (active.current || (itemId && !codes.includes(barcode))) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: remove ? "remove" : "save", barcode, revision: selected?.revision, unitCostKrw: amount ? Number(amount) : null }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.message || "저장 결과를 확인해 주세요.");
      if (itemId) edit(data.row, barcode);
      else edit(null);
      setRows(previous => [...previous.filter(row => row.barcode !== (data.row?.barcode ?? barcode)),
        ...(data.row ? [data.row] : [])].sort((a,b) => a.barcode.localeCompare(b.barcode)));
      setMessage(remove ? barcode + " 고정을 해제했습니다." : data.row.barcode + " 개당 " + data.row.unit_cost_krw.toLocaleString("ko-KR") + "원으로 저장했습니다.");
      try { await onSaved?.(); } catch { setMessage("설정은 저장했습니다. 차시 진행 내역을 새로고침해 주세요."); }
    } catch (error) { setMessage(error instanceof Error ? error.message : "저장 결과를 확인해 주세요."); }
    finally { active.current = false; setBusy(false); }
  }
  return <details className="mt-3 text-xs text-slate-200" onToggle={event => { if (event.currentTarget.open) void refresh(); }}>
    <summary className="cursor-pointer font-bold">B코드별 판매원가 고정</summary>
    {itemId && <p className="mt-2">이 상품에 저장된 B코드를 선택하고 아래에서 원가를 저장하세요. 같은 B코드를 사용하는 모든 판매글에 적용됩니다.</p>}
    <p className="my-2 leading-5">기존 상품은 판매중·옵션 전송 후 현재 판매가를 유지합니다. 신규 등록은 개당 고정 원가와 판매 수량, 마켓별 가산율로 계산합니다. 고정은 해제할 때까지 모든 차시에 적용됩니다.</p>
    <button type="button" disabled={busy} onClick={() => { if (!itemId) edit(null); void refresh(); }} className="underline">목록 새로고침</button>
    {!itemId && <ul className="my-2 max-h-40 overflow-y-auto">{rows.map(row => <li key={row.barcode}>
      <button type="button" disabled={busy} className="w-full py-1 text-left text-cyan-200" onClick={() => edit(row)}>
        {row.barcode} · {row.product_name} · 개당 {row.unit_cost_krw.toLocaleString("ko-KR")}원 <span className="underline">수정</span>
      </button>
    </li>)}</ul>}
    <form onSubmit={event => { event.preventDefault(); void save(false); }}>
      <fieldset disabled={busy || (!!itemId && !codes.includes(barcode))} className="mt-2 grid grid-cols-2 gap-2">
        {itemId ? <label>B코드<select aria-label="상품 B코드" className={field} value={barcode} onChange={e => {
          const code = e.target.value;
          edit(rows.find(row => row.barcode === code) ?? null, code);
        }}>
          {codes.map(code => <option key={code} value={code}>{code}</option>)}
        </select></label> : <label>B코드<input className={field} required value={barcode} readOnly={!!selected} onChange={e => setBarcode(e.target.value.toUpperCase())} placeholder="예: BGG1-1" /></label>}
        <label>개당 판매원가 (원)<input className={field} type="number" min="1" max="2147483647" step="1" required value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <div className="col-span-2 flex flex-wrap gap-3">
          <button className="rounded bg-cyan-300 px-3 py-1.5 font-bold text-slate-950" type="submit">{selected ? "수정 저장" : "고정 추가"}</button>
          {selected && <>{!itemId && <button type="button" onClick={() => edit(null)}>취소</button>}
            <button type="button" className="text-amber-200" onClick={() => confirmRemove ? void save(true) : setConfirmRemove(true)}>{confirmRemove ? "고정 해제 확인" : "고정 해제"}</button></>}
        </div>
      </fieldset>
    </form>
    <p role="status" className="mt-1">{message}</p>
  </details>;
}
