// Review gates: posts one ADVISORY status, review/classify, on the exact head SHA of a pull
// request. success "no trigger" only when the evidence is complete and EVERY changed file is
// safe. Anything else is pending with the first reason. Runs from main
// (workflow_run) so a PR cannot edit the rules that judge it. Never checks out PR code.
//
// QA and Security own review/qa and review/security. This script never reads or writes them.
// Security reads review/classify and the file list, then posts its own verdict. review/classify
// must not be a required check. Short Security acknowledgement: a success names its compared base
// in target_url (https://github.com/REPO/commit/BASE_SHA). The short path needs that status on the
// PR's current head AND that SHA equal to the PR's current base. Anything else goes to full review.

import { pathToFileURL } from 'node:url';

// Trigger rules (TEAM.md section 6). Checked on every path, also a rename's old path.
export const TRIGGER_PATHS = [
  [/^\.github\//, 'CI workflow or pipeline script'],
  [/(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|turbo\.json)$/, 'dependency or build config'],
  [/(^|\/)(dockerfile|render\.yaml|eas\.json|app\.json|app\.config\.\w+)$/i, 'deploy or app config'],
  [/(^|\/)\.env/i, 'secrets file'],
  [/migrations?\/|drizzle|\.sql$|\/db\/|\/schemas?\/|\/types\//i, 'schema, migration or data model'],
  [/auth|session|token|passw|mfa|oauth|login|jwt|cookie|csrf|cors|guest|credential|secret|cert|key/i, 'authentication or secrets'],
  [/permission|rbac|role|tenant|organisation|\borg|locationaccess|account|user|profile|member/i, 'authorisation or tenant isolation'],
  [/customer|personal|pii|consent|privacy|anonymis|email|phone|address|birth|stripe|payment/i, 'personal or customer data'],
  [/\/(routes|middleware|controllers)\/|socket|server\/src\/index|health|internal/i, 'network exposure'],
];

// Only these paths can be "no trigger".
export const SAFE_PATHS = [
  /^packages\/client\/src\/.+\.(tsx?|css)$/,
  /^mobile\/(src|app)\/.+\.tsx?$/,
  /^[^/]+\.md$|^docs\/.+\.md$/,
];

export const TRIGGER_CONTENT =
  /secret|token|passw|api[_-]?key|authorization|bearer|credential|cookie|jwt|session|process\.env|https?:\/\/|\bfetch\(|axios|XMLHttpRequest|WebSocket|dangerouslySetInnerHTML|\beval\(|new Function|localStorage|AsyncStorage|SecureStore|email|phone/i;

export const CONTEXT = 'review/classify'; // the only context this script writes
export const MAX_FILES = 300; // The compare API lists at most 300 files. At or above it the list may be cut off.
const repoSlug = (r) => typeof r === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r) && !/\/\.+$/.test(r) && !/\.git$/i.test(r);
const gitPath = (p) => typeof p === 'string' && !/[\x00-\x1f\x7f\\]/.test(p) && p.split('/').every((c) => c !== '' && c !== '.' && c !== '..' && c.toLowerCase() !== '.git');
const FILE_STATUS = ['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'];

/** Walks an API patch. Every hunk must match its "@@ -a,b +c,d @@" header, so a truncated or padded
 * patch is rejected. Returns the added and removed lines, or null (fail closed). */
export function walkPatch(patch) {
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const out = { added: [], removed: [] };
  let [old, now, hunks] = [0, 0, 0];
  for (const line of lines) {
    const c = line[0];
    if (line === '\\ No newline at end of file') continue; // the one marker git writes. Any other "\" line fails below
    if (old === 0 && now === 0) {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!m) return null;
      [old, now, hunks] = [Number(m[1] ?? 1), Number(m[2] ?? 1), hunks + 1];
      continue;
    }
    if (c !== '+') old--;
    if (c !== '-') now--;
    if (c === '+') out.added.push(line);
    else if (c === '-') out.removed.push(line);
    else if (c !== ' ') return null; // counters only fall, so an overrun can never come back to 0
  }
  return hunks > 0 && old === 0 && now === 0 ? out : null; // no hunk at all is blank evidence
}

/** Completeness of the compare response for BASE...HEAD. Returns reasons, empty when complete. */
export function checkCompare(cmp, head) {
  const reasons = [];
  if (!/^[0-9a-f]{40}$/.test(cmp?.merge_base_commit?.sha ?? '')) reasons.push('merge base not reported (fail closed)');
  if (!['ahead', 'diverged'].includes(cmp?.status) || !(cmp?.ahead_by >= 1)) reasons.push('comparison status is not ahead or diverged (fail closed)');
  if (cmp?.commits?.length !== cmp?.total_commits || cmp?.commits?.at(-1)?.sha !== head) reasons.push('head commit not confirmed (fail closed)');
  return reasons;
}

/** files: compare API entries [{filename, previous_filename?, status, patch?}] -> {triggered, reasons}
 * Reasons are fixed text. A PR controls filenames, and reasons go to stdout, which the runner reads
 * for workflow commands. */
export function classify(files) {
  const reasons = [];
  if (!Array.isArray(files) || files.length === 0) {
    return { triggered: true, reasons: ['no file list (fail closed)'] };
  }
  if (files.length >= MAX_FILES) reasons.push(`file list at API ceiling (${files.length})`);

  for (const f of files) {
    const name = f.filename;
    if (typeof name !== 'string' || name === '') {
      reasons.push('unreadable file entry (fail closed)');
      continue;
    }
    const prev = f.previous_filename;
    if (['renamed', 'copied'].includes(f.status) && (!gitPath(prev) || prev === name)) {
      reasons.push('renamed or copied without a valid previous path (fail closed)');
    }
    const paths = typeof prev === 'string' && prev !== '' ? [name, prev] : [name];
    for (const p of paths) {
      for (const [re, why] of TRIGGER_PATHS) if (re.test(p)) reasons.push(why);
      if (!SAFE_PATHS.some((re) => re.test(p))) reasons.push('path not on the safe list');
    }
    if (!FILE_STATUS.includes(f.status)) reasons.push('unknown file status (fail closed)');
    // Added and removed totals are checked apart. Removed lines are inspected too.
    const walk = typeof f.patch === 'string' ? walkPatch(f.patch) : null;
    if (!walk) {
      reasons.push('no valid diff (fail closed)');
      continue;
    }
    if (walk.added.length !== f.additions) reasons.push('added lines do not match the reported count (fail closed)');
    if (walk.removed.length !== f.deletions) reasons.push('removed lines do not match the reported count (fail closed)');
    if ([...walk.added, ...walk.removed].some((l) => TRIGGER_CONTENT.test(l))) {
      reasons.push('added or removed line matches a trigger term');
    }
  }
  const unique = [...new Set(reasons)];
  return { triggered: unique.length > 0, reasons: unique };
}

/** The one advisory status this script posts. A success carries the compared base in target_url. A bad base or repo cannot succeed. */
export const statusFor = (reasons, base, repo) =>
  reasons.length === 0 && /^[0-9a-f]{40}$/.test(base ?? '') && repoSlug(repo)
    ? { state: 'success', description: 'no trigger', target_url: `https://github.com/${repo}/commit/${base}` }
    : { state: 'pending', description: `Security review needed: ${reasons[0] ?? 'base SHA or repo missing (fail closed)'}`.slice(0, 140) };

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...init.headers,
    },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}`);
  return res.json();
}

export async function main(env = process.env) {
  const { GITHUB_REPOSITORY: repo, HEAD_OWNER: owner, HEAD_BRANCH: branch, HEAD_SHA: head } = env;
  const sha = /^[0-9a-f]{40}$/;
  if (!repo || !owner || !branch || !sha.test(head ?? '')) throw new Error('missing repo, head owner, head branch or head SHA');

  // The workflow_run payload names no PR for forks, so look it up by head branch.
  const open = await gh(`/repos/${repo}/pulls?state=open&base=main&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  const found = open.filter((p) => p.head.sha === head);
  if (found.length !== 1) return console.log(`${found.length} open PRs into main at head ${head}: posting nothing`);
  const [{ number: pr, base: { sha: base } }] = found;
  if (!sha.test(base ?? '')) throw new Error('PR has no base SHA');

  // A stale head or base, a closed PR or one retargeted away from main posts nothing.
  const current = async () => {
    const p = await gh(`/repos/${repo}/pulls/${pr}`);
    return p.state === 'open' && p.base.ref === 'main' && p.head.sha === head && p.base.sha === base;
  };
  if (!(await current())) return console.log(`PR moved past ${base}...${head}: posting nothing`);

  // Immutable evidence: a comparison of two commit SHAs cannot change under us.
  const cmp = await gh(`/repos/${repo}/compare/${base}...${head}`);
  const reasons = [...checkCompare(cmp, head), ...classify(cmp.files).reasons];
  if (!(await current())) return console.log(`PR moved past ${base}...${head} while reading: posting nothing`);

  const status = statusFor(reasons, base, repo);
  console.log(`head ${head}: ${status.state}`);
  for (const r of reasons.slice(0, 20)) console.log(`  - ${r}`);
  // The only write. It names one context and never reads a reviewer status.
  await gh(`/repos/${repo}/statuses/${head}`, { method: 'POST', body: JSON.stringify({ ...status, context: CONTEXT }) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message); // fail closed: no status posted, Security reviews in full
    process.exit(1);
  });
}
