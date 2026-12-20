import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTEXT, MAX_FILES, checkCompare, classify, main, statusFor, walkPatch } from './review-gates.mjs';

mock.method(console, 'log', () => {});

// A valid one-hunk patch from lines such as '+a', '-b', ' c'.
const count = (lines, c) => lines.filter((l) => l[0] === c).length;
const hunk = (...lines) => [`@@ -1,${lines.length - count(lines, '+')} +1,${lines.length - count(lines, '-')} @@`, ...lines].join('\n');
const f = (filename, lines = ['+const a = 1;'], extra = {}) => ({ filename, status: 'modified', patch: hunk(...lines), additions: count(lines, '+'), deletions: count(lines, '-'), ...extra });
const triggered = (...files) => classify(files).triggered;
const UI = 'packages/client/src/a.tsx';

test('plain UI and docs-only changes are untriggered', () => {
  assert.equal(triggered(f('packages/client/src/components/inventory/ConsumptionLogger.tsx')), false);
  assert.equal(triggered(f('README.md')), false);
});

test('every trigger path triggers, also inside a mixed diff', () => {
  for (const path of [
    '.github/workflows/ci.yml', '.github/scripts/review-gates.mjs', 'pnpm-lock.yaml', 'packages/client/package.json',
    'packages/server/src/migrations/0011_x.sql', 'packages/server/src/db/schema.ts', 'packages/server/src/middleware/auth.ts',
    'packages/server/src/services/tenantScope.ts', 'packages/server/src/routes/prep.ts', 'mobile/src/auth/session.ts',
    'mobile/.env.example', 'scripts/db-bootstrap.mjs',
  ]) {
    assert.equal(triggered(f(path)), true, path);
    assert.equal(triggered(f('README.md'), f(path)), true, path);
  }
});

test('a rename out of a trigger path triggers', () => {
  const r = classify([f(UI, ['+x'], { status: 'renamed', previous_filename: 'packages/server/src/db/schema.ts' })]);
  assert.match(r.reasons.join(), /schema/);
});

test('a rename or copy without a valid previous path fails closed, with it the old path is checked', () => {
  for (const status of ['renamed', 'copied']) {
    for (const previous_filename of [undefined, '', null, 42, UI]) {
      const r = classify([f(UI, ['+x'], { status, previous_filename })]);
      assert.match(r.reasons.join(), /without a valid previous path/, `${status} ${previous_filename}`);
    }
    assert.equal(triggered(f(UI, ['+x'], { status, previous_filename: 'docs/old.md' })), false);
    assert.match(classify([f(UI, ['+x'], { status, previous_filename: 'packages/server/src/db/schema.ts' })]).reasons.join(), /schema/);
  }
  assert.equal(triggered(f(UI, ['+x'], { status: 'modified' })), false);
});

test('trigger terms in added or removed lines inside a safe path trigger', () => {
  assert.equal(triggered(f(UI, ['+fetch("https://x")'])), true);
  assert.equal(triggered(f(UI, ['-const token = 1;', '+const a = 1;'])), true);
  assert.equal(triggered(f(UI, ['--- token = 1', '+const a = 1;'])), true);
});

test('removed files are inspected by path and by body', () => {
  const gone = (name, line) => f(name, [line], { status: 'removed', patch: `@@ -1 +0,0 @@\n${line}` });
  assert.equal(triggered(gone('packages/server/src/middleware/auth.ts', '-x')), true);
  assert.equal(triggered(gone(UI, '-fetch("x")')), true);
});

test('fail closed: empty, missing patch, bad entry, unknown status, API ceiling', () => {
  assert.equal(classify([]).triggered, true);
  assert.equal(classify(undefined).triggered, true);
  assert.equal(triggered({ filename: UI, status: 'modified' }), true);
  assert.equal(triggered({ status: 'modified' }), true);
  assert.equal(triggered(f(UI, ['+x'], { status: 'weird' })), true);
  assert.equal(classify(Array.from({ length: MAX_FILES }, (_, i) => f(`packages/client/src/c${i}.tsx`))).triggered, true);
});

test('additions and removals are checked apart: a right total with a wrong split triggers', () => {
  const lines = ['+a', '-b'];
  assert.match(classify([f(UI, lines, { additions: 2, deletions: 0 })]).reasons.join(), /added lines do not match/);
  assert.match(classify([f(UI, lines, { additions: 0, deletions: 2 })]).reasons.join(), /removed lines do not match/);
  assert.equal(triggered(f(UI, lines, { additions: undefined })), true);
  assert.equal(triggered(f(UI, lines)), false);
});

