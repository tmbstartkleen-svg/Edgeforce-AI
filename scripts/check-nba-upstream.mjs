import postgres from 'postgres';
import {loadProvider} from '../tests/helpers/load-provider.mjs';
import {fetchNbaSecondary, reviewNbaUpstreams} from './nba-upstream-review.mjs';

async function main() {
  const apiKey = process.env.SPORTS_GAME_ODDS_API_KEY?.trim();
  if (!apiKey) {
    console.log(JSON.stringify({status: 'SECONDARY_CREDENTIAL_MISSING', providerRequests: 0}));
    return;
  }
  const database = process.env.DATABASE_URL;
  if (!database) {
    console.log(JSON.stringify({status: 'PRIMARY_DATABASE_UNCONFIGURED', providerRequests: 0}));
    return;
  }
  const sql = postgres(database, {prepare: false, connect_timeout: 8});
  try {
    const {readNbaDailyOdds} = loadProvider('nbaDailyOdds', {'../db': {db: () => sql}});
    const primary = await readNbaDailyOdds(5);
    if (!primary) {
      console.log(JSON.stringify({status: 'NO_FRESH_PRIMARY_SNAPSHOT', providerRequests: 0}));
      return;
    }
    const secondary = await fetchNbaSecondary(apiKey);
    const review = reviewNbaUpstreams(primary.data, secondary);
    console.log(JSON.stringify({...review, primaryProviderRequests: 0, secondaryProviderRequests: 1}, null, 2));
  } finally {
    await sql.end({timeout: 5});
  }
}

main().catch(() => {
  console.error('The NBA upstream review could not verify the source contract or complete the read.');
  process.exitCode = 1;
});
