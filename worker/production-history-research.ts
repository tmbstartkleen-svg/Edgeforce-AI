/** Main-worker bridge. Only explicitly enumerated read-only research routes.
 * Never substitutes the application INTELLIGENCE_DB for the isolated network.
 */
import {d1PilotPlayerDirectory} from './d1-pilot-player-directory';
import {d1PilotPlayerHistoryResearch} from './d1-pilot-player-history-research';
import {d1PilotMlbHistory} from './d1-pilot-mlb-history';
import {d1PilotCricketHistory} from './d1-pilot-cricket-history';
import {d1PilotCalibration} from './d1-pilot-calibration';
import {d1PilotProspective} from './d1-pilot-prospective';
import {d1PilotSoccerIntelligence} from './d1-pilot-soccer-intelligence';
import {d1PilotSourceHealth} from './d1-pilot-source-health';
import {playerIntelligenceAsset} from './player-intelligence-dashboard';

type Env={CRON_SECRET?:unknown;SPORTS_NETWORK_DB?:unknown};
const prefix='/api/operations/d1-pilot/';
const handlers=new Map<string,(request:Request,env:any)=>Promise<Response>>([
 ['player-directory',d1PilotPlayerDirectory],
 ['player-history-research',d1PilotPlayerHistoryResearch],
 ['mlb-history',d1PilotMlbHistory],['cricket-history',d1PilotCricketHistory],
 ['calibration',d1PilotCalibration],['prospective-calibration',d1PilotProspective],
 ['soccer-intelligence',d1PilotSoccerIntelligence],['source-health',d1PilotSourceHealth]
]);
const assets=new Set(['/player-intelligence','/player-intelligence/style.css','/player-intelligence/app.js']);
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
export function productionHistoryResearch(request:Request,env:Env):Promise<Response>|null {
 const path=new URL(request.url).pathname;
 if(assets.has(path)){
  if(request.method!=='GET')return Promise.resolve(new Response(null,{status:405,headers:{...headers,Allow:'GET'}}));
  return Promise.resolve(playerIntelligenceAsset(request));
 }
 if(!path.startsWith(prefix))return null;
 const handler=handlers.get(path.slice(prefix.length));
 if(!handler)return null;
 const error=(reason:string,status:number)=>Promise.resolve(Response.json({ok:false,reason,productionPrimary:false,forecastAuthorized:false},{status,headers}));
 if(request.method!=='GET')return error('METHOD_NOT_ALLOWED',405);
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<32)return error('AUTH_NOT_CONFIGURED',503);
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return error('UNAUTHORIZED',401);
 const network=env.SPORTS_NETWORK_DB;
 if(!network||typeof (network as {prepare?:unknown}).prepare!=='function')return error('SPORTS_NETWORK_BINDING_MISSING',503);
 return handler(request,{CRON_SECRET:env.CRON_SECRET,INTELLIGENCE_DB:network});
}
