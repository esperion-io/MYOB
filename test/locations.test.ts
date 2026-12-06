/**
 * Inventory by location (1.21, plan Part A2), on the server.
 *
 * The plan's fixtures for A2.1-A2.4: three items in AC3; one item in three
 * locations; an empty default; an inactive default; a negative location; an
 * item with no location data; a location row whose location is missing from
 * MYOB's location list (shown as "unknown location", never dropped). Plus the
 * ledger's comparison (A2.6), the three checks (A2.5), movements grouped by
 * whole documents (A2.2) and the sync's reading of MYOB's fields (A2.9).
 * No database: everything here is pure, or read from source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  aisleOf,
  atLocationState,
  buildLocationIndex,
  linkItemLocations,
  linkedTo,
  locationByCode,
  locationChecks,
  locationItems,
  locationsList,
  parseLocationRows,
  summaryForItem,
  walkingCompare,
  type LocationInfo,
} from "../src/insights/locations.js";
import { locationStanding, reconcileLocationTotal, type LocationTotal } from "../src/insights/ledger.js";
import { groupMovements, lineLocation, selectItems, computeItem } from "../src/insights/queries.js";
import { itemDefaultLocations, lineAccount, lineLocationUid, locationExtras } from "../src/sync/locationFields.js";

const ROOT = join(import.meta.dirname, "..");
const source = (f: string) => readFileSync(join(ROOT, f), "utf8");

/* ---------- fixtures ---------- */

function loc(uid: string, code: string, extra: Partial<LocationInfo> = {}): LocationInfo {
  return { uid, code, name: null, notes: null, active: true, canSell: true, known: true, aisle: aisleOf(code), ...extra };
}

const LOCATIONS = new Map<string, LocationInfo>(
  [
    loc("ac3", "AC3", { notes: "Aisle A, bay C, level 3" }),
    loc("bc2", "BC2"),
    loc("bc4", "BC4"),
    loc("bh5", "BH5", { name: "Bulk" }),
    loc("old", "OLD1", { active: false }),
    loc("generic", "location", { name: "Primary Location" }),
  ].map((l) => [l.uid, l]),
);

/** MYOB's stored row: { Location: { UID, Identifier, Name, URI }, QuantityOnHand }. */
const row = (uid: string, code: string, qty: number | null) => ({
  Location: { UID: uid, Identifier: code, Name: "", URI: `https://example/${uid}` },
  QuantityOnHand: qty,
});

type Rec = Parameters<typeof buildLocationIndex>[0][number];
function rec(uid: string, stored: unknown, defaultSell: string | null = null, defaultReceive: string | null = null): Rec {
  return { uid, number: uid.toUpperCase(), name: `${uid} name`, description: null, isActive: true, stored, defaultSell, defaultReceive, asOf: "2026-12-05T04:45:37.000Z" };
}

const RECORDS: Rec[] = [
  // Three items in AC3: one pallet space, three items.
  rec("p1", [row("ac3", "AC3", 818)], "ac3"),
  rec("p2", [row("ac3", "AC3", 2099)], "ac3"),
  rec("p3", [row("ac3", "AC3", 19)], "generic"), // default elsewhere and empty: AC3 holds it
  // One item in three locations, its default BC2 included.
  rec("three", [row("bc2", "BC2", 100), row("bc4", "BC4", 5000), row("bh5", "BH5", 2500)], "bc2", "bh5"),
  // An empty default: MYOB dropped BC2 when it emptied; BH5 holds the stock.
  rec("emptydef", [row("bh5", "BH5", 400)], "bc2"),
  // An inactive default.
  rec("inactive", [row("old", "OLD1", 12)], "old"),
  // A negative location (picked from a location that was short).
  rec("neg", [row("bc2", "BC2", -30), row("bc4", "BC4", 130)], "bc2"),
  // No location data at all, with stock in MYOB: "location data missing", never 0.
  rec("missing", null, "bc4"),
  // No location data, and MYOB holds none anywhere.
  rec("none", null, "bc4"),
  // No location and no default.
  rec("bare", null, null),
  // A row naming a location MYOB's list lacks.
  rec("orphan", [row("ghost", "ZZ9", 7)], "ac3"),
  // Stock but no default location.
  rec("nodef", [row("bc4", "BC4", 50)], null),
];

const MYOB_ON_HAND: Record<string, number> = {
  p1: 818, p2: 2099, p3: 19, three: 7600, emptydef: 400, inactive: 12, neg: 100,
  missing: 60, none: 0, bare: 0, orphan: 7, nodef: 50,
};

