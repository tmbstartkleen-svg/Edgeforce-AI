import {reviewPersistedStraightWagers} from '../src/lib/intelligence-core/persisted-wager-review.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const api=read('src/app/api/operations/remote-dashboard/route.ts');
const ui=read('src/components/RemoteOperationsDashboard.tsx');
test('dashboard endpoint authenticated before database reads and never polls sportsbook APIs',()=>{
 assert.match(api,/request\.headers\.get\('authorization'\)/);
 assert.ok(api.indexOf("request.headers.get('authorization')")<api.indexOf('const sql=db()'));
 assert.doesNotMatch(api,/ingestOdds|fetchNormalizedOdds|fetchFanDuelOddsPulse|fetch\(/);
 assert.match(api,/oddsApiCalls:0/);
});
test('dashboard reports stored DraftKings counts without certifying authenticity',()=>{
 assert.match(api,/draftkings_recent/);
 assert.match(api,/independentUpstreamsCertified:false/);
 assert.match(api,/fullDraftKingsCatalogCertified:false/);
 assert.match(api,/modelsCalibratedCertified:false/);
});
test('dashboard UI has distinct panels, responsive styles, and no token persistence',()=>{
 assert.match(ui,/Sportsbook Coverage/);assert.match(ui,/Agent Monitoring/);
 assert.match(ui,/type="password"/);
 assert.doesNotMatch(ui,/localStorage|sessionStorage|document\.cookie/);
 assert.match(ui,/setInterval/);
});

test('sportsbook trading workspace is default and consumes archived review rather than synthetic odds',()=>{
 const panel=read('src/components/SportsbookTradingWorkspace.tsx');
 const css=read('src/components/sportsbook-trading-workspace.css');
 assert.match(ui,/\[view,setView\]=useState<[^>]+>\('opportunities'\)/);
 assert.match(ui,/<SportsbookTradingWorkspace arbs=\{opportunityData\?\.opportunities\?\.opportunities/);
 assert.match(panel,/Arbs Only/);assert.match(panel,/Low Hold/);
 assert.match(panel,/planSportsbookSlip/);assert.match(panel,/summarizeManualPlacements/);
 assert.match(panel,/No certified bet-slip deep links/);
 assert.match(panel,/Only enter a wager you have already placed independently/);
 assert.doesNotMatch(panel,/fetch\(|localStorage|sessionStorage/);
 assert.match(css,/\.eftrade-workspace\{display:grid/);
 assert.match(css,/\.eftrade-slip\{[^}]*position:sticky/);
});

test('odds screen uses the shared conflict-aware archive and exposes bounded coverage',()=>{
 const panel=read('src/components/ArchivedOddsScreen.tsx');
 const gateway=read('worker/d1-sportsbook-opportunity-review.ts');
 assert.match(ui,/view==='odds-screen'/);
 assert.match(ui,/report=\{opportunityData\?\.opportunities\?\.oddsScreen\}/);
 assert.match(gateway,/includeOddsScreen:true/);
 assert.match(gateway,/quoteCapReached/);
 assert.match(panel,/Not observed/);
 assert.match(panel,/Conflicting latest prices/);
 assert.match(panel,/Best observed in sample/);
 assert.match(panel,/Archive query limits reached/);
 assert.doesNotMatch(panel,/fetch\(|localStorage|sessionStorage/);
 assert.match(ui,/if\(loadScanner\)void loadOpportunities\(\)/);
 assert.doesNotMatch(ui,/useEffect\(\(\)=>\{if\(authenticated/);
});

const reviewNow=Date.parse('2026-12-01T12:00:00Z');
const reviewStart=reviewNow-30*86400000;
const reviewAt=offset=>new Date(reviewNow+offset).toISOString();
const ledgerRow=(id,extra={})=>({id,source:'manual',confidence:'confirmed',sport:'NBA',sportsbook:'DraftKings',legCount:1,actualLegCount:1,selection:'Home',marketType:'moneyline',eventId:'event-1',placedAt:reviewAt(-86400000),settledAt:reviewAt(-1000),stake:'10.00',returned:'25.00',result:'win',settlementSource:'manual',offeredOdds:150,combinedOdds:150,modelProbability:'0.50',legModelProbability:'0.500',...extra});
test('persistent portfolio separates stored settlement results, open exposure and model assertions',()=>{
 const report=reviewPersistedStraightWagers([
  ledgerRow('win'),ledgerRow('loss',{sport:'NFL',sportsbook:'FanDuel',result:'loss',returned:'0.00',modelProbability:null,legModelProbability:null}),
  ledgerRow('push',{result:'push',returned:'10.00',offeredOdds:null}),
  ledgerRow('open',{result:'open',returned:'0.00',settledAt:null,settlementSource:null,modelProbability:null}),
 ],{now:reviewNow,startMs:reviewStart});
 assert.equal(report.status,'STORED_RECORDS_ONLY');
 assert.equal(report.accepted,4);assert.equal(report.totals.settled,3);assert.equal(report.totals.open,1);
 assert.equal(report.totals.settledStakeCents,3000);assert.equal(report.totals.storedReturnedCents,3500);
 assert.equal(report.totals.storedNetCents,500);assert.equal(report.totals.openStakeCents,1000);
 assert.ok(Math.abs(report.totals.storedRoiPct-100/6)<1e-9);
 assert.equal(report.totals.modeledRecords,1);assert.equal(report.totals.binaryScenarioEvCents,250);
 assert.equal(report.curve.length,1);assert.equal(report.curve[0].storedCumulativeNetCents,500);
 assert.equal(report.bySport.find(x=>x.label==='NFL').storedNetCents,-1000);
 assert.equal(report.receiptVerified,false);assert.equal(report.modelCalibrationCertified,false);assert.equal(report.ordersPlaced,0);
});
test('portfolio withholds invalid or ambiguous ledger rows instead of silently coercing them',()=>{
 const report=reviewPersistedStraightWagers([
  ledgerRow('duplicate'),ledgerRow('duplicate'),
  ledgerRow('parlay',{actualLegCount:2}),
  ledgerRow('baseline',{source:'baseline'}),
  ledgerRow('bad-stake',{stake:'10.001'}),
  ledgerRow('bad-push',{result:'push',returned:'11.00'}),
  ledgerRow('future',{placedAt:reviewAt(1)}),
  ledgerRow('invalid-date',{placedAt:'2026-11-31T12:00:00Z'}),
  ledgerRow('open-return',{result:'open',settledAt:null,returned:'10.00'}),
  ledgerRow('accepted',{modelProbability:'0.60',legModelProbability:'0.70'})
 ],{now:reviewNow,startMs:reviewStart});
 assert.equal(report.accepted,1);assert.equal(report.excluded,9);
 assert.equal(report.totals.modeledRecords,0);assert.equal(report.totals.binaryScenarioEvCents,null);
 assert.equal(report.rejectionReasons.INVALID_OR_DUPLICATE_ID,2);
 assert.equal(report.rejectionReasons.INCONSISTENT_STORED_SETTLEMENT,2);
});
test('portfolio refuses aggregate totals when the archive is truncated or contains no accepted records',()=>{
 const empty=reviewPersistedStraightWagers([],{now:reviewNow,startMs:reviewStart});
 assert.equal(empty.status,'NO_ACCEPTED_RECORDS');assert.equal(empty.totals,null);
 const truncated=reviewPersistedStraightWagers([ledgerRow('a'),ledgerRow('b')],{now:reviewNow,startMs:reviewStart,maxRows:1});
 assert.equal(truncated.status,'TRUNCATED_WINDOW');assert.equal(truncated.totals,null);assert.deepEqual(truncated.rows,[]);
});
test('portfolio route uses authenticated persisted reads without synthetic fallback or writes',()=>{
 const gateway=read('src/lib/persistedWagerReview.ts');
 const panel=read('src/components/PortfolioReview.tsx');
 const worker=read('worker/index.ts');
 assert.ok(gateway.indexOf("request.headers.get('authorization')")<gateway.indexOf('const sql=db()'));
 assert.match(gateway,/from bet_slips s/);
 assert.match(gateway,/s\.leg_count=1/);
 assert.match(gateway,/limit 501/);
 assert.doesNotMatch(gateway,/loadLedgerHistory|uploadedBetHistory|insert into|update bet_|delete from|fetch\(/i);
 assert.match(worker,/persistedWagerReviewGateway\(request,env\.CRON_SECRET\)/);
 assert.match(ui,/view==='portfolio'&&<PortfolioReview/);
 assert.match(panel,/No historical screenshots or sample figures/);
 assert.match(panel,/Binary model scenario EV/);
});

test('in-game workspace exposes separate score and movement lanes without implying a fixture join',()=>{
 const panel=read('src/components/InGameReview.tsx');
 const worker=read('worker/index.ts');
 assert.match(ui,/view==='in-game'&&<InGameReview/);
 assert.match(worker,/return d1InGameReview\(request,env\)/);
 assert.match(panel,/NO APPROVED FIXTURE JOIN/);
 assert.match(panel,/Unjoined to game states/);
 assert.match(panel,/Recent at review time/);
 assert.match(panel,/document.visibilityState==='visible'/);
});

test('release readiness remains accessible when the regular dashboard fails and resets with operator session',()=>{
 const panel=read('src/components/WorkspaceReleaseReview.tsx');
 const worker=read('worker/index.ts');
 assert.match(ui,/view==='release-review'\?<WorkspaceReleaseReview key=\{sessionRevision\} operatorToken=\{token\}\/>:!snapshot/);
 assert.match(ui,/setSessionRevision\(n=>n\+1\)/);
 assert.match(worker,/withDatabaseScope\(\(\)=>workspaceReleaseReview\(request,env\),env,ctx\)/);
 assert.match(panel,/Launch not certified/);
 assert.match(panel,/schemaBlockers/);
 assert.match(panel,/evidenceBlockers/);
 assert.match(panel,/data\.productionPromotionAuthorized!==false/);
 assert.match(panel,/request\.isCurrent\(\)/);
 assert.doesNotMatch(panel,/localStorage|sessionStorage/);
});
