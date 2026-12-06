/**
 * The build's boundary check (1.21, plan A2.8): MYOB's item quantities stay in
 * the sync, the schema and the ledger; MYOB's per-location quantities stay in
 * the sync, the schema and the location module. Each rule has its own
 * allow-list, and the check fails the build on a violation. These run it
 * against fixture trees, so a check that quietly stopped looking would fail
 * here rather than pass everything.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
// @ts-ignore: a build script, with no types
import { RULES, boundaryViolations } from "../scripts/check-ledger-boundary.mjs";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts/check-ledger-boundary.mjs");

type Violation = { rule: string; file: string; line: number; text: string };

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "boundary-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function check(files: Record<string, string>): Violation[] {
  const dir = tree(files);
  try {
    return boundaryViolations(dir) as Violation[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the repository itself passes both rules", () => {
  assert.deepEqual(boundaryViolations(ROOT), []);
});

test("each rule has its own allow-list", () => {
  const byName = Object.fromEntries((RULES as { name: string; allowed: string[] }[]).map((r) => [r.name, r.allowed]));
  assert.deepEqual(byName["MYOB raw stock quantities"], ["src/sync/engine.ts", "src/sync/schema.ts", "src/insights/ledger.ts"]);
  assert.deepEqual(byName["MYOB per-location quantities"], [
    "src/sync/engine.ts",
    "src/sync/schema.ts",
    "src/insights/locations.ts",
  ]);
});

test("location figures read anywhere but the sync, schema and location module fail", () => {
  const found = check({ "src/insights/queries.ts": "const sql = `SELECT location_details FROM myob_items`;\n" });
  assert.equal(found.length, 1);
  assert.equal(found[0].rule, "MYOB per-location quantities");
  assert.equal(found[0].file, "src/insights/queries.ts");
  assert.equal(found[0].line, 1);
});

test("the raw MYOB key is caught too, in the browser code as well", () => {
  const found = check({ "public/x.js": "const rows = item.raw.LocationDetails;\n" });
  assert.deepEqual(found.map((v) => [v.rule, v.file]), [["MYOB per-location quantities", "public/x.js"]]);
  const sql = check({ "src/routes/insights.ts": "pool.query(`SELECT raw->'LocationDetails' FROM myob_items`)\n" });
  assert.equal(sql.length, 1);
});

test("the location module may read location figures, and nothing else may by being near it", () => {
  assert.deepEqual(check({ "src/insights/locations.ts": "SELECT i.location_details FROM myob_items i\n" }), []);
  // Allowed for rule 2 is no licence for rule 1.
  const found = check({ "src/insights/locations.ts": "SELECT qty_on_hand FROM myob_items\n" });
  assert.deepEqual(found.map((v) => v.rule), ["MYOB raw stock quantities"]);
  // And the ledger, allowed rule 1, is not allowed rule 2.
  const ledger = check({ "src/insights/ledger.ts": "SELECT qty_on_hand, location_details FROM myob_items\n" });
  assert.deepEqual(ledger.map((v) => v.rule), ["MYOB per-location quantities"]);
});

test("comment lines are skipped; code beside a comment is not", () => {
  assert.deepEqual(
    check({ "src/a.ts": "// location_details is read in locations.ts\n * qty_on_hand belongs to the ledger\n" }),
    [],
  );
  assert.equal(check({ "src/a.ts": "const x = 1; // location_details\n" }).length, 1);
});

test("the build fails on a violation, naming the rule and the line", () => {
  const dir = tree({ "src/insights/queries.ts": "\nconst q = 'location_details';\n", "public/ok.js": "export {};\n" });
  try {
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, [SCRIPT], { cwd: dir, stdio: "pipe" });
    } catch (err) {
      const e = err as { status: number; stderr: Buffer };
      status = e.status;
      stderr = e.stderr.toString();
    }
    assert.equal(status, 1);
    assert.match(stderr, /MYOB per-location quantities read outside their boundary/);
    assert.match(stderr, /src\/insights\/queries\.ts:2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run that finds nothing to read fails, never passes clean", () => {
  const dir = mkdtempSync(join(tmpdir(), "boundary-empty-"));
  try {
    assert.throws(() => boundaryViolations(dir), /no src\/ or public\//);
    let status = 0;
    try {
      execFileSync(process.execPath, [SCRIPT], { cwd: dir, stdio: "pipe" });
    } catch (err) {
      status = (err as { status: number }).status;
    }
    assert.notEqual(status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a clean tree passes the build step", () => {
  const dir = tree({ "src/a.ts": "export const a = 1;\n", "public/b.js": "export const b = 2;\n" });
  try {
    const out = execFileSync(process.execPath, [SCRIPT], { cwd: dir, stdio: "pipe" }).toString();
    assert.match(out, /location boundary intact/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
