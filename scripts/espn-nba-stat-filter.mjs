import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {normalizeEspnGameLogEvidence} from '../src/lib/intelligence-core/espn-game-log-evidence.mjs';

const origin = 'https://site.api.espn.com';
const nba = '/apis/site/v2/sports/basketball/nba';
const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const stats = {
  points: ['points'],
  rebounds: ['totalRebounds'],
  assists: ['assists'],
  threes: ['threePointFieldGoalsMade-threePointFieldGoalsAttempted'],
  steals: ['steals'],
  blocks: ['blocks'],
  turnovers: ['turnovers'],
  pra: ['points', 'totalRebounds', 'assists'],
  'steals-blocks': ['steals', 'blocks'],
};
const windowSize = 10;
const day = value => eastern.format(new Date(value));
const id = value => typeof value === 'string' && /^[0-9]+$/.test(value) ? value : null;

async function espn(path) {
  const response = await fetch(new URL(path, origin), {
    headers: {Accept: 'application/json'}, redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`ESPN returned HTTP ${response.status}`);
  return response.json();
}

async function mapBatches(items, fn) {
  const results = [];
  for (let index = 0; index < items.length; index += 6) {
    results.push(...await Promise.all(items.slice(index, index + 6).map(fn)));
  }
  return results;
}

function scoreboardPath(date) {
  return `${nba}/scoreboard?dates=${date.replaceAll('-', '')}`;
}

function statValue(values, columns, stat) {
  let total = 0;
  for (const column of columns) {
    const value = String(values?.[column] ?? '');
    if (stat === 'threes') {
      const pair = value.match(/^(\d+)-(\d+)$/);
      return pair && Number(pair[1]) <= Number(pair[2]) ? Number(pair[1]) : null;
    }
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return null;
    total += Number(value);
  }
  return total;
}

export function recentEspnStatRows(payload, stat, date) {
  const components = stats[stat];
  const names = payload?.names;
  const seasons = payload?.seasonTypes;
  if (!components || !Array.isArray(names) || !Array.isArray(seasons)) return [];
  const columns = components.map(field => names.indexOf(field));
  if (columns.some(index => index < 0 || names.indexOf(names[index], index + 1) !== -1)) return [];
  const regular = seasons.filter(season => season.displayName?.endsWith(' Regular Season'));
  if (regular.length !== 1 || !Array.isArray(regular[0].categories)) return [];
  const seen = new Set();
  const appearances = [];
  for (const group of regular[0].categories) {
    for (const row of group.events ?? []) {
      const eventId = id(row.eventId);
      const event = payload.events?.[eventId];
      const start = Date.parse(event?.gameDate ?? '');
      if (!eventId || !Number.isFinite(start) || seen.has(eventId)) return [];
      seen.add(eventId);
      if (day(start) >= date || row.didNotPlay === true) continue;
      appearances.push({eventId, date: event.gameDate, start, links: event.links, stat: statValue(row.stats, columns, stat)});
    }
  }
  return appearances.sort((a, b) => b.start - a.start).slice(0, windowSize);
}

export async function screenEspnNbaSlate({date, stat, threshold, direction, minimumHits, team, request = espn}) {
  const scoreboard = await request(scoreboardPath(date));
  if (!Array.isArray(scoreboard?.events)) throw new Error('ESPN returned an invalid NBA scoreboard');
  const slate = scoreboard.events.filter(event =>
    event.status?.type?.state === 'pre' && event.season?.type === 2 &&
    Number.isFinite(Date.parse(event.date)) && day(event.date) === date);
  const games = slate.map(event => ({id: event.id, name: event.name, startsAt: event.date}));
  const teams = new Map();
  for (const game of slate) {
    for (const {team: entry} of game.competitions?.[0]?.competitors ?? []) {
      if (id(entry?.id) && (!team || entry.abbreviation === team)) {
        teams.set(entry.id, {id: entry.id, abbreviation: entry.abbreviation, season: game.season.year});
      }
    }
  }
  const rosters = await mapBatches([...teams.values()], async entry => {
    const roster = await request(`${nba}/teams/${entry.id}/roster?season=${entry.season}`);
    if (roster.team?.id !== entry.id || !Array.isArray(roster.athletes)) {
      throw new Error(`ESPN returned an invalid roster for ${entry.abbreviation}`);
    }
    return roster.athletes.filter(athlete => id(athlete.id) && athlete.displayName)
      .map(athlete => ({id: athlete.id, name: athlete.displayName, team: entry.abbreviation, season: entry.season}));
  });
  const players = rosters.flat();
  const logs = await mapBatches(players, async athlete => {
    try {
      const path = `/apis/common/v3/sports/basketball/nba/athletes/${athlete.id}/gamelog?season=${athlete.season}`;
      const rows = recentEspnStatRows(await request(path), stat, date);
      return {athlete, rows};
    } catch {
      return {athlete, rows: [], unavailable: true};
    }
  });
  const gameDays = [...new Set(logs.flatMap(log => log.rows.map(row => day(row.start))))];
  const finals = new Map();
  let unavailableGameDays = 0;
  await mapBatches(gameDays, async dayKey => {
    try {
      const scoreboard = await request(scoreboardPath(dayKey));
      if (!Array.isArray(scoreboard?.events)) throw new Error('Invalid scoreboard');
      for (const event of scoreboard.events) {
        if (event.season?.type === 2 && event.status?.type?.name === 'STATUS_FINAL' &&
            event.status.type.completed === true && Number.isFinite(Date.parse(event.date)) && day(event.date) === dayKey) {
          finals.set(event.id, event);
        }
      }
    } catch {
      unavailableGameDays++;
    }
  });
  const observedAt = new Date().toISOString();
  let verifiedPlayers = 0;
  const results = [];
  for (const {athlete, rows} of logs) {
    if (rows.length !== windowSize || rows.some(row => row.stat === null)) continue;
    const evidence = normalizeEspnGameLogEvidence({
      athleteId: athlete.id, observedAt, payload: {names: [stat], events: rows.map(row => {
        const event = finals.get(row.eventId);
        return {
          eventId: row.eventId, date: row.date, links: row.links, stats: [row.stat],
          status: Date.parse(event?.date ?? '') === row.start ? event.status : undefined,
        };
      })},
    });
    if (evidence.rows.length !== windowSize) continue;
    verifiedPlayers++;
    const values = evidence.rows.map(game => game.stats[stat]);
    const matches = values.filter(value => direction === 'at-most' ? value <= threshold : value >= threshold).length;
    if (matches >= minimumHits) results.push({
      player: athlete.name, playerId: athlete.id, team: athlete.team, matches,
      average: Math.round(values.reduce((sum, value) => sum + value, 0) * 10 / windowSize) / 10,
      games: evidence.rows.map(game => ({date: day(game.date), value: game.stats[stat], source: game.sourceUrl})),
    });
  }
  results.sort((a, b) => b.matches - a.matches ||
    (direction === 'at-most' ? a.average - b.average : b.average - a.average) || a.player.localeCompare(b.player));
  return {
    date, observedAt, source: 'ESPN', slate: games,
    filter: {stat, direction, threshold, minimumHits, appearances: windowSize},
    rosteredPlayers: players.length, verifiedPlayers,
    unavailableGameLogs: logs.filter(log => log.unavailable).length, unavailableGameDays, results,
  };
}

function parseOptions(args) {
  const {values} = parseArgs({args, options: {
    date: {type: 'string', default: day(Date.now())},
    stat: {type: 'string', default: 'points'},
    'at-least': {type: 'string'},
    'at-most': {type: 'string'},
    'min-hits': {type: 'string', default: '6'},
    team: {type: 'string'},
    help: {type: 'boolean'},
  }});
  if (values.help) return null;
  const date = values.date;
  const calendar = new Date(`${date}T00:00:00Z`);
  const direction = values['at-most'] === undefined ? 'at-least' : 'at-most';
  const thresholdText = values[direction] ?? (values.stat === 'points' ? '20' : '');
  const threshold = Number(thresholdText);
  const minimumHits = Number(values['min-hits']);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(calendar.getTime()) ||
      calendar.toISOString().slice(0, 10) !== date || !Object.hasOwn(stats, values.stat) ||
      (values['at-least'] !== undefined && values['at-most'] !== undefined) ||
      !/^\d+$/.test(thresholdText) || !Number.isSafeInteger(threshold) ||
      !/^\d+$/.test(values['min-hits']) || minimumHits < 1 || minimumHits > windowSize) {
    throw new Error('Use one supported stat, a whole-number threshold and a minimum of 1–10 matches.');
  }
  return {date, stat: values.stat, direction, threshold, minimumHits, team: values.team?.toUpperCase()};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseOptions(process.argv.slice(2));
    if (options) console.log(JSON.stringify(await screenEspnNbaSlate(options), null, 2));
    else {
      console.log('Usage: node scripts/espn-nba-stat-filter.mjs [--date YYYY-MM-DD] [--team PHI] [--stat STAT] [--at-least N | --at-most N] [--min-hits N]');
      console.log(`Stats: ${Object.keys(stats).join(', ')}. Default: 20+ points in at least 6 of the last 10 completed appearances.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