function standings() {
  const out = new Map<string, ReturnType<typeof locationStanding>>();
  for (const r of RECORDS) {
    const parsed = parseLocationRows(r.stored);
    out.set(r.uid, locationStanding({ hasData: parsed.hasData, rows: parsed.rows.length }, MYOB_ON_HAND[r.uid]));
  }
  return out;
}

const INDEX = buildLocationIndex(RECORDS, LOCATIONS, standings(), { items: "2026-12-05T04:45:37.000Z", locations: "2026-12-05T04:45:13.000Z" });
const rowsOf = (uid: string) => INDEX.items.get(uid)!.linked.rows.map((r) => [r.code, r.qty, r.isDefault, r.listed]);

/* ---------- A2.1: the linking rule, item → its locations ---------- */

test("an item in three locations shows all three, its default first, then the most stock", () => {
  assert.deepEqual(rowsOf("three"), [
    ["BC2", 100, true, true],
    ["BC4", 5000, false, true],
    ["BH5", 2500, false, true],
  ]);
  const bh5 = INDEX.items.get("three")!.linked.rows.find((r) => r.code === "BH5")!;
  assert.equal(bh5.isReceiveDefault, true, "the receive default is badged on the row it shares");
  assert.equal(INDEX.items.get("three")!.linked.total.total, 7600);
});

test("an empty default still shows, at 0, with the stock elsewhere as the alternative", () => {
  // MYOB lists only locations holding stock, and every item's rows add up (A2.0): BC2 holds 0.
  assert.deepEqual(rowsOf("emptydef"), [
    ["BC2", 0, true, false],
    ["BH5", 400, false, true],
  ]);
  assert.equal(INDEX.items.get("emptydef")!.checks.default_empty, true);
});

test("an inactive default is shown and marked inactive", () => {
  const r = INDEX.items.get("inactive")!.linked.rows[0];
  assert.deepEqual([r.code, r.isDefault, r.active, r.qty], ["OLD1", true, false, 12]);
});

test("a negative location shows its figure and is counted by the check", () => {
  assert.deepEqual(rowsOf("neg"), [
    ["BC2", -30, true, true],
    ["BC4", 130, false, true],
  ]);
  assert.equal(INDEX.items.get("neg")!.checks.negative_location, true);
  assert.equal(INDEX.items.get("neg")!.checks.default_empty, true, "a default below zero with stock elsewhere is brought down too");
});

test("no location data is never 0: missing while MYOB has stock, empty when it holds none anywhere", () => {
  const missing = INDEX.items.get("missing")!;
  assert.equal(missing.status, "missing");
  assert.deepEqual(rowsOf("missing"), [["BC4", null, true, false]]);
  const none = INDEX.items.get("none")!;
  assert.equal(none.status, "held_nowhere");
  assert.deepEqual(rowsOf("none"), [["BC4", 0, true, false]]);
  const bare = INDEX.items.get("bare")!;
  assert.equal(bare.status, "held_nowhere");
  assert.deepEqual(bare.linked.rows, [], "no location and no default: nothing to list");
  // Without the ledger's word, a missing list stays unknown.
  const alone = linkItemLocations({ stored: null, defaultSell: "bc4", defaultReceive: null }, LOCATIONS);
  assert.equal(alone.rows[0].qty, null);
  assert.equal(alone.total.hasData, false);
  assert.equal(alone.total.total, null);
});

test("a row naming a location MYOB's list lacks is shown as an unknown location, never dropped", () => {
  const rows = INDEX.items.get("orphan")!.linked.rows;
  const ghost = rows.find((r) => r.uid === "ghost")!;
  assert.deepEqual([ghost.code, ghost.known, ghost.qty, ghost.listed], ["ZZ9", false, 7, true]);
  assert.equal(INDEX.items.get("orphan")!.linked.total.total, 7, "and it counts in the total");
  // The Locations page lists it as well.
  const listed = locationsList(INDEX).locations.find((l) => l.uid === "ghost");
  assert.equal(listed?.known, false);
  assert.equal(listed?.code, "ZZ9");
});

test("an empty list is no evidence: with stock in MYOB a linked location is unknown, never 0", () => {
  const empty = linkItemLocations({ stored: [], defaultSell: "bc2", defaultReceive: null }, LOCATIONS);
  assert.equal(empty.rows[0].qty, null);
  assert.equal(atLocationState(empty.rows[0]), "not_known");
  const none = linkItemLocations({ stored: [], defaultSell: "bc2", defaultReceive: null }, LOCATIONS, { heldNowhere: true });
  assert.equal(none.rows[0].qty, 0);
  assert.equal(locationStanding({ hasData: true, rows: 0 }, 100).status, "missing");
});

