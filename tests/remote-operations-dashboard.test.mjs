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
 assert.match(ui,/'paper-scalp'>\('opportunities'\)/);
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
