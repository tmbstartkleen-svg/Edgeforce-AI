export type PersonnelReview={ok:false;reason:string}|{ok:true;status:'LOCAL_REFERENCE_ONLY';rosterRecords:number;playerGameRows:number;played:number;dnp:number;unknown:number;injuryRecords:number;latestReceiptAt:string|null;calibrationEligible:false;executionEligible:false;brier:null;roi:null};
export function reviewPersonnel(archive:unknown):PersonnelReview;