test("a row with no location keeps a key of its own item, never shared with another item's", () => {
  const index = buildLocationIndex(
    [rec("x", [{ Location: null, QuantityOnHand: 5 }]), rec("y", [{ Location: { Identifier: "AC9" }, QuantityOnHand: 7 }])],
    LOCATIONS,
    new Map(),
  );
  const keys = [...index.byLocation.keys()];
  assert.deepEqual(keys.sort(), ["?x#0", "?y#0"]);
  assert.equal(index.byLocation.get("?y#0")![0].row.code, "AC9");
});

test("MYOB's list is parsed as stored: null is no list, [] is an empty one, a repeated location adds up", () => {
  assert.deepEqual(parseLocationRows(null), { hasData: false, rows: [], complete: true });
  assert.deepEqual(parseLocationRows([]), { hasData: true, rows: [], complete: true });
  const twice = parseLocationRows([row("bc2", "BC2", 10), row("bc2", "BC2", 5)]);
  assert.deepEqual(twice.rows.map((r) => [r.uid, r.qty]), [["bc2", 15]]);
  const gap = parseLocationRows([row("bc2", "BC2", null)]);
  assert.equal(gap.complete, false, "a row without a quantity makes the total not comparable");
  assert.equal(linkItemLocations({ stored: [row("bc2", "BC2", null)], defaultSell: null, defaultReceive: null }, LOCATIONS).total.total, null);
});

/* ---------- A2.4: location → its items, walking order, aisles ---------- */

test("opening AC3 shows all three items on that pallet space", () => {
  const ac3 = locationItems(INDEX, { location: "ac3" });
  assert.equal(ac3.found, true);
  const items = ac3.groups[0].items;
  assert.deepEqual(
    items.map((i) => [i.number, i.qty, i.state, i.isDefault]),
    [
      ["ORPHAN", 0, "default_empty", true],
      ["P1", 818, "stocked", true],
      ["P2", 2099, "stocked", true],
      ["P3", 19, "stocked", false],
    ],
  );
  // P3's default is the generic location, empty: shown beside it, with MYOB's name for it.
  assert.deepEqual(items.find((i) => i.number === "P3")!.elsewhere, [
    { uid: "generic", code: "location", name: "Primary Location", qty: 0, isDefault: true, isReceiveDefault: false },
  ]);
  // A receive default elsewhere says so, so an empty one is never read as where the item is.
  const three = locationItems(INDEX, { location: "bc4" }).groups[0].items.find((i) => i.number === "THREE")!;
  assert.deepEqual(
    three.elsewhere.map((e) => [e.code, e.name, e.qty, e.isDefault, e.isReceiveDefault]),
    [["BC2", null, 100, true, false], ["BH5", "Bulk", 2500, false, true]],
  );
  const summary = ac3.groups[0].location;
  assert.deepEqual([summary.items, summary.stocked, summary.units, summary.defaults, summary.emptyDefaults], [4, 3, 2936, 3, 1]);
});

test("a location lists items whose default it is even while empty, and unknown quantities as unknown", () => {
  const bc4 = locationItems(INDEX, { location: "bc4" }).groups[0].items;
  const byNumber = Object.fromEntries(bc4.map((i) => [i.number, [i.qty, i.state, i.locationDataMissing]]));
  assert.deepEqual(byNumber.MISSING, [null, "not_known", true]);
  assert.deepEqual(byNumber.NONE, [0, "default_empty", false]);
  assert.deepEqual(byNumber.THREE, [5000, "stocked", false]);
  assert.equal(locationItems(INDEX, { location: "nowhere" }).found, false);
});

test("walking order: aisle, then a natural sort of the code; named locations after the aisles", () => {
  const codes = ["AA10", "AA2", "AB1", "ABILITIES", "H01", "HA1", "H23", "CONTAINER", "Q FLOOR", "BA1", "K", "QA1", "location"];
  const sorted = codes.map((c) => ({ code: c, aisle: aisleOf(c) })).sort(walkingCompare).map((l) => l.code);
  assert.deepEqual(sorted, ["AA2", "AA10", "AB1", "BA1", "H01", "H23", "HA1", "QA1", "ABILITIES", "CONTAINER", "K", "location", "Q FLOOR"]);
  // A shelf code is a letter or two then digits; a bare letter (K, Q for Quarantine) is a named location.
  assert.deepEqual(["AC3", "BH5", "H01", "K", "Q", "QA1", "CAR-PORT", "SWANSON T", "scrap"].map(aisleOf), ["A", "B", "H", "Other", "Other", "Q", "Other", "Other", "Other"]);
});

