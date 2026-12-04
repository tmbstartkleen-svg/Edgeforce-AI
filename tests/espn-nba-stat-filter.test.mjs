import assert from 'node:assert/strict';
import test from 'node:test';
import {recentEspnStatRows, screenEspnNbaSlate} from '../scripts/espn-nba-stat-filter.mjs';

const date = '2026-12-12';
const season = {type: 2, year: 2027};
const events = Array.from({length: 10}, (_, index) => ({
  id: String(index + 1),
  date: `2026-12-${String(index + 1).padStart(2, '0')}T22:00:00Z`,
  season,
  status: {type: {name: 'STATUS_FINAL', completed: true}},
}));
const log = {
  names: ['points', 'totalRebounds', 'assists', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted'],
  events: Object.fromEntries(events.map(event => [event.id, {
    gameDate: event.date, links: [{href: `https://www.espn.com/nba/boxscore/_/gameId/${event.id}`}],
  }])),
  seasonTypes: [
    {displayName: '2026-27 Regular Season', categories: [{
      events: events.map((event, index) => ({eventId: event.id, stats: [String(15 + index), '7', '5', '3-7']})),
    }]},
    {displayName: '2026-27 Preseason', categories: [{events: [{eventId: '99', stats: ['80']}]}]},
  ],
};

test('reads threes and PRA from ESPN game logs and excludes the selected date', () => {
  assert.equal(recentEspnStatRows(log, 'threes', date)[0].stat, 3);
  assert.equal(recentEspnStatRows(log, 'pra', date)[0].stat, 36);
  assert.equal(recentEspnStatRows(log, 'points', '2026-12-10').length, 9);
});

test('screens the roster and requires ten ESPN-confirmed completed appearances', async () => {
  let unfinished = false;
  const pathLog = [];
  const request = async path => {
    pathLog.push(path);
    if (path.includes('dates=20261212')) return {events: [{
      id: '99', name: 'Visitors at Home', date: '2026-12-12T22:00:00Z', season,
      status: {type: {state: 'pre'}},
      competitions: [{competitors: [{team: {id: '5', abbreviation: 'PHI'}}]}],
    }]};
    if (path.includes('/roster')) return {team: {id: '5'}, athletes: [{id: '42', displayName: 'Example Player'}]};
    if (path.includes('/gamelog')) return log;
    const matching = events.filter(event => event.date.slice(0, 10).replaceAll('-', '') === path.split('=')[1]);
    return {events: unfinished ? matching.filter(event => event.id !== '8') : matching};
  };
  const options = {date, stat: 'points', threshold: 19, direction: 'at-least', minimumHits: 6, request};
  const verified = await screenEspnNbaSlate(options);
  assert.equal(verified.rosteredPlayers, 1);
  assert.equal(verified.verifiedPlayers, 1);
  assert.deepEqual(verified.results.map(row => [row.player, row.matches, row.average]), [['Example Player', 6, 19.5]]);
  assert.ok(pathLog.every(path => /\/scoreboard\?|\/roster\?|\/gamelog\?/.test(path)));
  assert.equal((await screenEspnNbaSlate({...options, threshold: 20, direction: 'at-most'})).results[0].matches, 6);
  unfinished = true;
  const incomplete = await screenEspnNbaSlate(options);
  assert.equal(incomplete.verifiedPlayers, 0);
  assert.deepEqual(incomplete.results, []);
});
