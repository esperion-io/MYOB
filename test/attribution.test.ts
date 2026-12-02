/**
 * Who made each change (1.20). Run with `npm test`.
 *
 * Two promises are checked here. Every write names the person signed in,
 * taken from the request and never from anything the browser sent. And the
 * writes that left no record until 1.20 (tags, kit form, Allied's own BOM
 * rows, stock counts, stocktake decisions, the bulk region apply, a snapshot
 * taken by hand, Sync now) leave a platform_change_log row, written on the
 * same client as the write so the two commit together.
 *
 * There is no database. Each write's `...On(client, ...)` half is run against
 * a client that records every statement and answers the reads from a few
 * lines standing in for the table, so what is asserted is what would be
 * stored. The halves that open the transaction, and the two rows the routes
 * write themselves, are pinned as source text.
 *
 * Two routes of routes/insights.ts are also run as written, against
 * stand-ins (handlerAsWritten): Sync now, which must not answer "started"
 * for a sync it did not start, and the sync status every tab polls, which a
 * login without admin gets cut down to what its status chip reads.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runAsActor } from "../src/auth/actor.js";
import type { Principal } from "../src/auth/middleware.js";
import { effectiveCan, GRANTABLE, type Role } from "../src/auth/permissions.js";
import { clearKitFormOn, setKitFormOn } from "../src/insights/kits.js";
import { confirmStocktakeOn, importCountsOn, recordManualCountOn } from "../src/insights/ledger.js";
import {
  addItemTag,
  addItemTagOn,
  addUserBomOn,
  applySupplierRegionsOn,
  importUserBomOn,
  removeItemTagOn,
  removeUserBomOn,
  tagProblem,
} from "../src/insights/queries.js";
import { release } from "../src/release.js";
import { chipStatus, statusFor } from "../src/routes/insights.js";

type Row = Record<string, unknown>;
type Answer = (params: unknown[]) => Row[] | { rows: Row[]; rowCount: number };

const STAMP = { release: release.version, commit: release.commit };
const PAUL = { userId: 3, name: "Paul" };
const done = (rowCount = 1) => ({ rows: [], rowCount });

/**
 * A client that keeps every statement it is sent and answers each from the
 * first rule its text matches (no rule: no rows). The rules stand in for the
 * table, so a read made after a write sees what the write did.
 */
function recorder(rules: [RegExp, Answer][]) {
  const statements: { text: string; params: unknown[] }[] = [];
  const client = {
    async query(text: string, params: unknown[] = []) {
      statements.push({ text, params });
      const rule = rules.find(([pattern]) => pattern.test(text));
      const out = rule ? rule[1](params) : [];
      return Array.isArray(out) ? { rows: out, rowCount: out.length } : out;
    },
  };
  return {
    client: client as never,
    statements,
    /** Where the first statement matching `pattern` sits, or -1. */
    at: (pattern: RegExp) => statements.findIndex((s) => pattern.test(s.text)),
    /** The parameters of the first statement matching `pattern`. */
    sent: (pattern: RegExp) => statements.find((s) => pattern.test(s.text))?.params,
    /** The platform_change_log rows written, as they would be stored. */
    logged: () =>
      statements
        .filter((s) => /INSERT INTO platform_change_log/.test(s.text))
        .map(({ params: p }) => ({
          entity: p[0],
          itemUid: p[1],
          action: p[2],
          before: JSON.parse(p[3] as string),
          after: JSON.parse(p[4] as string),
          detail: JSON.parse(p[5] as string),
          changedBy: p[6],
        })),
  };
}
type Recorder = ReturnType<typeof recorder>;

/**
 * The one log row a write left. It must come after the write and be the last
 * statement: everything went through this one client, so in the app the row
 * is inside the transaction that made the change.
 */
function onlyLogRow(db: Recorder, write: RegExp) {
  const rows = db.logged();
  assert.equal(rows.length, 1, "one log row");
  const writeAt = db.at(write);
  const logAt = db.at(/INSERT INTO platform_change_log/);
  assert.ok(writeAt >= 0, `the write ran: ${write}`);
  assert.ok(writeAt < logAt, "the row is written after the write");
  assert.equal(logAt, db.statements.length - 1, "and nothing follows it");
  return rows[0];
}

/* ---------- the tables, a few lines each ---------- */

function tagTable(initial: string[]) {
  let tags = [...initial];
  const same = (a: string, b: unknown) => a.toLowerCase() === String(b).toLowerCase();
  return recorder([
    [/^\s*SELECT tag FROM platform_item_tags/, () => [...tags].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).map((tag) => ({ tag }))],
    [/^\s*INSERT INTO platform_item_tags/, ([, tag]) => ((tags = [...tags.filter((t) => !same(t, tag)), String(tag)]), done())],
    [/^\s*DELETE FROM platform_item_tags/, ([, tag]) => ((tags = tags.filter((t) => !same(t, tag))), done())],
  ]);
}

function kitPolicyTable(initial: Row | null) {
  let row = initial;
  return recorder([
    [/^\s*SELECT item_uid, form, note, decided_by, decided_at\s+FROM platform_kit_policy/, () => (row ? [row] : [])],
    [
      /^\s*INSERT INTO platform_kit_policy/,
      ([itemUid, form, note, decidedBy]) => (
        (row = { item_uid: itemUid, form, note, decided_by: decidedBy, decided_at: "2026-12-15T21:42:10.000Z" }), done()
      ),
    ],
    [/^\s*DELETE FROM platform_kit_policy/, () => ((row = null), done())],
  ]);
}

/** Allied's own BOM rows, keyed "parent|component". */
function bomTable(initial: Record<string, number>) {
  const rows = new Map(Object.entries(initial));
  const asRow = (key: string) => {
    const [parent_uid, component_uid] = key.split("|");
    return { parent_uid, component_uid, qty_per: rows.get(key) };
  };
  return recorder([
    [
      /^\s*SELECT parent_uid, component_uid, qty_per\s+FROM platform_bom/,
      ([parents, components]) =>
        (parents as string[])
          .map((p, i) => `${p}|${(components as string[])[i]}`)
          .filter((key) => rows.has(key))
          .sort()
          .map(asRow),
    ],
    [/^\s*INSERT INTO platform_bom/, ([p, c, qty]) => (rows.set(`${p}|${c}`, qty as number), done())],
    [/^\s*DELETE FROM platform_bom/, ([p, c]) => done(rows.delete(`${p}|${c}`) ? 1 : 0)],
  ]);
}

/**
 * Counts with no source document, keyed "item|date". `believed` is what the
 * ledger held for an item before its count lands, which is where drift comes
 * from. As in the real statement, a count typed over an earlier one keeps
 * that row's id and source.
 */
function countTable(initial: Row[], believed: Record<string, number> = {}) {
  const rows = new Map(initial.map((r) => [`${r.item_uid}|${r.count_date}`, r]));
  let nextId = 100;
  return recorder([
    [/^\s*SELECT id, item_uid, count_date::text AS count_date/, ([item, date]) => [rows.get(`${item}|${date}`)].filter((r): r is Row => Boolean(r))],
    [/^\s*SELECT on_hand FROM/, ([item]) => (String(item) in believed ? [{ on_hand: believed[String(item)] }] : [])],
    [
      /^\s*INSERT INTO platform_stock_count/,
      ([item, date, counted, drift, source, enteredBy, note]) => {
        const was = rows.get(`${item}|${date}`);
        rows.set(`${item}|${date}`, {
          id: was?.id ?? String(nextId++),
          item_uid: item,
          count_date: date,
          counted_qty: counted,
          drift_qty: drift,
          source: was?.source ?? source,
          source_ref: null,
          entered_by: enteredBy,
          note,
        });
        return done();
      },
    ],
  ]);
}

/** One MYOB adjustment: Allied's decision on it, and the count rows derived from it (57 when confirmed). */
function stocktakeTable(initial: { confirmation: Row | null; counts: number }) {
  const state = { ...initial };
  return recorder([
    [/^\s*SELECT adjustment_uid, is_stocktake, confirmed_by, confirmed_at, note/, () => (state.confirmation ? [state.confirmation] : [])],
    [/^\s*SELECT COUNT\(\*\)::int AS n FROM platform_stock_count/, () => [{ n: state.counts }]],
    [
      /^\s*INSERT INTO platform_stocktake_confirmation/,
      ([uid, isStocktake, confirmedBy, note]) => (
        (state.confirmation = { adjustment_uid: uid, is_stocktake: isStocktake, confirmed_by: confirmedBy, confirmed_at: "2026-12-15T21:42:10.000Z", note }),
        done()
      ),
    ],
    // The rebuild: anchors of a decision that is no longer "yes" go, then a "yes" writes its 57.
    [/^\s*DELETE FROM platform_stock_count sc/, () => {
      const gone = state.confirmation?.is_stocktake ? 0 : state.counts;
      state.counts -= gone;
      return done(gone);
    }],
    [/^\s*INSERT INTO platform_stock_count/, () => {
      if (!state.confirmation?.is_stocktake) return done(0);
      state.counts = 57;
      return done(57);
    }],
  ]);
}

