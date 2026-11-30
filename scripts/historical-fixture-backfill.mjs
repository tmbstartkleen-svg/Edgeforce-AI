import {easternDay,runHistoricalBatch} from '../src/lib/intelligence-core/historical-fixture-backfill.mjs';
const today=easternDay(Date.now()),through=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const version=process.argv[2]??'v1';
if(version!=='v1'||process.argv.length>4)throw Error('2026 scope only: specify v1 followed by the 2026 checkpoint cursor; five-year cursors are not accepted');
const cursor=process.argv[3]===undefined?0:Number(process.argv[3]);
const result=await runHistoricalBatch({through,cursor,limit:8});
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.stopReason)process.exitCode=1;
