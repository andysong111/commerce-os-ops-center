"use client";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { RestockTemplatePicker } from "./RestockTemplatePicker";
import {
  blankRestock,
  composeRestock,
  aiSaurusUrl,
  currentRestockDraft,
  estimatedSmsBytes,
  operatorTestMessage,
  restockTestBody,
  parseRestockDetails,
  RestockPreviewChanged,
  type RestockModel,
  statusLabels,
  type RestockDetails,
} from "@/lib/restockAlertCore";

import type { QuoteView } from "@/lib/restockMarketOffer";
type Settings = {
  sender: string;
  mode: string;
  opt_out: string;
  activate_after_test: string | null;
};
type Entry = {
  id: string;
  operatorTest: boolean;
  previewTest?: boolean;
  barcode: string;
  phone: string;
  market: string;
  marketItem: string;
  status: string;
  created: string;
  note: string;
  details?: RestockDetails;
};
type Data = { items: Entry[]; settings: Settings; total: number; asOf: string };
const inputClass =
  "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-950";
const button =
  "rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="block text-sm font-semibold text-slate-800">
      {title}
      {children}
    </label>
  );
}
async function request(url: string, options?: RequestInit) {
  const r = await fetch(url, { cache: "no-store", ...options });
  const data = await r.json();
  if (r.status === 409 && typeof data.preview === "string")
    throw new RestockPreviewChanged(data.preview);
  if (!r.ok) throw new Error(data.error || "요청을 처리하지 못했습니다.");
  return data;
}
const post = (payload: unknown) =>
  request("/api/restock-alerts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
export function RestockAlerts({ draft }: { draft: string }) {
  const [form, setForm] = useState({ ...blankRestock, barcode: "", phone: "" }),
    key = useRef("");
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false),
    [version, reload] = useState(0),
    [offset, page] = useState(0);
  const [editing, setEditing] = useState("");
  const [quote, setQuote] = useState<{ key: string; view: QuoteView } | null>(
    null,
  );
  const [quoteVersion, refreshQuote] = useState(0);
  const retryBarcode = useRef("");
  const [testPhone, setTestPhone] = useState("");
  const testKey = useRef("");
  const [rechecked, setRechecked] = useState(false);
  const [lookup, setLookup] = useState<{
    key: string;
    name: string;
    url: string;
  } | null>(null);
  const barcode = form.barcode.trim().toUpperCase(),
    lookupKey = barcode + "|" + form.storeUrl;
  const [modelSearch, setModelSearch] = useState<{
    query: string;
    models: RestockModel[];
    message: string;
  } | null>(null);
  const [modelVersion, retryModels] = useState(0);
  const [replacement, setReplacement] = useState<{key: string; body: string} | null>(null);
  const [submittedPreview, markPreview] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const previewKey = useRef({ input: "", id: "", pending: false });
  const validBarcode = /^B[A-Z]{1,2}\d+-\d+$/.test(barcode);
  const searchable = /^B[A-Z]{1,2}\d+(?:-\d*)?$/.test(barcode);
  useEffect(() => {
    if (!searchable || form.selectedModel) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await request(
          "/api/restock-alerts?models=" + encodeURIComponent(barcode),
          { signal: ctrl.signal },
        );
        if (!ctrl.signal.aborted)
          setModelSearch({
            query: barcode,
            models: result.models,
            message: result.conflict
              ? "상품 원장의 B코드 연결이 중복되어 확인이 필요합니다."
              : "일치하는 모델이 없습니다. 옵션 번호까지 입력해 보세요.",
          });
      } catch {
        if (!ctrl.signal.aborted)
          setModelSearch({
            query: barcode,
            models: [],
            message: "상품 원장을 조회하지 못했습니다.",
          });
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [barcode, searchable, form.selectedModel, modelVersion]);
  const quoteKey = barcode + "|" + quoteVersion;
  useEffect(() => {
    if (!form.includeLowestOffer || !/^B[A-Z]{1,2}\d+-\d+$/.test(barcode))
      return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    async function read(first: boolean) {
      try {
        const view: QuoteView = first
          ? await request("/api/restock-alerts", {
              method: "POST",
              headers: { "content-type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                action: "quote",
                barcode,
                retry: retryBarcode.current === barcode,
              }),
            })
          : await request(
              "/api/restock-alerts?offer=" + encodeURIComponent(barcode),
              { signal: controller.signal },
            );
        if (controller.signal.aborted) return;
        retryBarcode.current = "";
        setQuote({ key: quoteKey, view });
        if (view.state === "pending" && Date.now() - started < 185_000)
          timer = setTimeout(() => void read(false), 3500);
        else if (view.state === "pending")
          setQuote({ key: quoteKey, view: { state: "unavailable" } });
      } catch {
        if (!controller.signal.aborted)
          setQuote({ key: quoteKey, view: { state: "unavailable" } });
      }
    }
    timer = setTimeout(() => void read(true), 500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [barcode, form.includeLowestOffer, quoteKey]);

  useEffect(() => {
    if (!/^B[A-Z]{1,2}\d+-\d+$/.test(barcode)) return;
    const ctrl = new AbortController(),
      timer = setTimeout(() => {
        request(
          "/api/restock-alerts?" +
            new URLSearchParams({ lookup: barcode, store: form.storeUrl }),
          { signal: ctrl.signal },
        )
          .then((r) => {
            if (!ctrl.signal.aborted)
              setLookup({
                key: lookupKey,
                name: r.product?.name || "",
                url: r.product?.url || "",
              });
          })
          .catch(() => {
            if (!ctrl.signal.aborted)
              setLookup({ key: lookupKey, name: "", url: "" });
          });
      }, 650);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [barcode, form.storeUrl, lookupKey]);
  useEffect(() => {
    const controller = new AbortController();
    request(
      "/api/restock-alerts?" +
        new URLSearchParams({ draft, offset: String(offset) }),
      { signal: controller.signal },
    )
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [draft, offset, version]);
  const set = (name: string, value: string | boolean | number) =>
    setForm((f) => ({ ...f, [name]: value }));
  async function save(payload: unknown, success: string, clear = false, onChanged?: (body: string) => void) {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await post(payload);
      setFeedback(success);
      if (clear) {
        setEditing("");
        setRechecked(false);
        setForm({ ...blankRestock, barcode: "", phone: "" });
        key.current = "";
        page(0);
      }
      reload((v) => v + 1);
      return true;
    } catch (e) {
      if (e instanceof RestockPreviewChanged && onChanged) onChanged(e.preview);
      else setError(e instanceof Error ? e.message : "저장에 실패했습니다.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  const now = new Date(data?.asOf || 0);
  const match = lookup?.key === lookupKey ? lookup : null;
  const quoteView =
    form.includeLowestOffer && quote?.key === quoteKey ? quote.view : null;
  const winner = quoteView?.state === "ready" ? quoteView.result?.offer : null;
  let details: RestockDetails = form;
  try {
    details = { ...parseRestockDetails(form, now), selectedModel: form.selectedModel };
  } catch {
    // Keep the draft visible while a field is incomplete. Submission validates it.
  }
  const localPreview = composeRestock(
    {
      ...details,
      comparedAt: editing && !rechecked ? form.comparedAt : details.comparedAt,
    },
    match?.name || barcode || "상품명·옵션",
    details.storeUrl ||
      match?.url ||
      "",
    now,
    data?.settings.opt_out || "",
    winner,
  );
  const draftKey = JSON.stringify([form, localPreview]);
  const updatedPreview = replacement?.key === draftKey ? replacement : null;
  const preview = updatedPreview?.body ?? localPreview;
  const testBody = barcode ? restockTestBody(preview) : operatorTestMessage;
  const previewInput = JSON.stringify([
    barcode,
    form.phone.replace(/[-()\s]/g, ""),
    testBody,
  ]);
  const previewRow = data?.items.find((r) => r.id === receiptId);
  const previewStatus = previewRow?.status;
  const awaitingPreview =
    submittedPreview !== "" &&
    !draft &&
    (!previewStatus || ["READY", "SENDING"].includes(previewStatus));
  useEffect(() => {
    if (!awaitingPreview) return;
    const timer = setInterval(() => reload((v) => v + 1), 5000);
    const end = setTimeout(() => clearInterval(timer), 180000);
    return () => {
      clearInterval(timer);
      clearTimeout(end);
    };
  }, [awaitingPreview, submittedPreview]);
  async function sendPreview() {
    if (previewKey.current.pending || submittedPreview === previewInput) return;
    if (previewKey.current.input !== previewInput) {
      previewKey.current = {
        input: previewInput,
        id: crypto.randomUUID(),
        pending: false,
      };
    }
    previewKey.current.pending = true;
    try {
      if (
        await save(
          {
            ...form,
            barcode,
            expectedBody: testBody,
            action: "send-preview",
            id: previewKey.current.id,
          },
          "즉시 시험 발송을 접수했습니다. 샵플링 발송 결과는 아래 내역에 표시됩니다.",
          false,
          (body) => setReplacement({ key: draftKey, body }),
        )
      ) {
        setReceiptId(previewKey.current.id);
        markPreview(previewInput);
        page(0);
      }
    } finally {
      previewKey.current.pending = false;
    }
  }
  function register(e: FormEvent) {
    e.preventDefault();
    if (!key.current) key.current = crypto.randomUUID();
    void save(
      {
        ...form,
        rechecked,
        id: editing || key.current,
        action: editing ? "edit" : "register",
      },
      editing ? "신청 내용을 수정했습니다." : "입고알림 신청을 등록했습니다.",
      true,
    );
  }
  async function sendTest(e: FormEvent) {
    e.preventDefault();
    if (!testKey.current) testKey.current = crypto.randomUUID();
    const ok = await save(
      { action: "send-test", id: testKey.current, phone: testPhone },
      "시험 문자 1건을 요청했습니다. 신청·발송 내역에서 결과를 확인하세요.",
    );
    if (ok) {
      setTestPhone("");
      testKey.current = "";
      page(0);
    }
  }
  return (
    <>
      <div className="grid items-start gap-5 md:grid-cols-[3fr_2fr]">
        <form
          onSubmit={register}
          className="space-y-4 rounded-xl border bg-white p-5"
        >
          <h2 id="restock-form" className="text-lg font-bold">
            {editing ? "입고알림 수정" : "입고알림 신청"}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field title="상품 B코드">
              <input
                required
                readOnly={!!editing}
                autoCapitalize="characters"
                className={inputClass}
                placeholder="예: BBA7-3"
                value={form.barcode}
                onChange={(e) => {
                  setForm({
                    ...form,
                    barcode: e.target.value,
                    selectedModel: undefined,
                  });
                  setModelSearch(null);
                }}
              />
            </Field>
            <Field title="고객 휴대폰 번호">
              <input
                required
                readOnly={!!editing}
                inputMode="tel"
                autoComplete="off"
                type="tel"
                className={inputClass}
                placeholder="010-0000-0000"
                value={form.phone}
                onChange={(e) => set("phone", e.target.value)}
              />
            </Field>
          </div>
          {searchable && (
            <div className="space-y-2 text-sm" aria-live="polite">
              <b>Commerce OS 상품 모델</b>
              {form.selectedModel ? (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
                  <p>
                    {form.selectedModel.modelNo} ·{" "}
                    {form.selectedModel.productName}
                  </p>
                  <p className="text-xs">
                    {form.selectedModel.optionName} ·{" "}
                    {form.selectedModel.barcode}
                  </p>
                  <button
                    type="button"
                    className="mt-1 text-blue-700"
                    onClick={() => {
                      setForm({ ...form, selectedModel: undefined });
                      setModelSearch(null);
                      retryModels((v) => v + 1);
                    }}
                  >
                    다시 선택
                  </button>
                </div>
              ) : modelSearch?.query !== barcode ? (
                <p>모델 조회 중…</p>
              ) : modelSearch.models.length ? (
                <ul className="space-y-1">
                  {modelSearch.models.map((model) => (
                    <li key={model.skuId}>
                      <button
                        type="button"
                        className="w-full rounded-lg border p-2 text-left hover:bg-blue-50"
                        onClick={() =>
                          setForm({
                            ...form,
                            barcode: model.barcode,
                            selectedModel: model,
                          })
                        }
                      >
                        <b>{model.modelNo}</b> · {model.productName}
                        <br />
                        <span className="text-xs">
                          {model.optionName} · {model.barcode} · 선택
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>
                  {modelSearch.message}{" "}
                  <button
                    type="button"
                    className="text-blue-700"
                    onClick={() => {
                      setModelSearch(null);
                      retryModels((v) => v + 1);
                    }}
                  >
                    다시 조회
                  </button>
                </p>
              )}
            </div>
          )}
          <Field title="도소매사우루스 상품 링크">
            <input
              type="url"
              className={inputClass}
              placeholder="비워두면 B코드로 찾습니다"
              value={form.storeUrl}
              onChange={(e) => set("storeUrl", e.target.value)}
            />
          </Field>
          {match && (
            <p aria-live="polite" className="text-xs text-slate-600">
              {match.name
                ? "연결된 상품 · " + match.name
                : "신청을 저장하면 입고 시 상품 연결을 다시 조회합니다."}
            </p>
          )}
          <div className="rounded-lg border p-3">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={Boolean(form.includeLowestOffer)}
                onChange={(e) => {
                  set("includeLowestOffer", e.target.checked);
                  refreshQuote((v) => v + 1);
                }}
              />
              최저가 구매처를 문자에 추가
            </label>
            {form.includeLowestOffer && (
              <div
                className="mt-2 space-y-1 text-xs text-slate-600"
                aria-live="polite"
              >
                <p>
                  도매꾹·오너클랜·카페24·스마트스토어의 판매중 옵션 가격을
                  비교합니다. 배송비와 최소 주문수량은 구매처에서 확인하세요.
                </p>
                {!/^B[A-Z]{1,2}\d+-\d+$/.test(barcode) ? (
                  <p>상품 B코드를 입력해 주세요.</p>
                ) : winner ? (
                  <p className="font-semibold text-slate-900">
                    판매중인 {quoteView?.result?.marketCount}개 마켓 중{" "}
                    {winner.market} · {winner.price.toLocaleString("ko-KR")}원
                  </p>
                ) : (
                  <p>
                    {quoteView?.state === "ready"
                      ? "현재 판매중인 구매처가 없습니다."
                      : quoteView?.state === "unavailable"
                        ? "판매가 조회를 마치지 못했습니다. 업무센터 PC의 샵플링 로그인 상태를 확인해 주세요."
                        : "업무센터 PC에서 판매가를 조회하고 있습니다."}
                  </p>
                )}
                <p>
                  발송 시점에도 조회합니다. 가격을 확인할 수 없으면 기본
                  입고알림을 보냅니다.
                </p>
                {quoteView && quoteView.state !== "pending" && (
                  <button
                    type="button"
                    className="font-semibold text-blue-700"
                    onClick={() => {
                      retryBarcode.current = barcode;
                      refreshQuote((v) => v + 1);
                    }}
                  >
                    다시 확인
                  </button>
                )}
              </div>
            )}
          </div>
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-semibold">
              원래 구매한 마켓 추가 · 선택
            </summary>
            <div className="mt-3 grid gap-3">
              <p className="text-xs text-slate-600">
                마켓명만 기록해도 됩니다. 링크나 상품번호를 입력하면 문자에도 함께 표시됩니다.
              </p>
              <Field title="마켓명">
                <input
                  className={inputClass}
                  list="restock-markets"
                  placeholder="예: 도매꾹, 스마트스토어"
                  value={form.marketName}
                  onChange={(e) => set("marketName", e.target.value)}
                />
              </Field>
              <datalist id="restock-markets">
                {[
                  "도매꾹",
                  "도매매",
                  "오너클랜",
                  "스마트스토어",
                  "쿠팡",
                  "지마켓",
                  "옥션",
                  "11번가",
                ].map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <Field title="원구매처 상품 링크">
                <input
                  type="url"
                  className={inputClass}
                  value={form.marketUrl}
                  onChange={(e) => set("marketUrl", e.target.value)}
                />
              </Field>
              <Field title="원구매처 상품번호">
                <input
                  className={inputClass}
                  placeholder="선택 입력"
                  value={form.marketItem}
                  onChange={(e) => set("marketItem", e.target.value)}
                />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.promotion}
                  onChange={(e) => set("promotion", e.target.checked)}
                />
                고객이 가격 추천 문자에도 동의했고, 동일 옵션·수량·배송 조건의
                가격을 확인했습니다.
              </label>
              {form.promotion && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    {(["marketPrice", "ownPrice"] as const).map((f, i) => (
                      <Field
                        key={f}
                        title={i ? "자사몰 가격 (원)" : "원구매처 가격 (원)"}
                      >
                        <input
                          type="number"
                          required
                          min="1"
                          className={inputClass}
                          value={form[f] || ""}
                          onChange={(e) => set(f, Number(e.target.value))}
                        />
                      </Field>
                    ))}
                  </div>
                  <p className="text-xs text-slate-600">
                    확인 후 24시간 이내, 오전 8시~오후 9시에 무료수신거부 번호가
                    설정된 경우 가격을 함께 안내합니다. 그 외에는 기본 입고
                    안내를 보냅니다.
                  </p>
                </>
              )}
              {editing && form.promotion && (
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={rechecked}
                    onChange={(e) => setRechecked(e.target.checked)}
                  />
                  지금 두 가격을 다시 확인했습니다.
                </label>
              )}
            </div>
          </details>
          <div className="rounded-lg border p-3">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.includeAiSaurus === true}
                onChange={(e) => set("includeAiSaurus", e.target.checked)}
              />
              AI 사우루스 홍보 문구와 링크 추가 (고객 광고 수신 동의 확인)
            </label>
            {form.includeAiSaurus && (
              <p className="mt-2 text-xs text-slate-600">
                {aiSaurusUrl} · {data?.settings.opt_out
                  ? "오전 8시~오후 9시 사이 발송 시 포함됩니다."
                  : "샵플링 문자 설정에 무료수신거부 번호를 입력해야 홍보 문구가 포함됩니다."}
              </p>
            )}
          </div>
          <RestockTemplatePicker
            body={form.body}
            apply={(body) => set("body", body)}
          />
          <Field title="알림메시지 초안">
            <textarea
              className={inputClass}
              rows={3}
              maxLength={450}
              value={form.body}
              onChange={(e) => set("body", e.target.value)}
            />
          </Field>
          <button className={button} disabled={busy}>
            {editing ? "수정 저장" : "신청 등록"}
          </button>
          {editing && (
            <button
              type="button"
              className="ml-3 text-sm"
              onClick={() => {
                setEditing("");
                setForm({ ...blankRestock, barcode: "", phone: "" });
              }}
            >
              수정 닫기
            </button>
          )}
        </form>
        <aside className="rounded-xl border bg-slate-50 p-5">
          <h2 className="font-bold">문자 미리보기</h2>
          {updatedPreview && submittedPreview !== previewInput && (
            <p role="status" className="mt-2 text-sm text-amber-800">
              발송 직전에 내용이 달라져 아래에 최신 문자를 표시했습니다.
            </p>
          )}
          <p className="my-3 whitespace-pre-line break-words rounded-lg border bg-white p-4 text-sm leading-6">
            {preview}
          </p>
          <p className="text-xs text-slate-600">
            {estimatedSmsBytes(preview)}바이트 예상 · 샵플링 기준 단문 1건,
            90바이트 초과 장문 3건 차감
          </p>
          {!editing && (
            <div className="mt-4 space-y-2 border-t pt-3 text-sm">
              <button
                type="button"
                className={button}
                onClick={() => void sendPreview()}
                disabled={
                  busy ||
                  !data ||
                  data.settings.mode === "off" ||
                  !/^010\d{8}$/.test(form.phone.replace(/[-()\s]/g, "")) ||
                  (!!barcode &&
                    (!validBarcode ||
                      !match ||
                      (!!form.includeLowestOffer &&
                        (!quoteView || quoteView.state === "pending")))) ||
                  estimatedSmsBytes(testBody) > 2000 ||
                  submittedPreview === previewInput
                }
              >
                {submittedPreview === previewInput
                  ? "시험 발송 접수됨"
                  : updatedPreview ? "변경된 내용으로 시험 발송" : "지금 시험 문자 발송"}
              </button>
              <p>
                {barcode
                  ? "입력한 휴대폰으로 미리보기에 [시험]을 붙여 한 번 보냅니다."
                  : "B코드를 비우면 입력한 휴대폰으로 다음 수신 확인 문자를 보냅니다."}
              </p>
              <p className="text-xs text-slate-600">
                시험 문자 약 {estimatedSmsBytes(testBody)}바이트 ·{" "}
                {estimatedSmsBytes(testBody) > 90 ? "장문 3건" : "단문 1건"}{" "}
                차감 예상
              </p>
              {!barcode && (
                <p className="text-xs text-slate-600">{operatorTestMessage}</p>
              )}
              {data?.settings.mode === "off" && (
                <p>아래 샵플링 문자 설정에서 발송 모드를 켜 주세요.</p>
              )}
              {submittedPreview === previewInput &&
                previewStatus === "SENT" && (
                  <p role="status">
                    샵플링 발송 성공{" "}
                    <button
                      type="button"
                      className="text-blue-700"
                      onClick={() => {
                        previewKey.current = {
                          input: "",
                          id: "",
                          pending: false,
                        };
                        markPreview("");
                        setReceiptId("");
                      }}
                    >
                      같은 내용으로 다시 시험 준비
                    </button>
                  </p>
                )}
            </div>
          )}
        </aside>
      </div>
      <div aria-live="polite">
        {(error || feedback) && (
          <p className={error ? "text-red-800" : "text-emerald-800"}>
            {error || feedback}
          </p>
        )}
      </div>
      <section className="rounded-xl border bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold">
            {draft ? "이번 차시에 연결된 신청" : "신청·발송 내역"}{" "}
            {data?.total ?? ""}
          </h2>
          <div className="flex gap-3 text-sm text-blue-700">
            {draft && <Link href="/restock-alerts">전체 신청</Link>}
            <button
              onClick={() => {
                setError("");
                reload((v) => v + 1);
              }}
            >
              새로고침
            </button>
          </div>
        </div>
        {!data ? (
          <p className="py-4 text-sm">불러오는 중</p>
        ) : !data.items.length ? (
          <p className="py-4 text-sm text-slate-600">등록된 신청이 없습니다.</p>
        ) : (
          <ul className="mt-2 divide-y">
            {data.items.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
              >
                <div>
                  <b>{row.barcode}</b> · {row.phone}
                  <p className="text-xs text-slate-600">
                    {new Date(row.created).toLocaleDateString("ko-KR", {
                      timeZone: "Asia/Seoul",
                    })}{" "}
                    {row.market} {row.marketItem}
                  </p>
                </div>
                <div>
                  {(row.operatorTest || row.previewTest) &&
                  row.status === "READY"
                    ? "시험 발송 대기"
                    : statusLabels[row.status]}{" "}
                  {row.details && (
                    <button
                      type="button"
                      className="ml-3 text-blue-700"
                      onClick={() => {
                        setEditing(row.id);
                        setRechecked(false);
                        setForm({
                          ...row.details!,
                          body: currentRestockDraft(row.details!.body),
                          barcode: row.barcode,
                          phone: row.phone,
                        });
                        document
                          .getElementById("restock-form")
                          ?.scrollIntoView();
                      }}
                    >
                      수정
                    </button>
                  )}
                  {["READY", "WAITING"].includes(row.status) && (
                    <button
                      type="button"
                      disabled={busy}
                      className="ml-3 text-blue-700"
                      onClick={() =>
                        void save(
                          { action: "cancel", id: row.id },
                          "신청을 취소했습니다.",
                        )
                      }
                    >
                      신청 취소
                    </button>
                  )}
                  {row.note && (
                    <p className="text-xs text-slate-600">{row.note}</p>
                  )}
                  {row.operatorTest &&
                    data.settings.mode === "pilot" &&
                    ["READY", "SENDING", "REVIEW"].includes(row.status) &&
                    (data.settings.activate_after_test === row.id ? (
                      <p className="text-xs text-blue-700">
                        이 시험의 발송 성공 후 고객 자동 발송을 켭니다.
                      </p>
                    ) : (
                      <button
                        type="button"
                        className="mt-1 text-blue-700"
                        disabled={busy}
                        onClick={() =>
                          void save(
                            { action: "activate-after-test", id: row.id },
                            "시험 문자 성공 후 자동 발송 전환을 요청했습니다.",
                          )
                        }
                      >
                        이 시험 성공 후 고객 자동 발송 켜기
                      </button>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {data && data.total > 30 && (
          <div className="flex justify-end gap-3 text-sm">
            <button disabled={!offset} onClick={() => page(offset - 30)}>
              이전
            </button>
            <button
              disabled={offset + 30 >= data.total}
              onClick={() => page(offset + 30)}
            >
              다음
            </button>
          </div>
        )}
      </section>
      {data && (
        <details className="rounded-xl border bg-white p-4">
          <summary className="cursor-pointer font-semibold">
            샵플링 문자 설정 ·{" "}
            {
              { off: "발송 꺼짐", pilot: "운영자 시험", live: "자동 발송" }[
                data.settings.mode
              ]
            }
          </summary>
          <form
            key={JSON.stringify(data.settings)}
            className="mt-4 grid max-w-lg gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const p = Object.fromEntries(new FormData(e.currentTarget));
              void save(
                { ...p, action: "settings" },
                "문자 설정을 저장했습니다.",
              );
            }}
          >
            <Field title="샵플링 등록 발신번호">
              <input
                required
                type="tel"
                name="sender"
                defaultValue={data.settings.sender}
                className={inputClass}
              />
            </Field>
            <Field title="발송 모드">
              <select
                name="mode"
                defaultValue={data.settings.mode}
                className={inputClass}
              >
                <option value="off">발송 꺼짐</option>
                <option value="pilot">운영자 번호로만 시험</option>
                <option value="live">신청 고객에게 자동 발송</option>
              </select>
            </Field>
            <Field title="가격 추천용 무료수신거부 번호 · 선택">
              <input
                name="optOut"
                type="tel"
                placeholder="080 번호"
                defaultValue={data.settings.opt_out}
                className={inputClass}
              />
            </Field>
            <p className="text-xs text-slate-600">
              운영자 시험 모드를 저장하면 지정한 휴대폰으로 시험 문자를 보낼 수
              있습니다. 샵플링에서 발송 성공을 확인하면 고객 자동 발송을 켤 수
              있습니다.
            </p>
            <button className={button} disabled={busy}>
              발송 설정 저장
            </button>
          </form>
          {data.settings.mode === "pilot" && (
            <form
              onSubmit={sendTest}
              className="mt-5 grid max-w-lg gap-3 border-t pt-4"
            >
              <Field title="운영자 시험 수신번호">
                <input
                  required
                  type="tel"
                  autoComplete="off"
                  className={inputClass}
                  value={testPhone}
                  onChange={(e) => {
                    setTestPhone(e.target.value);
                    testKey.current = "";
                  }}
                />
              </Field>
              <p className="text-sm text-slate-700">{operatorTestMessage}</p>
              <button className={button} disabled={busy || !testPhone.trim()}>
                시험 문자 1건 보내기
              </button>
            </form>
          )}
        </details>
      )}
    </>
  );
}
