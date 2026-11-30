/** Historical context for research, never an authenticated availability or fatigue report. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const DAY=86400000;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const HALF_LIFE=Object.freeze({nfl:120,ncaaf:120,nba:60,ncaab:90,wnba:90,mlb:45,nhl:60,tennis:120,'table-tennis':45,mma:365});
export function historyHalfLifeDays(sport){return Object.hasOwn(HALF_LIFE,sport)?HALF_LIFE[sport]:90;}
export function historyWeight(completedAt,cutoff,sport){
 const t=time(completedAt);
 if(!Number.isFinite(cutoff)||!Number.isFinite(t)||t>cutoff)return 0;
 // Nonzero floor retains sparse old examples without treating them as equally recent.
 return Math.max(.005,Math.exp(-Math.LN2*(cutoff-t)/DAY/historyHalfLifeDays(sport)));
}
export function weightedMean(rows,value,weight){
 let s=0,w=0;
 for(const row of rows){const v=value(row),n=weight(row);if(!Number.isFinite(v)||!Number.isFinite(n)||n<=0)continue;s+=v*n;w+=n;}
 return w>0?s/w:null;
}
/** Input rows must already have passed the sport's source and result gates.
 * The ordering is source receipt time, not assumed event completion.
 * Same-time batches share the pre-batch ratings and cannot favor row order.
 */
export function describeIndependentForm(rows,{sport,cutoff,targetStart,participantA,participantB}={}){
 const ratings=new Map(),appearances=new Map(),opponents=new Map();
 const initial=1500,k=24;
 const get=p=>ratings.get(p)??initial;
 const eligible=rows.filter(r=>r&&typeof r.a==='string'&&typeof r.b==='string'&&r.a!==r.b&&[0,.5,1].includes(r.resultA)&&Number.isFinite(time(r.completedAt))&&Number.isFinite(time(r.observedAt))&&time(r.completedAt)<=time(r.observedAt)&&time(r.observedAt)<=cutoff)
  .slice().sort((a,b)=>time(a.observedAt)-time(b.observedAt)||String(a.eventId).localeCompare(String(b.eventId)));
 for(let i=0;i<eligible.length;){
  const t=time(eligible[i].observedAt),delta=new Map();let j=i;
  while(j<eligible.length&&time(eligible[j].observedAt)===t){
   const row=eligible[j++],a=get(row.a),b=get(row.b);
   const expected=1/(1+10**((b-a)/400));
   const d=k*historyWeight(row.completedAt,cutoff,sport)*(row.resultA-expected);
   delta.set(row.a,(delta.get(row.a)??0)+d);delta.set(row.b,(delta.get(row.b)??0)-d);
   for(const [p,opp,actual] of [[row.a,b,row.resultA],[row.b,a,1-row.resultA]]){
    const list=appearances.get(p)??[];list.push({completedAt:row.completedAt,result:actual,opponentRating:opp,eventId:row.eventId});appearances.set(p,list);
    const os=opponents.get(p)??[];os.push(opp);opponents.set(p,os);
   }
  }
  for(const [p,d] of delta)ratings.set(p,get(p)+d);
  i=j;
 }
 function summary(p){
  const list=(appearances.get(p)??[]).slice().sort((a,b)=>time(b.completedAt)-time(a.completedAt)||String(a.eventId).localeCompare(String(b.eventId)));
  const recent=list.slice(0,5);
  const last=list[0]?.completedAt??null;
  return {ratedGames:list.length,rating:get(p),opponentRatingMean:weightedMean(list,r=>r.opponentRating,r=>historyWeight(r.completedAt,cutoff,sport)),lastFiveCount:recent.length,lastFiveResultRate:recent.length?recent.reduce((s,r)=>s+r.result,0)/recent.length:null,lastRecordedCompletion:last,hoursSinceRecordedCompletion:last&&Number.isFinite(targetStart)&&targetStart>=time(last)?(targetStart-time(last))/3600000:null,completeScheduleVerified:false};
 }
 const a=summary(participantA),b=summary(participantB);
 return {halfLifeDays:historyHalfLifeDays(sport),ratingMethod:'RECEIPT_ORDER_DECAYED_ELO_V1',ratingDifference:a.rating-b.rating,participantA:a,participantB:b,availabilityApplied:false,restAdjustmentApplied:false,sourceAuthenticityCertified:false};
}
