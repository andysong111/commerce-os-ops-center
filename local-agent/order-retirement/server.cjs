'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomBytes}=require('node:crypto');
const {scopeRows,identity,digest,period,sameWindow}=require('./review.cjs');
const {collectionEvent}=require('./collection-event.cjs');
const {retainPastObservation}=require('./price-evidence.cjs');
const base='http://127.0.0.1:18654',ops='https://commerce-os-ops-center.vercel.app';
const file=path.join(__dirname,'review-journal.json'), token=randomBytes(32).toString('hex');
// A running legacy sender owns its own journal until its next normal exit.
const existing=fs.existsSync(file)?file:path.join(__dirname,'journal.json');
let state=fs.existsSync(existing)?JSON.parse(fs.readFileSync(existing,'utf8')):{scopes:{},journal:{},selected:''};
let busy=false,note='';
const save=()=>{fs.writeFileSync(file+'.next',JSON.stringify(state),{flush:true});fs.renameSync(file+'.next',file);};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={keep:'주문 확인 · 유지',retired:'기존 종료 · 재송신 제외',hold:'확인 필요 · 유지',refresh:'주문수집 갱신 대기',ready:'무주문 · 가격 복구 검토'};
const command=(path,label,extra='',disabled=false)=>'<form method="post" action="/'+path+'"><input type=hidden name=token value="'+token+'">'+extra+'<button '+(disabled?'disabled':'')+'>'+esc(label)+'</button></form>';
const hidden=(name,val)=>'<input type=hidden name="'+name+'" value="'+esc(val)+'">';
const current=()=>state.scopes[state.selected];
const cycleKey=entry=>JSON.stringify([entry.draftId,entry.month]);
const cutoffFor=entry=>state.cutoffs?.[cycleKey(entry)]||'';
const activeReport=entry=>entry && sameWindow(entry.report,period(Date.now(),cutoffFor(entry))) ? entry.report : null;
function historyFor(scope,entry) {
  if(!entry || !/^[a-f0-9]{64}$/.test(scope))return new Map();
  const historyPath=path.join(__dirname,'evidence',scope+'.json');
  if(!fs.existsSync(historyPath))return new Map();
  const history=JSON.parse(fs.readFileSync(historyPath,'utf8'));
  if(history.scope!==scope || history.draftId!==entry.draftId || history.month!==entry.month)return new Map();
  return new Map(history.rows.map(r=>[identity(r),r]));
}
function historySummary(history,rows){
  const counts=new Map();
  for(const row of rows){
    const past=history.get(identity(row));
    if(past?.classification) counts.set(past.classification,(counts.get(past.classification)||0)+1);
  }
  if(!counts.size)return '';
  const groups=Array.from(counts,([label,n])=>esc(label)+' '+n+'건').join(' · ');
  const uncertain=rows.filter(r=>r.evidence?.exact===false).length;
  return '<p><b>이전 주문·연동 대조 기록</b><br>'+groups+'</p>'+
    (uncertain?'<p>이번 조회에서 계정·상품번호를 단일 연동으로 재확인하지 못한 판매글 '+uncertain+'건입니다. 이전 기록은 아래에 함께 표시합니다.</p>':'');
}
function page() {
  const entry=current(),report=activeReport(entry),rows=report?.rows||[];
  const history=historyFor(state.selected,entry);
  const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,rows.filter(r=>r.kind===k).length]));
  const job=state.job;
  return '<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'+(busy?'<meta http-equiv=refresh content="10">':'<meta http-equiv=refresh content="60">')+'<title>주문 보호·가격 복구 대조</title><style>body{font:16px/1.55 system-ui;color:#132d36;max-width:940px;margin:3rem auto;padding:0 1rem}button{padding:.55rem .9rem;margin:.3rem 0;cursor:pointer}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem;border-bottom:1px solid #d5dcde}small{color:#475963}form{display:inline-block;margin-right:1rem}</style><h1>주문 보호·가격 복구 대조</h1>'+
  (entry?'<p>'+esc(entry.month)+' 입고 · 판매글 '+entry.rows.length+'건</p>':'<p>OPS 발주차시 6단계에서 주문 대조 결과를 여세요.</p>')+
  (entry?command('refresh','60일 주문 다시 대조 (송신 없음)',hidden('scope',state.selected)+'<label>주문 기준일 <input type="date" name="cutoff" max="'+period(Date.now()).end+'" value="'+esc(cutoffFor(entry))+'"></label> ',busy):'')+
  '<p role=status>'+esc(note||job?.note||'')+'</p>'+
  (report?'<p>구매자 주문일 '+esc(report.window.start)+' ~ '+esc(report.window.end)+' · 대조 '+esc(new Date(report.asOf).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}))+'</p><p>'+Object.entries(labels).map(([k,v])=>v+' '+counts[k]+'건').join(' · ')+'</p>':'')+
  (job?'<p>이전 송신 기록 · '+esc(job.status)+'</p>':'')+
  historySummary(history,rows)+
  '<p>주문이 있는 판매글은 유지합니다. 무주문 판매글도 현재 가격과 출고 구성을 먼저 확인합니다. 실제 정리는 SEO 물갈이 센터에서 진행합니다.</p>'+
  (rows.length?'<details><summary>판매글별 주문 근거와 가격 확인 자료</summary><table><tr><th>샵플링</th><th>마켓 계정</th><th>마켓 상품번호</th><th>판정</th></tr>'+rows.map(r=>{const rec=state.journal[identity(r)];return '<tr><td>'+esc(r.key)+'</td><td>'+esc(r.mall)+' '+esc(r.account)+'</td><td>'+esc(r.code)+'<br><small>상품연동번호 '+esc(r.id)+'</small></td><td>'+esc(labels[r.kind])+'<br><small>'+esc([r.reason,r.evidence?.master,r.evidence?.sharedProtection?'같은 원장에 주문 보호 또는 확인 대기 판매글 있음':'',r.evidence?.orderSummary,r.evidence?.lastObservation&&[r.evidence.lastObservation.at,r.evidence.lastObservation.master,r.evidence.lastObservation.orderSummary].join(" · "),history.get(identity(r))?.note,rec?.result,rec?.note,...['stockout','stop','remove'].map(s=>rec?.[s+'Receipt']?.message)].filter(Boolean).join(' · '))+'</small></td></tr>';}).join('')+'</table></details>':'')+'</html>';
}
async function update(entry) {
  const {readReport}=require('./sources.cjs');
  const report=await readReport(entry.rows,entry.replacements,cutoffFor(entry));
  retainPastObservation(report,entry.report);
  entry.version=digest([entry.month,report.window,report.asOf,report.rows]);
  entry.reviewReplacements=digest(entry.replacements);
  entry.report=report;save();return report;
}
function startWork(fn) {
  if(busy)throw Error('이미 작업 중입니다.');
  busy=true;note='주문·가격 근거 대조 중';
  Promise.resolve().then(fn).then(()=>{note='근거 대조 완료';}).catch(e=>{note=e.message;}).finally(()=>{busy=false;});
}
async function body(req) {
  let size=0,chunks=[];for await(const part of req){size+=part.length;if(size>6e6)throw Error('요청 크기 초과');chunks.push(part);}
  return new URLSearchParams(Buffer.concat(chunks).toString());
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Commerce-Review','price-recovery-readonly-v1');
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const send=(n,data)=>{res.writeHead(n,{'Content-Type':'text/html;charset=utf-8'});res.end(data);};
  try {
    if(req.headers.host!==new URL(base).host) return send(403,'잘못된 호스트');
    if(req.method==='GET'&&req.url==='/')return send(200,page());
    if(req.url==='/start'||req.url==='/resume')return send(410,'발주차시는 주문·가격을 대조합니다. 판매 종료는 SEO 물갈이 센터에서 진행하세요.');
    if(req.method!=='POST')return send(404,'요청 없음');
    const path=req.url,from=req.headers.origin;
    if(from!==(path==='/review/60'?ops:base))return send(403,'현재 작업표에서 실행하세요.');
    const params=await body(req);
    if(path==='/review/60'){
      if(busy)throw Error('기존 대조를 먼저 확인하세요.');
      const data=JSON.parse(params.get('scope'));
      if(typeof data.draftId!=='string'||data.draftId.length>180||!/^\d{4}-(0[1-9]|1[012])$/.test(data.month))throw Error('발주차시 확인 필요');
      const rows=scopeRows(data.rows),id=digest([data.draftId,data.month,rows.map(identity).sort()]);
      if(!Array.isArray(data.replacements))throw Error('OPS 화면을 새로고침하고 이전 상품번호를 함께 대조하세요.');
      state.scopes[id]||={rows,draftId:data.draftId,month:data.month};
      state.scopes[id].replacements=data.replacements;state.selected=id;save();
      const entry=current();
      if(!cutoffFor(entry)||!activeReport(entry)||entry.reviewReplacements!==digest(data.replacements))startWork(()=>update(entry));
      else note='저장한 대조 결과를 열었습니다.';
    } else {
      if(params.get('token')!==token || busy)throw Error('현재 화면을 새로고침하세요.');
      const entry=current();
      if(entry && params.get('scope')===state.selected && path==='/refresh'){
        const cutoff=params.get('cutoff')??cutoffFor(entry);period(Date.now(),cutoff);
        state.cutoffs||={};state.cutoffs[cycleKey(entry)]=cutoff;
        startWork(()=>update(entry));
      }
      else throw Error('현재 실행 가능한 작업을 확인하세요.');
    }
    res.writeHead(303,{Location:'/'});res.end();
  }catch(e){send(409,'<meta charset=utf-8><p>'+esc(e.message)+'</p><a href="/">작업표 열기</a>');}
});
let lastFailureAt=0;
function checkOrderCollection() {
  const entry=current();
  if(!entry || busy || state.job?.status==='running' || Date.now()-lastFailureAt<300000)return;
  const setting=path.join(__dirname,'collection-dir.txt');
  if(!fs.existsSync(setting))return;
  try {
    const date=period(Date.now()).end.replaceAll('-','');
    const source=path.join(fs.readFileSync(setting,'utf8').trim(),'shopling-daily-fulfillment-'+date+'.json');
    if(!fs.existsSync(source))return;
    const stamp=collectionEvent(JSON.parse(fs.readFileSync(source,'utf8').replace(/^\uFEFF/,'')));
    if(!stamp || stamp===entry.collectionStamp)return;
    startWork(async()=>{
      try {await update(entry);entry.collectionStamp=stamp;save();}
      catch(e){lastFailureAt=Date.now();throw e;}
    });
  } catch {lastFailureAt=Date.now();}
}
if(require.main===module){
  setInterval(checkOrderCollection,60000).unref();
  server.listen(Number(new URL(base).port),'127.0.0.1',checkOrderCollection);
}
module.exports={server};
