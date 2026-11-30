import {writeFile} from 'node:fs/promises';
import {captureEspnRoster} from '../src/lib/intelligence-core/roster-source-capture.mjs';
const [sport,teamId,output,...extra]=process.argv.slice(2);
if(extra.length||!output||!output.endsWith('.json')){
 console.error('Usage: node scripts/capture-roster-evidence.mjs SPORT ESPN_TEAM_ID OUTPUT.json');process.exitCode=2;
}else{
 try{
  const r=await captureEspnRoster({sport,teamId});
  await writeFile(output,JSON.stringify(r,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({ok:r.ok,reason:r.reason,output,records:r.records?.length??0,currentRosterIndependentlyVerified:false}));
  if(!r.ok)process.exitCode=1;
 }catch(e){console.error(e instanceof Error?e.message:'CAPTURE_FAILED');process.exitCode=1;}
}
