// Runs in the extension's isolated world for this exact document. Timing is observational.
function observeInboundResultTable(text) {
  if (document.readyState !== "complete" || !/전송\s*결과입니다/.test(text)) return;
  const counts = pattern => Array.from(text.matchAll(pattern), match => Number(match[1].replaceAll(",", "")));
  const totals = counts(/총건수\s*[:：]?\s*([\d,]+)/g);
  const successes = counts(/성공건수\s*[:：]?\s*([\d,]+)/g);
  const failures = counts(/실패건수\s*[:：]?\s*([\d,]+)/g);
  if (!totals.length || !totals.some(n => n > 0) || totals.length !== successes.length || totals.length !== failures.length ||
      !totals.every((n, i) => n === successes[i] + failures[i])) return;
  const signature = [totals.join(","), successes.join(","), failures.join(",")].join("|");
  if (globalThis.__commerceInboundTableTime?.signature !== signature)
    globalThis.__commerceInboundTableTime = { signature, observedAt: Date.now() };
}