/** platform_supplier_meta, with the bulk apply's own rule: a region already set is kept. */
function supplierMetaTable(initial: Row[]) {
  const rows = new Map(initial.map((r) => [r.supplier_uid as string, r]));
  return recorder([
    [
      /^\s*SELECT supplier_uid, region, lead_time_days, notes, updated_at\s+FROM platform_supplier_meta/,
      ([uids]) => (uids as string[]).filter((u) => rows.has(u)).sort().map((u) => rows.get(u)!),
    ],
    [
      /^\s*INSERT INTO platform_supplier_meta/,
      (values) => {
        for (let i = 0; i < values.length; i += 2) {
          const uid = values[i] as string;
          const was = rows.get(uid);
          if (!was) rows.set(uid, { supplier_uid: uid, region: values[i + 1], lead_time_days: null, notes: null, updated_at: "2026-12-15T21:42:10.000Z" });
          else if (was.region == null) rows.set(uid, { ...was, region: values[i + 1], updated_at: "2026-12-15T21:42:10.000Z" });
        }
        // Postgres counts every row of an upsert, kept or changed.
        return done(values.length / 2);
      },
    ],
  ]);
}

const N12 = "uid-n12";
const BN = "uid-bn";
const WR = "uid-wr";
const KIT = "uid-kit-a";
const KIT2 = "uid-kit-b";
const bom = (parent: string, component: string, per: number) => ({ parent_uid: parent, component_uid: component, qty_per: per });
const counted = (item: string, date: string, qty: number, more: Row = {}) => ({
  id: "9", item_uid: item, count_date: date, counted_qty: qty, drift_qty: null,
  source: "manual", source_ref: null, entered_by: "dashboard", note: null, ...more,
});
const meta = (uid: string, more: Row = {}) => ({
  supplier_uid: uid, region: null, lead_time_days: null, notes: null, updated_at: "2026-11-01T00:00:00.000Z", ...more,
});

/* ---------- tags ---------- */

test("tags: adding and removing each log the item's tags before and after", async () => {
  const add = tagTable(["slow mover"]);
  await addItemTagOn(add.client, N12, "Clearance");
  assert.deepEqual(onlyLogRow(add, /INSERT INTO platform_item_tags/), {
    entity: "item_tag", itemUid: N12, action: "add_tag",
    before: ["slow mover"], after: ["Clearance", "slow mover"],
    detail: { tag: "Clearance", ...STAMP }, changedBy: "dashboard",
  });
  // The item's tags were read before the write, or "before" would already hold the new one.
  assert.ok(add.at(/SELECT tag FROM platform_item_tags/) < add.at(/INSERT INTO platform_item_tags/), "the item's tags are read before the new tag is written");

  const remove = tagTable(["Clearance", "slow mover"]);
  await removeItemTagOn(remove.client, N12, "clearance");
  assert.deepEqual(onlyLogRow(remove, /DELETE FROM platform_item_tags/), {
    entity: "item_tag", itemUid: N12, action: "remove_tag",
    before: ["Clearance", "slow mover"], after: ["slow mover"],
    detail: { tag: "clearance", ...STAMP }, changedBy: "dashboard",
  });

  // Taking off a tag the item does not carry is still an action someone took: logged, with nothing changed.
  const absent = tagTable(["slow mover"]);
  await removeItemTagOn(absent.client, N12, "clearance");
  const row = onlyLogRow(absent, /DELETE FROM platform_item_tags/);
  assert.deepEqual(row.before, row.after);
});

