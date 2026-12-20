// Review gates: sets the review/qa and review/security commit statuses on the
// exact head SHA of a pull request. Runs from the base branch (pull_request_target)
// so a PR cannot edit the rules that judge it. It never checks out PR code.
//
//   review/qa        pending until QA posts success on this SHA.
//   review/security  success "no trigger" only when EVERY changed file is on the
//                    safe list and none hits a trigger rule. Anything else, or any
//                    uncertainty, stays pending until Security posts a verdict.

import { pathToFileURL } from 'node:url';

// Trigger rules (TEAM.md section 6 and plan step 1.2). Checked on every path,
// including the old path of a rename. Case-insensitive.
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

// A file is only eligible for "no trigger" when it matches one of these.
export const SAFE_PATHS = [
  /^packages\/client\/src\/.+\.(tsx?|css)$/,
  /^mobile\/(src|app)\/.+\.tsx?$/,
  /^[^/]+\.md$|^docs\/.+\.md$/,
];

// Added lines that need a Security look even inside a safe path.
export const TRIGGER_CONTENT =
  /secret|token|passw|api[_-]?key|authorization|bearer|credential|cookie|jwt|session|process\.env|https?:\/\/|\bfetch\(|axios|XMLHttpRequest|WebSocket|dangerouslySetInnerHTML|\beval\(|new Function|localStorage|AsyncStorage|SecureStore|email|phone/i;

export const MAX_FILES = 3000; // GitHub files API ceiling. At or above it the list may be cut off.

/** files: [{filename, previous_filename?, status, patch?}] -> {triggered, reasons} */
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
    const paths = f.previous_filename ? [name, f.previous_filename] : [name];
    for (const p of paths) {
      for (const [re, why] of TRIGGER_PATHS) if (re.test(p)) reasons.push(`${p}: ${why}`);
      if (!SAFE_PATHS.some((re) => re.test(p))) reasons.push(`${p}: not on the safe list`);
    }
    if (typeof f.patch !== 'string') {
      reasons.push(`${name}: no diff available (fail closed)`);
      continue;
    }
    // Added and removed lines both count. Deleting a security control is a security change.
    // The API patch has no file headers, so a line starting "---" or "+++" is content.
    const changed = f.patch.split('\n').filter((l) => /^[+-]/.test(l));
    if (changed.length !== f.additions + f.deletions) {
      reasons.push(`${name}: patch does not account for the reported changes (fail closed)`);
    }
    if (changed.some((l) => TRIGGER_CONTENT.test(l))) {
      reasons.push(`${name}: added or removed line matches a trigger term`);
    }
  }
  const unique = [...new Set(reasons)];
  return { triggered: unique.length > 0, reasons: unique };
}

const trim = (s) => (s.length > 140 ? `${s.slice(0, 137)}...` : s);

export const CONTEXTS = ['review/qa', 'review/security'];
export const UNCERTAIN = 'Verdict state uncertain: held for review';

// Descriptions this script writes. Any other status on a context came from a reviewer.
// A reviewer description that collides with these is read as automation, which is never
// final, so a collision blocks the gate. It cannot open it.
const isAutomation = (s) =>
  s.description === 'no trigger' ||
  s.description === UNCERTAIN ||
  s.description === 'Awaiting QA verdict on this head' ||
  (s.description ?? '').startsWith('Awaiting Security verdict');

const isFinal = (s) => ['success', 'failure', 'error'].includes(s.state);

/**
 * history: every status on one SHA, newest first. Returns the reviewer verdict for a context
 * (latest non-automation status, only if final) and the latest status overall.
 */
export function readContext(history, context) {
  const all = history.filter((s) => s.context === context);
  const reviewer = all.find((s) => !isAutomation(s));
  return { latest: all[0], verdict: reviewer && isFinal(reviewer) ? reviewer : undefined };
}

/**
 * Statuses to post for a head SHA, from the COMPLETE status history (newest first).
 * A reviewer verdict is never replaced. If automation has since covered it, the verdict is
 * restored. Returns [] once the state is settled, so the caller can loop until stable.
 */
export function plan(result, history = []) {
  const out = [];
  const want = {
    'review/qa': { state: 'pending', description: 'Awaiting QA verdict on this head' },
    'review/security': result.triggered
      ? { state: 'pending', description: trim(`Awaiting Security verdict: ${result.reasons[0]}`) }
      : { state: 'success', description: 'no trigger' },
  };
  for (const context of CONTEXTS) {
    const { latest, verdict } = readContext(history, context);
    if (verdict) {
      if (latest !== verdict) out.push({ context, state: verdict.state, description: verdict.description });
    } else if (!latest || !isAutomation(latest) || latest.state !== want[context].state || latest.description !== want[context].description) {
      out.push({ context, ...want[context] });
    }
  }
  return out;
}

/** Read every page. Throws if the end is not reached, so a partial history is never used. */
export async function fetchAll(getPage, perPage = 100, maxPages = 30) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await getPage(page, perPage);
    if (!Array.isArray(batch)) throw new Error('unreadable status page (fail closed)');
    all.push(...batch);
    if (batch.length < perPage) return all;
  }
  throw new Error(`status history longer than ${maxPages} pages (fail closed)`);
}

/**
 * Post until the history is stable. GitHub has no compare-and-swap on statuses, so every
 * write is followed by a full re-read. A reviewer verdict that landed before our write is
 * restored. If it does not settle in `rounds`, hold both unsettled contexts and throw.
 */
export async function settle({ result, readHistory, post, rounds = 4, log = () => {} }) {
  for (let i = 0; i < rounds; i++) {
    const writes = plan(result, await readHistory());
    if (writes.length === 0) return;
    for (const s of writes) {
      log(`post ${s.context}=${s.state} (${s.description})`);
      await post(s);
    }
  }
  const history = await readHistory();
  if (plan(result, history).length === 0) return;
  for (const context of CONTEXTS) {
    const { latest, verdict } = readContext(history, context);
    if (!verdict || latest !== verdict) {
      await post({ context, state: 'pending', description: UNCERTAIN });
    }
  }
  throw new Error('status history did not settle (fail closed)');
}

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

async function main() {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: pr, HEAD_SHA: sha } = process.env;
  if (!repo || !pr || !/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('missing repo, PR number or head SHA');

  // Bind everything to the event head SHA. If the PR head moved, post nothing:
  // the newer push has its own event and its own run.
  const headNow = async () => (await gh(`/repos/${repo}/pulls/${pr}`)).head.sha;
  if ((await headNow()) !== sha) {
    console.log(`PR head moved past ${sha}: posting nothing`);
    return;
  }

  const files = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh(`/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }

  const result = classify(files);
  if ((await headNow()) !== sha) {
    console.log(`PR head moved past ${sha} while reading files: posting nothing`);
    return;
  }
  console.log(`head ${sha}: triggered=${result.triggered}`);
  for (const r of result.reasons.slice(0, 20)) console.log(`  - ${r}`);
  // Full status history on this exact SHA, re-read after every write. Never downgrade a verdict.
  await settle({
    result,
    log: console.log,
    readHistory: () => fetchAll((page, n) => gh(`/repos/${repo}/commits/${sha}/statuses?per_page=${n}&page=${page}`)),
    post: (s) => gh(`/repos/${repo}/statuses/${sha}`, { method: 'POST', body: JSON.stringify(s) }),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message); // fail closed: no status posted, required check stays blocked
    process.exit(1);
  });
}