test("the Locations page lists every active location, and an inactive one only while it matters", () => {
  const list = locationsList(INDEX);
  const codes = list.locations.map((l) => l.code);
  assert.ok(codes.includes("OLD1"), "inactive, but it holds stock and is a default");
  const quiet = buildLocationIndex([], new Map([["x", loc("x", "XA1", { active: false })]]), new Map());
  assert.equal(locationsList(quiet).locations.length, 0, "an inactive, empty location is left out");
  assert.deepEqual(list.aisles.map((a) => a.aisle), [...new Set(list.locations.map((l) => l.aisle))]);
  // An aisle: its locations only, for printing aisle A.
  const a = locationItems(INDEX, { aisle: "A" });
  assert.deepEqual(a.groups.map((g) => g.location.code), ["AC3"]);
});

/* ---------- A2.3: the table's location search and filter ---------- */

test("a search that is exactly a location's code finds what is linked to it; part of a code finds nothing", () => {
  assert.equal(locationByCode(INDEX, " ac3 ")?.uid, "ac3");
  assert.equal(locationByCode(INDEX, "AC"), null);
  assert.equal(locationByCode(INDEX, "  "), null);
  // A location an item names that MYOB's list lacks is found by its code, after every known one.
  assert.equal(locationByCode(INDEX, "zz9")?.uid, "ghost");
  assert.equal(linkedTo(INDEX, "three", "bh5"), true);
  assert.equal(linkedTo(INDEX, "three", "ac3"), false);
});

test("a location's MYOB name searches it too, since the page shows the name; never part of one, and a code wins", () => {
  const items = (recs: Rec[]) =>
    recs.map((r) =>
      computeItem({ uid: r.uid, number: r.uid.toUpperCase(), name: r.uid, on_hand: 1, committed: 0, on_order: 0 }, { asAt: "2026-12-05", windowMonths: 6, longMonths: 12 }),
    );
  // The page calls code "location" "Primary Location": typing either finds it, and lists what is linked to it.
  assert.equal(locationByCode(INDEX, "primary location")?.uid, "generic");
  assert.equal(locationByCode(INDEX, "location")?.uid, "generic");
  assert.equal(locationByCode(INDEX, "Primary"), null);
  assert.deepEqual(selectItems(items(RECORDS), { q: "Primary Location" }, INDEX).rows.map((r) => r.uid), ["p3"]);
  assert.deepEqual(selectItems(items(RECORDS), { q: "bulk" }, INDEX).rows.map((r) => r.uid).sort(), ["emptydef", "three"], "BH5 is named Bulk");
  // A name that is another location's code: the code wins, and the list holds only what is
  // linked to that location (plus text matches), so the list, its At column and the note agree.
  const clash = new Map(LOCATIONS);
  clash.set("named", loc("named", "ZQ1", { name: "AC3" }));
  const recs = [rec("inac3", [row("ac3", "AC3", 5)], "ac3"), rec("inzq1", [row("named", "ZQ1", 9)], "named")];
  const index = buildLocationIndex(recs, clash, new Map());
  assert.equal(locationByCode(index, "AC3")?.uid, "ac3");
  assert.deepEqual(selectItems(items(recs), { q: "AC3" }, index).rows.map((r) => r.uid), ["inac3"]);
  assert.equal(summaryForItem(index, "inac3", "ac3")!.at?.state, "stocked");
  // Searching the other location's code finds it, by its code.
  assert.deepEqual(selectItems(items(recs), { q: "ZQ1" }, index).rows.map((r) => r.uid), ["inzq1"]);
});

test("filtered to a location, each row carries its quantity there beside the total", () => {
  const at = (uid: string) => summaryForItem(INDEX, uid, "bc2")!.at;
  assert.deepEqual(at("three"), { uid: "bc2", code: "BC2", name: null, qty: 100, state: "stocked", isDefault: true });
  assert.deepEqual(at("emptydef"), { uid: "bc2", code: "BC2", name: null, qty: 0, state: "default_empty", isDefault: true });
  assert.deepEqual(at("neg"), { uid: "bc2", code: "BC2", name: null, qty: -30, state: "negative", isDefault: true });
  assert.equal(at("p1")?.state, "not_linked");
  const s = summaryForItem(INDEX, "three")!;
  assert.deepEqual([s.defaultCode, s.defaultName, s.more, s.linked.length], ["BC2", null, 2, 3]);
  assert.deepEqual(s.linked.map((l) => l.name), [null, null, "Bulk"]);
  // A default MYOB names carries its name, for the Location cell to show.
  const p3 = summaryForItem(INDEX, "p3", "generic")!;
  assert.deepEqual([p3.defaultCode, p3.defaultName, p3.at?.name, p3.at?.state], ["location", "Primary Location", "Primary Location", "default_empty"]);
  assert.equal(summaryForItem(INDEX, "p1", "bh5")!.at?.name, "Bulk", "named even where the item isn't linked");
});

