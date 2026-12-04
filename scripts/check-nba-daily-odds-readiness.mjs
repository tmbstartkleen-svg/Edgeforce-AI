import postgres from 'postgres';
import {loadProvider} from '../tests/helpers/load-provider.mjs';

async function main() {
  const database = process.env.DATABASE_URL;
  if (!database) {
    console.log(JSON.stringify({status: 'UNCONFIGURED'}));
    return;
  }
  const sql = postgres(database, {prepare: false, connect_timeout: 8});
  try {
    const {nbaDailyOddsReadiness} = loadProvider('nbaDailyOdds', {'../db': {db: () => sql}});
    console.log(JSON.stringify(await nbaDailyOddsReadiness()));
  } finally {
    await sql.end({timeout: 5});
  }
}

main().catch(() => {
  console.error('The NBA snapshot status could not be read.');
  process.exitCode = 1;
});
