export type CanonicalFixture={sport:string;leagueId:string;eventId:string;homeId:string;awayId:string;neutral:boolean;startAt:string};
export function projectScoreboardFixture(event:unknown,sport:string):CanonicalFixture|null;
export function buildFixtureIdentityEvidence(event:unknown,catalogSport:string,options?:{allowMissingEplVenue?:boolean}):unknown;
export function readArchivedFixtureEvidence(row:unknown,registrations:unknown[],options?:{now?:number;maxAgeMs?:number}):{ok:boolean;reason:string;fixture:CanonicalFixture|null;payloadIntegrityVerified:boolean;sourceAuthenticityCertified:false;settlementEquivalenceCertified:false;fixtureEvidenceSha256?:string;sourceId?:string;upstreamId?:string;collectionTime?:string};

export function buildBasketballScoreEvidence(event:unknown,sport:string):unknown;