test("selectItems narrows by location and finds a location's code, beside the text search", () => {
  const items = RECORDS.map((r) =>
    computeItem({ uid: r.uid, number: r.uid.toUpperCase(), name: r.uid === "p2" ? "Bolt for AC3 racks" : r.uid, on_hand: 1, committed: 0, on_order: 0 }, { asAt: "2026-12-05", windowMonths: 6, longMonths: 12 }),
  );
  const at = selectItems(items, { location: "ac3" }, INDEX).rows.map((r) => r.uid).sort();
  assert.deepEqual(at, ["orphan", "p1", "p2", "p3"]);
  // "AC3" finds the items linked to AC3 and anything whose text says AC3.
  const searched = selectItems(items, { q: "ac3" }, INDEX).rows.map((r) => r.uid).sort();
  assert.deepEqual(searched, ["orphan", "p1", "p2", "p3"]);
  // Without the location figures, the location filter and checks list nothing, and text search still works.
  assert.equal(selectItems(items, { location: "ac3" }, null).rows.length, 0);
  assert.equal(selectItems(items, { filter: "no_default" }, null).rows.length, 0);
  assert.deepEqual(selectItems(items, { q: "ac3" }, null).rows.map((r) => r.uid), ["p2"]);
  // The checks, one rule each, as the filter keys.
  assert.deepEqual(selectItems(items, { filter: "no_default" }, INDEX).rows.map((r) => r.uid), ["nodef"]);
  assert.deepEqual(selectItems(items, { filter: "negative_location" }, INDEX).rows.map((r) => r.uid), ["neg"]);
  assert.deepEqual(selectItems(items, { filter: "default_empty" }, INDEX).applied, "default_empty");
});

/* ---------- A2.5: the three checks, counted once ---------- */

test("each check is counted once, by one rule, and the counts are what the filters list", () => {
  assert.deepEqual(INDEX.checkCounts, { default_empty: 4, no_default: 1, negative_location: 1 });
  const listed = (key: "default_empty" | "no_default" | "negative_location") =>
    [...INDEX.items.values()].filter((i) => i.checks[key]).map((i) => i.uid).sort();
  // The orphan's default AC3 is empty while unknown ZZ9 holds 7: an unknown location counts as elsewhere.
  assert.deepEqual(listed("default_empty"), ["emptydef", "neg", "orphan", "p3"]);
  assert.deepEqual(listed("no_default"), ["nodef"]);
  // No default and no stock is not on the list (A2.0 counts stocked items).
  assert.equal(INDEX.items.get("bare")!.checks.no_default, false);
  // A default holding stock is not empty, and an item with only its default is never "stock elsewhere".
  assert.equal(INDEX.items.get("p1")!.checks.default_empty, false);
  assert.equal(locationChecks(linkItemLocations({ stored: [], defaultSell: "bc2", defaultReceive: null }, LOCATIONS), false).default_empty, false);
});

test("an item's state at a location; a receive default is never called its default", () => {
  assert.equal(atLocationState({ qty: null, listed: false, isDefault: true }), "not_known");
  assert.equal(atLocationState({ qty: 0, listed: false, isDefault: true }), "default_empty");
  assert.equal(atLocationState({ qty: 0, listed: false, isDefault: false }), "receive_empty");
  assert.equal(atLocationState({ qty: 0, listed: true, isDefault: false }), "empty");
  assert.equal(atLocationState({ qty: -1, listed: true, isDefault: true }), "negative");
  assert.equal(atLocationState({ qty: 3, listed: true, isDefault: false }), "stocked");
  // An item picking from BC2 and received into an empty BH5: at BH5 it is "receive default, empty".
  const index = buildLocationIndex([rec("rx", [row("bc2", "BC2", 40)], "bc2", "bh5")], LOCATIONS, new Map([["rx", { status: "rows" as const, holdsStock: true }]]));
  const atBh5 = locationItems(index, { location: "bh5" }).groups[0].items[0];
  assert.deepEqual([atBh5.state, atBh5.isDefault, atBh5.isReceiveDefault, atBh5.qty], ["receive_empty", false, true, 0]);
  assert.equal(summaryForItem(index, "rx", "bh5")!.at!.state, "receive_empty");
});

/* ---------- A2.6: the ledger's comparison ---------- */

const T = (over: Partial<LocationTotal> = {}): LocationTotal => ({ hasData: true, rows: 2, total: 950, complete: true, asOf: "2026-12-05T04:45:37.000Z", ...over });
const base = { asAt: "2026-12-05", today: "2026-12-05", anchorDate: "2026-08-12", anchorSource: "manual", lastCount: { date: "2026-08-12", source: "manual" } };

