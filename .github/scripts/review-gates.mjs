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
    const hit = f.patch
      .split('\n')
      .find((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l) && TRIGGER_CONTENT.test(l));
    if (hit) reasons.push(`${name}: added or removed line matches a trigger term`);
  }
  const unique = [...new Set(reasons)];
  return { triggered: unique.length > 0, reasons: unique };
}

const trim = (s) => (s.length > 140 ? `${s.slice(0, 137)}...` : s);

/** Statuses to post for a head SHA. `existing` is the context -> state map already on that SHA. */
export function plan(result, existing = {}) {
  const out = [];
  // A verdict a reviewer already posted on this SHA (success or failure) is never overwritten.
  const final = (c) => existing[c] === 'success' || existing[c] === 'failure';
  if (!final('review/qa')) {
    out.push({ context: 'review/qa', state: 'pending', description: 'Awaiting QA verdict on this head' });
  }
  if (final('review/security')) {
    // keep the reviewer's verdict
  } else if (!result.triggered) {
    out.push({ context: 'review/security', state: 'success', description: 'no trigger' });
  } else {
    out.push({
      context: 'review/security',
      state: 'pending',
      description: trim(`Awaiting Security verdict: ${result.reasons[0]}`),
    });
  }
  return out;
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

  // Latest status per context on this exact SHA. Never downgrade a verdict already posted here.
  const existing = {};
  const history = await gh(`/repos/${repo}/commits/${sha}/statuses?per_page=100`);
  for (const s of history) if (!(s.context in existing)) existing[s.context] = s.state;

  const result = classify(files);
  if ((await headNow()) !== sha) {
    console.log(`PR head moved past ${sha} while reading files: posting nothing`);
    return;
  }
  console.log(`head ${sha}: triggered=${result.triggered}`);
  for (const r of result.reasons.slice(0, 20)) console.log(`  - ${r}`);
  for (const s of plan(result, existing)) {
    console.log(`post ${s.context}=${s.state} (${s.description})`);
    await gh(`/repos/${repo}/statuses/${sha}`, { method: 'POST', body: JSON.stringify(s) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message); // fail closed: no status posted, required check stays blocked
    process.exit(1);
  });
}
