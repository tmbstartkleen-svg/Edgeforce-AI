import {readFile} from 'node:fs/promises';
import {replayLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-replay.mjs';

const [inputPath,gameStatesPath,...extra]=process.argv.slice(2);
if(!inputPath||extra.length){
 console.error('Usage: node scripts/replay-live-paper-dips.mjs <tape.json> [game-states.json]');
 process.exitCode=2;
}else{
 try{
  const tape=JSON.parse(await readFile(inputPath,'utf8'));
  if(gameStatesPath){
   const capture=JSON.parse(await readFile(gameStatesPath,'utf8'));
   if(capture?.mode!=='NBA_PAPER_GAME_STATE_CAPTURE'||!Array.isArray(capture.gameStates)){
    throw Error('INVALID_GAME_STATE_CAPTURE');
   }
   tape.gameStates=capture.gameStates;
  }
  process.stdout.write(JSON.stringify(replayLivePaperDips(tape,tape?.options),null,2)+'\n');
 }catch(error){
  console.error('Replay failed:',error instanceof SyntaxError?'INVALID_JSON':error.code??error.message);
  process.exitCode=1;
 }
}