test("a dashboard figure that differs is said in one line, with both figures and the last count", () => {
  const r = reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 950, dashboardOnHand: 1000 });
  assert.equal(r.dataError, null);
  assert.deepEqual(r.dashboardDiffers, {
    dashboard: 1000, locations: 950, difference: 50, anchorDate: "2026-08-12", anchorSource: "manual",
    lastCount: { date: "2026-08-12", source: "manual" },
  });
  // The difference is the existing divergence when MYOB's rows add up.
  assert.equal(r.dashboardDiffers!.difference, 1000 - 950);
  assert.equal(reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 950, dashboardOnHand: 950 }).dashboardDiffers, null);
});

test("rows that don't add up to MYOB's on hand are a data error; both flags can show, neither figure is chosen", () => {
  const r = reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 1000, dashboardOnHand: 1000 });
  assert.deepEqual(r.dataError, { locationTotal: 950, myobOnHand: 1000, difference: -50 });
  assert.equal(r.dashboardDiffers?.locations, 950);
  // A2.0's tolerance: half a thousandth is the same figure.
  assert.equal(reconcileLocationTotal({ ...base, loc: T({ total: 999.9996 }), myobOnHand: 1000, dashboardOnHand: 1000 }).dataError, null);
});

test("at a past date nothing is compared with on hand: the location figures are today's", () => {
  const r = reconcileLocationTotal({ ...base, asAt: "2026-11-30", loc: T(), myobOnHand: 950, dashboardOnHand: 1200 });
  assert.equal(r.today, false);
  assert.equal(r.dashboardDiffers, null);
});

test("a dashboard figure worked out before MYOB's figures were read (a sync since) is not compared", () => {
  const stale = reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 950, dashboardOnHand: 1000, dashboardAsOf: "2026-12-05T04:00:00.000Z" });
  assert.equal(stale.dashboardDiffers, null);
  const fresh = reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 950, dashboardOnHand: 1000, dashboardAsOf: "2026-12-05T05:00:00.000Z" });
  assert.equal(fresh.dashboardDiffers?.difference, 50);
});

test("a read either side of a sync, an incomplete list or a missing one is not compared", () => {
  const split = reconcileLocationTotal({ ...base, loc: T(), myobOnHand: 1000, myobAsOf: "2026-12-05T10:45:00.000Z", dashboardOnHand: 1000 });
  assert.equal(split.dataError, null);
  assert.equal(split.locationTotal, null);
  const partial = reconcileLocationTotal({ ...base, loc: T({ complete: false, total: null }), myobOnHand: 1000, dashboardOnHand: 1000 });
  assert.deepEqual([partial.dataError, partial.dashboardDiffers, partial.locationTotal], [null, null, null]);
  const missing = reconcileLocationTotal({ ...base, loc: T({ hasData: false, rows: 0, total: null }), myobOnHand: 60, dashboardOnHand: 60 });
  assert.equal(missing.status, "missing");
  assert.deepEqual([missing.dataError, missing.dashboardDiffers], [null, null]);
  // Held nowhere: the locations add up to 0, and a dashboard figure that isn't 0 is said.
  const none = reconcileLocationTotal({ ...base, loc: T({ hasData: false, rows: 0, total: null }), myobOnHand: 0, dashboardOnHand: 5 });
  assert.equal(none.status, "held_nowhere");
  assert.equal(none.dashboardDiffers?.locations, 0);
});

test("an item's standing: rows, held nowhere, or missing; stock is MYOB's on hand not 0", () => {
  assert.deepEqual(locationStanding({ hasData: true, rows: 1 }, 5), { status: "rows", holdsStock: true });
  assert.deepEqual(locationStanding({ hasData: false, rows: 0 }, 0), { status: "held_nowhere", holdsStock: false });
  assert.deepEqual(locationStanding({ hasData: false, rows: 0 }, 3), { status: "missing", holdsStock: true });
  assert.deepEqual(locationStanding({ hasData: false, rows: 0 }, null), { status: "missing", holdsStock: false });
  assert.deepEqual(locationStanding({ hasData: true, rows: 0 }, 0), { status: "held_nowhere", holdsStock: false });
});

/* ---------- A2.2: latest movements by whole documents ---------- */

