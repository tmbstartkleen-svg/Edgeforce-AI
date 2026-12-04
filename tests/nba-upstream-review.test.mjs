import assert from 'node:assert/strict';
import test from 'node:test';
import {fetchNbaSecondary, reviewNbaUpstreams} from '../scripts/nba-upstream-review.mjs';

const now = Date.parse('2026-12-04T23:30:00Z');
const startTime = '2026-12-05T00:10:00Z';
const sourceTimestamp = '2026-12-04T23:29:00Z';
const home = 'Boston Celtics';
const away = 'Miami Heat';
const primary = [home, away].map((selection, index) => ({
  sport: 'NBA', league: 'NBA', market: 'h2h', home, away, selection, sourceEventId: 'odds-api-event',
  startTime, bookmaker: 'DraftKings', odds: index ? 115 : -125, sourceTimestamp,
}));

function secondary({book = 'fanduel', awayQuote = {}, awayName = away, started = false} = {}) {
  const quote = {available: true, lastUpdatedAt: sourceTimestamp};
  return {
    success: true,
    data: [{
      leagueID: 'NBA', eventID: 'sports-game-odds-event', status: {started, startsAt: startTime},
      teams: {home: {names: {long: home}}, away: {names: {long: awayName}}},
      odds: {
        'points-home-game-ml-home': {started: false, byBookmaker: {[book]: {...quote, odds: '-125'}}},
        'points-away-game-ml-away': {started: false, byBookmaker: {[book]: {...quote, odds: '+115', ...awayQuote}}},
      },
    }],
  };
}

test('two distinct sportsbooks and upstreams corroborate a matched current fixture for review', () => {
  const result = reviewNbaUpstreams(primary, secondary(), now);
  assert.equal(result.status, 'CORROBORATED');
  assert.equal(result.primaryEligibleBookMarkets, 1);
  assert.equal(result.secondaryEligibleBookMarkets, 1);
  assert.equal(result.corroboratedMarkets, 1);
  assert.equal(result.recommendationsAuthorized, false);
});

test('duplicate books, changed fixtures, missing timestamps, closed sides and expired prices do not corroborate', () => {
  for (const payload of [
    secondary({book: 'draftkings'}),
    secondary({awayName: 'Orlando Magic'}),
    secondary({awayQuote: {lastUpdatedAt: undefined}}),
    secondary({awayQuote: {available: false}}),
    secondary({awayQuote: {odds: '1.25'}}),
    secondary({started: true}),
  ]) {
    assert.equal(reviewNbaUpstreams(primary, payload, now).corroboratedMarkets, 0);
  }
  assert.equal(reviewNbaUpstreams(primary, secondary(), now + 5 * 60_000).corroboratedMarkets, 0);
  assert.throws(() => reviewNbaUpstreams(primary, {...secondary(), nextCursor: 'next'}, now), /one bounded page/);
});

test('SportsGameOdds audit sends one NBA moneyline request with its key only in the header', async () => {
  let requests = 0;
  const response = await fetchNbaSecondary('fixture-secret', now, async (url, init) => {
    requests++;
    assert.equal(url.origin, 'https://api.sportsgameodds.com');
    assert.equal(url.searchParams.get('leagueID'), 'NBA');
    assert.equal(url.searchParams.get('bookmakerID'), 'draftkings,fanduel');
    assert.equal(url.searchParams.get('oddID'), 'points-home-game-ml-home,points-away-game-ml-away');
    assert.equal(url.href.includes('fixture-secret'), false);
    assert.equal(init.headers['x-api-key'], 'fixture-secret');
    assert.equal(init.redirect, 'error');
    return Response.json(secondary());
  });
  assert.equal(requests, 1);
  assert.equal(reviewNbaUpstreams(primary, response, now).corroboratedMarkets, 1);
});
