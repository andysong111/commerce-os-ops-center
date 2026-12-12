import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {server} from '../local-agent/order-retirement/server.cjs';
import {attachPriceEvidence,retainPastObservation} from '../local-agent/order-retirement/price-evidence.cjs';
const link={id:'11',key:'17',mall:'SMALL_00001',account:'a',code:'STORE1'};
const sample={mall_key:link.mall,mall_login_id:'a',mall_prod_key:'STORE1',prod_id:'17',opt_id:'22',mall_ord_dt:'20261212235959',ord_status:'배송완료',mall_unit_price:'3500'};
const build=(orders,links=[link])=>attachPriceEvidence({window:{start:'2026-10-13',end:'2026-12-11'},asOf:'2026-12-12T15:00:00Z',rows:[{...link,kind:'keep'}]},orders,[{goods_key:'17',sale_status:'Z'}],links).rows[0];
test('기준일 후 발송 주문도 보호하고 과거 주문단가는 현재 판매가로 승격하지 않는다',()=>{
 const row=build([sample,{...sample,mall_ord_dt:'20261012'},{...sample,mall_login_id:'b'},{...sample,ord_status:'취소완료'},{...sample,mall_unit_price:'0'}]);
 assert.equal(row.kind,'keep');assert.deepEqual(row.evidence.samples,[{goods:'17',option:'22',date:'20261212',rate:3500}]);assert.match(row.evidence.master,/삭제/);assert.match(row.evidence.orderSummary,/현재 마켓가 확인 필요/);
});
test('중복 판매글·상품코드 재배정·현재 연결 상실은 주문단가 근거에서 제외한다',()=>{
 for(const links of [[link,{...link,id:'12'}],[{...link,key:'18'}],[]])assert.equal(build([sample],links).evidence.samples.length,0);
 assert.equal(build([{...sample,prod_id:'18'}]).evidence.samples.length,0);
});
test('주문 보호 판매글과 원장을 공유하는 무주문 판매글을 표시한다',()=>{
 const other={...link,id:'12',code:'STORE2'};
 const report={window:{start:'2026-10-13'},asOf:'2026-12-12T15:00:00Z',rows:[{...link,kind:'keep'},{...other,kind:'ready'}]};
 attachPriceEvidence(report,[],[],[link,other]);
 assert.equal(report.rows[1].evidence.sharedProtection,true);
});
test('연동 조회가 비었을 때 이전 확인 날짜를 보존하고 새 계정으로 옮기지 않는다',()=>{
 const old=build([sample]), today=build([],[]),other={...build([],[]),account:'other'};
 const report={rows:[today,other],asOf:'2026-12-13T01:00:00Z'};
 retainPastObservation(report,{rows:[old],asOf:'2026-12-12T01:00:00Z'});
 assert.equal(today.evidence.exact,false);assert.equal(today.evidence.lastObservation.at,'2026-12-12T01:00:00Z');
 assert.equal(other.evidence.lastObservation,undefined);
});
test('발주차시 조회 화면에서 예전 삭제 실행·재개 요청을 차단한다',async t=>{
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 async function request(path,method){
   const reply=await new Promise((resolve,reject)=>{
     const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{Host:'127.0.0.1:18654'}},resolve);
     req.on('error',reject);req.end();
   });
   let html='';for await(const part of reply)html+=part;
   return {html,status:reply.statusCode,version:reply.headers['x-commerce-review']};
 }
 const page=await request('/','GET');
 assert.equal(page.status,200);assert.equal(page.version,'price-recovery-readonly-v1');
 assert.doesNotMatch(page.html,/action="\/(start|resume)"/);
 for(const path of ['/start','/resume'])assert.equal((await request(path,'POST')).status,410);
});