test('walkPatch accepts several hunks and rejects missing, short, padded or bad hunks', () => {
  const patch = ['@@ -1,2 +1,2 @@ fn', ' c', '-a', '+b', '@@ -10 +10 @@', '-x', '+y', '\\ No newline at end of file'].join('\n');
  assert.deepEqual(walkPatch(patch), { added: ['+b', '+y'], removed: ['-a', '-x'] });
  // Rejected: no header, a truncated hunk, an extra line, a bad line.
  const h = '@@ -1,2 +1,2 @@';
  const bad = [['+a'], [h, ' c', '-a'], [h, ' c', '-a', '+b', '+c'], [h, ' c', '-a', '+b', '@@ -1 +1 @@'], [h, ' c', '-a', 'zzz', '+b'], [h, ' c', '', '-a', '+b']];
  for (const lines of bad) assert.equal(walkPatch(lines.join('\n')), null, lines.join('|'));
});

test('walkPatch: blank evidence and an unknown backslash marker fail closed, the standard marker passes', () => {
  for (const p of ['', '\n', '\\ No newline at end of file']) assert.equal(walkPatch(p), null, JSON.stringify(p));
  assert.equal(walkPatch('@@ -1 +1 @@\n-a\n\\ Unknown marker\n+b'), null);
  assert.deepEqual(walkPatch('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b'), { added: ['+b'], removed: ['-a'] });
  assert.equal(classify([{ filename: UI, status: 'modified', patch: '', additions: 0, deletions: 0 }]).triggered, true);
});

test('compare evidence: a complete comparison passes and each gap fails closed', () => {
  const [b, c, d] = ['b', 'c', 'd'].map((x) => x.repeat(40));
  const ok = { status: 'diverged', ahead_by: 2, total_commits: 2, merge_base_commit: { sha: 'a'.repeat(40) }, commits: [{ sha: c }, { sha: b }] };
  assert.deepEqual(checkCompare(ok, b), []);
  for (const gap of [{ merge_base_commit: undefined }, { status: 'behind' }, { ahead_by: 0 }, { total_commits: 3 }, { commits: [{ sha: c }] }, { commits: [] }]) {
    assert.equal(checkCompare({ ...ok, ...gap }, b).length, 1, JSON.stringify(gap));
  }
  assert.equal(checkCompare(ok, d).length, 1);
  assert.equal(checkCompare(undefined, b).length, 3);
});

test('statusFor: success only with no reasons, otherwise pending with the first reason', () => {
  assert.deepEqual(statusFor([], 'a'.repeat(40), 'o/r'), { state: 'success', description: 'no trigger', target_url: `https://github.com/o/r/commit/${'a'.repeat(40)}` });
  for (const bad of [undefined, '', 'main', 'A'.repeat(40), 'a'.repeat(39)]) assert.equal(statusFor([], bad, 'o/r').state, 'pending', String(bad));
  assert.equal(statusFor([], 'a'.repeat(40)).state, 'pending');
  assert.match(statusFor(['x: y', 'z']).description, /^Security review needed: x: y$/);
  assert.equal(statusFor(['q'.repeat(300)]).description.length, 140);
});

// Fake GitHub. Only the PR, the compare and one status POST are modelled. Any other route, such as a
// status history read, throws, so a test fails if the script ever reads a reviewer status.
const [BASE, HEAD, MOVED] = ['a', 'b', 'c'].map((x) => x.repeat(40));
const ENV = { GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7', BASE_SHA: BASE, HEAD_SHA: HEAD };
const compare = (files = [f('README.md')]) => ({ status: 'ahead', ahead_by: 1, total_commits: 1, merge_base_commit: { sha: BASE }, commits: [{ sha: HEAD }], files });

function fakeGithub({ prs = [{ head: HEAD, base: BASE }], cmp = compare(), history = [], failOn, onCompare = () => {}, onPost = () => {} } = {}) {
  const posts = [];
  const requests = [];
  let reads = 0;
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    requests.push(`${init.method ?? 'GET'} ${pathname}`);
    const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (pathname === '/repos/o/r/pulls/7') {
      const p = prs[Math.min(reads++, prs.length - 1)];
      return reply({ head: { sha: p.head }, base: { sha: p.base } });
    }
    if (pathname === `/repos/o/r/compare/${BASE}...${HEAD}`) {
      if (failOn === 'compare') return reply(null, 502);
      onCompare(history);
      return reply(cmp);
    }
    if (init.method === 'POST' && pathname === `/repos/o/r/statuses/${HEAD}`) {
      if (failOn === 'post') return reply(null, 502);
      posts.push(JSON.parse(init.body));
      history.unshift(posts.at(-1));
      onPost(history);
      return reply(posts.at(-1), 201);
    }
    throw new Error(`unmodelled route ${init.method ?? 'GET'} ${pathname}`);
  };
  return { posts, history, requests };
}

