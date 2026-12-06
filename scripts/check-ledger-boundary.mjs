#!/usr/bin/env node
/**
 * Guard: MYOB's raw stock quantities may only be read where they belong.
 *
 * Rule 1. MYOB's item quantities (`qty_on_hand` and friends) may only be read
 * by the sync that fetches them, the schema that defines them, and the ledger
 * that owns them. P0 fixed a bug where the product served month-old MYOB
 * quantities. P1 replaced those quantities with figures the platform computes
 * itself. Both fixes are undone the moment any other file reaches back to
 * `qty_on_hand` and friends, and that would be invisible in review — hence
 * this check.
 *
 * Rule 2 (1.21, plan A2.8). MYOB's per-location quantities (the item's
 * `LocationDetails`, stored as `location_details`) may only be read by the
 * sync, the schema and the location module. They are labelled "MYOB location
 * figures" and never feed on hand, cover or demand; the location module
 * hands its totals to the ledger, which owns every comparison with on hand.
 * The raw key is in the pattern too, so `raw->'LocationDetails'` elsewhere is
 * caught as well. The location module is not on rule 1's list, so it stays
 * forbidden from `qty_on_hand`.
 *
 * Each rule has its own allow-list: being allowed one is no licence for the
 * other. A line that starts with `//` or `*` is a comment and is skipped;
 * anything else counts, SQL text and string literals included.
 *
 *   node scripts/check-ledger-boundary.mjs        (npm run check:ledger; first step of npm run build)
 *
 * test/ledger-boundary.test.ts runs it against fixture trees.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

export const RULES = [
  {
    name: "MYOB raw stock quantities",
    pattern: /\b(qty_on_hand|qty_committed|qty_available)\b/,
    allowed: [
      "src/sync/engine.ts", // fetches them from MYOB
      "src/sync/schema.ts", // defines the columns and item_position
      "src/insights/ledger.ts", // owns the conversion balance and comparisons
    ],
    fix: "Read from item_position (SQL) or the ledger module instead.",
  },
  {
    name: "MYOB per-location quantities",
    pattern: /\b(location_details|LocationDetails)\b/,
    allowed: [
      "src/sync/engine.ts", // fetches them from MYOB
      "src/sync/schema.ts", // defines the column and its backfill
      "src/insights/locations.ts", // the one module that reads them (plan A2.8)
    ],
    fix: "Read per-location figures through src/insights/locations.ts; compare them with on hand in the ledger.",
  },
];

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const full = join(dir, f);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

const isComment = (line) => {
  const t = line.trimStart();
  return t.startsWith("//") || t.startsWith("*");
};

/**
 * Every line under `root`'s src/ and public/ that breaks a rule, as
 * { rule, file, line, text }. `file` is relative to root, with forward slashes.
 */
export function boundaryViolations(root = process.cwd(), rules = RULES) {
  const dirs = ["src", "public"].map((d) => join(root, d)).filter((d) => existsSync(d));
  // Nothing to read is a failure, never a clean pass: run from the wrong folder,
  // the check would otherwise say "intact" having looked at nothing.
  if (!dirs.length) throw new Error(`boundary check: no src/ or public/ under ${root}`);
  const files = dirs.flatMap(walk).filter((f) => /\.(ts|js)$/.test(f));
  const found = [];
  for (const full of files) {
    const file = relative(root, full).replace(/\\/g, "/");
    const lines = readFileSync(full, "utf8").split("\n");
    for (const rule of rules) {
      if (rule.allowed.includes(file)) continue;
      lines.forEach((text, i) => {
        if (rule.pattern.test(text) && !isComment(text)) {
          found.push({ rule: rule.name, file, line: i + 1, text: text.trim().slice(0, 100) });
        }
      });
    }
  }
  return found;
}

function main() {
  const found = boundaryViolations();
  if (found.length) {
    for (const rule of RULES) {
      const mine = found.filter((v) => v.rule === rule.name);
      if (!mine.length) continue;
      console.error(`${rule.name} read outside their boundary (allowed only in ${rule.allowed.join(", ")}):\n`);
      for (const v of mine) console.error(`  ${v.file}:${v.line}  ${v.text}`);
      console.error(`\n${mine.length} violation(s). ${rule.fix}\n`);
    }
    process.exit(1);
  }
  console.log("ledger boundary intact: no raw MYOB quantities read outside the sync, schema and ledger.");
  console.log("location boundary intact: MYOB location figures read only by the sync, schema and location module.");

  /*
   * Guard 2 (P7) was removed on 26 Aug 2026, along with the thing it guarded.
   *
   * It kept "embedded" quantities — kit stock exploded back into component
   * units — from leaking into any total. Those quantities no longer exist: a
   * kit bought from a supplier is never broken open, so its contents were
   * never component stock to begin with, and the view that computed them is
   * gone.
   *
   * The counting rule it protected still holds, and now holds by construction
   * rather than by vigilance: nothing anywhere converts kit stock into
   * component stock, so there is no arithmetic left to police.
   */
  console.log("kit counting rule intact by construction: no kit-to-component conversion exists.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
