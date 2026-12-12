'use strict';
const {period}=require('./review.cjs');
function collectionEvent(checkpoint,now=Date.now()) {
  const date=period(now).end.replaceAll('-','');
  const stage=checkpoint?.stages?.COLLECT_ORDER_CLAIM_QNA,result=stage?.result;
  if(checkpoint?.mode!=='execute'||checkpoint.date!==date||stage?.status!=='succeeded'||result?.executed!==true)return '';
  const job=result.jobs?.find(j=>j.key==='orders'&&j.settled===true);
  if(!job?.submittedAt || !Number.isSafeInteger(job.submittedAt) || job.submittedAt>now || period(job.submittedAt).end!==period(now).end)return '';
  return date+'-'+job.submittedAt;
}
module.exports={collectionEvent};
