import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {easternDay} from './lib/daily-sports-warehouse.mjs';
import {captureNbaPaperGameStates} from './capture-nba-paper-game-states.mjs';
import {readNbaExchangeSlate,summarizeNbaSettlementReview} from './nba-exchange-slate.mjs';
import {alignNbaPaperCaptures} from './align-nba-paper-captures.mjs';

export async function captureNbaPublicPaperTape({
 day=easternDay(),sampleCount=2,fetchImpl=fetch,clock=Date.now,wait=delay,
 captureStates=captureNbaPaperGameStates,readBooks=readNbaExchangeSlate
}={}){
 if(!Number.isInteger(sampleCount)||sampleCount<1||sampleCount>3)throw Error('INVALID_SAMPLE_COUNT');
 const intervalMs=10000;
 const states=[],samples=[],rounds=[];
 let publicRequests=0,rateLimited=false;

 for(let round=1;round<=sampleCount&&!rateLimited;round++){
  if(round>1)await wait(intervalMs);
  let stateCapture;
  try{
   stateCapture=await captureStates({day,fetchImpl,clock});
  }catch(error){
   if(error?.message==='INVALID_DATE')throw error;
   rateLimited=error?.message==='SOURCE_RATE_LIMITED';
   publicRequests++;
   rounds.push({round,status:rateLimited?'GAME_STATE_RATE_LIMITED':'GAME_STATE_UNAVAILABLE',bookSample:null});
   continue;
  }
  states.push(...stateCapture.gameStates);
  publicRequests+=stateCapture.publicRequests;
  if(stateCapture.rateLimited){
   rateLimited=true;
   rounds.push({round,status:'GAME_STATE_RATE_LIMITED',bookSample:null,gaps:stateCapture.gaps});
   continue;
  }

  const bookSnapshot=await readBooks(day,{includeBooks:true,includeTerms:true,includeFees:true,fetchImpl,now:clock});
  samples.push({...bookSnapshot,captureRound:round});
  publicRequests+=bookSnapshot.publicRequests;
  rateLimited=bookSnapshot.rateLimited;
  const openGames=bookSnapshot.games.filter(game=>['SCHEDULED','LIVE'].includes(game.phase));
  const partial=stateCapture.gaps.length>0||stateCapture.invalidScheduleRows>0||stateCapture.ambiguousEvents>0||
   Object.values(bookSnapshot.sourceStatus).some(status=>status!=='AVAILABLE')||
   bookSnapshot.gamesWithTwoSidedDepth<openGames.length;
  rounds.push({
   round,status:rateLimited?'BOOK_RATE_LIMITED':partial?'PARTIAL':'CAPTURED',
   bookSample:samples.length,states:stateCapture.gameStates.length,gaps:stateCapture.gaps
  });
 }

 const gameStates={mode:'NBA_PAPER_GAME_STATE_CAPTURE',evidence:'RECORDED',dateEastern:day,gameStates:states};
 const books={scope:'NBA_PUBLIC_WINNER_BOOK_SERIES',dateEastern:day,samples,
  settlementReviews:summarizeNbaSettlementReview(samples)};
 return {
  mode:'NBA_PUBLIC_BOOK_AND_GAME_STATE_CAPTURE',dateEastern:day,sampleCount,intervalMs,
  publicRequests,rateLimited,rounds,gameStates,books,
  alignment:samples.length?alignNbaPaperCaptures(books,gameStates):null,
  eligibleForPaperEntry:false,ordersPlaced:0,paidOddsApiCreditsSpent:0
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [day,count,...extra]=process.argv.slice(2);
 if(extra.length||count!==undefined&&!/^[1-3]$/.test(count)){
  console.error('Usage: node scripts/capture-nba-public-paper-tape.mjs [YYYY-MM-DD] [1|2|3]');
  process.exitCode=2;
 }else try{
  const result=await captureNbaPublicPaperTape({day,sampleCount:count===undefined?2:Number(count)});
  console.log(JSON.stringify(result,null,2));
  if(result.rounds.some(round=>round.status!=='CAPTURED'))process.exitCode=1;
 }catch(error){
  console.error('NBA public capture failed',error instanceof Error?error.message:'UNKNOWN_ERROR');
  process.exitCode=1;
 }
}