test('main: one status to review/classify: success untriggered, pending triggered or incomplete', async () => {
  for (const [opts, state] of [[{}, 'success'], [{ cmp: compare([f('.github/workflows/ci.yml')]) }, 'pending'], [{ cmp: { ...compare(), merge_base_commit: undefined } }, 'pending']]) {
    const g = fakeGithub(opts);
    await main(ENV);
    assert.deepEqual(g.posts.map((p) => [p.context, p.state]), [[CONTEXT, state]]);
  }
});

test('main: a success names the published base and head, and no request touches a reviewer verdict', async () => {
  const g = fakeGithub();
  await main(ENV);
  assert.deepEqual(g.posts.map((p) => [p.context, p.state, p.description, p.target_url]), [[CONTEXT, 'success', 'no trigger', `https://github.com/o/r/commit/${BASE}`]]);
  assert.deepEqual(g.requests.filter((r) => r.startsWith('POST')), [`POST /repos/o/r/statuses/${HEAD}`]);
  assert.equal(g.requests.filter((r) => /statuses|status/.test(r) && !r.startsWith('POST')).length, 0);
  assert.equal(g.requests.some((r) => /review\/(qa|security)/.test(r)), false);
  assert.equal(JSON.stringify(g.posts).includes('review/qa'), false);
  assert.equal(JSON.stringify(g.posts).includes('review/security'), false);
});

test('main: an incomplete rename posts pending and never success', async () => {
  const g = fakeGithub({ cmp: compare([f(UI, ['+x'], { status: 'renamed' })]) });
  await main(ENV);
  assert.deepEqual(g.posts.map((p) => p.state), ['pending']);
  assert.match(g.posts[0].description, /without a valid previous path/);
});

test('main: a stale head, a stale base or a head that moves mid-run posts nothing', async () => {
  for (const prs of [[{ head: MOVED, base: BASE }], [{ head: HEAD, base: MOVED }], [{ head: HEAD, base: BASE }, { head: MOVED, base: BASE }]]) {
    const g = fakeGithub({ prs });
    await main(ENV);
    assert.deepEqual(g.posts, []);
  }
});

test('main: a 502 on the compare or the post fails and leaves classify unwritten', async () => {
  for (const failOn of ['compare', 'post']) {
    const g = fakeGithub({ failOn });
    await assert.rejects(main(ENV), /502/);
    assert.deepEqual(g.posts, []);
  }
});

test('main: a missing or malformed SHA fails before any request', async () => {
  const g = fakeGithub();
  await assert.rejects(main({ ...ENV, BASE_SHA: 'main' }), /missing/);
  await assert.rejects(main({ ...ENV, HEAD_SHA: undefined }), /missing/);
  assert.deepEqual(g.posts, []);
});

// Reviewers own review/qa and review/security. Automation must never write, copy, cover or restore a
// verdict, in either direction, however the writes interleave, and must never read the status history.
const noise = (n) => Array.from({ length: n }, (_, i) => ({ context: 'ci/other', state: 'success', description: `n${i}` }));
const qa = (state) => ({ context: 'review/qa', state, description: `QA ${state}` });
const SCENARIOS = {
  'overlap-simple: reviewer writes before our post': (s) => ({ onCompare: (h) => h.unshift(qa(s)) }),
  'overlap-restoration: a newer verdict lands over an older one': (s, o) => ({ history: [qa(o)], onCompare: (h) => h.unshift(qa(s)) }),
  'read-error-after-write: reviewer writes after our post': (s) => ({ onPost: (h) => h.unshift(qa(s)) }),
  'paginated and cap: verdict behind 3000 other statuses': (s) => ({ history: [...noise(3000), qa(s)] }),
};
for (const seed of ['success', 'failure']) {
  for (const [name, make] of Object.entries(SCENARIOS)) {
    test(`reviewer verdict stays effective, ${name} (${seed})`, async () => {
      const g = fakeGithub(make(seed, seed === 'success' ? 'failure' : 'success'));
      await main(ENV);
      assert.deepEqual(g.posts.map((p) => p.context), [CONTEXT]);
      assert.equal(g.history.find((s) => s.context === 'review/qa').state, seed);
    });
  }
}

test('the script names no reviewer context outside comments', () => {
  const lines = readFileSync(new URL('./review-gates.mjs', import.meta.url), 'utf8').split('\n');
  assert.doesNotMatch(lines.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'), /review\/(qa|security)/);
  assert.equal(CONTEXT, 'review/classify');
});
