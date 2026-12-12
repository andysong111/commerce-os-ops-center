'use strict';
const {period,collectionRecords}=require('./review.cjs');
function collectionEvent(checkpoint,now=Date.now()) {
  const date=period(now).end.replaceAll('-','');
  const stage=checkpoint?.stages?.COLLECT_ORDER_CLAIM_QNA,result=stage?.result;
  if(checkpoint?.mode!=='execute'||checkpoint.date!==date||stage?.status!=='succeeded'||result?.executed!==true)return '';
  const job=result.jobs?.find(j=>j.key==='orders'&&j.settled===true);
  if(!job?.submittedAt || !Number.isSafeInteger(job.submittedAt) || job.submittedAt>now || period(job.submittedAt).end!==period(now).end)return '';
  return date+'-'+job.submittedAt;
}
async function collectionStatus(c,wait) {
  const url='https://kt.shopling.co.kr/order/ord_gather.phtml';
  // A B1 tab left open before the daily collection still displays yesterday's receipt.
  const loginOpen=[...c.targets.values()].some(t=>t.type==='page' && t.url?.split('?')[0]==='https://kt.shopling.co.kr/login.phtml');
  const tab=await c.open(url,true);
  let loginRequired=false;
  try {
    const getRows=()=> {
      if(document.readyState!=='complete')return null;
      if(location.pathname==='/login.phtml')return {login:true};
      if(location.origin!=='https://kt.shopling.co.kr'||location.pathname!=='/order/ord_gather.phtml')return null;
      if(!document.body.innerText.includes('주문수집시 발주처리여부'))return null;
      return [...document.querySelectorAll('tr')].filter(r=>/^\d+$/.test(r.cells[0]?.innerText.trim()) && r.cells.length>=8 && r.querySelector('input[type=checkbox]')).map(r=>({
        market:r.cells[2].innerText.trim(),account:(r.cells[3].title||r.cells[3].innerText).trim(),receipt:r.cells[5].innerText.trim()
      }));
    };
    const rows=await wait(async()=>{const a=await c.eval(tab,'('+getRows.toString()+')()').catch(()=>null);if(a?.login){loginRequired=true;throw Error('업무센터 샵플링 로그인 후 다시 대조하세요.');}return a?.length?a:null;},20000,'전용 Chrome에서 샵플링 주문수집 화면에 로그인하세요.');
    return collectionRecords(rows);
  } finally {if(!loginRequired || loginOpen)await c.close(tab);}
}
module.exports={collectionEvent,collectionStatus};
