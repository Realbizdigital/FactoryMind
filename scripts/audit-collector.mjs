/**
 * Collect a FactoryMind account's audit log for a SIEM and verify its hash chain on the way.
 *
 *   FACTORYMIND_TOKEN=fmk_... node scripts/audit-collector.mjs \
 *     --url https://factorymind.example.com --state audit-state.json --out audit.ndjson
 *
 * Each run pulls GET /api/v1/audit/stream from the position kept in the state file, checks
 * every record against the one before (positions, links, hashes, pruning), appends the
 * records it accepted to the output file as NDJSON and saves the position and hash it
 * reached. Run it from a scheduler, one process per state file. Records are appended
 * before the state is saved, so a crash repeats records rather than losing them; dedupe on
 * accountId and seq. The token needs only audit:read. Exit codes: 0 verified, 1 the chain
 * failed a check (records before the problem are kept), 2 a usage or request error.
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GENESIS_HASH = 'genesis';
const PAGE_LIMIT = 1000;
/** Pages per run: 200,000 events, about seven minutes at the stream's rate limit. */
const MAX_PAGES = 200;
const MAX_RETRIES = 5;

/** The event's hash, computed as the server computes it. */
export function linkHash(previous, event) {
  return createHash('sha256')
    .update(previous)
    .update('\n')
    .update(
      JSON.stringify([
        event.seq,
        event.accountId,
        event.event,
        event.resourceId,
        event.metadataJson,
        event.createdAt,
        event.actorId,
      ])
    )
    .digest('hex');
}

/**
 * Nothing read yet: the first event must link to the genesis. `hash` becomes null after
 * records without hashes (a workspace member's view), when only positions can be checked;
 * `anchor` is a pruned start that an audit.pruned event has yet to vouch for.
 */
export function initialState() {
  return { accountId: null, next: 0, hash: GENESIS_HASH, anchor: null };
}

function problemWith(state, item) {
  const expected = state.next + 1;
  if (item.seq !== expected)
    return {
      seq: Math.min(expected, item.seq),
      reason: item.seq > expected ? 'missing' : 'out_of_order',
    };
  if ('gap' in item)
    return item.gap === 'pruned' && state.next > 0
      ? { seq: item.seq, reason: 'pruned' }
      : null;
  if (state.accountId !== null && item.accountId !== state.accountId)
    return { seq: item.seq, reason: 'account_changed' };
  if (item.hash !== null) {
    if (linkHash(item.prevHash, item) !== item.hash)
      return { seq: item.seq, reason: 'altered' };
    if (state.hash !== null && item.prevHash !== state.hash)
      return { seq: item.seq, reason: 'relinked' };
  }
  if (attests(state, item)) {
    const metadata = JSON.parse(item.metadataJson);
    if (
      state.anchor.hash !== null &&
      metadata.anchorHash !== undefined &&
      metadata.anchorHash !== state.anchor.hash
    )
      return { seq: state.anchor.seq, reason: 'unattested_anchor' };
  }
  return null;
}
function attests(state, item) {
  return (
    state.anchor !== null &&
    item.event === 'audit.pruned' &&
    JSON.parse(item.metadataJson).throughSeq === state.anchor.seq
  );
}
function advance(state, item) {
  if ('gap' in item)
    return {
      ...state,
      next: item.throughSeq,
      hash: item.hash,
      anchor:
        item.gap === 'pruned'
          ? { seq: item.throughSeq, hash: item.hash }
          : state.anchor,
    };
  return {
    accountId: item.accountId,
    next: item.seq,
    hash: item.hash,
    anchor: attests(state, item) ? null : state.anchor,
  };
}

/**
 * Check one page of the stream against the state reached so far. Returns the records
 * accepted, the state after them and the first problem: `truncated` (the head is behind
 * the position already read), `missing`, `out_of_order`, `pruned` (events removed before
 * they were read), `account_changed`, `altered`, `relinked` or `unattested_anchor` (a
 * pruned start that no audit.pruned event names, found once the collector catches up).
 */
export function verifyPage(state, page) {
  if (page.head < state.next)
    return {
      state,
      accepted: [],
      problem: { seq: page.head + 1, reason: 'truncated' },
    };
  let current = state;
  const accepted = [];
  for (const item of page.items) {
    const problem = problemWith(current, item);
    if (problem) return { state: current, accepted, problem };
    current = advance(current, item);
    accepted.push(item);
  }
  if (page.next !== current.next)
    return {
      state: current,
      accepted,
      problem: { seq: current.next + 1, reason: 'missing' },
    };
  if (current.anchor !== null && current.next === page.head)
    return {
      state: current,
      accepted,
      problem: { seq: current.anchor.seq, reason: 'unattested_anchor' },
    };
  return { state: current, accepted, problem: null };
}

