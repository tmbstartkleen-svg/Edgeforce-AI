import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readNbaExchangeSlate} from './nba-exchange-slate.mjs';

const entrypoint=fileURLToPath(new URL('../worker/nba-exchange-stream-proof.ts',import.meta.url));
const easternDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',dateStyle:'short'});
const testTarget={
 ticker:'KXNBAGAME-26DEC03WASMIA-WAS',slug:'aec-nba-was-mia-2026-12-03',phase:'FIXTURE'
};
const credentialNames={
 kalshi:['KALSHI_API_KEY_ID','KALSHI_PRIVATE_KEY'],
 polymarketUS:['POLYMARKET_US_KEY_ID','POLYMARKET_US_SECRET_KEY']
};

export function selectNbaStreamMarket(slate){
 const candidates=slate.games.flatMap(game=>{
  if(!['LIVE','SCHEDULED'].includes(game.phase)||game.kalshi.status!=='MATCHED'||game.polymarketUS.status!=='MATCHED')return [];
  const long=game.polymarketUS.long;
  const ticker=game.kalshi.tickerByTeam[long.team];
  if(typeof ticker!=='string'||!ticker)return [];
  return [{ticker,slug:game.polymarketUS.marketSlug,phase:game.phase,eventId:game.eventId,selection:long.team}];
 });
 return candidates.find(candidate=>candidate.phase==='LIVE')??candidates[0]??null;
}

export async function sampleLocalNbaStreams({
 day=easternDay.format(new Date()),env=process.env,checkRuntime=false,includeQuotes=false,readSlate=readNbaExchangeSlate
}={}){
 const summary={mode:'LOCAL_READ_ONLY_STREAM_PROBE',ordersPlaced:0,paidOddsApiCreditsSpent:0};
 const vars={};
 const credentials=Object.fromEntries(Object.entries(credentialNames).map(([venue,names])=>{
  const present=checkRuntime?[]:names.filter(name=>typeof env[name]==='string'&&env[name].trim().length>0);
  if(present.length===names.length){
   for(const name of names)vars[name]=env[name];
   return [venue,'CONFIGURED'];
  }
  return [venue,present.length?'INCOMPLETE':'UNAVAILABLE'];
 }));
 if(!checkRuntime&&!Object.values(credentials).includes('CONFIGURED'))return {...summary,status:'CREDENTIALS_UNAVAILABLE',credentials};

 const target=checkRuntime?testTarget:selectNbaStreamMarket(await readSlate(day));
 if(!target)return {...summary,status:'NO_MATCHED_NBA_MARKET',dateEastern:day,credentials};

 // Use a standalone entry point and a fresh local root with no project config.
 // The test harness receives only the two explicit exchange credential pairs.
 const root=await mkdtemp(join(tmpdir(),'edgeforce-nba-stream-'));
 const secret=randomBytes(32).toString('hex');
 let harness;
 try{
  const {createTestHarness}=await import('wrangler');
  harness=createTestHarness({root,workers:[{config:{
   name:'edgeforce-nba-stream-isolated',
   main:entrypoint,
   compatibility_date:'2026-10-03',
   compatibility_flags:['nodejs_compat'],
   dev:{ip:'127.0.0.1',port:0},
   send_metrics:false,
   vars:{...vars,CRON_SECRET:secret,PREDICTION_US_ORDERBOOK_ENABLED:'true'}
  }}]});
  await harness.listen();
  const params=new URLSearchParams({kalshi:target.ticker,polyUs:target.slug});
  if(includeQuotes)params.set('includeQuotes','1');
  const route='http://localhost/api/operations/nba-stream-proof?'+params;
  if(checkRuntime&&(await harness.fetch(route)).status!==401)return {...summary,status:'LOCAL_AUTH_CHECK_FAILED',credentials};
  const response=await harness.fetch(route,{headers:{Authorization:'Bearer '+secret}});
  if(!response.ok)return {...summary,status:'LOCAL_PROBE_REJECTED',httpStatus:response.status,credentials};
  const evidence=await response.json();
  if(evidence?.mode!=='NBA_READ_ONLY_STREAM_PROBE'||evidence.ordersPlaced!==0||evidence.paidOddsApiCreditsSpent!==0||
   (checkRuntime&&(evidence.kalshi?.status!=='CREDENTIALS_UNAVAILABLE'||evidence.polymarketUS?.status!=='CREDENTIALS_UNAVAILABLE')))
   return {...summary,status:'INVALID_LOCAL_PROBE_RESULT',credentials};
  return {...summary,status:checkRuntime?'LOCAL_RUNTIME_VERIFIED':'SAMPLE_RETURNED',credentials,target,
   kalshi:evidence.kalshi,polymarketUS:evidence.polymarketUS};
 }finally{
  try{await harness?.close();}
  finally{await rm(root,{recursive:true,force:true});}
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 process.env.CLOUDFLARE_CF_FETCH_ENABLED='false';
 const args=process.argv.slice(2);
 const checkRuntime=args.length===1&&args[0]==='--check-runtime';
 const includeQuotes=args.includes('--capture-quotes');
 const dates=args.filter(arg=>arg!=='--capture-quotes');
 if(!checkRuntime&&(args.length>2||args.length-dates.length>1||dates.length>1||
  (dates.length&&!/^20\d{2}-\d{2}-\d{2}$/.test(dates[0])))){
  console.error('Usage: node scripts/nba-exchange-stream-local.mjs [YYYY-MM-DD] [--capture-quotes] | --check-runtime');
  process.exitCode=1;
 }else try{
  const result=await sampleLocalNbaStreams({day:checkRuntime?undefined:dates[0],checkRuntime,includeQuotes});
  console.log(JSON.stringify(result,null,2));
  if(!['LOCAL_RUNTIME_VERIFIED','SAMPLE_RETURNED'].includes(result.status)||
   (result.status==='SAMPLE_RETURNED'&&![result.kalshi.status,result.polymarketUS.status].includes('BOOK_OBSERVED')))
   process.exitCode=1;
 }catch{
  console.error('Local NBA stream probe failed before returning evidence.');
  process.exitCode=1;
 }
}
