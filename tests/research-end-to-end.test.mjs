import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildFixtureIdentityEvidence,buildBasketballScoreEvidence} from '../src/lib/intelligence-core/archived-fixture-evidence.mjs';
import {runArchivedBasketballResearch} from '../src/lib/intelligence-core/archived-basketball-simulation.mjs';
import {appendProspectiveStore,inspectProspectiveStore} from '../src/lib/intelligence-core/prospective-forecast-store.mjs';
import {buildDailyPerformanceReport} from '../src/lib/intelligence-core/daily-performance-research.mjs';
import {runScheduledPerformanceReport} from '../src/lib/intelligence-core/scheduled-performance-report.mjs';
const iso=t=>new Date(t).toISOString(),sha=x=>createHash('sha256').update(x).digest('hex');
const zero='0'.repeat(64),source_id='espn-scoreboard-nba',upstream_id='site.api.espn.com',sport='nba';
const registrations=[{source_id,upstream_id,enabled:1}];
const issued=Date.parse('2026-01-02T15:00:00Z'),start=issued+3600000,final=start+10800000;
function pack(id,at,observed,completed,home,away){
 const event={id,date:iso(at),status:{type:{name:completed?'STATUS_FINAL':'STATUS_SCHEDULED',completed}},competitions:[{neutralSite:false,competitors:[{homeAway:'away',team:{id:'A'},score:String(away)},{homeAway:'home',team:{id:'H'},score:String(home)}]}]};
 const payload=JSON.stringify({fixtureIdentityEvidence:buildFixtureIdentityEvidence(event,sport),basketballScoreEvidence:buildBasketballScoreEvidence(event,sport)});
 return {source_id,upstream_id,event_id:id,observed_at:iso(observed),observation_kind:'score',payload,payload_hash:sha(payload)};
}
const target=pack('synthetic-target',start,issued-1000,false,0,0);
const history=Array.from({length:40},(_,i)=>{
 const at=issued-(i+1)*86400000;
 return pack('synthetic-'+i,at,at+10800000,true,100+i%11,100+(i+3)%7+(i%2?8:-8));
});
const config={sport,targetRow:target,historyRows:history,registrations,asOf:iso(issued),trials:10000,seed:23};
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ef-e2e-')),store=path.join(root,'store'),reports=path.join(root,'reports');
 fs.mkdirSync(store,{mode:0o700});fs.mkdirSync(reports,{mode:0o700});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {store,reports};
}
// Test-only translation. No production bridge from research frequencies to forecasts,
// no venue contract mapping, and no independently authenticated settlement.
function syntheticForecast(r){
 assert.equal(r.status,'ARCHIVED_BASKETBALL_RESEARCH_ONLY',r.reason);
 const ids=new Set(r.research.trainingEventIds);
 const trainingEvidence=history.filter(row=>ids.has(row.event_id)).map(row=>({providerId:source_id,sport,leagueId:'nba',eventId:row.event_id,completedAt:row.observed_at,observedAt:row.observed_at,evidenceSha256:row.payload_hash}));
 assert.equal(trainingEvidence.length,ids.size);
 return {kind:'FORECAST',contract:{providerId:source_id,sport,leagueId:'nba',eventId:target.event_id,marketId:'SYNTHETIC_SCORE_RESULT_ONLY',scope:'FULL_GAME_INCLUDING_OVERTIME',rulesFingerprint:sha('synthetic two-outcome score comparison; not venue settlement'),outcomes:['HOME','AWAY']},modelId:'SYNTHETIC_TEST_ONLY',modelVersion:'1',modelArtifactSha256:sha('synthetic integration fixture v1'),trainingCutoff:iso(issued),issuedAt:iso(issued),startAt:iso(start),probabilities:[r.research.frequencies.homeWin.frequency,r.research.frequencies.awayWin.frequency],trainingEvidence};
}
test('synthetic archive-to-simulation-to-receipt-to-report lifecycle',{timeout:30000},t=>{
 const {store,reports}=fixture(t);
 t.mock.timers.enable({apis:['Date'],now:issued});
 const sim=runArchivedBasketballResearch(config);assert.equal(sim.research.completedTrials,10000);assert.equal(sim.modelProbability,null);assert.equal(sim.calibrated,false);
 const forecast=syntheticForecast(sim),empty={expectedLedgerHead:zero,expectedReceiptHead:zero};
 const admitted=appendProspectiveStore(store,forecast,empty);assert.equal(admitted.ok,true,admitted.reason);
 const heads={expectedLedgerHead:admitted.ledgerHead,expectedReceiptHead:admitted.receiptHead};
 assert.equal(appendProspectiveStore(store,forecast,heads).ok,false);
 const resultRow=pack(target.event_id,start,final,true,108,100);
 const settlement={kind:'SETTLEMENT',forecastHash:admitted.ledgerHead,contract:forecast.contract,completedAt:iso(final),observedAt:iso(final),final:true,disposition:'RESULT',outcome:'HOME',resultEvidenceSha256:resultRow.payload_hash,reviewId:'SYNTHETIC_TEST_REVIEW'};
 assert.equal(appendProspectiveStore(store,settlement,heads).ok,false);
 const pending=buildDailyPerformanceReport(store,{date:'2026-01-02',...heads});assert.equal(pending.pendingAtCutoff,1);assert.equal(pending.scored,0);
 t.mock.timers.setTime(final+1000);
 const graded=appendProspectiveStore(store,settlement,heads);assert.equal(graded.ok,true,graded.reason);
 const finalHeads={expectedLedgerHead:graded.ledgerHead,expectedReceiptHead:graded.receiptHead};
 assert.equal(appendProspectiveStore(store,settlement,finalHeads).ok,false);
 t.mock.timers.setTime(Date.parse('2026-01-03T12:00:00Z'));
 const report=buildDailyPerformanceReport(store,{date:'2026-01-02',...finalHeads});
 assert.equal(report.scored,1);assert.equal(report.pendingAtCutoff,0);
 assert.ok(Math.abs(report.scoring[0].brier-(1-forecast.probabilities[0])**2)<1e-12);
 assert.equal(report.returns.netRoi,null);assert.equal(report.actualProfit,null);assert.equal(report.calibrationEligible,false);
 const job=runScheduledPerformanceReport({enabled:true,storeDir:store,reportDir:reports,...finalHeads});
 assert.equal(job.status,'PUBLISHED_LOCAL_RESEARCH_ONLY',job.reason);assert.equal(job.notice.delivery,'NOT_SENT');
 const saved=JSON.parse(fs.readFileSync(path.join(reports,'2026-01-02.json'),'utf8'));
 assert.deepEqual(saved,report);
 assert.equal(runScheduledPerformanceReport({enabled:true,storeDir:store,reportDir:reports,...finalHeads}).status,'ALREADY_PUBLISHED');
});
test('archive tamper, leaked evidence and receipt tamper block downstream work',t=>{
 const {store,reports}=fixture(t);t.mock.timers.enable({apis:['Date'],now:issued});
 assert.equal(runArchivedBasketballResearch({...config,targetRow:{...target,payload:target.payload+' '}}).status,'BLOCKED');
 const sim=runArchivedBasketballResearch(config),f=syntheticForecast(sim),empty={expectedLedgerHead:zero,expectedReceiptHead:zero};
 const leaked={...f,trainingEvidence:[...f.trainingEvidence,{...f.trainingEvidence[0],eventId:'future',observedAt:iso(issued+1)}]};
 assert.equal(appendProspectiveStore(store,leaked,empty).ok,false);
 assert.deepEqual(fs.readdirSync(store),[]);
 const admitted=appendProspectiveStore(store,f,empty);assert.equal(admitted.ok,true,admitted.reason);
 const heads={expectedLedgerHead:admitted.ledgerHead,expectedReceiptHead:admitted.receiptHead};
 const file=path.join(store,'000001.json'),raw=JSON.parse(fs.readFileSync(file,'utf8'));raw.entry.record.probabilities=[.5,.5];fs.writeFileSync(file,JSON.stringify(raw));
 assert.equal(inspectProspectiveStore(store,heads).ok,false);
 t.mock.timers.setTime(Date.parse('2026-01-03T12:00:00Z'));
 assert.equal(runScheduledPerformanceReport({enabled:true,storeDir:store,reportDir:reports,...heads}).status,'BLOCKED');
 assert.deepEqual(fs.readdirSync(reports),[]);
});
