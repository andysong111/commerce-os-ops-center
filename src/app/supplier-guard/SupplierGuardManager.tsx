"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SupplierPurchaseNotice } from "@/components/SupplierPurchaseNotice";
import { supplierIdentity } from "../../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { loadSupplierList, notifySupplierListChange, type SupplierList } from "../../../public/product-launch-tracker-app/lib/supplier-notice.mjs";

const inputClass = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const card = "space-y-3 rounded-xl border border-slate-200 bg-white p-4";
const primary = "rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50";
const modes = { shop: "상점 전체", offer: "이 상품만", name: "업체명 경고" } as const;

export default function SupplierGuardManager({ initialOffer, initialShop, initialName }: { initialOffer: string; initialShop: string; initialName: string }) {
  const [data, setData] = useState<SupplierList | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [kind, setKind] = useState<keyof typeof modes>(initialOffer && !initialShop ? "offer" : "shop");
  const [value, setValue] = useState(initialShop || initialOffer);
  const [name, setName] = useState(initialName);
  const [confirmedOffers, setConfirmedOffers] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [offer, setOffer] = useState(initialOffer);
  const [shop, setShop] = useState(initialShop);
  const [search, setSearch] = useState("");
  const reload = useCallback((active: () => boolean = () => true) => loadSupplierList().then(
    (result) => { if (active()) setData(result); },
    (error: unknown) => { if (active()) setNotice(error instanceof Error ? error.message : "목록 조회에 실패했습니다."); },
  ), []);
  useEffect(() => {
    let mounted = true;
    const refresh = () => { void reload(() => mounted); };
    refresh();
    window.addEventListener("commerce-os-supplier-policy-updated", refresh);
    return () => { mounted = false; window.removeEventListener("commerce-os-supplier-policy-updated", refresh); };
  }, [reload]);

  async function save(action: Record<string, unknown>, success: string) {
    if (!data || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/supplier-guard", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...action, revision: data.revision }), cache: "no-store" });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.message || "변경을 저장하지 못했습니다.");
      setData(body);
      notifySupplierListChange();
      setNotice(success);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "저장 결과를 확인하세요.");
      notifySupplierListChange();
      await reload();
    } finally { setBusy(false); }
  }

  function register(event: FormEvent) {
    event.preventDefault();
    void save({ action: "block", kind, value, name, reason, note, offers: kind === "shop" ? confirmedOffers.trim().split(/\s+/u).filter(Boolean) : undefined }, "주문불가 목록에 등록했습니다.");
  }
  const linked = data?.registry.links.find((row) => row.offerId === supplierIdentity(offer).key);
  const filtered = (data?.registry.rules ?? []).filter((r) => (r.label + r.key + r.reason + r.note).toLowerCase().includes(search.trim().toLowerCase()));
  return <main className="mx-auto max-w-4xl space-y-4">
    <h1 className="text-2xl font-black">1688 주문불가 관리</h1>
    <details className={card}>
      <summary className="cursor-pointer text-sm font-bold">새 상품의 판매자 자동 확인 설정</summary>
      <p className="text-sm">이 PC에서 한 번만 설치하면 상품 링크를 입력할 때 판매자를 확인합니다.</p>
      <a className="text-sm text-blue-700 underline" href="/api/keyword-engine-elon-lab/collector-zip?tool=supplier">Chrome 확장 다운로드</a>
      <p className="text-sm">압축을 풀고 Chrome 확장 프로그램 관리에서 개발자 모드를 켜세요. ‘압축해제된 확장 프로그램을 로드합니다’에서 해당 폴더를 선택한 뒤 커머스OS와 열려 있는 1688 상품 탭을 새로고침하세요.</p>
    </details>
    <div className="grid items-start gap-4 md:grid-cols-2">
      <form className={card} onSubmit={register}>
        <h2 className="font-bold">주문불가 등록</h2>
        <label className="block text-sm">적용 범위<select className={inputClass} value={kind} onChange={(e) => {
          const next = e.target.value as keyof typeof modes;
          setKind(next); setValue(next === "shop" ? shop : next === "offer" ? offer : name);
        }}>{Object.entries(modes).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
        <label className="block text-sm">{kind === "shop" ? "상점 홈 주소" : kind === "offer" ? "상품 링크 또는 번호" : "공급업체명"}<input className={inputClass} required value={value} maxLength={kind === "name" ? 200 : 4000} onChange={(e) => setValue(e.target.value)} /></label>
        {kind !== "name" && <label className="block text-sm">공급업체명 (선택)<input className={inputClass} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>}
        {kind === "shop" && <label className="block text-sm">이 상점으로 확인한 상품 링크·번호 (선택, 한 줄에 하나)<textarea className={inputClass} value={confirmedOffers} onChange={(e) => setConfirmedOffers(e.target.value)} rows={2} /></label>}
        <label className="block text-sm">사유<select className={inputClass} required value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">사유 선택</option>{["가송장", "배송지연", "미배송", "기타"].map((r) => <option key={r}>{r}</option>)}</select></label>
        <label className="block text-sm">메모 (선택)<input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} /></label>
        <button className={primary} disabled={!data || busy}>등록</button>
      </form>
      <form className={card} onSubmit={(e) => { e.preventDefault(); void save({ action: "link", offer, shop }, "상품과 상점을 연결했습니다."); }}>
        <h2 className="font-bold">상품의 판매 상점 확인</h2>
        <div data-supplier-field><label className="block text-sm">확인할 상품 링크 또는 번호<input className={inputClass} value={offer} maxLength={4000} onChange={(e) => setOffer(e.target.value)} required /></label>
          <SupplierPurchaseNotice value={offer} /></div>
        {supplierIdentity(offer).kind === "offer" && <a className="text-sm text-blue-700 underline" target="_blank" rel="noreferrer"
          href={`https://detail.1688.com/offer/${supplierIdentity(offer).key}.html`}>1688 상품 열기</a>}
        <label className="block text-sm">수동으로 연결할 상점 주소<input className={inputClass} placeholder="https://상점이름.1688.com/" value={shop} maxLength={4000} onChange={(e) => setShop(e.target.value)} required /></label>
        <button className={primary} disabled={!data || busy}>상점 연결</button>
        {linked && <div className="text-sm">{linked.shop} · {linked.source === "detail-seller-card" ? "판매자 카드에서 자동 확인" : "확인"} {linked.confirmedAt.slice(0, 10)} <button type="button" className="ml-2 underline" disabled={busy}
          onClick={() => void save({ action: "unlink", offer }, "이 상품의 상점 연결을 해제했습니다.")}>연결 해제</button></div>}
      </form>
    </div>
    {notice && <p role="status" className="rounded-lg border p-3 text-sm font-bold">{notice}{!data && <a className="ml-2 underline" href="/login?next=/supplier-guard">운영 계정 로그인</a>}</p>}
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-bold">등록·해제 내역</h2>
        <button className="text-sm underline" disabled={busy} onClick={() => { notifySupplierListChange(); void reload(); }}>목록 새로고침</button></div>
      <input aria-label="주문불가 목록 검색" placeholder="업체명, 상품번호, 사유 검색" className={inputClass} value={search} onChange={(e) => setSearch(e.target.value)} />
      {!data ? <p>{notice ? "목록을 다시 불러올 수 있습니다." : "목록을 불러오는 중입니다."}</p> : !filtered.length ? <p>표시할 항목이 없습니다.</p> : <ul className="divide-y">
        {filtered.slice().reverse().map((r) => <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          <div><b>{modes[r.kind]} · {r.label || r.key}</b>{r.label && r.key !== r.label && <p>{r.key}</p>}
            <p>{r.reason}{r.note && ` · ${r.note}`}</p><small>등록 {r.createdAt.slice(0, 10)}{r.releasedAt && ` · 해제 ${r.releasedAt.slice(0, 10)}`}</small></div>
          {!r.releasedAt && <button type="button" className="rounded border px-3 py-1" disabled={busy} onClick={() => void save({ action: "release", id: r.id }, "주문불가 지정을 해제했습니다.")}>지정 해제</button>}
        </li>)}</ul>}
    </section>
  </main>;
}