/** Only HTTPS carries the token, apart from a server on this machine. */
export function streamOrigin(url) {
  const parsed = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local))
    throw new Error('Use an https:// URL; http:// is accepted for localhost.');
  return parsed.origin;
}

async function fetchPage(options, after) {
  const url = new URL('/api/v1/audit/stream', options.origin);
  url.searchParams.set('after', String(after));
  url.searchParams.set('limit', String(PAGE_LIMIT));
  for (let attempt = 0; ; attempt += 1) {
    const response = await options.fetch(url, {
      headers: { Authorization: 'Bearer ' + options.token },
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 429 && attempt < MAX_RETRIES) {
      const seconds = Number(response.headers.get('Retry-After')) || 1;
      await options.sleep(Math.min(seconds, 60) * 1000);
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        [
          `The server answered ${response.status}`,
          body.error?.code ? ' ' + body.error.code : '',
          body.error?.message ? ': ' + body.error.message : '',
        ].join('')
      );
    return body.data;
  }
}

/**
 * Pull and verify pages until the collector reaches the head, finds a problem or has read
 * MAX_PAGES. `write` receives the accepted records of each page before `save` receives the
 * state after them.
 */
export async function collect(options) {
  let state = options.state;
  let collected = 0;
  let head = 0;
  let problem = null;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const page = await fetchPage(options, state.next);
    const result = verifyPage(state, page);
    if (result.accepted.length) options.write(result.accepted);
    state = result.state;
    options.save(state);
    collected += result.accepted.filter((item) => !('gap' in item)).length;
    head = page.head;
    problem = result.problem;
    if (problem || state.next >= head) break;
  }
  return { state, collected, head, problem };
}

function isState(value) {
  const position = (number) => Number.isSafeInteger(number) && number >= 0;
  const hash = (text) => text === null || typeof text === 'string';
  return (
    value !== null &&
    typeof value === 'object' &&
    (value.accountId === null || typeof value.accountId === 'string') &&
    position(value.next) &&
    hash(value.hash) &&
    (value.anchor === null ||
      (typeof value.anchor === 'object' &&
        position(value.anchor.seq) &&
        hash(value.anchor.hash)))
  );
}
function loadState(file) {
  if (!existsSync(file)) return initialState();
  const value = JSON.parse(readFileSync(file, 'utf8'));
  if (!isState(value)) throw new Error(`${file} is not a collector state.`);
  return value;
}
/** Write the state next to its file and rename it into place, so it is never half written. */
function saveState(file, state) {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.tmp`
  );
  writeFileSync(temporary, JSON.stringify(state) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]?.replace(/^--/, '');
    if (
      !['url', 'state', 'out'].includes(name) ||
      argv[index + 1] === undefined
    )
      throw new Error(
        'Usage: audit-collector.mjs --url <origin> --state <file> --out <file>'
      );
    options[name] = argv[index + 1];
  }
  for (const name of ['url', 'state', 'out'])
    if (!options[name]) throw new Error(`--${name} is required.`);
  return options;
}

/**
 * Run as the command line does and return the exit code.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {{ fetch?: typeof globalThis.fetch, log?: Pick<Console, 'log' | 'error'> }} [io]
 */
export async function main(
  argv,
  env,
  { fetch = globalThis.fetch, log = console } = {}
) {
  let result;
  try {
    const options = parseArguments(argv);
    if (!env.FACTORYMIND_TOKEN)
      throw new Error('Set FACTORYMIND_TOKEN to an API token with audit:read.');
    result = await collect({
      origin: streamOrigin(options.url),
      token: env.FACTORYMIND_TOKEN,
      state: loadState(options.state),
      fetch,
      sleep: (milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)),
      write: (records) =>
        appendFileSync(
          options.out,
          records.map((record) => JSON.stringify(record) + '\n').join(''),
          { mode: 0o600 }
        ),
      save: (state) => saveState(options.state, state),
    });
  } catch (error) {
    log.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const reached = `Collected ${result.collected} event${result.collected === 1 ? '' : 's'} up to position ${result.state.next} of ${result.head}`;
  if (result.problem) {
    log.error(
      `Audit chain problem at position ${result.problem.seq}: ${result.problem.reason}. ${reached}; the state stays there.`
    );
    return 1;
  }
  log.log(
    `${reached}; ${result.state.hash === null ? 'positions verified (this view has no hashes)' : 'chain verified'}${result.state.next < result.head ? '; run again to continue' : ''}.`
  );
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  process.exitCode = await main(process.argv.slice(2), process.env);
