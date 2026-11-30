import test from 'node:test';import assert from 'node:assert/strict';
import {exactCandidate} from '../scripts/historical-market-expansion.mjs';
const slug='nba-por-det-2026-01-15',teams=[{name:'Trail Blazers'},{name:'Pistons'}],dateLabel='January 15',timeLabel='7:00 PM';
const criteria={slug,teams,dateLabel,timeLabel};
const mk=()=>({slug,closed:true,outcomes:'["Trail Blazers","Pistons"]',clobTokenIds:'["123","456"]',description:'January 15, 7:00 PM ET. If the Trail Blazers win, or the Pistons win, including overtime. If canceled or postponed, 50-50.'});
test('exact candidate requires correct teams, time, rules and unique tokens',()=>{const m=mk();assert.equal(exactCandidate({slug,markets:[m]},criteria),m);});
test('wrong date, team, time or settlement terms rejected',()=>{for(const patch of [{description:mk().description.replace('January 15','January 16')},{description:mk().description.replace('7:00 PM','7:30 PM')},{description:mk().description.replace('overtime','regulation')},{outcomes:'["Trail Blazers","Heat"]'},{clobTokenIds:'["123","123"]'},{closed:false}])assert.equal(exactCandidate({slug,markets:[{...mk(),...patch}]},criteria),null);});
test('ambiguous markets or different event slug rejected',()=>{assert.equal(exactCandidate({slug,markets:[mk(),mk()]},criteria),null);assert.equal(exactCandidate({slug:'different',markets:[mk()]},criteria),null);});

test('observed provider time format without AM/PM space is equivalent',()=>{const m=mk();m.description=m.description.replace('January 15, 7:00 PM ET','scheduled for January 15 at 7:00PM ET');assert.equal(exactCandidate({slug,markets:[m]},criteria),m);});
test('time normalization retains exact hour, minute, meridiem, date and Eastern timezone',()=>{for(const t of ['7:30PM ET','7:00AM ET','8:00PM ET','17:00PM ET','7:00PM PT','7:00PM UTC']){const m=mk();m.description=m.description.replace('January 15, 7:00 PM ET','scheduled for January 15 at '+t);assert.equal(exactCandidate({slug,markets:[m]},criteria),null,t);}const m=mk();m.description=m.description.replace('January 15, 7:00 PM ET','January 15 at 8:00PM ET; January 16 at 7:00PM ET');assert.equal(exactCandidate({slug,markets:[m]},criteria),null);});
