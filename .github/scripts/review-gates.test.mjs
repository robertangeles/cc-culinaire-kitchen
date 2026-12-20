import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, plan, fetchAll, settle, MAX_FILES, UNCERTAIN } from './review-gates.mjs';

const count = (patch, re) => patch.split('\n').filter((l) => re.test(l)).length;
const f = (filename, patch = '+const a = 1;', extra = {}) => ({
  filename,
  status: 'modified',
  patch,
  additions: count(patch, /^\+/),
  deletions: count(patch, /^-/),
  ...extra,
});

// Synthetic status history, newest first.
const st = (context, state, description) => ({ context, state, description });
const QA_WAIT = 'Awaiting QA verdict on this head';

test('plain UI change is untriggered', () => {
  const r = classify([f('packages/client/src/components/inventory/ConsumptionLogger.tsx')]);
  assert.equal(r.triggered, false);
});

test('docs-only change is untriggered', () => assert.equal(classify([f('README.md')]).triggered, false));

for (const [name, path] of [
  ['workflow', '.github/workflows/ci.yml'],
  ['workflow script', '.github/scripts/review-gates.mjs'],
  ['lockfile', 'pnpm-lock.yaml'],
  ['package.json', 'packages/client/package.json'],
  ['migration', 'packages/server/src/migrations/0011_x.sql'],
  ['schema', 'packages/server/src/db/schema.ts'],
  ['auth middleware', 'packages/server/src/middleware/auth.ts'],
  ['tenant code', 'packages/server/src/services/tenantScope.ts'],
  ['route', 'packages/server/src/routes/prep.ts'],
  ['mobile auth', 'mobile/src/auth/session.ts'],
  ['env file', 'mobile/.env.example'],
  ['unknown path', 'scripts/db-bootstrap.mjs'],
]) {
  test(`trigger: ${name}`, () => assert.equal(classify([f(path)]).triggered, true));
}

test('one triggered file in a mixed diff triggers', () => {
  const r = classify([f('README.md'), f('pnpm-lock.yaml')]);
  assert.equal(r.triggered, true);
});

test('rename out of a trigger path triggers', () => {
  const r = classify([f('packages/client/src/a.tsx', '+x', { status: 'renamed', previous_filename: 'packages/server/src/db/schema.ts' })]);
  assert.equal(r.triggered, true);
});

test('trigger term in an added line inside a safe path triggers', () => {
  assert.equal(classify([f('packages/client/src/a.tsx', '+fetch("https://x")')]).triggered, true);
});

test('trigger term in a removed line triggers', () => {
  assert.equal(classify([f('packages/client/src/a.tsx', '-const token = 1;\n+const a = 1;')]).triggered, true);
});

test('removed file on a trigger path triggers', () => {
  const r = classify([f('packages/server/src/middleware/auth.ts', '-x', { status: 'removed' })]);
  assert.equal(r.triggered, true);
});

test('removed safe file with a trigger term in its body triggers', () => {
  const r = classify([f('packages/client/src/a.tsx', '-fetch("x")', { status: 'removed' })]);
  assert.equal(r.triggered, true);
});

test('plan: never overwrites a reviewer failure', () => {
  const p = plan({ triggered: false, reasons: [] }, [st('review/qa', 'failure', 'QA: broken'), st('review/security', 'failure', 'Sec: no')]);
  assert.deepEqual(p, []);
});

test('removed line starting with "--" is still inspected', () => {
  assert.equal(classify([f('packages/client/src/a.tsx', '--- token = 1\n+const a = 1;')]).triggered, true);
});

test('patch that does not account for reported changes fails closed', () => {
  const r = classify([f('packages/client/src/a.tsx', '+const a = 1;', { additions: 5 })]);
  assert.equal(r.triggered, true);
  assert.match(r.reasons.join(), /does not account/);
  assert.equal(classify([f('packages/client/src/a.tsx', '+x', { additions: undefined })]).triggered, true);
});

test('fail closed: empty, missing patch, bad entry, API ceiling', () => {
  assert.equal(classify([]).triggered, true);
  assert.equal(classify(undefined).triggered, true);
  assert.equal(classify([{ filename: 'packages/client/src/a.tsx', status: 'modified' }]).triggered, true);
  assert.equal(classify([{ status: 'modified' }]).triggered, true);
  const many = Array.from({ length: MAX_FILES }, (_, i) => f(`packages/client/src/c${i}.tsx`));
  assert.equal(classify(many).triggered, true);
});

test('plan: untriggered posts qa pending and security success', () => {
  assert.deepEqual(plan({ triggered: false, reasons: [] }).map((s) => `${s.context}=${s.state}`), [
    'review/qa=pending',
    'review/security=success',
  ]);
});

test('plan: triggered posts security pending, never success', () => {
  const p = plan({ triggered: true, reasons: ['x: y'] });
  assert.equal(p.find((s) => s.context === 'review/security').state, 'pending');
});