test("a split move is one group with all its lines, labelled as a move", () => {
  const lines = [
    { kind: "adjustment", doc: "IJ0042", date: "2026-12-04T00:00:00Z", delta: -5000, counterparty: "move", description: null, doc_uid: "adj1", seq: 0, location_uid: "bc4", location_code: "BC4", location_name: "" },
    { kind: "adjustment", doc: "IJ0042", date: "2026-12-04T00:00:00Z", delta: 2500, counterparty: "move", description: null, doc_uid: "adj1", seq: 1, location_uid: "bc2", location_code: "BC2", location_name: "" },
    { kind: "adjustment", doc: "IJ0042", date: "2026-12-04T00:00:00Z", delta: 2500, counterparty: "move", description: null, doc_uid: "adj1", seq: 2, location_uid: "bh5", location_code: "BH5", location_name: "Bulk" },
    { kind: "sale", doc: "12345", date: "2026-12-03T00:00:00Z", delta: -50, counterparty: "Hynds", description: "bolt", doc_uid: "inv1", seq: 0, location_uid: "bc2", location_code: "BC2", location_name: null },
    { kind: "sale", doc: "12300", date: "2026-12-02T00:00:00Z", delta: -10, counterparty: "Hynds", description: "bolt", doc_uid: "inv0", seq: 0, location_uid: null, location_code: null, location_name: null },
    { kind: "purchase", doc: "B9", date: "2026-12-01T00:00:00Z", delta: 40, counterparty: "Supplier", description: null, doc_uid: "bill1", seq: 0, location_uid: "gone", location_code: null, location_name: null },
  ];
  const groups = groupMovements(lines);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups[0].lines.map((l) => [l.delta, l.location?.code]), [[-5000, "BC4"], [2500, "BC2"], [2500, "BH5"]]);
  assert.equal(groups[0].net, 0);
  assert.deepEqual(groups[0].move, { from: ["BC4"], to: ["BC2", "BH5"] });
  assert.deepEqual([groups[1].doc, groups[1].net, groups[1].lines[0].location?.code, groups[1].move], ["12345", -50, "BC2", null]);
  assert.equal(groups[2].lines[0].location, null, "location not recorded");
  assert.deepEqual(groups[3].lines[0].location, { uid: "gone", code: null, name: null, known: false }, "an unknown location");
  // A re-costing (out and back in at the same location) nets to zero but is not a move.
  const recost = groupMovements([
    { kind: "adjustment", doc: "IJ2", date: null, delta: -73, doc_uid: "r", seq: 0, location_uid: "bc2", location_code: "BC2" },
    { kind: "adjustment", doc: "IJ2", date: null, delta: 73, doc_uid: "r", seq: 1, location_uid: "bc2", location_code: "BC2" },
  ]);
  assert.equal(recost[0].move, null);
  // Nor is one whose locations MYOB didn't record: it shows as its lines.
  const unrecorded = groupMovements([
    { kind: "adjustment", doc: "IJ3", date: null, delta: -150, doc_uid: "u", seq: 0, location_uid: null },
    { kind: "adjustment", doc: "IJ3", date: null, delta: 150, doc_uid: "u", seq: 1, location_uid: null },
  ]);
  assert.equal(unrecorded[0].move, null);
  assert.equal(unrecorded[0].lines.length, 2);
  // An adjustment that doesn't net to zero is a correction, not a move.
  const correction = groupMovements([
    { kind: "adjustment", doc: "IJ1", date: null, delta: -30, doc_uid: "a", seq: 0, location_uid: "bc2", location_code: "BC2" },
    { kind: "adjustment", doc: "IJ1", date: null, delta: 10, doc_uid: "a", seq: 1, location_uid: "bc4", location_code: "BC4" },
  ]);
  assert.equal(correction[0].move, null);
  assert.equal(correction[0].net, -20);
  assert.equal(lineLocation({ location_uid: null }), null);
});

test("the movement list is limited by whole documents, never lines, and leaves 1.20's list as it was", () => {
  const q = source("src/insights/queries.ts");
  const detail = q.slice(q.indexOf("export async function itemDetail("), q.indexOf("export async function productsList("));
  // Documents are taken newest first while fewer than MOVEMENT_LINES lines are in: a document is whole or absent.
  assert.match(detail, /COALESCE\(SUM\(n\) OVER \(w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING\), 0\) AS lines_before/);
  assert.match(detail, /WHERE r\.lines_before < \$\{MOVEMENT_LINES\}/);
  assert.match(detail, /WINDOW w AS \(ORDER BY date DESC NULLS LAST, kind, doc_uid\)/);
  // The 1.20 movements query is untouched (LIMIT 60 lines), for a tab from before 1.21.
  assert.match(detail, /ORDER BY date DESC NULLS LAST, kind, doc_uid, seq\n         LIMIT 60`/);
  // As is the 1.20 commitments query.
  assert.match(detail, /ORDER BY o\.date DESC LIMIT 20`/);
});

/* ---------- A2.9: the sync reads MYOB's location fields ---------- */

