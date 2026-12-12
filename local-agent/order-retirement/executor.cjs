'use strict';
const {randomUUID}=require('node:crypto');
const {identity}=require('./review.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const targetOf=r=>({id:r.id,key:r.key,mall:r.mallKey,account:r.account,code:r.mallCode});
function verifyReceipt(stage,t,r,popup) {
  if(!r || r.stage!==stage || !popup || r.popup!==popup || !r.result || !r.frame ||
    identity(targetOf(r))!==identity(targetOf(t)) || !['failure','success'].includes(r.outcome) ||
    (r.ok!== (r.outcome==='success') && !(stage==='remove' && r.ok===true && r.absent===true))) throw Error('원래 송신 결과와 판매글 식별값이 다릅니다.');
}
async function retireOne(row,rec,driver,save,eligible,session) {
  for(const stage of ['stockout','remove','stop']) {
    if(stage==='stop' && rec.removeReceipt?.ok) break;
    if(rec[stage+'Receipt']) continue;
    if(rec.pending && rec.pending!==stage) throw Error('기존 송신 단계 확인 필요');
    if(!rec.pending) {
      const live=await driver.lookup([row.key]);
      const matches=live.identities.filter(r=>identity(targetOf(r))===identity(row));
      if(matches.length!==1) throw Error('현재 마켓 계정·상품번호가 바뀌었습니다.');
      const target=matches[0];
      if(!rec.target) rec.target=target;
      if(identity(targetOf(rec.target))!==identity(targetOf(target))) throw Error('판매글이 변경됐습니다.');
      await driver.statusPrep(stage,rec.target,live);
      if(!(await eligible(row))) throw Error('최신 주문·수집 기록 대조 후 보류');
      rec.pending=stage;
      await save();
      await driver.send(stage,rec.target);
    }
    const receipt=await driver.evidence(stage,rec.target);
    verifyReceipt(stage,rec.target,receipt,session.tabs[stage]);
    rec[stage+'Receipt']=receipt;
    delete rec.pending;
    await save();
  }
  rec.result=rec.removeReceipt?.ok ? (rec.removeReceipt.absent?'이미 삭제됨':'삭제 완료') : rec.stopReceipt?.ok?'삭제 거절 · 판매중지 완료':'판매중지 거절';
  await save();
}
async function runBatch(job,deps) {
  for(const row of job.rows) {
    const key=identity(row), rec=deps.journal[key] ||= {};
    if(rec.result) continue;
    const session=rec.session ||= {};
    session.ticket ||= {id:randomUUID(),secret:randomUUID(),kind:'receipt',key:'no-order-'+row.id,label:'30일 무주문 판매글 '+row.key};
    job.now=row.id;await deps.save();
    let driver,armed=false;
    try {
      if(!rec.pending && !await deps.eligible(row)) {rec.note='주문·계정 기록 재대조 필요';await deps.save();continue;}
      driver=await deps.driver(rec,session);
      for(let attempt=0;attempt<25;attempt++) {
        const lease=await driver.queue('take');
        if(lease.state==='active') break;
        if(lease.state!=='waiting' || attempt===24) throw Error('다른 OPS 작업 종료 대기');
        await wait(1500);
      }
      if((await driver.queue('arm')).state!=='active') throw Error('OPS 대기열 차례 확인 필요');
      armed=true;
      await retireOne(row,rec,driver,deps.save,deps.eligible,session);
      delete rec.note;
    } catch(e) {
      rec.note=String(e.message).slice(0,400);
      if(rec.pending || !armed || rec.stockoutReceipt || rec.removeReceipt) throw e;
    } finally {
      // Pending original popup and ticket must survive process interruption.
      if(driver && armed && !rec.pending) {
        try {await driver.clean(); await driver.queue('leave'); delete session.ticket; await driver.closeOps();}
        finally {driver.disconnect();}
      } else driver?.disconnect();
      await deps.save();
    }
  }
  job.now='';await deps.save();
}
module.exports={verifyReceipt,retireOne,runBatch};
