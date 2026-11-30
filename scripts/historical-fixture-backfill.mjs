import {easternDay,runHistoricalBatch} from '../src/lib/intelligence-core/historical-fixture-backfill.mjs';
const today=easternDay(Date.now()),through=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const cursor=process.argv[2]===undefined?0:Number(process.argv[2]);
const result=await runHistoricalBatch({through,cursor,limit:8});
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.stopReason)process.exitCode=1;
