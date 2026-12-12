import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {review,collectionRecords,period,sameWindow}=require('../local-agent/order-retirement/review.cjs');
const {retireOne}=require('../local-agent/order-retirement/executor.cjs');
const {collectionEvent,collectionStatus}=require('../local-agent/order-retirement/collection-event.cjs');
const row={id:'101',key:'123',mall:'SMALL_00001',account:'seller',code:'P1'};
const target={id:row.id,key:row.key,mall:'옥션',mallKey:row.mall,account:row.account,mallCode:row.code};
const order={mall_key:row.mall,mall_login_id:row.account,mall_prod_key:row.code,prod_id:row.key,mall_ord_dt:'20261014000100'};
const now=Date.parse('2026-12-12T13:05:00+09:00');
const status=(text='26.12.12 13:00:00 / [정상] / owner')=>collectionRecords([{market:'옥션',account:row.account,receipt:text}]);
test('동일 차시 대조 갱신은 당일 주문수집 완료 기록에서만 시작',()=>{
  const st={date:'20261212',mode:'execute',stages:{COLLECT_ORDER_CLAIM_QNA:{status:'succeeded',result:{executed:true,jobs:[{key:'orders',settled:true,submittedAt:now-60000}]}}}};
  assert.ok(collectionEvent(st,now));assert.equal(collectionEvent({...st,date:'20261211'},now),'');
  assert.equal(collectionEvent({...st,mode:'preview'},now),'');
  st.stages.COLLECT_ORDER_CLAIM_QNA.result.jobs[0].key='questions';assert.equal(collectionEvent(st,now),'');
});
const classify=(overrides={})=>review({scope:[row],orders:[],links:[row],recoveries:[],collections:status(),names:{[row.mall]:'옥션'},now,...overrides}).rows[0].kind;
test('주문일 경계, 샵플링 코드 재배정, 취소 접수, 계정 격리',()=>{
  assert.equal(classify(),'ready');
  assert.equal(classify({orders:[{...order,prod_id:'345',ord_status:'취소접수'}]}),'keep');
  assert.equal(classify({orders:[{...order,mall_ord_dt:'20261013235959',i_dt:'20261014'}]}),'ready');
  assert.equal(classify({orders:[{...order,mall_login_id:'other'}]}),'ready');
  assert.equal(classify({orders:[{...order,mall_ord_dt:''}]}),'keep');
  assert.equal(classify({orders:[{...order,mall_prod_key:'another'}]}),'hold');
  assert.equal(classify({orders:[{...order,mall_login_id:''}]}),'hold');
});
test('이전 마켓 상품번호에 주문이 있거나 마켓 수집·연동 증거가 불완전하면 제외',()=>{
  const old={...target,id:'99',mallCode:'OLD'};
  assert.equal(classify({recoveries:[{target:old,newLink:target}],orders:[{...order,mall_prod_key:'OLD'}]}),'keep');
  assert.equal(classify({collections:status('26.12.11 13:00:00 / [정상] / owner')}),'refresh');
  assert.equal(classify({collections:status('26.12.12 13:00:00 / [실패] / owner')}),'hold');
  assert.equal(classify({links:[row,{...row,id:'102'}]}),'hold');
  assert.equal(classify({links:[]}),'hold');
});
test('기준일 12월 11일 포함 60일 · 계정 수집 영수증과 구매일 경계',()=>{
  const cutoff='2026-12-11', prior=status('26.12.11 12:46:53 / [정상]'), opts={cutoff,collections:prior};
  assert.deepEqual(period(now,cutoff),{start:'2026-10-13',end:'2026-12-11'});
  assert.throws(()=>period(now,'2026-12-13'));assert.throws(()=>period(now,'2026-11-31'));
  assert.equal(classify(opts),'ready');
  assert.equal(classify({...opts,orders:[{...order,mall_ord_dt:'20261012235959'}]}),'ready');
  for(const d of ['20261013000000','20261211235959','20261212000101']) {
    assert.equal(classify({...opts,orders:[{...order,mall_ord_dt:d,i_dt:'20261212'}]}),'keep');
  }
  assert.equal(classify({...opts,collections:status('26.12.10 17:00:00 / [정상]')}),'refresh');
  assert.equal(classify({...opts,collections:status('26.12.11 17:00:00 / [실패]')}),'hold');
  assert.equal(classify({collections:prior}),'refresh');
  assert.equal(sameWindow({window:{start:'2026-11-13',end:'2026-12-12'}},period(now,cutoff)),false);
  assert.equal(sameWindow({window:period(now,cutoff)},period(now,cutoff)),true);
});
test('마켓에 없는 기존 판매글은 원래 종료 결과와 다른 새 판매글이 모두 일치할 때만 중복 제외',()=>{
  const next={...target,id:'102',mallCode:'NEW'},present={...row,id:'102',code:'NEW'};
  const h={phase:'done',target,newLink:next,rotation:{receiptHash:'abc'},removeReceipt:{...target,stage:'remove',ok:true,outcome:'failure',absent:true,popup:'p',frame:'f',result:'r'}};
  assert.equal(classify({recoveries:[h],links:[row,present]}),'retired');
  assert.equal(classify({recoveries:[h]}),'hold');
  assert.equal(classify({recoveries:[{...h,removeReceipt:{...h.removeReceipt,account:'different'}}],links:[row,present]}),'hold');
});
function fake({refused=[],lost}={}) {
  const calls=[],session={tabs:{}};
  return {calls,session,driver:{lookup:async()=>({identities:[target]}),statusPrep:async(s)=>{session.tabs[s]=s+'popup';},
    send:async s=>{calls.push(s);},evidence:async s=>{
      if(lost?.stage===s){delete lost.stage;throw Error('원래 결과창 대기');}
      const ok=!refused.includes(s);
      return {...target,stage:s,outcome:ok?'success':'failure',ok,message:ok?'성공':'거절 사유',popup:session.tabs[s],result:'result',frame:'frame'};
    }}};
}
const go=(r,f,eligible=async()=>true)=>retireOne(row,r,f.driver,async()=>{},eligible,f.session);
test('품절 거절도 기록하고 삭제 거절일 때만 판매중지하며 재등록하지 않음',async()=>{
  const r={},f=fake({refused:['stockout','remove']});await go(r,f);
  assert.deepEqual(f.calls,['stockout','remove','stop']);assert.equal(r.stockoutReceipt.ok,false);
  assert.equal(r.result,'삭제 거절 · 판매중지 완료');
  await go(r,f);assert.equal(f.calls.length,3);
});
test('삭제 응답 유실 후 원래 팝업 결과만 확인하고 주문 유입 시 새 송신 차단',async()=>{
  const r={},f=fake({lost:{stage:'remove'}});await assert.rejects(go(r,f));
  assert.equal(r.pending,'remove');await go(r,f);assert.deepEqual(f.calls,['stockout','remove']);
  const f2=fake();await assert.rejects(go({},f2,async()=>false));assert.deepEqual(f2.calls,[]);
  const f3=fake();let times=0;await assert.rejects(go({},f3,async()=>++times===1));assert.deepEqual(f3.calls,['stockout']);
});

test('주문수집 후 이미 열려 있던 이전 화면 대신 새 화면의 계정 결과를 대조',async()=>{
  const url='https://kt.shopling.co.kr/order/ord_gather.phtml', closed=[];
  const c={targets:new Map([['old',{type:'page',url,targetId:'old'}]]),
    open:async(u,bg)=>{assert.equal(u,url);assert.equal(bg,true);return 'fresh';},
    eval:async id=>{assert.equal(id,'fresh');return [{market:'옥션',account:'seller',receipt:'26.12.12 13:00:00 / [정상]'}];},
    close:async id=>{closed.push(id);}};
  const wait=async fn=>fn();
  assert.deepEqual(await collectionStatus(c,wait),status());
  assert.deepEqual(closed,['fresh']);
  c.targets.set('login',{type:'page',url:'https://kt.shopling.co.kr/login.phtml'});
  c.eval=async()=>({login:true});
  await assert.rejects(collectionStatus(c,wait),/로그인/);
  assert.deepEqual(closed,['fresh','fresh']);
});
