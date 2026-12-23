/**
 * Runs every real-database suite of the server package, found from the source, so a new suite
 * cannot be left out of CI. A suite is gated if it is named *.integration.test.ts, reads an
 * *_IT flag, or probes for a database (dbAvailable). The whole file runs, so mixed suites keep
 * their ungated tests. Afterwards vitest's own report must show a passed test for every file.
 *
 *   node scripts/gatedSuites.mjs          run (needs the database and every flag set)
 *   node scripts/gatedSuites.mjs --list   print the selection only
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const FLAG = /process\.env(?:\.|\[["'])([A-Z0-9_]+_IT)\b/g;

export function discover(root) {
  const suites = [];
  const flags = new Set();
  for (const entry of readdirSync(join(root, "src"), { recursive: true })) {
    const file = `src/${String(entry).split(sep).join("/")}`;
    if (!file.endsWith(".test.ts")) continue;
    const source = readFileSync(join(root, file), "utf8");
    const used = [...source.matchAll(FLAG)].map((m) => m[1]);
    if (!used.length && !file.endsWith(".integration.test.ts") && !/\bdbAvailable\b/.test(source)) continue;
    suites.push(file);
    used.forEach((flag) => flags.add(flag));
  }
  return { suites: suites.sort(), flags: [...flags].sort() };
}

/** One path per line, then " # why". An entry that no longer matches a suite, or repeats, is an error. */
export function select(suites, excludeText) {
  const excluded = new Map();
  for (const line of excludeText.split("\n")) {
    const [path, ...why] = line.split("#").map((part) => part.trim());
    if (!path) continue;
    if (!suites.includes(path)) throw new Error(`Exclusion matches no gated suite: ${path}`);
    if (excluded.has(path)) throw new Error(`Exclusion listed twice: ${path}`);
    if (!why.join("")) throw new Error(`Exclusion has no reason: ${path}`);
    excluded.set(path, why.join("#"));
  }
  return { selected: suites.filter((s) => !excluded.has(s)), excluded };
}

/** Selected suites with no passed test in the report. Compared by path, so repeats and extras cannot cover a gap. */
export function notRun(root, selected, report) {
  const ran = new Set(
    report.testResults
      .filter((r) => r.assertionResults.some((a) => a.status === "passed"))
      .map((r) => relative(root, r.name).split(sep).join("/")),
  );
  return selected.filter((s) => !ran.has(s));
}

function main() {
  const root = fileURLToPath(new URL("../packages/server", import.meta.url));
  const excludeFile = fileURLToPath(new URL("./gatedSuites.exclude", import.meta.url));
  const { suites, flags } = discover(root);
  const { selected, excluded } = select(suites, readFileSync(excludeFile, "utf8"));
  console.log(`Gated suites: ${suites.length}. Selected: ${selected.length}. Excluded: ${excluded.size}.`);
  for (const [path, why] of excluded) console.log(`  EXCLUDED ${path}: ${why}`);
  if (process.argv.includes("--list")) return console.log(selected.join("\n"));

  const unset = flags.filter((flag) => process.env[flag] !== "1");
  if (unset.length) throw new Error(`Suites would be skipped, set to "1": ${unset.join(", ")}`);
  const out = join(tmpdir(), `gated-suites-${process.pid}.json`);
  const args = ["exec", "vitest", "run", ...selected, "--reporter=default", "--reporter=json", `--outputFile.json=${out}`];
  const { status } = spawnSync("pnpm", args, { cwd: root, stdio: "inherit" });
  if (!existsSync(out)) throw new Error("vitest wrote no report");
  const missing = notRun(root, selected, JSON.parse(readFileSync(out, "utf8")));
  rmSync(out);
  if (missing.length) console.error(`Selected but no test passed:\n  ${missing.join("\n  ")}`);
  else console.log(`All ${selected.length} selected suites ran.`);
  process.exit(status === 0 && !missing.length ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
