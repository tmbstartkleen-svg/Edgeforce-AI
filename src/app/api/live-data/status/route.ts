import {sourceAvailability} from '@/lib/intelligence-core/live-source-policy.mjs';
import {ingestOdds} from '@/lib/providers/ingest';
import {configuredProviders} from '@/lib/providers/config';
import {auditMarketBatch} from '@/lib/dataQuality';
import {RELEASE} from '@/lib/releaseManifest';
import {fetchFanDuelOddsPulse} from '@/lib/providers/fanLineWire';
import {evaluatePulseEvidence} from '@/lib/pulseEvidence';
import {buildObservedOddsSnapshot,mergeObservedOddsSnapshots} from '@/lib/observedOdds';
import {readCachedLiveScoreMesh} from '@/lib/liveScoreMesh';

export const dynamic='force-dynamic';

export async function GET(req:Request){
 const url=new URL(req.url);
 const requireLive=url.searchParams.get('requireLive')==='1'||url.searchParams.get('requireLive')==='true';
 const requireUsable=url.searchParams.get('requireUsable')==='1'||url.searchParams.get('requireUsable')==='true';
 const requestedStoredAge=Number(url.searchParams.get('maxStoredAgeMin'));
 const storedReuseMaxAgeMin=Number.isFinite(requestedStoredAge)&&requestedStoredAge>0?requestedStoredAge:undefined;
 try{
  const [ingestion,pulse]=await Promise.all([
   ingestOdds({forceLive:requireLive,storedReuseMaxAgeMin}),
   fetchFanDuelOddsPulse().catch(()=>null)
  ]);
  const oddsProviders=configuredProviders('ODDS');
  const audit=auditMarketBatch(ingestion.markets);
  const sports=[...new Set(ingestion.markets.map(x=>x.sport))].sort();
  const pulseEvidence=evaluatePulseEvidence(pulse);
  const pulseRows=pulseEvidence.rows;
  const pulsePriceCount=pulseEvidence.priceCount;
  const pulseUsable=pulseEvidence.usable;
  // Reuse this isolate's existing observations; status inspection adds no score requests.
  const cachedScores=readCachedLiveScoreMesh();
  const observedOdds=mergeObservedOddsSnapshots([buildObservedOddsSnapshot(ingestion.referenceMarkets||[]),cachedScores.observedOdds]);
  const publishedAt=Date.now();
  const priceReview=ingestion.readPriceReview?.(publishedAt)??ingestion.priceReview;
  const priceReviewAvailable=Boolean(priceReview?.corroboratedMarkets);
  const availability=sourceAvailability({source:ingestion.source,marketCount:ingestion.markets.length,referenceCount:observedOdds.referenceCount,pulseUsable:pulseUsable||priceReviewAvailable});
  const usable=availability.normalizedMarketsAvailable||availability.observationsAvailable;
  const effectiveSource=ingestion.source==='unavailable'&&pulseUsable?'pulse':ingestion.source;
  return Response.json({
   ok:true,
   connected:ingestion.source==='live'||pulseUsable,
   usable,
   productionRealDataOnly:(process.env.DEPLOYMENT_ENV||process.env.VERCEL_ENV)==='production'&&process.env.ALLOW_DEMO_DATA!=='true',
   build:RELEASE.build,
   version:RELEASE.appVersion,
   modelVersion:RELEASE.modelVersion,
   source:effectiveSource,
   providerId:ingestion.providerId||null,
   providerName:ingestion.providerName||null,
   providerMode:ingestion.mode,
   providerDegraded:ingestion.degraded,
   targetBook:ingestion.targetBook,
   configuredOddsProviders:oddsProviders.length,
   providerCoverage:(ingestion.providerPanel||[]).map(x=>{
    const attempt=(ingestion.attempts||[]).find(a=>a.providerId===x.providerId);
    return {
     providerId:x.providerId,
     providerName:x.providerName,
     bookmaker:x.bookmaker,
     acceptedMarkets:x.acceptedMarkets,
     reviewBookMarkets:attempt?.reviewBookMarkets??0,
     observedReferenceMarkets:x.observedReferenceMarkets||0,
     sports:x.sports||[],
     sportCounts:x.sportCounts||{},
     playerPropRows:x.playerPropRows||0,
     teamMarketRows:x.teamMarketRows||0,
     qualityGrade:x.qualityGrade,
     latencyMs:x.latencyMs,
     ok:attempt?.ok??null,
     skipped:attempt?.skipped??false,
     error:attempt?.error??null,
     circuitState:attempt?.circuitState??null,
     diagnostics:attempt?.diagnostics??null
    };
   }),
   credentialConfigured:Boolean(process.env.THE_ODDS_API_KEY)||oddsProviders.some(x=>Boolean(x.apiKey)),
   marketCount:ingestion.markets.length,
   priceReview,
   priceReviewAvailable,
   observedReferenceCount:observedOdds.referenceCount,
   ...availability,
   observedOdds,
   pulseMarketRows:pulseRows.length,
   pulsePriceCount,
   pulseFresh:pulseEvidence.fresh,
   pulseAgeMs:pulseEvidence.ageMs,
   persistedReuseAgeMin:ingestion.reuseAgeMin??null,
   sports,
   quality:audit,
   warnings:[
    ...ingestion.warnings,
    ...(pulseUsable&&ingestion.source==='unavailable'
      ?['Full normalized odds are unavailable; serving a fresh real FanDuel pulse as quota continuity']
      :[])
   ],
   attempts:ingestion.attempts,
   generatedAt:new Date(publishedAt).toISOString(),
  },{status:(requireLive&&ingestion.source!=='live')||(requireUsable&&!usable)||(ingestion.source==='unavailable'&&!pulseUsable&&!priceReviewAvailable)?503:200,headers:{'Cache-Control':'no-store'}});
 }catch(error){
  console.error('live-data-status failed',error);
  return Response.json({
   ok:false,
   connected:false,
   usable:false,
   build:RELEASE.build,
   version:RELEASE.appVersion,
   modelVersion:RELEASE.modelVersion,
   reason:'provider-ingestion-exception',
   errorType:error instanceof Error?error.name:'UnknownError',
   generatedAt:new Date().toISOString()
  },{status:500,headers:{'Cache-Control':'no-store'}});
 }
}
