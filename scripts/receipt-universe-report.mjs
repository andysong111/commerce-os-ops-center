export function receiptUniverseHtml(stats, rows, issues, links) {
  const data = JSON.stringify({ stats, rows, issues, links }).replaceAll(
    "<",
    "\\u003c",
  );
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>11월 실입고 전수 대조</title><style>body{background:#f1f6f7;color:#182d39;font:15px/1.6 system-ui,sans-serif;margin:0}main{max-width:1120px;margin:40px auto;padding:28px;background:white;border:1px solid #c5d7da;border-radius:12px}h1{margin:0}button,input,select{font:inherit;padding:8px 12px;border-radius:5px;border:1px solid #aec3ca}button{background:#086a78;color:white;cursor:pointer}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px;border-bottom:1px solid #d9e3e6}th{background:#f0f6f6}section{overflow-x:auto}small{color:#496374}a{color:#07596e}input{width:min(380px,90%)}#browse{margin-top:24px}#rows td{white-space:nowrap}</style>
<main><h1>11월 실입고 전수 대조</h1><p>11월 4일 발주차시의 입고전표, 샵플링 등록 원장, 마켓 연동번호와 송신 영수증을 조회 당시 자료로 대조합니다.</p>
<button id="check">11월 실입고 전체 대조 테스트</button> <small>조회 전용 · 실제 송신 0건</small><p id="status" role="status"></p>
<div id="review" hidden><table><thead><tr><th>대조 항목</th><th>조회 결과</th></tr></thead><tbody id="summary"></tbody></table>
<div id="browse"><label>조회할 표 <select id="category"><option>마켓 계정별 가격·판매중</option><option>입고전표와 상품 연결 차이</option><option>상품번호로 재조회한 전체 마켓 연동</option></select></label>
<input id="query" placeholder="B코드, 상품번호, 계정, 확인 사유" aria-label="검증 결과 검색"><p id="count"></p></div>
<section><table><thead id="columns"></thead><tbody id="rows"></tbody></table></section><button id="previous">이전</button> <button id="next">다음</button><p>전체 결과 <a href="계정별-가격-판매중-대조.csv">계정별 가격·판매중 CSV</a> · <a href="입고전표-상품연결-차이.csv">상품 연결 차이 CSV</a> · <a href="현재-샵플링-연동.csv">마켓 연동 CSV</a></p></div></main>
<script type="application/json" id="audit">${data}</script><script>
const get=id=>document.getElementById(id), {stats:s,rows,issues,links}=JSON.parse(get('audit').textContent);
function line(values,tag='td'){const tr=document.createElement('tr');for(const value of values){const c=document.createElement(tag);c.textContent=value??'—';tr.append(c)}return tr}
let page=0;
function draw(){const i=get('category').selectedIndex,q=get('query').value.trim().toLowerCase();
const all=i===0?rows:i===1?issues.map(r=>[r.barcode,r.goodsKey,r.optionId,r.reason]):links;
const filtered=all.filter(r=>!q||r.some(x=>String(x??'').toLowerCase().includes(q)));
const cols=i===0?['B코드','상품번호','마켓 · 계정','마켓 상품번호','정책가','당시 저장가','당시 마켓가','기존 판매중 / 옵션 / 가격','후속 가격 영수증','확인 내용']:i===1?['B코드','상품번호','옵션번호','확인 내용']:['상품번호','연동번호','마켓','계정','마켓 상품번호','기존 기록','처리 구분'];
get('columns').replaceChildren(line(cols,'th')); const start=page*50;
get('rows').replaceChildren(...filtered.slice(start,start+50).map(r=>line(i===0?[r[0],r[1],r[4]+' · '+r[5],r[6],r[12],r[13],r[15],[r[8],r[9],r[10]].join(' / '),r[19],r[25]]:r)));
get('count').textContent='검색 '+filtered.length.toLocaleString()+'행 · '+(filtered.length?start+1:0)+'~'+Math.min(start+50,filtered.length)+'행';
get('previous').disabled=!page;get('next').disabled=start+50>=filtered.length;}
get('check').onclick=()=>{const ids=new Set(links.map(l=>l[1])),b=new Set(rows.map(r=>r[0]));
if(ids.size!==s.liveLinks||b.size!==s.voucherCodes){get('status').textContent='자료 건수가 검증 기록과 다릅니다.';return;}
get('summary').replaceChildren(...[['11월 실입고',b.size+' B코드 · '+s.receivedUnits.toLocaleString()+'개'],['등록일 전체 조회',s.first+' ~ '+s.last+' · '+s.intervals+'구간 · '+s.catalogGoods.toLocaleString()+'개 상품'],['상품번호로 직접 조회',s.directGoods+'개 요청 · '+s.returnedGoods+'개 회신 · '+(s.directGoods-s.returnedGoods)+'개 원장 미확인'],['현재 마켓 계정 연동',ids.size.toLocaleString()+'건'],['원래 가격 후보와 상품·옵션 연결 차이',s.worksheetsMissing+'개 상품번호'],['후속 가격 송신 원본과 연결된 상품',s.correctionMatched+'개'],['후속 마켓 기본가 조회 근거',s.baseReadbacks+'개 계정 연동']].map(r=>line(r)));
get('status').textContent='11월 전표 전체 대조 완료 · 가격·판매상태 미확인 행은 아래에서 확인하세요.';get('review').hidden=false;page=0;draw()};
get('category').onchange=get('query').oninput=()=>{page=0;draw()};get('previous').onclick=()=>{page--;draw()};get('next').onclick=()=>{page++;draw()};
</script></html>`;
}
