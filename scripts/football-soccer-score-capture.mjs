import {captureMultiSportScores} from '../src/lib/intelligence-core/multisport-score-capture.mjs';
const r=await captureMultiSportScores({group:'football-soccer'});
process.stdout.write(JSON.stringify(r,null,2)+'\n');
if(r.status==='BLOCKED')process.exitCode=1;
