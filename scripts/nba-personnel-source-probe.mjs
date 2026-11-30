import fs from 'node:fs';
import {probeNbaPersonnel} from '../src/lib/intelligence-core/nba-personnel-source-probe.mjs';
const file=process.argv[2];
if(!file||fs.statSync(file).size>4*1024*1024)throw Error('INVALID_INPUT');
const r=await probeNbaPersonnel({archive:JSON.parse(fs.readFileSync(file,'utf8'))});
process.stdout.write(JSON.stringify(r,null,2)+'\n');if(r.status==='BLOCKED')process.exitCode=1;
