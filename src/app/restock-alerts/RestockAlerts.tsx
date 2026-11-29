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
  domeggookItem,
  originalMarketFromUrl,
  aiSaurusUrl,
  currentRestockDraft,
  estimatedSmsBytes,
  operatorTestMessage,
  restockTestBody,
  storeProductNumber,
  missingStoreLink,
  parseRestockDetails,
  RestockPreviewChanged,
  type RestockModel,
  statusLabels,
  type RestockDetails,
} from "@/lib/restockAlertCore";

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
  const [testPhone, setTestPhone] = useState("");
  const testKey = useRef("");
  const [lookup, setLookup] = useState<{
    key: string;
    name: string;
    url: string;
  } | null>(null);
  const barcode = form.barcode.normalize("NFKC").trim().toUpperCase(),
    lookupKey = barcode + "|" + form.storeUrl;
  const [modelSearch, setModelSearch] = useState<{
    query: string;
    models: RestockModel[];
    conflict?: boolean;
    truncated?: boolean;
    message: string;
  } | null>(null);
  const [modelVersion, retryModels] = useState(0);
  const [replacement, setReplacement] = useState<{key: string; body: string} | null>(null);
  const [submittedPreview, markPreview] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const previewKey = useRef({ input: "", id: "", pending: false });
  const validBarcode = /^B[A-Z]{1,2}\d+-\d+$/.test(barcode);
  const [originalCheck, setOriginalCheck] = useState<{ key: string; warning: string } | null>(null);
  const [checkVersion, retryOriginal] = useState(0);
  let item = "", linkError = "";
  try {
    item = domeggookItem(form.marketUrl, form.marketName);
  } catch (err) {
    linkError = (err as Error).message;
  }
  const originalKey = JSON.stringify([barcode, item, checkVersion]);
  const checked = originalCheck?.key === originalKey ? originalCheck : null;
  const originalWarning = linkError || (item && (!validBarcode ? "도매꾹 링크를 확인하려면 상품 B코드를 선택해 주세요."
    : checked ? checked.warning : "도매꾹 상품번호와 B코드를 확인하고 있습니다."));
  useEffect(() => {
    if (!validBarcode || !item) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await request("/api/restock-alerts?" + new URLSearchParams({ barcode, domeggookItem: item }), { signal: ctrl.signal });
        if (!ctrl.signal.aborted) setOriginalCheck({ key: originalKey, warning: result.matched === true ? "" : "도매꾹 상품 연결을 확인하지 못했습니다." });
      } catch (err) {
        if (!ctrl.signal.aborted) setOriginalCheck({ key: originalKey, warning: (err as Error).message });
      }
    }, 450);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [barcode, validBarcode, item, originalKey]);
  const searchable = barcode.length >= 2 && barcode.length <= 80 && /[\p{L}\p{N}]/u.test(barcode);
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
            conflict: result.conflict,
            truncated: result.truncated,
            message: result.conflict
              ? "상품 원장의 B코드 연결이 중복되어 확인이 필요합니다."
              : "일치하는 모델이 없습니다. 모델명, 모델번호 또는 B코드를 확인해 주세요.",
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
  const exactModel = form.selectedModel ?? (
    validBarcode && modelSearch?.query === barcode && !modelSearch.conflict &&
    modelSearch.models.length === 1 && modelSearch.models[0].barcode === barcode
      ? modelSearch.models[0]
      : undefined
  );
  let details: RestockDetails = { ...form, selectedModel: exactModel };
  try {
    details = { ...parseRestockDetails(form), selectedModel: exactModel };
  } catch {
    // Keep the draft visible while a field is incomplete. Submission validates it.
  }
  const productUrl = details.storeUrl || match?.url || "";
  const localPreview = composeRestock(
    details,
    match?.name || "상품",
    productUrl,
    now,
    data?.settings.opt_out || "",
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
    if (originalWarning || previewKey.current.pending || submittedPreview === previewInput) return;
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
            selectedModel: exactModel,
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
    if (originalWarning) return;
    if (!key.current) key.current = crypto.randomUUID();
    void save(
      {
        ...form,
        selectedModel: exactModel,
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
            <Field title="상품 B코드 · 모델명 · 모델번호">
              <input
                required
                readOnly={!!editing}
                maxLength={80}
                className={inputClass}
                placeholder="예: BBA7, 사이드미러, AAA405"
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
                  {modelSearch.truncated && <li>옵션이 100개를 넘습니다. 모델명이나 모델번호를 더 입력해 주세요.</li>}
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
                : storeProductNumber(details.storeUrl) ? "입력한 자사몰 상품 링크를 시험 문자에 사용합니다." : missingStoreLink}
            </p>
          )}
          <Field title="원래 구매한 상품 링크 (선택)">
            <input
              type="url"
              className={inputClass}
              value={form.marketUrl}
              onChange={(e) => {
                const marketUrl = e.target.value;
                setForm((current) => ({
                  ...current,
                  marketUrl,
                  marketName: marketUrl && originalMarketFromUrl(marketUrl) === originalMarketFromUrl(current.marketUrl)
                    ? current.marketName : undefined,
                }));
              }}
            />
          </Field>
          {originalWarning && (
            <p role="status" className="text-sm text-amber-800">
              {originalWarning}{" "}
              {checked?.warning && <button type="button" className="underline" onClick={() => retryOriginal((v) => v + 1)}>다시 확인</button>}
            </p>
          )}
          {form.marketUrl.trim() && (
            <Field title="원구매처 마켓명 (선택)">
              <input
                className={inputClass}
                list="restock-original-markets"
                maxLength={32}
                placeholder="마켓 선택 또는 직접 입력"
                value={form.marketName ?? originalMarketFromUrl(form.marketUrl)}
                onChange={(e) => set("marketName", e.target.value)}
              />
              <datalist id="restock-original-markets">
                <option value="도매꾹" />
                <option value="오너클랜" />
              </datalist>
            </Field>
          )}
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
          <button className={button} disabled={busy || !validBarcode || !!originalWarning}>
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
                  !!originalWarning ||
                  (!!barcode && (!validBarcode || !match || !storeProductNumber(productUrl))) ||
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
