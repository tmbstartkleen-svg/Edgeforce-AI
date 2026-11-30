import {easternDay,runHistoricalBatch,translate2026Cursor} from '../src/lib/intelligence-core/historical-fixture-backfill.mjs';
const today=easternDay(Date.now()),through=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const version=process.argv[2]??'v2';
if(!['v1','v2'].includes(version)||process.argv.length>4)throw Error('Specify v1 or v2 followed by the checkpoint cursor');
const raw=process.argv[3]===undefined?0:Number(process.argv[3]);
const cursor=version==='v1'?translate2026Cursor(raw):raw;
const result=await runHistoricalBatch({through,cursor,limit:8});
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.stopReason)process.exitCode=1;
