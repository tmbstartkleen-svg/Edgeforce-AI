import {loadProvider} from '../tests/helpers/load-provider.mjs';

const books = {
  draftkings: 'DraftKings',
  fanduel: 'FanDuel',
};
const moneylineIds = {
  home: 'points-home-game-ml-home',
  away: 'points-away-game-ml-away',
};
const settlementKey = 'nba-full-game-moneyline';
const maxAgeMs = 5 * 60_000;
const {createPriceReviewTracker, normalizePriceReviewSource} = loadProvider('priceReview');

function reviewRow({sourceEventId, startTime, home, away, selection, bookmaker, odds, sourceTimestamp, status}) {
  return {
    sport: 'NBA', league: 'NBA', market: 'moneyline', settlementKey, period: 'FULL_GAME',
    currency: 'USD', venueType: 'SPORTSBOOK', outcomeCount: 2,
    sourceEventId, startTime, home, away, selection, bookmaker, odds, sourceTimestamp, status,
  };
}

function secondaryRows(payload) {
  if (payload?.success !== true || !Array.isArray(payload.data)) {
    throw new Error('Invalid SportsGameOdds events response.');
  }
  if (payload.nextCursor || payload.data.length > 16) {
    throw new Error('The NBA response exceeds one bounded page.');
  }
  const rows = [];
  for (const event of payload.data) {
    if (event?.leagueID !== 'NBA' || event.status?.started !== false ||
        event.status.cancelled === true || event.status.ended === true) continue;
    const home = event.teams?.home?.names?.long;
    const away = event.teams?.away?.names?.long;
    for (const [side, oddId] of Object.entries(moneylineIds)) {
      const market = event.odds?.[oddId];
      for (const [id, bookmaker] of Object.entries(books)) {
        const quote = market?.byBookmaker?.[id];
        if (!quote) continue;
        const odds = typeof quote.odds === 'string' && /^[+-]?\d+$/.test(quote.odds) ? Number(quote.odds) : NaN;
        rows.push(reviewRow({
          sourceEventId: event.eventID, startTime: event.status.startsAt, home, away,
          selection: side === 'home' ? home : away, bookmaker, odds, sourceTimestamp: quote.lastUpdatedAt,
          status: quote.available === true && market.started === false &&
            market.ended !== true && market.cancelled !== true ? 'OPEN' : 'WITHHELD',
        }));
      }
    }
  }
  return rows;
}

export function reviewNbaUpstreams(primary, secondary, now = Date.now()) {
  const primaryRows = primary.filter(row => row.sport === 'NBA' && row.league === 'NBA' && row.market === 'h2h')
    .map(row => reviewRow({...row, status: 'OPEN'}));
  const common = {books: new Set(Object.keys(books)), maxAgeMs};
  const sources = [
    normalizePriceReviewSource(primaryRows, 'the-odds-api', {
      ...common, operator: 'the-odds-api', host: 'api.the-odds-api.com',
    }, now),
    normalizePriceReviewSource(secondaryRows(secondary), 'sports-game-odds', {
      ...common, operator: 'sports-game-odds', host: 'api.sportsgameodds.com',
    }, now),
  ];
  const review = createPriceReviewTracker().build(2, sources, now);
  return {
    status: review.status,
    primaryEligibleBookMarkets: sources[0].eligibleMarkets.length,
    secondaryEligibleBookMarkets: sources[1].eligibleMarkets.length,
    corroboratedMarkets: review.corroboratedMarkets,
    rejections: review.rejections,
    recommendationsAuthorized: review.recommendationsAuthorized,
  };
}

export async function fetchNbaSecondary(apiKey, now = Date.now(), fetcher = fetch) {
  const url = new URL('https://api.sportsgameodds.com/v2/events');
  url.search = new URLSearchParams({
    leagueID: 'NBA', started: 'false', oddsAvailable: 'true', includeAltLines: 'false',
    startsAfter: new Date(now).toISOString(), startsBefore: new Date(now + 24 * 60 * 60_000).toISOString(),
    oddID: Object.values(moneylineIds).join(','), bookmakerID: Object.keys(books).join(','), limit: '16',
  });
  const response = await fetcher(url, {
    headers: {'x-api-key': apiKey, Accept: 'application/json'},
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`SportsGameOdds request returned HTTP ${response.status}.`);
  }
  if (!response.body) throw new Error('SportsGameOdds returned no response body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let json = '';
  let bytes = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 512 * 1024) throw new Error('SportsGameOdds response exceeded 512 KB.');
      json += decoder.decode(value, {stream: true});
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