test('plan: does not overwrite a verdict already on this SHA', () => {
  const p = plan({ triggered: true, reasons: ['x'] }, [st('review/qa', 'success', 'QA ok'), st('review/security', 'success', 'Sec ok')]);
  assert.deepEqual(p, []);
});

test('plan: automation success is not a reviewer verdict', () => {
  const p = plan({ triggered: true, reasons: ['x'] }, [st('review/security', 'success', 'no trigger')]);
  assert.equal(p.find((s) => s.context === 'review/security').state, 'pending');
});

test('plan: restores a reviewer failure that automation covered', () => {
  const h = [st('review/qa', 'pending', QA_WAIT), st('review/qa', 'failure', 'QA: defect'), st('review/qa', 'pending', QA_WAIT)];
  assert.deepEqual(plan({ triggered: true, reasons: ['x'] }, h).filter((s) => s.context === 'review/qa'), [
    { context: 'review/qa', state: 'failure', description: 'QA: defect' },
  ]);
});

test('plan: settled automation state posts nothing more', () => {
  const h = [st('review/qa', 'pending', QA_WAIT), st('review/security', 'success', 'no trigger')];
  assert.deepEqual(plan({ triggered: false, reasons: [] }, h), []);
});

test('fetchAll reads every page', async () => {
  const pages = [Array(100).fill(1), Array(100).fill(2), Array(7).fill(3)];
  assert.equal((await fetchAll(async (p) => pages[p - 1])).length, 207);
});

test('fetchAll fails closed when history is cut off or unreadable', async () => {
  await assert.rejects(fetchAll(async () => Array(100).fill(1), 100, 3), /fail closed/);
  await assert.rejects(fetchAll(async () => { throw new Error('GET -> 502'); }), /502/);
  await assert.rejects(fetchAll(async () => undefined), /fail closed/);
});

// Fake GitHub: statuses newest first. `onPost` lets a reviewer write between our read and write.
const fake = (initial, onPost = () => {}) => {
  const hist = [...initial];
  const posts = [];
  return {
    hist,
    posts,
    readHistory: async () => [...hist],
    post: async (s) => {
      hist.unshift({ ...s });
      posts.push(s);
      onPost(s, hist);
    },
  };
};
const TRIG = { triggered: true, reasons: ['x: y'] };

test('settle: reviewer failure on a later page is preserved (no writes)', async () => {
  const old = [st('review/qa', 'failure', 'QA: defect'), st('review/security', 'success', 'Sec ok')];
  const noise = Array.from({ length: 150 }, (_, i) => st('ci/other', 'success', `n${i}`));
  const g = fake([...noise, ...old]);
  await settle({ result: TRIG, readHistory: () => fetchAll(async (p, n) => g.hist.slice((p - 1) * n, p * n)), post: g.post });
  assert.deepEqual(g.posts, []);
});

test('settle: reviewer failure written during our write is restored', async () => {
  let fired = false;
  const g = fake([], (s, hist) => {
    if (!fired && s.context === 'review/qa') {
      fired = true;
      hist.splice(1, 0, st('review/qa', 'failure', 'QA: defect')); // reviewer landed just before our write
    }
  });
  await settle({ result: TRIG, readHistory: g.readHistory, post: g.post });
  const latest = g.hist.find((s) => s.context === 'review/qa');
  assert.equal(latest.state, 'failure');
  assert.equal(latest.description, 'QA: defect');
});

test('settle: reviewer failure overshadowing a no-trigger success is restored', async () => {
  const g = fake([], (s, hist) => {
    if (s.context === 'review/security' && s.state === 'success' && !hist.some((h) => h.state === 'failure')) {
      hist.splice(1, 0, st('review/security', 'failure', 'Sec: defect'));
    }
  });
  await settle({ result: { triggered: false, reasons: [] }, readHistory: g.readHistory, post: g.post });
  assert.equal(g.hist.find((s) => s.context === 'review/security').state, 'failure');
});

test('settle: a lookup failure writes nothing', async () => {
  const posts = [];
  await assert.rejects(settle({ result: TRIG, readHistory: async () => { throw new Error('GET -> 502'); }, post: async (s) => posts.push(s) }), /502/);
  assert.deepEqual(posts, []);
});

test('settle: unstable history holds both contexts pending and fails', async () => {
  // A hostile writer re-covers every verdict so the history never settles.
  const g = fake([st('review/qa', 'failure', 'QA: defect')], (s, hist) => {
    if (s.description !== UNCERTAIN) hist.unshift(st('review/qa', 'pending', QA_WAIT));
  });
  await assert.rejects(settle({ result: TRIG, readHistory: g.readHistory, post: g.post, rounds: 2 }), /did not settle/);
  const last = (c) => g.posts.filter((p) => p.context === c).at(-1);
  assert.equal(last('review/qa').description, UNCERTAIN);
  assert.equal(last('review/security').state, 'pending');
});
