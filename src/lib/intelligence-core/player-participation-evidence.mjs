/** Absence is an explicit source observation, never a missing box-score row. */
export function participationEvidence(raw,minutes){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return 'UNKNOWN';
 const absent=raw.didNotPlay===true||raw.dnp===true;
 const played=raw.didPlay===true||raw.played===true||typeof minutes==='number'&&Number.isFinite(minutes)&&minutes>0;
 if(absent&&played)return 'UNKNOWN';
 if(absent)return 'DNP';
 if(played)return 'PLAYED';
 return 'UNKNOWN';
}
export function indexParticipation(rows){
 const index=new Map();
 for(const row of rows){
  if(!row||![row.sport,row.team,row.eventId,row.athleteId].every(x=>typeof x==='string'&&x.trim()))continue;
  const key=JSON.stringify([row.sport,row.team,row.eventId,row.athleteId]);
  const state=row.participation==='PLAYED'||row.participation==='DNP'?row.participation:'UNKNOWN';
  // Conflicting or incomplete repeated records are never resolved by row order.
  if(index.has(key)&&index.get(key)!==state)index.set(key,'UNKNOWN');else if(!index.has(key))index.set(key,state);
 }
 return (sport,team,eventId,athleteId)=>index.get(JSON.stringify([sport,team,eventId,athleteId]))??'UNKNOWN';
}
