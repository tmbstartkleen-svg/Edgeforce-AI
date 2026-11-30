import {writeFile} from 'node:fs/promises';
import {captureContractEvidence} from '../src/lib/intelligence-core/contract-evidence-capture.mjs';
const [kalshiTicker,polyEventSlug,polyMarketSlug,output,...extra]=process.argv.slice(2);
if(extra.length||!output||!output.endsWith('.json')){
 console.error('Usage: node scripts/capture-contract-evidence.mjs KALSHI_TICKER POLY_US_EVENT_SLUG POLY_US_MARKET_SLUG OUTPUT.json');
 process.exitCode=2;
}else{
 try{
  const result=await captureContractEvidence({kalshiTicker,polyEventSlug,polyMarketSlug});
  // Exclusive creation prevents overwriting previous research evidence.
  await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({complete:result.complete,output,results:result.results.map(({venue,ok,reason})=>({venue,ok,reason})),settlementEquivalenceCertified:false,executionEligible:false}));
  if(!result.complete)process.exitCode=1;
 }catch(e){console.error(e instanceof Error?e.message:'CAPTURE_FAILED');process.exitCode=1;}
}
