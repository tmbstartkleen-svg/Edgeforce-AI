import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const venues=new Map([
 ['draftkings','DraftKings'],['fanduel','FanDuel'],['kalshi','Kalshi'],['polymarket us','Polymarket US']
]);
const normalize=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase():'';

export function filterGamblyResearch(archive,subjects){
 if(!Array.isArray(archive?.records))throw new Error('A Gambly research archive with records is required.');
 const allowed=new Set(subjects.map(normalize).filter(Boolean));
 if(!allowed.size)throw new Error('Pass one or more exact roster names with --subject.');
 const references=new Map();
 for(const record of archive.records){
  if(record?.record_type!=='user_supplied_quote_reference'||!allowed.has(normalize(record.subject)))continue;
  const venue=venues.get(normalize(record.venue_display_or_logo_inference));
  const market=normalize(record.market_display),side=normalize(record.side);
  if(!venue||!market||!['over','under','yes','no'].includes(side)||!Number.isFinite(record.line))continue;
  const key=JSON.stringify([normalize(record.subject),market,side,record.line,venue]);
  if(!references.has(key))references.set(key,{
   subject:record.subject.trim(),market:record.market_display.trim(),side,line:record.line,venue,
   recordId:typeof record.local_id==='string'?record.local_id:null
  });
 }
 return {
  source:'Gambly screenshot research',evidence:'UNLINKED_RESEARCH_REFERENCE',
  liveQuoteEligible:false,modelInputEligible:false,calibrationEligible:false,
  examined:archive.records.length,references:[...references.values()]
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const {values,positionals}=parseArgs({allowPositionals:true,options:{subject:{type:'string',multiple:true}}});
  if(positionals.length!==1)throw new Error('Usage: node scripts/filter-gambly-research.mjs archive.json --subject "Exact Player Name"');
  const archive=JSON.parse(readFileSync(positionals[0],'utf8'));
  console.log(JSON.stringify(filterGamblyResearch(archive,values.subject??[]),null,2));
 }catch(error){
  console.error(error.message);
  process.exitCode=1;
 }
}
