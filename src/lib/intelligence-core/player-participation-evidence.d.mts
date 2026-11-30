export type Participation='PLAYED'|'DNP'|'UNKNOWN';
export function participationEvidence(raw:unknown,minutes:unknown):Participation;
export function indexParticipation(rows:{sport:string;team:string;eventId:string;athleteId:string;participation?:Participation}[]):(sport:string,team:string,eventId:string,athleteId:string)=>Participation;
