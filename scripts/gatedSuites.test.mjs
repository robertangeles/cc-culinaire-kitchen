import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { discover, notRun, select } from "./gatedSuites.mjs";

const root = mkdtempSync(join(tmpdir(), "gated-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "src/services"), { recursive: true });
const write = (name, body) => writeFileSync(join(root, "src/services", name), body);
write("membership.integration.test.ts", "const RUN = process.env.TENANT_IT === '1';");
write("venueAgreement.integration.test.ts", "const RUN = process.env.TENANT_IT === '1';");
write("mixed.test.ts", "it('unit'); describe.skipIf(!process.env['UOM_IT'])('db');");
write("probe.test.ts", "describe.runIf(dbAvailable)('db');");
write("unit.test.ts", "it('unit');");

const membership = "src/services/membership.integration.test.ts";
const venue = "src/services/venueAgreement.integration.test.ts";
const all = [membership, "src/services/mixed.test.ts", "src/services/probe.test.ts", venue];
const result = (file, status = "passed") => ({ name: join(root, file), assertionResults: [{ status }] });

test("selects the #300 and #301 suites, mixed and probe suites, and no unit test", () => {
  assert.deepEqual(discover(root), { suites: all, flags: ["TENANT_IT", "UOM_IT"] });
});

test("negative control: a missing suite is caught despite duplicate and unmatched entries", () => {
  const others = all.filter((s) => s !== venue);
  const testResults = [...others, membership, "src/services/venueAgreement.test.ts"].map((f) => result(f));
  assert.equal(testResults.length, all.length + 1);
  assert.deepEqual(notRun(root, all, { testResults }), [venue]);
});

test("a wholly skipped suite counts as not run", () => {
  const testResults = all.map((f) => result(f, f === venue ? "skipped" : "passed"));
  assert.deepEqual(notRun(root, all, { testResults }), [venue]);
});

test("exclusions must match a suite once and give a reason", () => {
  assert.deepEqual(select(all, `# note\n${venue} # fails, #1\n`).selected, all.filter((s) => s !== venue));
  assert.throws(() => select(all, "src/services/gone.integration.test.ts # x"), /matches no gated suite/);
  assert.throws(() => select(all, `${venue} # x\n${venue} # y`), /listed twice/);
  assert.throws(() => select(all, venue), /no reason/);
});