test("the tag rule: a tag cannot start the way a spreadsheet formula does", async () => {
  const refusal = "A tag can't start with =, +, - or @.";
  // Leading spaces, tabs and line breaks are trimmed first, so they cannot smuggle one in.
  for (const bad of ["=SUM(A1)", "+64 21 555", "-clearance", "@here", "  =1+1", "\t=1+1", "\r\n@x", "=", "\t-"])
    assert.equal(tagProblem(bad), refusal, JSON.stringify(bad));
  // Only the first character matters, and a leading tab or line break on an ordinary tag is just trimmed.
  for (const fine of ["Clearance", "slow mover", "A-grade", "2+2", "sales@allied", "M12 = 12mm", "\tclearance", "\rclearance"])
    assert.equal(tagProblem(fine), null, JSON.stringify(fine));
  // The two rules from before 1.20, word for word.
  assert.equal(tagProblem(" \t "), "Tag cannot be empty.");
  assert.equal(tagProblem("x".repeat(61)), "Tag must be 60 characters or fewer.");
  assert.equal(tagProblem("x".repeat(60)), null);

  // The writer refuses as well, before it reaches for the database. There is
  // none here, so getting that far would fail with a different message.
  await assert.rejects(addItemTag({ itemUid: N12, tag: " =1+1" }), { message: refusal });
  await assert.rejects(addItemTag({ itemUid: N12, tag: "   " }), { message: "Tag cannot be empty." });

  // And the route answers 400 with the same sentence before calling it.
  const route = routeBody("post", "/items/:uid/tags");
  assert.ok(route.indexOf("tagProblem(tag)") > 0 && route.indexOf("tagProblem(tag)") < route.indexOf("addItemTag("), "the route checks the tag before it calls the writer");
  assert.match(route, /const problem = tagProblem\(tag\);\s+if \(problem\) \{\s+res\.status\(400\)\.json\(\{ error: problem \}\);\s+return;/);
  // Removing is never refused: a tag stored before the rule can always be taken off.
  assert.doesNotMatch(routeBody("delete", "/items/:uid/tags"), /tagProblem/);
});

/* ---------- kit form ---------- */

test("kit form: setting and clearing log the override row before and after", async () => {
  const first = kitPolicyTable(null);
  await setKitFormOn(first.client, { itemUid: KIT, form: "made_here", note: "Built on site" });
  assert.deepEqual(onlyLogRow(first, /INSERT INTO platform_kit_policy/), {
    entity: "kit_form", itemUid: KIT, action: "set_kit_form",
    before: null,
    after: { item_uid: KIT, form: "made_here", note: "Built on site", decided_by: "dashboard", decided_at: "2026-12-15T21:42:10.000Z" },
    detail: { form: "made_here", ...STAMP }, changedBy: "dashboard",
  });

  const was = { item_uid: KIT, form: "made_here", note: null, decided_by: "Allied", decided_at: "2026-08-26T00:00:00.000Z" };
  const change = kitPolicyTable(was);
  await setKitFormOn(change.client, { itemUid: KIT, form: "buy_allowed" });
  const changed = onlyLogRow(change, /INSERT INTO platform_kit_policy/);
  assert.deepEqual(changed.before, was);
  assert.equal(changed.after.form, "buy_allowed");
  assert.deepEqual(changed.detail, { form: "buy_allowed", ...STAMP });

  const clear = kitPolicyTable(was);
  await clearKitFormOn(clear.client, KIT);
  assert.deepEqual(onlyLogRow(clear, /DELETE FROM platform_kit_policy/), {
    entity: "kit_form", itemUid: KIT, action: "clear_kit_form",
    before: was, after: null, detail: { form: null, ...STAMP }, changedBy: "dashboard",
  });
});

/* ---------- Allied's own BOM rows ---------- */

test("BOM: adding and removing one row log that row, against the parent", async () => {
  const fresh = bomTable({});
  await addUserBomOn(fresh.client, KIT, N12, 4);
  assert.deepEqual(onlyLogRow(fresh, /INSERT INTO platform_bom/), {
    entity: "bom", itemUid: KIT, action: "add_bom",
    before: null, after: bom(KIT, N12, 4),
    detail: { componentUid: N12, ...STAMP }, changedBy: "dashboard",
  });

  // A second add of the same pair is an update, and the old quantity is kept in "before".
  const existing = bomTable({ [`${KIT}|${N12}`]: 2, [`${KIT}|${BN}`]: 1 });
  await addUserBomOn(existing.client, KIT, N12, 4);
  const updated = onlyLogRow(existing, /INSERT INTO platform_bom/);
  assert.deepEqual([updated.before, updated.after], [bom(KIT, N12, 2), bom(KIT, N12, 4)]);

  const remove = bomTable({ [`${KIT}|${N12}`]: 4 });
  await removeUserBomOn(remove.client, KIT, N12);
  assert.deepEqual(onlyLogRow(remove, /DELETE FROM platform_bom/), {
    entity: "bom", itemUid: KIT, action: "remove_bom",
    before: bom(KIT, N12, 4), after: null,
    detail: { componentUid: N12, ...STAMP }, changedBy: "dashboard",
  });
  // Only Allied's own row can go: the sync's derived rows are not this route's to delete.
  assert.match(remove.statements[remove.at(/DELETE FROM platform_bom/)].text, /source = 'user'/);

  const absent = bomTable({});
  await removeUserBomOn(absent.client, KIT, N12);
  const row = onlyLogRow(absent, /DELETE FROM platform_bom/);
  assert.deepEqual([row.before, row.after], [null, null]);
});

test("BOM import: one row for the whole import, the touched pairs before and after, the parents in detail.items", async () => {
  const db = bomTable({ [`${KIT}|${N12}`]: 2, [`${KIT2}|${WR}`]: 8, [`${KIT2}|${BN}`]: 3 });
  const applied = await importUserBomOn(db.client, [
    { parentUid: KIT, componentUid: N12, qtyPer: 4 },
    { parentUid: KIT, componentUid: BN, qtyPer: 1 },
    { parentUid: KIT2, componentUid: WR, qtyPer: 8 },
  ]);
  assert.equal(applied, 3);
  assert.equal(db.statements.filter((s) => /INSERT INTO platform_bom/.test(s.text)).length, 3);
  assert.deepEqual(onlyLogRow(db, /INSERT INTO platform_bom/), {
    entity: "bom", itemUid: null, action: "import_bom",
    // KIT2's row for BN was not in the import, so it is in neither list.
    before: [bom(KIT, N12, 2), bom(KIT2, WR, 8)],
    after: [bom(KIT, BN, 1), bom(KIT, N12, 4), bom(KIT2, WR, 8)],
    detail: { rows: 3, items: [KIT, KIT2], ...STAMP }, changedBy: "dashboard",
  });
  // Every row of the import is in before the row is logged.
  const lastWrite = db.statements.map((s) => /INSERT INTO platform_bom/.test(s.text)).lastIndexOf(true);
  assert.ok(lastWrite < db.at(/INSERT INTO platform_change_log/), "the last row of the import is written before the row is logged");
});

/* ---------- stock counts ---------- */

test("a typed count logs the stored count for that item and date, before and after", async () => {
  const first = countTable([], { [N12]: 470 });
  const result = await recordManualCountOn(first.client, { itemUid: N12, countDate: "2026-12-15", countedQty: 480, note: "Bay 4" });
  // What the function returns is what it returned before 1.20.
  assert.deepEqual(result, { itemUid: N12, countDate: "2026-12-15", countedQty: 480, drift: 10 });
  const after = { id: "100", item_uid: N12, count_date: "2026-12-15", counted_qty: 480, drift_qty: 10, source: "manual", source_ref: null, entered_by: "dashboard", note: "Bay 4" };
  assert.deepEqual(onlyLogRow(first, /INSERT INTO platform_stock_count/), {
    entity: "stock_count", itemUid: N12, action: "record_count",
    before: null, after, detail: { countDate: "2026-12-15", ...STAMP }, changedBy: "dashboard",
  });
  // The date is read back as text, so the row holds the day as typed whatever zone the server is in.
  assert.match(first.statements[0].text, /count_date::text AS count_date/);
  assert.match(first.statements[0].text, /COALESCE\(source_ref, ''\) = ''/);

  // Typed over an earlier count: the figure it replaced is in "before".
  const again = countTable([counted(N12, "2026-12-15", 480)]);
  const second = await recordManualCountOn(again.client, { itemUid: N12, countDate: "2026-12-15", countedQty: 500 });
  assert.equal(second.drift, null, "no earlier figure to measure against");
  const row = onlyLogRow(again, /INSERT INTO platform_stock_count/);
  assert.deepEqual([row.before.counted_qty, row.after.counted_qty], [480, 500]);
  assert.equal(row.after.id, "9", "the same row");
});

test("a count import logs once for the sheet: the rows it replaced, the rows it wrote, the items in detail.items", async () => {
  const db = countTable([counted(N12, "2026-12-01", 480)], { [N12]: 480, [BN]: 1150 });
  const drifts = await importCountsOn(db.client, "2026-12-01", [
    { itemUid: N12, countDate: "2026-12-01", countedQty: 500 },
    { itemUid: BN, countDate: "2026-12-01", countedQty: 1200 },
    // A row may carry its own date; a second count of the same item is still one item.
    { itemUid: BN, countDate: "2026-11-30", countedQty: 1180 },
  ]);
  assert.deepEqual(drifts, [20, 50, 30]);
  const writes = db.statements.filter((s) => /INSERT INTO platform_stock_count/.test(s.text));
  assert.equal(writes.length, 3);
  // [item, date, counted, drift, source, entered_by, note]
  assert.deepEqual(writes[1].params, [BN, "2026-12-01", 1200, 50, "csv_import", "dashboard", "Bulk count import"]);

  const row = onlyLogRow(db, /INSERT INTO platform_stock_count/);
  assert.equal(db.logged().some((r) => r.action === "record_count"), false, "no row per line of the sheet");
  assert.deepEqual([row.entity, row.itemUid, row.action, row.changedBy], ["stock_count", null, "import_counts", "dashboard"]);
  assert.deepEqual(row.before, [counted(N12, "2026-12-01", 480)]);
  assert.deepEqual(
    row.after.map((r: Row) => [r.item_uid, r.count_date, r.counted_qty]),
    [[N12, "2026-12-01", 500], [BN, "2026-12-01", 1200], [BN, "2026-11-30", 1180]],
  );
  assert.deepEqual(row.detail, { countDate: "2026-12-01", written: 3, items: [N12, BN], ...STAMP });
});

/* ---------- stocktake decisions ---------- */

test("a stocktake decision, its count rows and its log row all go through one client, in order", async () => {
  const db = stocktakeTable({ confirmation: null, counts: 0 });
  const result = await confirmStocktakeOn(db.client, { adjustmentUid: "uid-adj", isStocktake: true, note: "June count" });
  assert.deepEqual(result, { countsWritten: 57 });
  const decided = { adjustment_uid: "uid-adj", is_stocktake: true, confirmed_by: "dashboard", confirmed_at: "2026-12-15T21:42:10.000Z", note: "June count" };
  assert.deepEqual(onlyLogRow(db, /INSERT INTO platform_stocktake_confirmation/), {
    entity: "stocktake", itemUid: null, action: "confirm_stocktake",
    before: { confirmation: null, counts: 0 },
    after: { confirmation: decided, counts: 57 },
    detail: { adjustmentUid: "uid-adj", isStocktake: true, items: [], ...STAMP }, changedBy: "dashboard",
  });
  // Decision, then the rebuild (anchors that no longer hold go, the confirmed
  // ones are written), then the row. The rebuild is on this client too: on any
  // other it could not see a decision that has not committed yet.
  const order = [
    /INSERT INTO platform_stocktake_confirmation/,
    /DELETE FROM platform_stock_count sc/,
    /INSERT INTO platform_stock_count/,
    /INSERT INTO platform_change_log/,
  ].map((p) => db.at(p));
  assert.ok(order[0] >= 0, "the decision is written");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Only this adjustment's rows are rebuilt.
  assert.deepEqual(db.sent(/DELETE FROM platform_stock_count sc/), ["uid-adj"]);
  assert.deepEqual(db.sent(/INSERT INTO platform_stock_count/), ["uid-adj"]);

  // Reversing it removes the anchors, and says so.
  const reversed = stocktakeTable({ confirmation: decided, counts: 57 });
  assert.deepEqual(await confirmStocktakeOn(reversed.client, { adjustmentUid: "uid-adj", isStocktake: false }), { countsWritten: 0 });
  const row = onlyLogRow(reversed, /INSERT INTO platform_stocktake_confirmation/);
  assert.deepEqual(row.before, { confirmation: decided, counts: 57 });
  assert.deepEqual([row.after.confirmation.is_stocktake, row.after.counts], [false, 0]);
  assert.deepEqual(row.detail, { adjustmentUid: "uid-adj", isStocktake: false, items: [], ...STAMP });
});

/* ---------- supplier regions ---------- */

test("the bulk region apply logs only the suppliers whose region it set", async () => {
  const hanova = meta("sup-hanova", { lead_time_days: 120 });
  const db = supplierMetaTable([hanova, meta("sup-anzor", { region: "Australia" })]);
  const assigned = await applySupplierRegionsOn(db.client, [
    { supplierUid: "sup-hanova", region: "China" }, // a row with no region yet
    { supplierUid: "sup-steel", region: "NZ" }, // no row at all
    { supplierUid: "sup-anzor", region: "NZ" }, // a region Allied set by hand: kept
  ]);
  // The statement's own row count, which is what the function has always reported.
  assert.equal(assigned, 3);
  const row = onlyLogRow(db, /INSERT INTO platform_supplier_meta/);
  assert.deepEqual([row.entity, row.itemUid, row.action, row.changedBy], ["supplier_meta", null, "apply_regions", "dashboard"]);
  assert.deepEqual(row.before, [hanova]);
  assert.deepEqual(row.after.map((r: Row) => [r.supplier_uid, r.region, r.lead_time_days]), [["sup-hanova", "China", 120], ["sup-steel", "NZ", null]]);
  assert.deepEqual(row.detail, { suppliers: 2, items: [], ...STAMP });

  // Nothing to set: still one row, saying so.
  const kept = supplierMetaTable([meta("sup-anzor", { region: "Australia" })]);
  await applySupplierRegionsOn(kept.client, [{ supplierUid: "sup-anzor", region: "NZ" }]);
  const none = onlyLogRow(kept, /INSERT INTO platform_supplier_meta/);
  assert.deepEqual([none.before, none.after, none.detail], [[], [], { suppliers: 0, items: [], ...STAMP }]);
});

/* ---------- who ---------- */

/**
 * Every newly logged write, with the statement that stamps a who-column (if
 * the table has one) and where the name sits in its parameters.
 */
const WRITES: {
  name: string;
  table: () => Recorder;
  run: (db: Recorder) => Promise<unknown>;
  who?: [RegExp, number];
  /** True when the row is about no single item, so it must carry detail.items. */
  noItem?: boolean;
}[] = [
  { name: "add_tag", table: () => tagTable([]), run: (db) => addItemTagOn(db.client, N12, "Clearance"), who: [/INSERT INTO platform_item_tags/, 2] },
  { name: "remove_tag", table: () => tagTable(["Clearance"]), run: (db) => removeItemTagOn(db.client, N12, "Clearance") },
  { name: "set_kit_form", table: () => kitPolicyTable(null), run: (db) => setKitFormOn(db.client, { itemUid: KIT, form: "made_here" }), who: [/INSERT INTO platform_kit_policy/, 3] },
  { name: "clear_kit_form", table: () => kitPolicyTable({ item_uid: KIT, form: "made_here" }), run: (db) => clearKitFormOn(db.client, KIT) },
  { name: "add_bom", table: () => bomTable({}), run: (db) => addUserBomOn(db.client, KIT, N12, 4) },
  { name: "remove_bom", table: () => bomTable({ [`${KIT}|${N12}`]: 4 }), run: (db) => removeUserBomOn(db.client, KIT, N12) },
  { name: "import_bom", table: () => bomTable({}), run: (db) => importUserBomOn(db.client, [{ parentUid: KIT, componentUid: N12, qtyPer: 4 }]), noItem: true },
  {
    name: "record_count", table: () => countTable([]),
    run: (db) => recordManualCountOn(db.client, { itemUid: N12, countDate: "2026-12-15", countedQty: 480 }),
    who: [/INSERT INTO platform_stock_count/, 5],
  },
  {
    name: "import_counts", table: () => countTable([]),
    run: (db) => importCountsOn(db.client, "2026-12-15", [{ itemUid: N12, countDate: "2026-12-15", countedQty: 480 }]),
    who: [/INSERT INTO platform_stock_count/, 5], noItem: true,
  },
  {
    name: "confirm_stocktake", table: () => stocktakeTable({ confirmation: null, counts: 0 }),
    run: (db) => confirmStocktakeOn(db.client, { adjustmentUid: "uid-adj", isStocktake: true }),
    who: [/INSERT INTO platform_stocktake_confirmation/, 2], noItem: true,
  },
  { name: "apply_regions", table: () => supplierMetaTable([]), run: (db) => applySupplierRegionsOn(db.client, [{ supplierUid: "sup-steel", region: "NZ" }]), noItem: true },
];

test("inside a request every one of these names the person signed in, with their id in detail and nowhere else", async () => {
  for (const write of WRITES) {
    const db = write.table();
    await runAsActor(PAUL, () => write.run(db));
    const [row] = db.logged();
    assert.equal(db.logged().length, 1, write.name);
    assert.equal(row.action, write.name);
    assert.equal(row.changedBy, "Paul", write.name);
    assert.equal(row.detail.userId, 3, write.name);
    assert.deepEqual([row.detail.release, row.detail.commit], [release.version, release.commit], write.name);
    // The id is never in the snapshots: the rollback script compares those as text.
    assert.doesNotMatch(JSON.stringify([row.before, row.after]), /userId/, write.name);
    if (write.who) assert.equal(db.sent(write.who[0])?.[write.who[1]], "Paul", `${write.name} who-column`);
    // A row about no single item says which items it covers, even when that is none.
    assert.equal(row.itemUid === null, Boolean(write.noItem), write.name);
    if (write.noItem) assert.ok(Array.isArray(row.detail.items), `${write.name} carries detail.items`);
    else assert.equal("items" in row.detail, false, write.name);
  }
});

test("with no request behind them (tests, the sync, boot) they write \"dashboard\" and no id, as before 1.20", async () => {
  for (const write of WRITES) {
    const db = write.table();
    await write.run(db);
    const [row] = db.logged();
    assert.equal(row.changedBy, "dashboard", write.name);
    assert.equal("userId" in row.detail, false, write.name);
    if (write.who) assert.equal(db.sent(write.who[0])?.[write.who[1]], "dashboard", `${write.name} who-column`);
  }
});

test("a name cannot be handed to a writer: none of them takes one any more", () => {
  for (const [file, names] of [
    ["src/insights/queries.ts", ["setBy", "createdBy"]],
    ["src/insights/kits.ts", ["decidedBy"]],
    ["src/insights/ledger.ts", ["confirmedBy", "enteredBy"]],
  ] as const) {
    const src = read(file);
    // kits.ts and ledger.ts still read the stored column back for GET payloads (decidedBy, confirmedBy as fields of a result).
    for (const name of names) assert.doesNotMatch(src, new RegExp(`\\b${name}\\?: string`), `${file} takes no ${name}`);
    assert.doesNotMatch(src, /(params|opts)\.(setBy|createdBy|decidedBy|confirmedBy|enteredBy)\b/, file);
  }
  // Each who-column is bound to the actor's name, in the statement that writes it.
  const queries = read("src/insights/queries.ts");
  assert.match(fnBody(queries, "export async function setItemNoSupplier("), /INSERT INTO platform_item_no_supplier \(item_uid, reason, set_by, set_at\)[\s\S]*?\[itemUid, opts\.reason\?\.trim\(\)\.slice\(0, 500\) \|\| null, actorName\(\)\]/);
  assert.match(fnBody(queries, "export async function addItemTagOn("), /\[itemUid, tag, actorName\(\)\]/);
  assert.match(fnBody(read("src/insights/kits.ts"), "export async function setKitFormOn("), /\[params\.itemUid, params\.form, params\.note \?\? null, actorName\(\)\]/);
  const ledger = read("src/insights/ledger.ts");
  assert.match(fnBody(ledger, "export async function confirmStocktakeOn("), /\[params\.adjustmentUid, params\.isStocktake, actorName\(\), params\.note \?\? null\]/);
  assert.match(fnBody(ledger, "async function writeCount("), /params\.source, actorName\(\), params\.note \?\? null,/);
});

/* ---------- source pins ---------- */

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

/** A top-level function's source, from its declaration to its closing brace. */
function fnBody(src: string, declaration: string): string {
  const start = src.indexOf(declaration);
  assert.ok(start >= 0, `${declaration} not found`);
  return src.slice(start, src.indexOf("\n}\n", start) + 2);
}

/** One handler in routes/insights.ts, up to the next route. */
function routeBody(method: string, path: string): string {
  const src = read("src/routes/insights.ts");
  const start = src.indexOf(`insightsRouter.${method}("${path}"`);
  assert.ok(start >= 0, `${method} ${path} route not found`);
  const next = src.indexOf("insightsRouter.", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

type Handler = (req: unknown, res: unknown) => Promise<void>;

/**
 * One handler of routes/insights.ts as written, run against stand-ins for
 * everything it reaches. There is no database here and no sync may run on
 * this machine, so the route itself cannot be called; its own text is
 * compiled instead, with each name it uses bound to a stand-in. What is
 * checked is then what the handler does, in the order it does it. A name it
 * uses that has no stand-in is a ReferenceError, and the test says so. The
 * handlers this is used on are plain JavaScript as written; a type
 * annotation added inside one is a SyntaxError here, and would have to be
 * stripped first.
 */
function handlerAsWritten(method: string, path: string, standIns: Record<string, unknown>): Handler {
  const route = routeBody(method, path);
  const from = route.search(/async \(_?req, res\) => \{/);
  const to = route.lastIndexOf("});");
  assert.ok(from > 0 && to > from, `${method} ${path}: handler not found`);
  return new Function(...Object.keys(standIns), `return (${route.slice(from, to + 1)});`)(...Object.values(standIns)) as Handler;
}

/** A response that keeps what it was told to send. */
function answer() {
  const sent: { status: number; body?: unknown; times: number } = { status: 200, times: 0 };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
      sent.times++;
      return res;
    },
  };
  return { res, sent };
}

test("each of these writes opens one transaction around its write and its log row, and drops caches only after it", () => {
  const cases: [file: string, outer: string, on: string, after?: string][] = [
    ["src/insights/queries.ts", "addItemTag", "addItemTagOn"],
    ["src/insights/queries.ts", "removeItemTag", "removeItemTagOn"],
    ["src/insights/queries.ts", "addUserBom", "addUserBomOn", "invalidateItemsCache();"],
    ["src/insights/queries.ts", "removeUserBom", "removeUserBomOn", "invalidateItemsCache();"],
    ["src/insights/queries.ts", "bomImport", "importUserBomOn", "invalidateItemsCache();"],
    ["src/insights/queries.ts", "applySupplierRegions", "applySupplierRegionsOn", "invalidateItemsCache();"],
    ["src/insights/kits.ts", "setKitForm", "setKitFormOn", "invalidateKitGraph();"],
    ["src/insights/kits.ts", "clearKitForm", "clearKitFormOn", "invalidateKitGraph();"],
    ["src/insights/ledger.ts", "confirmStocktake", "confirmStocktakeOn"],
    ["src/insights/ledger.ts", "recordManualCount", "recordManualCountOn"],
    ["src/insights/ledger.ts", "importCounts", "importCountsOn"],
  ];
  for (const [file, outer, on, after] of cases) {
    const src = read(file);
    const body = fnBody(src, `export async function ${outer}(`);
    assert.equal(body.match(/inTransaction\(/g)?.length, 1, `${outer} opens one transaction`);
    assert.match(body, new RegExp(`inTransaction\\((?:getPool\\(\\)|pool), \\(client\\) =>\\s*${on}\\(\\s*client,`), `${outer} runs ${on} inside it`);
    // The transaction is awaited (or returned), so what follows it runs after the commit.
    assert.match(body, /(?:await|return) inTransaction\(/, outer);
    if (after) assert.ok(body.indexOf(after) > body.indexOf("inTransaction("), `${outer}: ${after} after the commit`);
    // The half that writes logs on the client it was given, and never reaches for the pool.
    const half = fnBody(src, `export async function ${on}(`);
    assert.match(half, /await logChange\(client, \{/, on);
    assert.doesNotMatch(half, /getPool\(|inTransaction\(|invalidate\w+\(/, on);
  }
  // No write to these tables goes round a transaction any more.
  assert.doesNotMatch(read("src/insights/queries.ts"), /(?:getPool\(\)|pool)\.query\(\s*`\s*(?:INSERT INTO|DELETE FROM|UPDATE) platform_(?:item_tags|bom|supplier_meta)\b/);
  assert.doesNotMatch(read("src/insights/kits.ts"), /(?:getPool\(\)|pool)\.query\(\s*`\s*(?:INSERT INTO|DELETE FROM|UPDATE) platform_kit_policy\b/);
  assert.doesNotMatch(read("src/insights/ledger.ts"), /(?:getPool\(\)|pool)\.query\(\s*`\s*(?:INSERT INTO|DELETE FROM|UPDATE) platform_stocktake_confirmation\b/);
  // The count routes drop the position caches after the write has returned, so after its commit.
  for (const [path, call] of [["/counts", "recordManualCount("], ["/counts/import", "importCounts("], ["/stocktakes/:uid/confirm", "confirmStocktake("]]) {
    const route = routeBody("post", path);
    assert.ok(route.indexOf(`await ${call}`) > 0 && route.indexOf(`await ${call}`) < route.indexOf("invalidatePositionCaches()"), path);
  }
});

test("dry runs write nothing and log nothing: neither import reaches its transaction", () => {
  // A BOM preview (commit false), and a commit with no valid row.
  const bomImport = fnBody(read("src/insights/queries.ts"), "export async function bomImport(");
  const guard = bomImport.indexOf("if (commit && okRows.length) {");
  const transaction = bomImport.indexOf("inTransaction(");
  assert.ok(guard > 0 && transaction > guard && transaction < bomImport.indexOf("\n  }\n", guard), "the transaction is inside the commit branch");
  assert.doesNotMatch(bomImport, /logChange\(|client\.query\(|pool\.connect\(/);
  // A count dry run, and a sheet with every row rejected, return before it.
  const importCounts = fnBody(read("src/insights/ledger.ts"), "export async function importCounts(");
  const early = importCounts.indexOf("if (params.dryRun || !accepted.length) return { accepted, rejected, written: 0 };");
  assert.ok(early > 0 && early < importCounts.indexOf("inTransaction("), "a dry run returns before the transaction is opened");
  assert.doesNotMatch(importCounts, /logChange\(|client\.query\(|pool\.connect\(/);
  assert.match(routeBody("post", "/counts/import"), /dryRun: req\.body\?\.dryRun === true,/);
  assert.match(routeBody("post", "/bom/import"), /bomImport\(parsed, body\.commit === true\)/);
});

test("routes: no name is read from a request, and nothing is passed as a who but the person signed in", () => {
  const src = read("src/routes/insights.ts");
  assert.doesNotMatch(src, /req\.body\??\.(setBy|confirmedBy|enteredBy|decidedBy|createdBy|changedBy)\b/);
  assert.doesNotMatch(src, /\b(setBy|confirmedBy|enteredBy|decidedBy|createdBy|changedBy)\b[^\n]*=\s*req\.body/);
  // Four of the five names are gone from the file altogether.
  assert.doesNotMatch(src, /\b(confirmedBy|enteredBy|decidedBy|createdBy)\b/);
  // setBy survives only as the minimum and lead-time writers' parameter, fed from the session.
  assert.deepEqual(src.match(/\bsetBy\b[^,}\n]*/g)?.map((s) => s.trim()), Array(3).fill("setBy: actorName()"));
  assert.equal(src.match(/actorName\(\)/g)?.length, 7);
  for (const call of [
    "applyWindowToView(f, actorName())",
    "applyLeadTimeToView(minStockFilters(body), days, actorName())",
    "setItemLeadTime({ itemUid: req.params.uid, leadTimeDays: days, setBy: actorName() })",
    "clearItemLeadTime(req.params.uid, actorName())",
    "recalculateWindowMinimums(actorName())",
    "setManualMinimum({ itemUid: req.params.uid, minLevel, setBy: actorName() })",
  ])
    assert.ok(src.includes(call), call);
  assert.match(routeBody("post", "/min-stock/:uid"), /windowMonths: Number\(windowMonths\) as 6 \| 12 \| 18,\s+setBy: actorName\(\),/);
  // The one "dashboard" left is the sync's trigger name, which /sync/status lists. It is not a person.
  assert.deepEqual(src.match(/[^\n]*"dashboard"[^\n]*/g), ['  runOutsideActor(() => runSync(mode, "dashboard"))']);
});

test("Sync now: the row is written as the person, then the sync is started with nobody behind it", () => {
  const route = routeBody("post", "/sync/run");
  assert.match(
    route,
    /await logChange\(getPool\(\), \{\s+entity: "sync",\s+itemUid: null,\s+action: "run_sync",\s+before: null,\s+after: null,\s+detail: \{ mode, items: \[\] \},\s+\}\);/,
  );
  // runSync is started only through runOutsideActor, so nothing the sync writes carries a person.
  assert.equal(route.match(/runSync\(/g)?.length, 1);
  assert.match(route, /runOutsideActor\(\(\) => runSync\(mode, "dashboard"\)\)\s+\.then\(\(\) => invalidateItemsCache\(\)\)\s+\.catch\(/);
  const refusedOffRender = route.indexOf("if (!onRender)");
  const alreadyRunning = route.indexOf("if (isSyncRunning() || syncNow.held)");
  const logged = route.indexOf("await logChange(");
  const started = route.indexOf("runOutsideActor(");
  // Nothing is logged for a press that is refused; the row is in before the sync starts.
  assert.ok(
    refusedOffRender > 0 && refusedOffRender < alreadyRunning && alreadyRunning < logged && logged < started,
    "both refusals come before the row, and the row before the sync is started",
  );
  // A row that cannot be written stops the sync from starting.
  assert.match(route.slice(logged, started), /\} catch \(err\) \{\s+syncNow\.held = false;\s+send500\(res, err\);\s+return;\s+\}/);
});

test("Sync now: a sync that began while the row was being written is refused, after the row and before anything starts", () => {
  const route = routeBody("post", "/sync/run");
  const refusal = /if \(isSyncRunning\(\)(?: \|\| syncNow\.held)?\) \{\s+(?:syncNow\.held = false;\s+)?res\.status\(409\)\.json\(\{ error: "A sync is already running\." \}\);\s+return;\s+\}/g;
  const asked = [...route.matchAll(refusal)];
  assert.equal(asked.length, 2, "asked before the row and again after it, with the same answer");
  // The first look also refuses while another press is held; the second lets go of this press's own hold.
  assert.ok(
    asked[0][0].startsWith("if (isSyncRunning() || syncNow.held) {") && !asked[0][0].includes("syncNow.held = false"),
    "the first look refuses while a press is held, and lets go of nothing",
  );
  assert.ok(
    asked[1][0].startsWith("if (isSyncRunning()) {") && asked[1][0].includes("syncNow.held = false;"),
    "the second look lets go of this press's hold",
  );
  const first = asked[0].index, second = asked[1].index;
  const taken = route.indexOf("syncNow.held = true;");
  const logged = route.indexOf("await logChange(");
  const written = route.indexOf("send500(res, err);", logged);
  const started = route.indexOf("runOutsideActor(");
  // The hold is taken straight after the first look, with nothing waited for in between, so only one press can take it.
  assert.ok(first < taken && taken < logged, "the hold is taken after the first look and before the row is written");
  assert.doesNotMatch(route.slice(first, taken), /\bawait\b/);
  assert.equal(route.match(/syncNow\.held = true;/g)?.length, 1);
  // The second look comes once the write and its catch are over, and nothing is waited for between it and the start.
  assert.ok(logged < written && written < second && second < started, "the second look comes after the write and its catch, and before the start");
  assert.doesNotMatch(route.slice(second, started), /\bawait\b/);
  // Every way out after the hold was taken lets go of it: the failed write, the late refusal, and the end of the sync.
  assert.equal(route.match(/syncNow\.held = false;/g)?.length, 3);
  assert.match(route.slice(logged, second), /\} catch \(err\) \{\s+syncNow\.held = false;\s+send500\(res, err\);\s+return;\s+\}/);
  assert.match(route.slice(started), /\.catch\(\(err\) => console\.error\("Sync failed:", err\)\)\s+\.finally\(\(\) => \{\s+syncNow\.held = false;\s+\}\);/);
  // The row stays: it records that the person asked.
  assert.doesNotMatch(route, /DELETE FROM|ROLLBACK/);
  // "started" is answered only on the path that went on to start one.
  assert.equal(route.match(/res\.status\(202\)/g)?.length, 1);
  assert.ok(route.indexOf("res.status(202)") > started, "\"started\" is answered after the sync has been started");
});

test("Sync now, run as written: a press is answered \"started\" only when it went on to start a sync", async () => {
  const world = { running: false, events: [] as string[], whileWriting: () => {}, writeFails: false, onRender: true, syncEnds: null as null | Promise<unknown> };
  // The route's own hold, shared by every press as the module's is.
  const syncNow = { held: false };
  const press = (mode: unknown) => {
    const { res, sent } = answer();
    const post = handlerAsWritten("post", "/sync/run", {
      syncNow,
      requireDb: () => true,
      onRender: world.onRender,
      MYOB_OFF_HERE: "MYOB is off on this machine.",
      isSyncRunning: () => world.running,
      getPool: () => "the pool",
      logChange: async (db: unknown, change: { entity: string; action: string; detail: { mode: string } }) => {
        assert.equal(db, "the pool");
        // The write takes a moment, and other things happen in it.
        await new Promise((resolve) => setImmediate(resolve));
        world.whileWriting();
        if (world.writeFails) throw new Error("the row could not be written");
        world.events.push(`row ${change.entity}/${change.action} ${change.detail.mode}`);
      },
      send500: (r: { status(code: number): { json(body: unknown): unknown } }) => r.status(500).json({ error: "failed" }),
      runOutsideActor: (fn: () => Promise<unknown>) => (world.events.push("nobody behind it"), fn()),
      // The real one marks itself running; this one does it at once, unless the case holds it open (world.syncEnds).
      runSync: async (m: string, trigger: string) => {
        world.events.push(`sync ${m}, trigger ${trigger}`);
        if (world.syncEnds) return world.syncEnds;
        world.running = true;
      },
      invalidateItemsCache: () => world.events.push("caches dropped"),
    });
    return post({ body: { mode } }, res).then(() => sent);
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const reset = (over: Partial<typeof world> = {}) => {
    syncNow.held = false;
    return Object.assign(world, { running: false, events: [], whileWriting: () => {}, writeFails: false, onRender: true, syncEnds: null }, over);
  };
  const ALREADY = { error: "A sync is already running." };

  // An ordinary press: the row, then the sync with nobody behind it, then "started".
  assert.deepEqual(await press("full"), { status: 202, body: { started: true, mode: "full" }, times: 1 });
  assert.deepEqual(world.events.slice(0, 3), ["row sync/run_sync full", "nobody behind it", "sync full, trigger dashboard"]);
  // Anything but "full" is an incremental sync, as before.
  reset();
  assert.deepEqual(await press("everything"), { status: 202, body: { started: true, mode: "incremental" }, times: 1 });

  // One already running when the button is pressed: refused, and nothing is logged.
  reset({ running: true });
  assert.deepEqual(await press("full"), { status: 409, body: ALREADY, times: 1 });
  assert.deepEqual(world.events, []);

  // One that starts while the row is being written (a second press, or the scheduled sync): refused as well.
  // The row stays, as the record that this person asked; no second sync is started and "started" is not said.
  reset({ whileWriting: () => (world.running = true) });
  assert.deepEqual(await press("incremental"), { status: 409, body: ALREADY, times: 1 });
  assert.deepEqual(world.events, ["row sync/run_sync incremental"]);

  // A row that cannot be written: no sync, as before.
  reset({ writeFails: true });
  assert.deepEqual(await press("full"), { status: 500, body: { error: "failed" }, times: 1 });
  assert.deepEqual(world.events, []);

  // Off Render: refused before anything is looked at or written.
  reset({ onRender: false });
  assert.deepEqual(await press("full"), { status: 503, body: { error: "MYOB is off on this machine." }, times: 1 });
  assert.deepEqual(world.events, []);
  assert.equal(syncNow.held, false);

  // Two presses in the same moment, and a sync that has not yet marked itself running (the real one
  // only does after its first round trip): one is let through, the other is refused with nothing logged.
  let endSync = (_?: unknown) => {};
  reset({ syncEnds: new Promise((resolve) => (endSync = resolve)) });
  const [one, two] = await Promise.all([press("full"), press("full")]);
  assert.deepEqual([one.status, two.status], [202, 409]);
  assert.deepEqual(two.body, ALREADY);
  assert.deepEqual(world.events, ["row sync/run_sync full", "nobody behind it", "sync full, trigger dashboard"]);
  // While that sync is still going, every further press is refused, even though nothing says "running" yet.
  assert.deepEqual(await press("incremental"), { status: 409, body: ALREADY, times: 1 });
  assert.equal(world.events.length, 3);
  // Once it is over the hold is let go, and the next press goes through.
  endSync();
  await settle();
  await settle();
  assert.equal(syncNow.held, false);
  world.syncEnds = null;
  assert.equal((await press("incremental")).status, 202);

  // A sync that fails lets go as well.
  const failing = Promise.reject(new Error("No MYOB company connected."));
  failing.catch(() => {}); // looked at here so the test runner does not count it as nobody's
  reset({ syncEnds: failing });
  const logged = console.error;
  console.error = () => {};
  try {
    assert.equal((await press("full")).status, 202);
    await settle();
    await settle();
  } finally {
    console.error = logged;
  }
  assert.equal(syncNow.held, false);

  // So do a row that cannot be written and a sync found running after the row.
  reset({ writeFails: true });
  assert.equal((await press("full")).status, 500);
  assert.equal(syncNow.held, false);
  reset({ whileWriting: () => (world.running = true) });
  assert.equal((await press("full")).status, 409);
  assert.equal(syncNow.held, false);
});

/* ---------- the status every open tab polls ---------- */

/** getSyncStatus() as the database answers it: every column of sync_state, and the last runs with their stats and errors. */
const TOKEN_ERROR = 'MYOB token exchange failed (400): {"error":"invalid_grant"}';
const run = (id: string, status: string, stats: Row, more: Row = {}) => ({
  id, mode: "incremental", status, started_at: "2026-12-15T18:00:00.000Z", finished_at: "2026-12-15T18:02:10.000Z", stats, error: null, ...more,
});
const STATUS = {
  running: false,
  entities: [
    { entity: "items", last_modified_high: "2026-12-15T17:58:41.000Z", last_synced_at: "2026-12-15T18:00:04.000Z", row_count: "3101", last_error: null },
    { entity: "sale_invoices", last_modified_high: "2026-12-15T17:40:00.000Z", last_synced_at: "2026-12-15T18:01:30.000Z", row_count: "48211", last_error: TOKEN_ERROR },
    { entity: "suppliers", last_modified_high: null, last_synced_at: null, row_count: "0", last_error: null },
  ],
  recentRuns: [
    run("913", "running", { trigger: "schedule" }, { finished_at: null }),
    run("912", "error", { trigger: "schedule" }, { error: TOKEN_ERROR }),
    run("911", "success", { trigger: "schedule", items: { fetched: 3101, upserted: 3101 }, position_snapshot: { written: 3101 }, on_order_below_myob: ["N12S16", "BN1665G"] }, { mode: "full" }),
    run("910", "success", { trigger: "schedule", on_order_below_myob: ["WR16503G"] }),
  ],
};

/** A signed-in login as auth/middleware.ts hands it to a route. */
function login(role: Role, grants: Record<string, boolean> = {}): Principal {
  return {
    kind: "user",
    user: { id: 4, name: "Gwen", role, email: null, mustChangeSecret: false },
    can: effectiveCan(role, grants),
    sessionKey: "a-session", csrf: "a-token", idleSeconds: 900, expiresAt: "2026-12-16T02:00:00.000Z", wrongCodes: 0,
  };
}

/** What the page's status chip works out from a status (public/dashboard.js: pollSyncChip and the three readers above it). */
function chipReads(status: Row) {
  const runs = (status.recentRuns as Row[] | undefined) ?? [];
  const last = runs.find((r) => r.status === "success");
  const stats = last?.stats as Row | undefined;
  const below = stats?.on_order_below_myob;
  return {
    running: Boolean(status.running),
    newest: ((status.entities as Row[] | undefined) ?? []).map((e) => e.last_synced_at).filter(Boolean).sort().pop(),
    below: Array.isArray(below) ? below : [],
    checkFailed: Boolean(stats?.on_order_below_myob_error ?? null),
  };
}

test("sync status for a login without admin: what the status chip reads, and nothing else", () => {
  const cut = chipStatus(STATUS);
  assert.deepEqual(cut, {
    running: false,
    entities: [
      { entity: "items", last_synced_at: "2026-12-15T18:00:04.000Z" },
      { entity: "sale_invoices", last_synced_at: "2026-12-15T18:01:30.000Z" },
      { entity: "suppliers", last_synced_at: null },
    ],
    // The newest run that succeeded, alone: not the one running, not the failed one, not an older success.
    recentRuns: [{ id: "911", status: "success", stats: { on_order_below_myob: ["N12S16", "BN1665G"], on_order_below_myob_error: null } }],
  });
  // None of Data & Sync's own figures: row counts, errors, who or what started a run, when, how much it fetched.
  const sent = JSON.stringify(cut);
  for (const kept of ["row_count", "last_error", "last_modified_high", "invalid_grant", "token", "trigger", "schedule", "fetched", "position_snapshot", "started_at", "finished_at", "mode", "912", "913", "910", "WR16503G", "48211"])
    assert.ok(!sent.includes(kept), `the cut-down status carries ${kept}`);
  // The chip comes out the same from the cut-down status as from the whole one.
  assert.deepEqual(chipReads(cut), chipReads(STATUS));
  assert.deepEqual(chipReads(cut), { running: false, newest: "2026-12-15T18:01:30.000Z", below: ["N12S16", "BN1665G"], checkFailed: false });
  // Nothing of the original is handed over by reference or changed.
  assert.notEqual((cut.recentRuns as Row[])[0], STATUS.recentRuns[2]);
  assert.equal(STATUS.recentRuns[2].stats.trigger, "schedule");

  const running = chipStatus({ ...STATUS, running: true });
  assert.equal(running.running, true);
});

test("sync status for a login without admin: a failed on-order check is one fixed word, never the error's text", () => {
  const raw = 'relation "platform_daily_position" does not exist at character 214';
  const failed = { ...STATUS, recentRuns: [run("914", "success", { trigger: "schedule", on_order_below_myob_error: raw }), ...STATUS.recentRuns] };
  const cut = chipStatus(failed);
  assert.deepEqual(cut.recentRuns, [{ id: "914", status: "success", stats: { on_order_below_myob: [], on_order_below_myob_error: "failed" } }]);
  assert.ok(!JSON.stringify(cut).includes("platform_daily_position"), "the error's own text is not in the cut-down status");
  assert.deepEqual(chipReads(cut), chipReads(failed));
  assert.equal(chipReads(cut).checkFailed, true);
  // An error that was recorded with no text is still a check that did not run.
  const blank = chipStatus({ ...STATUS, recentRuns: [run("915", "success", { on_order_below_myob_error: "" })] });
  assert.deepEqual((blank.recentRuns as Row[])[0].stats, { on_order_below_myob: [], on_order_below_myob_error: "failed" });

  // No run has succeeded yet (or none of the last ten): no run is sent at all.
  const none = chipStatus({ ...STATUS, recentRuns: [run("913", "running", {}), run("912", "error", {}, { error: TOKEN_ERROR })] });
  assert.deepEqual(none.recentRuns, []);
  assert.ok(!JSON.stringify(none).includes("invalid_grant"), "a failed run's error is not in the cut-down status");
  // A run from before the check existed has neither field: nothing to report, as the chip already reads it.
  const old = chipStatus({ ...STATUS, recentRuns: [run("12", "success", { trigger: "schedule" })] });
  assert.deepEqual(old.recentRuns, [{ id: "12", status: "success", stats: { on_order_below_myob: [], on_order_below_myob_error: null } }]);
  assert.deepEqual(chipReads(old), chipReads({ ...STATUS, recentRuns: [run("12", "success", { trigger: "schedule" })] }));
});

test("sync status for a login without admin: a status of any shape is cut down to the same few fields, never passed through", () => {
  const fixed = ["entities", "recentRuns", "running"];
  for (const status of [
    {},
    { running: "yes", entities: "all", recentRuns: "many", connection: { refresh_token: "secret" } },
    { running: 1, entities: [null, 5, "items", { entity: "items", last_synced_at: "2026-12-15T18:00:04.000Z", last_error: TOKEN_ERROR }], recentRuns: [null, 7, { status: "success", stats: "x", error: TOKEN_ERROR }] },
    { running: true, entities: [], recentRuns: [{ id: 3, status: "success", stats: { on_order_below_myob: ["N12S16", 7, null, { error: TOKEN_ERROR }], on_order_below_myob_error: { message: TOKEN_ERROR } } }] },
  ] as Row[]) {
    const cut = chipStatus(status);
    assert.deepEqual(Object.keys(cut).sort(), fixed, JSON.stringify(status));
    const sent = JSON.stringify(cut);
    for (const kept of ["secret", "invalid_grant", "last_error", "connection"]) assert.ok(!sent.includes(kept), `${kept} in ${sent}`);
    assert.equal(typeof cut.running, "boolean");
    for (const entity of cut.entities as Row[]) assert.deepEqual(Object.keys(entity), ["entity", "last_synced_at"]);
    for (const r of cut.recentRuns as Row[]) {
      assert.deepEqual(Object.keys(r), ["id", "status", "stats"]);
      assert.deepEqual(Object.keys(r.stats as Row), ["on_order_below_myob", "on_order_below_myob_error"]);
    }
  }
  // Item numbers only in the list; an error of any kind is the one word.
  const odd = chipStatus({ recentRuns: [{ id: 3, status: "success", stats: { on_order_below_myob: ["N12S16", 7, null, {}], on_order_below_myob_error: { message: TOKEN_ERROR } } }] });
  assert.deepEqual(odd.recentRuns, [{ id: 3, status: "success", stats: { on_order_below_myob: ["N12S16"], on_order_below_myob_error: "failed" } }]);
});

test("sync status: admins and the tooling key get the whole status, untouched; every other login the cut-down one", () => {
  // The very object getSyncStatus() returned, so what is sent is what was sent before 1.20, to the byte.
  assert.equal(statusFor(login("admin"), STATUS), STATUS);
  assert.equal(statusFor({ kind: "tooling" }, STATUS), STATUS);
  const before = JSON.stringify(STATUS);
  assert.equal(JSON.stringify({ ...statusFor(login("admin"), STATUS), release }), JSON.stringify({ ...STATUS, release }));
  assert.equal(JSON.stringify({ ...statusFor({ kind: "tooling" }, STATUS), release }), JSON.stringify({ ...STATUS, release }));

  // Staff and warehouse, with no ticks, with every tick, and with the ticks turned off: none of them is an admin.
  const everything = Object.fromEntries(GRANTABLE.map((key) => [key, true]));
  const nothing = Object.fromEntries(GRANTABLE.map((key) => [key, false]));
  for (const role of ["staff", "warehouse"] as const)
    for (const grants of [{}, everything, nothing, { admin: true }]) {
      const sent = statusFor(login(role, grants), STATUS);
      assert.deepEqual(sent, chipStatus(STATUS), `${role} ${JSON.stringify(grants)}`);
      assert.ok(!JSON.stringify(sent).includes("invalid_grant"), `${role} ${JSON.stringify(grants)}: a failed run's error is not sent`);
    }
  // Nobody at all, or the old shared key, never reaches the route (can() and authenticate answer first). If one did: the cut-down status.
  assert.deepEqual(statusFor(undefined, STATUS), chipStatus(STATUS));
  assert.deepEqual(statusFor({ kind: "legacy" }, STATUS), chipStatus(STATUS));
  assert.equal(JSON.stringify(STATUS), before, "the status itself is never altered");

  // The route sends exactly that, with the release beside it, to anyone signed in.
  const route = routeBody("get", "/sync/status");
  assert.match(route, /^insightsRouter\.get\("\/sync\/status", can\("signed_in"\), async \(req, res\) => \{/);
  assert.match(route, /res\.json\(\{ \.\.\.statusFor\(principalOf\(req\), await getSyncStatus\(\)\), release \}\);/);
  assert.equal(route.match(/res\.json\(/g)?.length, 1);
});

test("sync status, run as written: the answer depends on who the request is from, and on nothing it sends", async () => {
  const asked: unknown[] = [];
  const get = handlerAsWritten("get", "/sync/status", {
    requireDb: () => true,
    getSyncStatus: async () => STATUS,
    // Who the sign-in layer found for this request. Nothing else about the request is read.
    principalOf: (req: { who?: Principal }) => (asked.push(req), req.who),
    statusFor,
    release,
    send500: (r: { status(code: number): { json(body: unknown): unknown } }) => r.status(500).json({ error: "failed" }),
  });
  const poll = async (who: Principal | undefined, more: Row = {}) => {
    const { res, sent } = answer();
    await get({ who, ...more }, res);
    assert.deepEqual([sent.status, sent.times], [200, 1]);
    return JSON.stringify(sent.body);
  };
  // What was sent before the change: the whole status, then the release.
  const whole = JSON.stringify({ ...STATUS, release });
  assert.equal(await poll(login("admin")), whole);
  assert.equal(await poll({ kind: "tooling" }), whole);
  // A login without admin: the chip's fields, then the release, and no more.
  const cut = JSON.stringify({ ...chipStatus(STATUS), release });
  assert.notEqual(cut, whole);
  for (const role of ["staff", "warehouse"] as const) assert.equal(await poll(login(role)), cut, role);
  assert.deepEqual(Object.keys(JSON.parse(cut)), ["running", "entities", "recentRuns", "release"]);
  // A header, a query or a body that claims more changes nothing.
  assert.equal(await poll(login("staff"), { headers: { "x-role": "admin" }, query: { admin: "1", full: "true" }, body: { role: "admin" } }), cut);
  assert.equal(asked.length, 5);
});

test("a snapshot taken by hand is logged in the route, after the write; snapshotPositions itself never logs", () => {
  const route = routeBody("post", "/snapshots");
  const before = route.indexOf("const before = { rows: await snapshotRows(date) };");
  const write = route.indexOf("await snapshotPositions({ asAt: date, overwrite })");
  const logged = route.indexOf("await logChange(getPool(), {");
  assert.ok(
    before > 0 && before < write && write < logged && logged < route.indexOf("res.json(result);"),
    "the rows are read, then the snapshot is written, then the row is logged, then the answer is sent",
  );
  assert.match(
    route,
    /entity: "snapshot",\s+itemUid: null,\s+action: "take_snapshot",\s+before,\s+after: \{ rows: await snapshotRows\(date\) \},\s+detail: \{ date, overwrite, items: \[\] \},/,
  );
  // One date for the count on each side and for the write.
  assert.match(route, /const date = businessToday\(\);/);
  const ledger = read("src/insights/ledger.ts");
  assert.doesNotMatch(fnBody(ledger, "export async function snapshotPositions("), /logChange|actorName/);
  assert.match(fnBody(ledger, "export async function snapshotRows("), /SELECT COUNT\(\*\)::int AS n FROM platform_daily_position WHERE as_at_date = \$1::date/);
});

test("the cart stamps updated_by from the person signed in, as a parameter, and an update names the last person", () => {
  const cart = read("src/insights/cart.ts");
  // No name is written into the SQL any more.
  assert.doesNotMatch(cart, /'dashboard'/);
  const inserts = cart.match(/INSERT INTO platform_(?:purchase_cart|cart_item_off) [\s\S]*?\);/g) ?? [];
  assert.equal(inserts.length, 7, "five cart-row writes and the two taken-off markers");
  assert.equal(cart.match(/actorName\(\)/g)?.length, 7);
  for (const statement of inserts) {
    assert.match(statement, /updated_by/);
    assert.match(statement, /, actorName\(\)\],\s+\);$/, "the name is the statement's last parameter");
    // The parameter it is bound to is the one in the updated_by position.
    const last = statement.slice(statement.indexOf("["), statement.lastIndexOf("]")).split(",").length;
    assert.match(statement, new RegExp(`VALUES \\([^\\n]*\\$${last}[,)]`), statement);
    if (!statement.startsWith("INSERT INTO platform_purchase_cart")) {
      // Taking an item off twice changes nothing, so the marker keeps who took it off.
      assert.match(statement, /ON CONFLICT \(item_uid\) DO NOTHING/);
    } else if (statement.includes("ON CONFLICT")) {
      assert.match(statement, /ON CONFLICT \(item_uid, supplier_uid\) DO UPDATE SET[\s\S]*updated_by = EXCLUDED\.updated_by,/);
    }
  }
  assert.equal(inserts.filter((s) => s.includes("updated_by = EXCLUDED.updated_by")).length, 4);
  // Still one cartWrite, so undo's one entry carries the whole change.
  assert.equal(fnBody(cart, "export async function undoCartDecision(").match(/cartWrite\(/g)?.length, 1);
});

test("supplier-rollback log: sign-ins are left out unless --sessions asks for them", () => {
  const script = read("scripts/supplier-rollback.mjs");
  assert.match(script, /const FLAG_OPTIONS = new Set\(\["apply", "force", "accept-mismatch", "sessions"\]\);/);
  assert.match(script, /\n  log: \["item", "limit", "sessions"\],\n/);
  // A flag for `log` alone.
  assert.equal(script.match(/"sessions"/g)?.length, 3);
  const showLog = script.slice(script.indexOf("async function showLog()"), script.indexOf("/* ---------- undo one logged change ---------- */"));
  // The item filter is bracketed whole, so the new condition applies to every row and not to its last OR.
  assert.match(showLog, /WHERE \(\$2::text\[\] IS NULL OR l\.item_uid = ANY\(\$2\)[\s\S]*WHERE u = ANY\(\$2\)\)\)\)\)\s+AND \(\$3::boolean OR l\.entity <> 'session'\)\s+ORDER BY l\.id DESC LIMIT \$1`,\s+\[limit, items, flag\("sessions"\)\],/);
});
