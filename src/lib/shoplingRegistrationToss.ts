// The upload worker posts the six ordinary products. A4 owns mall-specific options.
// This queue is derived locally only after the independent goods readback succeeds.
type Row = Record<string, unknown>;
function record(x: unknown): Row {
  return x && typeof x === "object" && !Array.isArray(x) ? x as Row : {};
}
const text = (x: unknown) => typeof x === "string" ? x.trim() : "";
const retail = [
  {profile:"소매1", group:"retail1", prefix:"SM1_", suffix:"e"},
  {profile:"소매2", group:"retail2", prefix:"SM2_", suffix:"f"},
] as const;

// Quantity is a consumer-facing claim. Accept a single explicit pack count
// shared by the approved model and retail title, never a warehouse multiplier.
function saleFacts(model: string, title: string, options: Row[]) {
  function pack(value: string) {
    const s = value.normalize("NFKC");
    if (/[+×*]|세트|묶음|증정|랜덤|혼합|선택|추가|이상|이하|\d\s*[xX~/-]\s*\d/.test(s)) return "";
    const counts = [...s.matchAll(/(\d+)\s*(?:개입|개|팩|쌍|매|입|박스|묶음|세트|종|장|봉|병)/g)];
    return counts.length === 1
      ? s.match(/(?:^|[\s[(])([1-9]\d{0,3})\s*개(?:입)?(?:$|[\s\])])/)?.[1] ?? "" : "";
  }
  const count = pack(model);
  if (!count || pack(title) !== count || options.some(o => {
    if (/수량|세트|묶음|[+×*]|\d\s*(개|팩|쌍|매|입|종|장|봉|병)/.test(text(o.saleOption))) return true;
    if (!Array.isArray(o.dispatchParts) || !o.dispatchParts.length) return false;
    const part = record(o.dispatchParts[0]);
    return o.dispatchParts.length !== 1 || part.barcode !== o.barcode ||
      (part.quantity !== 1 && part.quantity !== Number(count));
  })) return {};
  return {tossFacts:{수량:count},units:{수량:"개"}};
}

export function retailQueue(payloadInput: unknown, rowsInput: unknown, status: string, launchItemId: string, jobId: string) {
  const payload = record(payloadInput);
  const hold = {version:1, state:"hold", reason:"소매 상품 또는 옵션의 업로드·재조회 근거 미확인"};
  if (status !== "success" || !jobId || !launchItemId || payload.launchItemId !== launchItemId ||
      !text(payload.category) || !Array.isArray(payload.channels) || !Array.isArray(rowsInput) ||
      payload.channels.length !== 6 || rowsInput.length !== 6) return hold;
  const channels = payload.channels.map(record), rows = rowsInput.map(record);
  const groups = ["wholesale1","wholesale2","wholesale3","wholesale4","retail1","retail2"];
  if (groups.some(k => channels.filter(c => c.key === k).length !== 1 ||
      rows.filter(c => c.channel_key === k).length !== 1) ||
      new Set(rows.map(r => text(r.goods_key))).size !== 6 || rows.some(r => r.status !== "success" ||
      r.readback_verified !== true || !/^\d{5,9}$/.test(text(r.goods_key)) ||
      !text(r.ptn_goods_cd) || r.ptn_goods_cd !== r.readback_ptn_goods_cd)) return hold;
  const plans = [];
  for (const {group, profile, prefix, suffix} of retail) {
    const source = channels.find(c => c.key === group)!;
    const row = rows.find(r => r.channel_key === group)!;
    const code = text(source.ptnGoodsCd);
    const base = code.startsWith(prefix) ? code.slice(prefix.length)
      : code.slice(-1).toLowerCase() === suffix ? code.slice(0,-1) : "";
    if (!base || row.ptn_goods_cd !== prefix + base || !Array.isArray(source.options) || !source.options.length) return hold;
    const options = source.options.map(record).map(o => ({
      title: text(o.optionName), detail: text(o.saleOption), location: text(o.barcode),
      barcode: text(o.optionBarcodeNo), extra: o.additionalAmountKrw, stock: o.stockStatus,
      // Warehouse picking quantities are not evidence of the Toss consumer pack size.
    }));
    if (options.some(o => !o.title || !o.detail || /[,\r\n]/.test(o.detail) ||
        !o.location || !/^\d{12}$/.test(o.barcode) || typeof o.extra !== "number" ||
        !Number.isSafeInteger(o.extra) || o.extra < 0 || !["ON_SALE","SOLD_OUT"].includes(text(o.stock))) ||
        ["barcode","location","detail"].some(key => new Set(options.map(o =>
          o[key as "barcode"|"location"|"detail"].normalize("NFKC").toLowerCase())).size !== options.length)) return hold;
    plans.push({state:"pending", jobId, launchItemId, group, profile, partner:row.ptn_goods_cd, goodsKey:row.goods_key,
      category:payload.category, mall:"SMALL_00194", options,
      ...saleFacts(text(payload.modelName), text(source.productName), source.options.map(record))});
  }
  return {version:1, state:"pending", plans};
}

// A missing/partial/old callback never counts as proof. No account data is returned to a browser.
export function retailReady(jobInput: unknown, task: Row) {
  const job = record(jobInput), result = record(job.result), queue = record(result.toss_options);
  const match = retail.find(r => r.profile === task.profile && r.group === task.productGroupKey);
  if (!match || job.status !== "success" || !job.id || job.launch_item_id !== task.launchItemId ||
      result.status !== "success" || queue.version !== 1 || !Array.isArray(queue.plans) || queue.plans.length !== 2) return false;
  const plans = queue.plans.map(record).filter(p => p.group === match.group);
  if (plans.length !== 1) return false;
  const p = plans[0], proof = record(p.proof);
  return p.state === "verified" && p.mall === "SMALL_00194" && p.profile === match.profile &&
    p.jobId === job.id && p.launchItemId === task.launchItemId && p.partner === task.ptnGoodsCd &&
    text(p.partner).startsWith(match.prefix) && p.goodsKey === task.goodsKey &&
    proof.jobId === job.id && proof.goodsKey === p.goodsKey && proof.partner === p.partner &&
    proof.category === p.category && proof.mall === p.mall && proof.group === p.group &&
    proof.commonUnchanged === true && proof.coupangEquivalent === true && proof.independentReadback === true &&
    Array.isArray(p.options) && p.options.length > 0 && proof.linked === p.options.length &&
    typeof proof.checkedAt === "number" && proof.checkedAt <= Date.now() && Date.now() - proof.checkedAt <= 900000;
}
