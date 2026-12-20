import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, plan, MAX_FILES } from './review-gates.mjs';

const f = (filename, patch = '+const a = 1;', extra = {}) => ({ filename, status: 'modified', patch, ...extra });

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
  const p = plan({ triggered: false, reasons: [] }, { 'review/qa': 'failure', 'review/security': 'failure' });
  assert.deepEqual(p, []);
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
  const p = plan({ triggered: true, reasons: ['x'] }, { 'review/qa': 'success', 'review/security': 'success' });
  assert.deepEqual(p, []);
});
