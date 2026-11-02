import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Commit types, as in the Conventional Commits specification and CONTRIBUTING.md. */
export const COMMIT_TYPES = [
  'feat',
  'fix',
  'refactor',
  'test',
  'docs',
  'chore',
  'ci',
  'build',
  'perf',
];
export const SUBJECT_LIMIT = 72;

const HEADER =
  /^(?<type>[a-z]+)(?:\((?<scope>[^()\s]*)\))?(?<breaking>!)?:(?: (?<description>.*))?$/;
const SCOPE = /^[a-z0-9][a-z0-9./-]*$/;
// Git writes these subjects itself; they are accepted as they are.
const GENERATED = /^(Merge |Revert ")/;
const SCISSORS = /^# -+ >8 -+$/;

/** The message as Git stores it: comment lines and everything below the scissors removed. */
function cleaned(message) {
  const lines = [];
  for (const line of message.replace(/\r\n/g, '\n').split('\n')) {
    if (SCISSORS.test(line)) break;
    if (!line.startsWith('#')) lines.push(line.trimEnd());
  }
  while (lines.length && !lines[0]) lines.shift();
  return lines;
}

/** Every way `message` breaks the commit convention; empty when it follows it. */
export function commitMessageProblems(message) {
  const [subject = '', separator] = cleaned(message);
  if (!subject) return ['The message is empty.'];
  const problems = [];
  if (subject.length > SUBJECT_LIMIT)
    problems.push(
      `The subject is ${subject.length} characters; keep it to ${SUBJECT_LIMIT}.`
    );
  if (separator)
    problems.push('Leave a blank line between the subject and the body.');
  if (GENERATED.test(subject)) return problems;
  const header = HEADER.exec(subject);
  if (!header) {
    problems.push(
      'Write the subject as `type(scope): description`, for example `fix(api): reject empty batches`.'
    );
    return problems;
  }
  const { type, scope, description } = header.groups;
  if (!COMMIT_TYPES.includes(type))
    problems.push(`Use one of these types: ${COMMIT_TYPES.join(', ')}.`);
  if (scope !== undefined && !SCOPE.test(scope))
    problems.push(
      'Write the scope in lower case, such as `webhooks` or `work-orders`.'
    );
  if (!description?.trim())
    problems.push('Describe the change after the colon.');
  return problems;
}

/** The full messages of the commits in a range such as `base..head`, oldest first. */
function rangeMessages(range) {
  const ids = execFileSync('git', ['rev-list', '--reverse', range], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  return ids.map((id) => ({
    id,
    message: execFileSync('git', ['show', '-s', '--format=%B', id], {
      encoding: 'utf8',
    }),
  }));
}

function main(args) {
  if (!args[0] || (args[0] === '--range' && !args[1])) {
    console.error(
      'Usage: check-commit-message.mjs <message file> | --range <base>..<head>'
    );
    return 2;
  }
  const commits =
    args[0] === '--range'
      ? rangeMessages(args[1])
      : [{ id: args[0], message: readFileSync(args[0], 'utf8') }];
  let failed = false;
  for (const { id, message } of commits) {
    const problems = commitMessageProblems(message);
    if (!problems.length) continue;
    failed = true;
    console.error(`${id}: ${cleaned(message)[0] ?? ''}`);
    for (const problem of problems) console.error(`  ${problem}`);
  }
  if (failed)
    console.error(
      'Commit messages follow Conventional Commits; see CONTRIBUTING.md.'
    );
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = main(process.argv.slice(2));