test("the sync reads each line's location, an adjustment line's account, the item's defaults and a location's notes", () => {
  assert.equal(lineLocationUid({ Location: { UID: "bc2", Identifier: "BC2", Name: "", URI: "u" } }), "bc2");
  assert.equal(lineLocationUid({ Location: null }), null);
  assert.equal(lineLocationUid({}), null);
  assert.equal(lineLocationUid({ Location: { UID: "  " } }), null);
  assert.deepEqual(lineAccount({ Account: { UID: "acc", DisplayID: "1-1300", Name: "Inventory" } }), { uid: "acc", displayId: "1-1300" });
  assert.deepEqual(lineAccount({ Account: null }), { uid: null, displayId: null });
  assert.deepEqual(itemDefaultLocations({ DefaultSellLocation: { UID: "bc2" }, DefaultReceiveLocation: null }), { sell: "bc2", receive: null });
  assert.deepEqual(locationExtras({ Notes: "Aisle A, bay C", CanSell: false }), { notes: "Aisle A, bay C", canSell: false });
  assert.deepEqual(locationExtras({ Notes: "", CanSell: "yes" }), { notes: null, canSell: null });
});

test("each synced line table stores the location, in the same position as its value", () => {
  const engine = source("src/sync/engine.ts");
  for (const [table, value] of [
    ["myob_sale_invoice_lines", 'num(l.Total), str(l.Description), lineLocationUid(l),'],
    ["myob_sale_order_lines", 'num(l.Total), str(l.Description), lineLocationUid(l),'],
    ["myob_purchase_bill_lines", 'num(l.Total), str(l.Description), lineLocationUid(l),'],
  ]) {
    const at = engine.indexOf(`lineTable: "${table}"`);
    const block = engine.slice(at, engine.indexOf("}),", at));
    assert.match(block, /"total", "description",\n\s+"location_uid",\n\s+\]/, table);
    assert.ok(block.includes(value), table);
  }
  const build = engine.slice(engine.indexOf('lineTable: "myob_build_lines"'));
  assert.match(build, /lineColumns: \["build_uid", "idx", "item_uid", "qty", "unit_cost", "location_uid"\]/);
  const adj = engine.slice(engine.indexOf('lineTable: "myob_adjustment_lines"'));
  assert.match(adj, /"location_uid", "account_uid", "account_display_id",/);
  assert.match(adj, /str\(l\.Memo\), lineLocationUid\(l\), account\.uid, account\.displayId,/);
  assert.match(engine, /headerColumns: \["uid", "number", "date", "memo", "last_modified", "raw"\],/);
  // The location list's hand-written SET list updates the two new columns.
  assert.match(engine, /can_sell = EXCLUDED\.can_sell, notes = EXCLUDED\.notes, synced_at = NOW\(\)/);
  // Items: the defaults sit right after location_details, in the columns and in the row.
  assert.match(engine, /"location_details",\n\s+\/\/ 1\.21[^\n]*\n\s+"default_sell_location_uid", "default_receive_location_uid",/);
  assert.match(engine, /JSON\.stringify\(it\.LocationDetails\) : null,\n\s+defaults\.sell,\n\s+defaults\.receive,/);
});

test("the schema adds columns only, and leaves the sync's bookkeeping alone", () => {
  const schema = source("src/sync/schema.ts");
  for (const t of ["myob_sale_invoice_lines", "myob_sale_order_lines", "myob_purchase_bill_lines", "myob_build_lines", "myob_adjustment_lines"]) {
    assert.match(schema, new RegExp(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS location_uid TEXT`));
  }
  // Older invoices fill at the next full sync an admin runs, never by a release clearing the high-water
  // mark: a full invoice fetch also removes invoices MYOB stopped sending, which moves demand.
  assert.doesNotMatch(schema, /UPDATE sync_state/);
  for (const col of ["can_sell BOOLEAN", "notes TEXT"]) assert.match(schema, new RegExp(`ALTER TABLE myob_locations ADD COLUMN IF NOT EXISTS ${col}`));
  assert.match(schema, /ALTER TABLE myob_adjustments ADD COLUMN IF NOT EXISTS raw JSONB/);
  // Nothing of A2 after the sign-in tables (auth-core pins that stretch).
  const tail = schema.slice(schema.indexOf("CREATE TABLE IF NOT EXISTS platform_users ("));
  assert.doesNotMatch(tail, /location_uid|default_sell_location_uid|can_sell/);
});

test("the location module never reads MYOB's item quantities; the ledger never reads location figures", () => {
  assert.doesNotMatch(source("src/insights/locations.ts"), /qty_on_hand|qty_committed|qty_available/);
  assert.doesNotMatch(source("src/insights/ledger.ts"), /location_details|LocationDetails/);
});
