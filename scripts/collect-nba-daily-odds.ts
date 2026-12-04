import {db} from '../src/lib/db';
import {collectNbaDailyOdds} from '../src/lib/providers/nbaDailyOdds';

async function main() {
 const sql=db();
 try {
  const receipt=await collectNbaDailyOdds(process.env.THE_ODDS_API_KEY??'');
  console.log(JSON.stringify(receipt,null,2));
  if(receipt.status!=='PUBLISHED'&&receipt.status!=='ALREADY_CLAIMED')process.exitCode=1;
 } finally {
  await sql?.end({timeout:5});
 }
}

void main().catch(()=>{
 console.error('The NBA odds collector failed. The daily credit claim may already be recorded.');
 process.exitCode=1;
});
