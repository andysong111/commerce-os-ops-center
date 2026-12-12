'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomBytes}=require('node:crypto');
const {scopeRows,identity,digest,period,sameWindow}=require('./review.cjs');
const {collectionEvent}=require('./collection-event.cjs');
const {runBatch}=require('./executor.cjs');
const {readReport,makeDriver}=require('./sources.cjs');
const base='http://127.0.0.1:18653',ops='https://commerce-os-ops-center.vercel.app';
const file=path.join(__dirname,'journal.json'), token=randomBytes(32).toString('hex');
let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{scopes:{},journal:{},selected:''};
let busy=false,note='';
const save=()=>{fs.writeFileSync(file+'.next',JSON.stringify(state),{flush:true});fs.renameSync(file+'.next',file);};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={keep:'주문 확인 · 유지',retired:'기존 종료 · 재송신 제외',hold:'확인 필요 · 유지',refresh:'주문수집 갱신 대기',ready:'품절·삭제 가능'};
const command=(path,label,extra='',disabled=false)=>'<form method="post" action="/'+path+'"><input type=hidden name=token value="'+token+'">'+extra+'<button '+(disabled?'disabled':'')+'>'+esc(label)+'</button></form>';
const hidden=(name,val)=>'<input type=hidden name="'+name+'" value="'+esc(val)+'">';
const current=()=>state.scopes[state.selected];
const cycleKey=entry=>JSON.stringify([entry.draftId,entry.month]);
const cutoffFor=entry=>state.cutoffs?.[cycleKey(entry)]||'';
const activeReport=entry=>entry && sameWindow(entry.report,period(Date.now(),cutoffFor(entry))) ? entry.report : null;
function page() {
  const entry=current(),report=activeReport(entry),rows=report?.rows||[];
  const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,rows.filter(r=>r.kind===k).length]));
  const left=report && entry.version && (cutoffFor(entry) || Date.now()-Date.parse(report.asOf)<=3600000) ? rows.filter(r=>r.kind==='ready'&&!state.journal[identity(r)]?.result) : [];
  const job=state.job, done=job?.rows.filter(r=>state.journal[identity(r)]?.result).length||0;
  return '<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'+(busy?'<meta http-equiv=refresh content="10">':'<meta http-equiv=refresh content="60">')+'<title>60일 무주문 판매글 정리</title><style>body{font:16px/1.55 system-ui;color:#132d36;max-width:940px;margin:3rem auto;padding:0 1rem}button{padding:.55rem .9rem;margin:.3rem 0;cursor:pointer}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem;border-bottom:1px solid #d5dcde}small{color:#475963}form{display:inline-block;margin-right:1rem}</style><h1>60일 무주문 판매글 정리</h1>'+
  (entry?'<p>'+esc(entry.month)+' 입고 · 판매글 '+entry.rows.length+'건</p>':'<p>OPS 발주차시 6단계에서 주문 대조 결과를 여세요.</p>')+
  (entry?command('refresh','60일 주문 다시 대조 (송신 없음)',hidden('scope',state.selected)+'<label>주문 기준일 <input type="date" name="cutoff" max="'+period(Date.now()).end+'" value="'+esc(cutoffFor(entry))+'"></label> ',busy || (job && job.status!=='finished')):'')+
  '<p role=status>'+esc(note||job?.note||'')+'</p>'+
  (report?'<p>구매자 주문일 '+esc(report.window.start)+' ~ '+esc(report.window.end)+' · 대조 '+esc(new Date(report.asOf).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}))+'</p><p>'+Object.entries(labels).map(([k,v])=>v+' '+counts[k]+'건').join(' · ')+'</p>':'')+
  (job?'<p>승인한 판매글 '+job.rows.length+'건 중 종료 '+done+'건 · 현재 '+esc(job.now||'—')+'</p>':'')+
  (entry && job?.scope===state.selected && job.status!=='finished'?command('resume','기존 품절·삭제 작업 이어가기',hidden('job',job.id),busy):report&&left.length?command('start','무주문 '+left.length+'건 품절 후 삭제 송신',hidden('scope',state.selected)+hidden('version',entry.version),busy||job&&job.status!=='finished'):'')+
  (rows.length?'<details><summary>판매글별 주문 근거와 송신 결과</summary><table><tr><th>샵플링</th><th>마켓 계정</th><th>마켓 상품번호</th><th>판정</th></tr>'+rows.map(r=>{const rec=state.journal[identity(r)];return '<tr><td>'+esc(r.key)+'</td><td>'+esc(r.mall)+' '+esc(r.account)+'</td><td>'+esc(r.code)+'</td><td>'+esc(rec?.result||labels[r.kind])+'<br><small>'+esc([r.reason,rec?.note,...['stockout','remove','stop'].map(s=>rec?.[s+'Receipt']?.message)].filter(Boolean).join(' · '))+'</small></td></tr>';}).join('')+'</table></details>':'')+'</html>';
}
async function update(entry) {
  entry.version='';save();
  const report=await readReport(entry.rows,entry.replacements,cutoffFor(entry));
  entry.version=digest([entry.month,report.window,report.asOf,report.rows.map(r=>[identity(r),r.kind])]);
  entry.report=report;save();return report;
}
async function execute(job) {
  const entry=state.scopes[job.scope];
  let cache,expires=0;
  const eligible=async row=>{
    if(Date.now()>=expires) {
      const report=await update(entry);
      cache=new Set(report.rows.filter(r=>r.kind==='ready').map(identity));
      // Each A21 step also checks the live listing. The historical window is fixed for this run.
      expires=Date.now()+(cutoffFor(entry)?3600000:60000);
    }
    return cache.has(identity(row));
  };
  await runBatch(job,{eligible,journal:state.journal,save,driver:(r,s)=>makeDriver(r,save,s)});
  job.status=job.rows.every(r=>Boolean(state.journal[identity(r)]?.result))?'finished':'paused';
  job.note=job.status==='finished'?'승인한 판매글 처리 종료':'주문 또는 연동 증빙을 재확인하세요.';save();
}
function startWork(fn) {
  if(busy)throw Error('이미 작업 중입니다.');
  busy=true;note='대조·처리 중';
  Promise.resolve().then(fn).then(()=>{note='조회·처리 종료';}).catch(e=>{note=e.message;
    if(state.job?.status==='running'){state.job.status='paused';state.job.note=note;save();}}).finally(()=>{busy=false;});
}
async function body(req) {
  let size=0,chunks=[];for await(const part of req){size+=part.length;if(size>6e6)throw Error('요청 크기 초과');chunks.push(part);}
  return new URLSearchParams(Buffer.concat(chunks).toString());
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const send=(n,data)=>{res.writeHead(n,{'Content-Type':'text/html;charset=utf-8'});res.end(data);};
  try {
    if(req.headers.host!==new URL(base).host) return send(403,'잘못된 호스트');
    if(req.method==='GET'&&req.url==='/')return send(200,page());
    if(req.method!=='POST')return send(404,'요청 없음');
    const path=req.url,from=req.headers.origin;
    if(from!==(path==='/review/60'?ops:base))return send(403,'현재 작업표에서 실행하세요.');
    const params=await body(req);
    if(path==='/review/60'){
      if(busy || state.job && state.job.status!=='finished')throw Error('기존 작업을 먼저 확인하세요.');
      const data=JSON.parse(params.get('scope'));
      if(typeof data.draftId!=='string'||data.draftId.length>180||!/^\d{4}-(0[1-9]|1[012])$/.test(data.month))throw Error('발주차시 확인 필요');
      const rows=scopeRows(data.rows),id=digest([data.draftId,data.month,rows.map(identity).sort()]);
      if(!Array.isArray(data.replacements))throw Error('OPS 화면을 새로고침하고 이전 상품번호를 함께 대조하세요.');
      state.scopes[id]||={rows,draftId:data.draftId,month:data.month};
      state.scopes[id].replacements=data.replacements;state.selected=id;save();
      startWork(()=>update(current()));
    } else {
      if(params.get('token')!==token || busy)throw Error('현재 화면을 새로고침하세요.');
      const entry=current();
      if(path==='/resume' && state.job?.id===params.get('job') && state.job.scope===state.selected && state.job.status!=='finished'){state.job.status='running';save();startWork(()=>execute(state.job));}
      else if(entry && params.get('scope')===state.selected && path==='/refresh' && (!state.job||state.job.status==='finished')){
        const cutoff=params.get('cutoff')??cutoffFor(entry);period(Date.now(),cutoff);
        state.cutoffs||={};state.cutoffs[cycleKey(entry)]=cutoff;
        startWork(()=>update(entry));
      }
      else if(entry && path==='/start' && activeReport(entry) && state.selected===params.get('scope') && entry.version && entry.version===params.get('version') && (!state.job||state.job.status==='finished')){
        const rows=entry.report.rows.filter(r=>r.kind==='ready'&&!state.journal[identity(r)]?.result);
        if(!rows.length)throw Error('주문 0건으로 확인된 판매글이 없습니다.');
        state.job={id:randomBytes(16).toString('hex'),scope:state.selected,rows,status:'running',now:''};save();
        startWork(()=>execute(state.job));
      } else throw Error('현재 실행 가능한 작업을 확인하세요.');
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
setInterval(checkOrderCollection,60000).unref();
server.listen(18653,'127.0.0.1',checkOrderCollection);
