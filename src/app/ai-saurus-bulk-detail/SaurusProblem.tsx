import { saurusIssue } from "@/lib/aiSaurusBulkDetailDiagnostics";

export default function SaurusProblem({reason}: {reason:unknown}) {
  const {code,title,action} = saurusIssue(reason);
  return <div role="alert" data-issue-code={code} className="my-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
    <strong>{title}</strong> <span className="ml-1 text-xs">{code}</span>
    <p className="mt-1">{action}</p>
    {(code === "OPS-VERSION" || code === "AIS-1688-301") &&
      <a href="https://ai-saurus.com/kr/extension/install" className="mt-1 inline-block font-semibold underline" target="_blank" rel="noreferrer">확장프로그램 업데이트</a>}
  </div>;
}
