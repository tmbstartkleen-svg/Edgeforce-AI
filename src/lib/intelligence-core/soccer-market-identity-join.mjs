// Join approved scoreboard fixtures with authorized sportsbook quotes by canonical competition+event IDs.
// All three independent evidence objects must be present; no fuzzy team-name guessing.
const nonempty=x=>typeof x==='string'&&x.trim().length>0;
const key=x=>nonempty(x?.leagueId)&&nonempty(x?.eventId)?JSON.stringify([x.leagueId.trim().toLowerCase(),x.eventId.trim()]):null;
const quoteKey=(provider,book,market)=>[provider,book,market].every(nonempty)?JSON.stringify([provider.trim(),book.trim().toLowerCase(),market.trim()]):null;
// Reject timestamps without an explicit time zone rather than depending on the host's local time.
const validDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x));
const fresh=(x,now,maxAgeMs)=>validDate(x)&&Date.parse(x)<=now&&now-Date.parse(x)<=maxAgeMs;

export function joinAuthorizedSoccerMarkets({markets=[],scores=[],quotes=[],now=Date.now(),maxAgeMs=180000}={}){
 if(![markets,scores,quotes].every(Array.isArray)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<0)
  throw new TypeError('INVALID_SOCCER_JOIN_INPUT');
 const scoreIndex=new Set();
 for(const s of scores){const k=key(s);if(k&&s.sourceApproved===true&&fresh(s.observedAt,now,maxAgeMs))scoreIndex.add(k);}
 const quoteIndex=new Map();
 for(const q of quotes){
  const k=key(q),identifier=quoteKey(q?.providerId,q?.book,q?.marketId);
  if(!k||!identifier||q.licensed!==true||q.providerApproved!==true||!fresh(q.observedAt,now,maxAgeMs))continue;
  const entries=quoteIndex.get(k)||new Set();
  entries.add(identifier);quoteIndex.set(k,entries);
 }
 const results=markets.map(m=>{
  const k=key(m),marketIdentifier=nonempty(m?.id)?m.id.trim():null;
  const identifier=quoteKey(m?.sourceProviderId,m?.sourceBook,marketIdentifier);
  const reason=!k?'MISSING_CANONICAL_FIXTURE_ID':!scoreIndex.has(k)?'NO_FRESH_APPROVED_SCORE':
   !identifier||!quoteIndex.get(k)?.has(identifier)?'NO_FRESH_LICENSED_QUOTE':'VERIFIED_EVIDENCE';
  return {marketId:marketIdentifier,leagueId:m?.leagueId||null,eventId:m?.eventId||null,eligible:reason==='VERIFIED_EVIDENCE',reason};
 });
 return {results,approved:results.filter(x=>x.eligible).length,withheld:results.filter(x=>!x.eligible).length,
  joinsRequireExternalEvidence:true,fullDraftKingsInventoryCertified:false};
}
