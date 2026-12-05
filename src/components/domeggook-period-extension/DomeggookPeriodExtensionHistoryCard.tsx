"use client";

import { DOMEGGOOK_RENEWAL_TITLE, verifiedStockItems, dailyStockLabel } from "../../../shared/domeggook-stock-report.mjs";

import type { DomeggookCloudRun as CloudRun } from "../../lib/domeggookPeriodExtensionCloud";
import { useEffect, useMemo, useState } from "react";

type AccountSettings = {
  accountId: string;
  scheduleTime: string;
  extensionDays: number;
  liveExecution: boolean;
  enabled: boolean;
  debugPort: number;
  updatedAt: string | null;
};
type Settings = { accounts: AccountSettings[]; updatedAt: string | null };
type TaskState = { accountId: string; installed: boolean; state: string | null; nextRunTime: string | null };
type ReceiptState = { accountId: string; receipt: Record<string, unknown> | null };
type LocalState = { settings: Settings; tasks: TaskState[]; receipts: ReceiptState[]; credentials: { accountId: string; saved: boolean }[]; localWindows: boolean };
type BulkRun = { total: number; succeeded: string[]; failed: string[] };


const initialSettings: Settings = {
  accounts: [{ accountId: "everysale999", scheduleTime: "00:10", extensionDays: 90, liveExecution: true, enabled: true, debugPort: 0, updatedAt: null }],
  updatedAt: null,
};

