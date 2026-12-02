import {backupReadinessRoute} from './d1-backup-readiness';
import {assessSourceFreshness,sourceFreshnessRoute} from './d1-source-freshness-agent';
import {d1CutoverAuditRoute} from './d1-cutover-audit';
import {inspectStorageSteward,storageStewardRoute} from './d1-storage-steward';
import {d1PilotModelHistory} from './d1-pilot-model-history';
import {d1SportsSchemaCoverage} from './d1-sports-schema-coverage';
import {d1PilotMarketRead} from './d1-pilot-market-read';
import {d1PilotReadiness} from './d1-pilot';
import {d1IngestGateway,d1RecentGateway} from './d1-gateway';
import {certifyD1Persistence} from './d1-persistence-cert';
import {d1WorkspaceSummary} from './d1-workspaces';
import {hostedPolymarketProbe} from './polymarket-probe';
import {d1SportsSnapshots} from './d1-sports-snapshots';
import {d1SportsIngest} from './d1-sports-ingest';
import {sportsCoverageEvidence} from './d1-sports-coverage';
import {collectNflScores} from './d1-nfl-score-collector';
import {collectMultiSportScores} from './d1-multi-sport-collector';
import {d1ScoreCoverage} from './d1-score-coverage';
import {d1PilotPlayerHistoryResearch} from './d1-pilot-player-history-research';
import {d1PilotPlayerDirectory} from './d1-pilot-player-directory';
import {d1PilotMlbHistory} from './d1-pilot-mlb-history';
import {d1PilotCricketHistory} from './d1-pilot-cricket-history';
import {d1PilotCalibration} from './d1-pilot-calibration';
import {d1PilotProspective} from './d1-pilot-prospective';
import {d1PilotSoccerIntelligence} from './d1-pilot-soccer-intelligence';
import {d1PilotSourceHealth} from './d1-pilot-source-health';
import {playerIntelligenceAsset} from './player-intelligence-dashboard';
type Env={CRON_SECRET?:string;INGEST_SECRET?:string;INTELLIGENCE_D1_WRITE_ENABLED?:string;SPORTS_D1_WRITE_ENABLED?:string;SPORTS_SCORE_COLLECT_ENABLED?:string;STORAGE_STEWARD_SCHEDULE_ENABLED?:string;SOURCE_FRESHNESS_SCHEDULE_ENABLED?:string;INTELLIGENCE_DB?:any};
export default {
 async scheduled(_event:unknown,env:Env,ctx:{waitUntil(promise:Promise<unknown>):void}){
  if(env.STORAGE_STEWARD_SCHEDULE_ENABLED==='true')ctx.waitUntil(inspectStorageSteward(env).then(result=>{
   console.log('EdgeForce storage steward summary',JSON.stringify({ok:result.ok,mode:result.mode}));
  }).catch(()=>console.error('EdgeForce storage steward health probe failed')));
  if(env.SOURCE_FRESHNESS_SCHEDULE_ENABLED==='true')ctx.waitUntil(assessSourceFreshness(env).then(result=>{
   console.log('EdgeForce source freshness summary',JSON.stringify({ok:result.ok,sourceCount:'sourceCount' in result?result.sourceCount:0,staleEnabled:'staleEnabled' in result?result.staleEnabled:0}));
  }).catch(()=>console.error('EdgeForce source freshness probe failed')));
 },
 fetch(request:Request,env:Env):Promise<Response>{
  const pathname=new URL(request.url).pathname;
  if(pathname==='/api/operations/d1-pilot/backup-readiness')return backupReadinessRoute(request,env);
  if(pathname==='/api/operations/d1-pilot/source-freshness')return sourceFreshnessRoute(request,env);
  if(pathname==='/api/operations/d1-pilot/cutover-audit')return d1CutoverAuditRoute(request,env);
  if(pathname==='/api/operations/d1-pilot/storage-steward')return storageStewardRoute(request,env);
  if(pathname==='/api/operations/d1-pilot/schema-coverage')return d1SportsSchemaCoverage(request,env);
  if(pathname==='/api/operations/d1-pilot/model-history')return d1PilotModelHistory(request,env);
  if(pathname==='/api/operations/d1-pilot/player-history-research')return d1PilotPlayerHistoryResearch(request,env);
  if(pathname==='/api/operations/d1-pilot/player-directory')return d1PilotPlayerDirectory(request,env);
  if(pathname==='/api/operations/d1-pilot/mlb-history')return d1PilotMlbHistory(request,env);
  if(pathname==='/api/operations/d1-pilot/cricket-history')return d1PilotCricketHistory(request,env);
  if(pathname==='/api/operations/d1-pilot/calibration')return d1PilotCalibration(request,env);
  if(pathname==='/api/operations/d1-pilot/prospective-calibration')return d1PilotProspective(request,env);
  if(pathname==='/api/operations/d1-pilot/soccer-intelligence')return d1PilotSoccerIntelligence(request,env);
  if(pathname==='/api/operations/d1-pilot/source-health')return d1PilotSourceHealth(request,env);
  if(pathname==='/player-intelligence'||pathname==='/player-intelligence/style.css'||pathname==='/player-intelligence/app.js')return Promise.resolve(playerIntelligenceAsset(request));
  if(pathname==='/api/operations/d1-pilot/market-snapshots')return d1PilotMarketRead(request,env);
  if(pathname==='/api/operations/d1-pilot/score-coverage')return d1ScoreCoverage(request,env);
  if(pathname==='/api/operations/d1-pilot/collect-scores')return collectMultiSportScores(request,env);
  if(pathname==='/api/operations/d1-pilot/collect-nfl-scores')return collectNflScores(request,env);
  if(pathname==='/api/operations/d1-pilot/sports-coverage')return sportsCoverageEvidence(request,env);
  if(pathname==='/api/operations/d1-pilot/sports-ingest')return d1SportsIngest(request,env);
  if(pathname==='/api/operations/d1-pilot/sports-snapshots')return d1SportsSnapshots(request,env);
  if(pathname==='/api/operations/d1-pilot/polymarket-probe')return hostedPolymarketProbe(request,env);
  if(pathname==='/api/intelligence/workspaces/summary')return d1WorkspaceSummary(request,env);
  if(pathname==='/api/operations/d1-pilot/certify-persistence')return certifyD1Persistence(request,env);
  if(pathname==='/api/operations/d1-pilot/readiness')return d1PilotReadiness(request,env);
  if(pathname==='/api/operations/d1-pilot/recent')return d1RecentGateway(request,env);
  if(pathname==='/api/operations/d1-pilot/ingest')return d1IngestGateway(request,env);
  return Promise.resolve(Response.json({ok:false,reason:'NOT_FOUND'}, {status:404}));
 }
};
