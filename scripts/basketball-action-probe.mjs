import fs from 'node:fs';
import {runBasketballActionProbe} from '../src/lib/intelligence-core/basketball-action-probe.mjs';
const path=process.argv[2];if(!path||fs.statSync(path).size>2*1024*1024)throw Error('INVALID_ARCHIVE_SIZE');
const r=await runBasketballActionProbe({archive:JSON.parse(fs.readFileSync(path,'utf8'))});
process.stdout.write(JSON.stringify(r,null,2)+'\n');
if(!r.successfulFixtures)process.exitCode=1;