function nextTime(index: number) {
  const totalMinutes = 10 + index * 5;
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

function dateKey(value: string) {
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

function timeLabel(value: string) {
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(value));
}

function soldOutLabel(run: CloudRun) {
  const stock = run.soldOut;
  if (!stock) return "기록 없음";
  if (stock.found === null) return "조회 미완료";
  if (run.mode === "dry-run") return `시험 조회 · 대상 ${stock.candidates}개`;
  const parts = [`판매종료 ${stock.found}개`];
  if (stock.reconciled) parts.push(`이전 요청 확인 ${stock.reconciled}개`);
  if (stock.skipped) parts.push(`제외 ${stock.skipped}개`);
  return parts.join(" · ");
}

function runLabel(run: CloudRun) {
  if (run.status === "failed") return "실패";
  if (run.status === "planned") return "시험 완료";
  return run.afterCount === 0 ? "성공 · 기간종료상품 0개 확인" : "성공";
}

export function DomeggookPeriodExtensionHistoryCard() {
  const [state, setState] = useState<LocalState | null>(null);
  const [settings, setSettings] = useState(initialSettings);
  const [history, setHistory] = useState<CloudRun[]>([]);
  const [cloudOnly, setCloudOnly] = useState(false);
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [savedCloudCredentials, setSavedCloudCredentials] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("계정과 실행 이력을 확인하는 중입니다.");

  async function loadCloudHistory(cancelled = () => false) {
    const response = await fetch("/api/domeggook-period-extension/history", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok || body.ok !== true) throw new Error(body.message || "실행 이력을 불러오지 못했습니다.");
    if (cancelled()) return;
    if (body.state) {
      setSettings(body.state.settings);
      setHistory(body.state.runs || []);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const isLocal = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname.toLowerCase());
    void (async () => {
      setCloudOnly(!isLocal);
      try {
        await loadCloudHistory(() => cancelled);
        if (isLocal) {
          const response = await fetch("/api/local/domeggook-period-extension", { cache: "no-store" });
          const body = await response.json();
          if (!response.ok || body.ok !== true) throw new Error(body.message || "로컬 상태를 불러오지 못했습니다.");
          if (cancelled) return;
          setState(body);
          setSettings(body.settings);
          setMessage("계정별 Windows 예약과 실행 이력을 불러왔습니다.");
        } else if (!cancelled) {
          setMessage("4개 계정의 Windows 예약 실행 이력을 불러왔습니다. 설정 변경은 로컬 Commerce OS에서만 가능합니다.");
        }
      } catch (error) {
        if (!cancelled) setMessage(error instanceof Error ? error.message : "상태 확인 실패");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const groupedHistory = useMemo(() => {
    const groups = new Map<string, CloudRun[]>();
    for (const run of history) {
      const key = dateKey(run.startedAt);
      groups.set(key, [...(groups.get(key) || []), run]);
    }
    return [...groups.entries()];
  }, [history]);

  function updateAccount(index: number, patch: Partial<AccountSettings>) {
    setSettings((current) => ({ ...current, accounts: current.accounts.map((account, accountIndex) => accountIndex === index ? { ...account, ...patch } : account) }));
  }

  function addAccount() {
    setSettings((current) => ({
      ...current,
      accounts: [...current.accounts, { accountId: "", scheduleTime: nextTime(current.accounts.length), extensionDays: 90, liveExecution: true, enabled: true, debugPort: 0, updatedAt: null }],
    }));
  }

  function removeAccount(index: number) {
    if (settings.accounts.length === 1) return setMessage("최소 1개의 계정이 필요합니다.");
    const accountId = settings.accounts[index]?.accountId || "새 계정";
    if (!window.confirm(`${accountId} 설정을 목록에서 제거할까요? 저장 및 예약 적용 전에는 Windows 예약이 바뀌지 않습니다.`)) return;
    setSettings((current) => ({ ...current, accounts: current.accounts.filter((_, accountIndex) => accountIndex !== index) }));
  }

  async function saveCloudCredential(accountId: string) {
    const password = passwords[accountId] || "";
    if (!password) return setMessage("저장할 도매꾹 비밀번호를 입력하세요.");
    setBusy(`save-credential:${accountId}`);
    setMessage(`${accountId} 비밀번호를 이 Windows에 암호화 저장하는 중입니다.`);
    try {
      const response = await fetch("http://127.0.0.1:43122/api/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, password }),
      });
      const body = await response.json();
      if (!response.ok || body.ok !== true) throw new Error(body.message || "비밀번호 저장에 실패했습니다.");
      setPasswords((current) => ({ ...current, [accountId]: "" }));
      setSavedCloudCredentials((current) => ({ ...current, [accountId]: true }));
      setMessage(`${accountId} 비밀번호를 이 Windows에 암호화 저장했습니다. 서버에는 전송하지 않았습니다.`);
    } catch {
      setMessage("이 PC의 로컬 제어기에 연결하지 못했습니다. 상단의 ‘4개 계정 전체 즉시실행 (이 PC)’을 먼저 열고 다시 저장하세요.");
    } finally {
      setBusy(null);
    }
  }

  async function run(action: string, accountId?: string) {
    const selected = settings.accounts.find((account) => account.accountId === accountId);
    if (action === "execute-now" && selected && !window.confirm(`${selected.accountId}의 기간종료 상품을 실제로 ${selected.extensionDays}일 연장하고, 판매종료·재고 0개 상품과 전체상품에서 재고 1,000개 이내로 조회되는 상품을 9,999개로 변경합니다. 계속할까요?`)) return;
    if (action === "execute-all-now") {
      const accountSummary = settings.accounts.map((account) => `${account.accountId}(${account.extensionDays}일)`).join(", ");
      if (!window.confirm(`저장된 ${settings.accounts.length}개 계정의 기간을 연장하고 판매종료·수량 0개 상품과 전체상품의 재고 1,000개 이내 상품을 9,999개로 변경합니다.\n${accountSummary}\n한 계정이 실패해도 다음 계정은 계속합니다. 계속할까요?`)) return;
    }
    setBusy(`${action}:${accountId || "all"}`);
    setMessage("처리 중입니다.");
    try {
      const response = await fetch("/api/local/domeggook-period-extension", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, accountId, settings, passwords }),
      });
      const body = await response.json();
      if (!response.ok || body.ok !== true) throw new Error(body.message || "작업에 실패했습니다.");
      setState(body);
      setSettings(body.settings);
      setPasswords({});
      await loadCloudHistory();
      if (action === "install") {
        setMessage("모든 활성 계정의 설정 저장과 예약 동기화를 완료했습니다.");
      } else if (action === "execute-all-now") {
        const bulkRun = body.bulkRun as BulkRun;
        setMessage(bulkRun.failed.length
          ? `전체 즉시실행 완료 · 성공 ${bulkRun.succeeded.length}개, 실패 ${bulkRun.failed.length}개(${bulkRun.failed.join(", ")}). 아래 이력을 확인하세요.`
          : `전체 즉시실행 성공 · ${bulkRun.total}개 계정 모두 완료했습니다.`);
      } else {
        setMessage("작업을 완료했습니다.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "작업에 실패했습니다.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">다계정 로컬 자동화</p>
          <h2 className="mt-1 text-xl font-black text-slate-950">{DOMEGGOOK_RENEWAL_TITLE}</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">기간종료 상품을 연장하고 판매종료·재고 0개 상품과 전체상품에서 재고 1,000개 이내로 조회되는 상품을 9,999개로 변경합니다. 옵션 상품은 도매꾹에 노출된 판매중 옵션의 수량을 갱신합니다. 비용 발생, 로그인 계정 불일치, 완료 재조회 실패 시 해당 계정만 중단합니다.</p>
        </div>
        {!cloudOnly && <button onClick={addAccount} disabled={Boolean(busy) || settings.accounts.length >= 12} className="w-fit rounded-xl border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-800 disabled:opacity-50">+ 계정 추가</button>}
      </div>

      {cloudOnly && <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-900"><div><strong>운영 화면 모드</strong> · 계정과 성공/실패 이력은 여기서 확인하고, 실제 실행은 현재 Windows의 로컬 Commerce OS에서만 처리합니다.</div><a href="http://127.0.0.1:43122/" target="_blank" rel="noreferrer" className="w-fit rounded-xl bg-rose-600 px-4 py-2.5 font-bold text-white">4개 계정 전체 즉시실행 (이 PC)</a></div>}

      <div className="mt-6 space-y-4">
        {settings.accounts.map((account, index) => {
          const task = state?.tasks.find((candidate) => candidate.accountId === account.accountId);
          const receipt = state?.receipts.find((candidate) => candidate.accountId === account.accountId)?.receipt;
          const credentialSaved = state?.credentials?.find((candidate) => candidate.accountId === account.accountId)?.saved === true;
          const receiptStatus = typeof receipt?.status === "string" ? receipt.status : "이력표 확인";
          const verifiedItems = verifiedStockItems(receipt);
          const finishedAt = typeof receipt?.finishedAt === "string" ? receipt.finishedAt : null;
          return (
            <article key={`${account.accountId}:${index}`} className="rounded-2xl border border-slate-200 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-black text-slate-900">계정 {index + 1}{account.accountId ? ` · ${account.accountId}` : ""}</h3>
                <div className="flex items-center gap-2">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${task?.installed || cloudOnly ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{cloudOnly ? `${account.scheduleTime} 매일 실행` : task?.installed ? `예약 ${task.state || "설치됨"}` : "예약 미설치"}</span>
                  {!cloudOnly && <button onClick={() => removeAccount(index)} className="text-xs font-bold text-rose-700">제거</button>}
                </div>
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-4">
                <label className="text-sm font-bold text-slate-700">도매꾹 아이디<input disabled={cloudOnly} className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal disabled:bg-slate-50" value={account.accountId} onChange={(event) => updateAccount(index, { accountId: event.target.value })} autoComplete="off" /></label>
                {cloudOnly ? <label className="text-sm font-bold text-slate-700">도매꾹 비밀번호<div className="mt-2 flex gap-2"><input type="password" className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2.5 font-normal" value={passwords[account.accountId] || ""} onChange={(event) => setPasswords((current) => ({ ...current, [account.accountId]: event.target.value }))} autoComplete="new-password" placeholder={savedCloudCredentials[account.accountId] ? "이 PC에 암호화 저장됨" : "변경할 때만 입력"} /><button type="button" disabled={Boolean(busy) || !(passwords[account.accountId] || "")} onClick={() => saveCloudCredential(account.accountId)} className="shrink-0 rounded-xl border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-800 disabled:opacity-50">이 PC에 저장</button></div><span className="mt-1 block text-xs font-normal text-slate-500">Windows 암호화 저장 · 서버 전송 안 함</span></label> : <label className="text-sm font-bold text-slate-700">도매꾹 비밀번호<input type="password" className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal" value={passwords[account.accountId] || ""} onChange={(event) => setPasswords((current) => ({ ...current, [account.accountId]: event.target.value }))} autoComplete="new-password" placeholder={credentialSaved ? "암호화 저장됨 · 변경 시에만 입력" : "Windows 암호화 저장"} /><span className="mt-1 block text-xs font-normal text-slate-500">{credentialSaved ? "이 Windows 사용자만 복호화 가능" : "일반 설정 파일에는 저장하지 않음"}</span></label>}
                <label className="text-sm font-bold text-slate-700">매일 실행시간<input disabled={cloudOnly} type="time" className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal disabled:bg-slate-50" value={account.scheduleTime} onChange={(event) => updateAccount(index, { scheduleTime: event.target.value })} /></label>
                <label className="text-sm font-bold text-slate-700">연장기간<input disabled={cloudOnly} type="number" min={1} max={90} className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal disabled:bg-slate-50" value={account.extensionDays} onChange={(event) => updateAccount(index, { extensionDays: Number(event.target.value) })} /></label>
              </div>
              {!cloudOnly && (
                <>
                  <div className="mt-4 flex flex-wrap gap-5 rounded-xl bg-slate-50 p-3 text-sm text-slate-700">
                    <label className="flex items-center gap-2"><input type="checkbox" checked={account.enabled} onChange={(event) => updateAccount(index, { enabled: event.target.checked })} />예약 사용</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={account.liveExecution} onChange={(event) => updateAccount(index, { liveExecution: event.target.checked })} />예약시간에 기간연장·판매수량 복구</label>
                    <span>다음 실행: <strong>{task?.nextRunTime ? new Date(task.nextRunTime).toLocaleString("ko-KR") : "-"}</strong></span>
                    <span>최근 결과: <strong>{receiptStatus}</strong>{finishedAt ? ` · ${new Date(finishedAt).toLocaleString("ko-KR")}` : ""}</span>
                    <span>9,999개 갱신 확인 <strong>{receipt?.mode === "dry-run" ? "시험 실행" : verifiedItems ? `${verifiedItems.length}개 상품` : "기록 없음"}</strong></span>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button disabled={Boolean(busy) || !account.accountId} onClick={() => run("open-browser", account.accountId)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-50">전용 로그인 열기</button>
                    <button disabled={Boolean(busy) || !account.accountId} onClick={() => run("dry-run", account.accountId)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-50">시험 실행</button>
                    <button disabled={Boolean(busy) || !account.accountId} onClick={() => run("execute-now", account.accountId)} className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-800 disabled:opacity-50">지금 기간연장·판매수량 복구</button>
                  </div>
                </>
              )}
            </article>
          );
        })}
      </div>

      {!cloudOnly && <div className="mt-5 flex flex-wrap gap-2"><button disabled={Boolean(busy)} onClick={() => run("execute-all-now")} className="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">전체 즉시실행</button><button disabled={Boolean(busy)} onClick={() => run("install")} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">모든 계정 저장 및 예약 적용</button><button disabled={Boolean(busy)} onClick={() => run("save")} className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-800 disabled:opacity-50">설정만 저장</button></div>}

      <div className="mt-8 border-t border-slate-200 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-2"><div><p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-700">검증 영수증</p><h3 className="mt-1 text-lg font-black text-slate-950">날짜별 실행 성공·실패 이력</h3></div><p className="text-xs text-slate-500">연장 후 기간종료 목록 재조회가 0개여야 성공</p></div>
        {groupedHistory.length === 0 ? (
          <div className="mt-4 rounded-2xl bg-slate-50 p-5 text-sm text-slate-600">아직 서버에 동기화된 실행 이력이 없습니다.</div>
        ) : <div className="mt-4 space-y-5">
          {groupedHistory.map(([date, runs]) => <div key={date}>
            <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
              <h4 className="font-black text-slate-800">{date}</h4>
              <p className="font-semibold text-slate-700">{dailyStockLabel(runs)}</p>
            </div>
            <div className="overflow-x-auto rounded-2xl border border-slate-200">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500"><tr>
                  {["시작", "계정", "실행 전 기간종료상품", "실행 후 기간종료상품", "판매종료 상품", "재고 1,000개 이내", "9,999개 갱신 확인", "결과"].map(label =>
                    <th key={label} scope="col" className="whitespace-nowrap px-4 py-3">{label}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">{runs.map(run => <tr key={run.sourceEventId}>
                  <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-700">{timeLabel(run.startedAt)}</td>
                  <td className="px-4 py-3 font-black text-slate-900">{run.accountId}</td>
                  <td className="px-4 py-3">{run.beforeCount === null ? "확인 실패" : `${run.beforeCount}개`}</td>
                  <td className="px-4 py-3 font-bold">{run.afterCount === null ? "-" : `${run.afterCount}개`}</td>
                  <td className="px-4 py-3">{soldOutLabel(run)}</td>
                  <td className="px-4 py-3">{!run.lowStock ? "기록 없음" : run.lowStock.found === null ? "조회 미완료" :
                    `${run.lowStock.found}개 조회${run.lowStock.optionUpdated ? ` · 옵션 ${run.lowStock.optionUpdated}개 갱신` : ""}${run.lowStock.optionCount ? ` · 옵션 제외 ${run.lowStock.optionCount}개` : ""}${run.lowStock.skipped > run.lowStock.optionCount ? ` · 기타 제외 ${run.lowStock.skipped - run.lowStock.optionCount}개` : ""}`}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-bold">{run.mode === "dry-run" ? "시험 실행" :
                    run.verifiedStockItemNos ? `${run.verifiedStockItemNos.length}개 상품` : "기록 없음"}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${run.status === "failed" ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"}`}>{runLabel(run)}</span>
                    {run.errorMessage && <p className="mt-2 max-w-xl text-xs text-rose-700">{run.errorMessage}</p>}
                  </td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>)}
        </div>}
      </div>

      <p role="status" className="mt-5 text-sm font-medium text-slate-700">{busy ? "처리 중 · " : ""}{message}</p>
    </section>
  );
}
