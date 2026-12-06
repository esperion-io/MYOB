/**
 * Inventory by location (1.21), in the browser: the words the dashboard puts
 * on MYOB's location figures (public/locations.js), and how dashboard.js uses
 * them. A missing quantity is never shown as 0; a split move is never shown
 * half; the reconciliation never picks one figure over the other.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore: a plain browser module, with no types
import * as L from "../public/locations.js";

const ROOT = join(import.meta.dirname, "..");
const dashboard = readFileSync(join(ROOT, "public/dashboard.js"), "utf8");
const css = readFileSync(join(ROOT, "public/dashboard.css"), "utf8");
const fmt = (n: number) => n.toLocaleString("en-NZ");
const day = (d: string) => d;

test("badges say why a location is linked, and what is odd about it", () => {
  const labels = (row: Record<string, unknown>) => L.locationBadges(row).map((b: string[]) => b[0]);
  assert.deepEqual(labels({ isDefault: true, isReceiveDefault: true, known: true, active: true, qty: 5 }), ["Default", "Receive default"]);
  assert.deepEqual(labels({ isDefault: true, known: true, active: true, qty: 0 }), ["Default", "Empty"]);
  assert.deepEqual(labels({ known: false, active: null, qty: 7 }), ["Unknown location"]);
  assert.deepEqual(labels({ known: true, active: false, qty: -3 }), ["Inactive", "Below zero"]);
  assert.deepEqual(labels({ known: true, active: true, qty: null }), [], "not known is not Empty");
});

test("no location list reads as missing (never 0), or as held nowhere", () => {
  assert.match(L.locationStatusText("missing", true), /^Location data missing/);
  assert.match(L.locationStatusText("missing", false), /^No location recorded in MYOB, and location data missing/);
  assert.equal(L.locationStatusText("held_nowhere", true), "MYOB holds none of this item at any location.");
  assert.match(L.locationStatusText("held_nowhere", false), /^No location recorded in MYOB/);
  assert.equal(L.locationStatusText("rows", true), "");
});

test("a line's location, and a split move in words", () => {
  assert.equal(L.lineLocationText(null), "location not recorded");
  assert.equal(L.lineLocationText({ uid: "x", code: null, known: false }), "unknown location");
  assert.equal(L.lineLocationText({ uid: "bc2", code: "BC2", known: true }), "BC2");
  assert.equal(L.moveText({ from: ["BC4"], to: ["BC2", "BH5"] }), "Moved BC4 → BC2, BH5");
  assert.equal(L.moveText({ from: ["location not recorded"], to: ["location not recorded", "location not recorded"] }), "Moved between locations (locations not recorded)");
  assert.equal(L.moveText(null), null);
});

test("the Inventory row preview takes whole documents, never part of one", () => {
  const g = (n: number) => ({ lines: Array.from({ length: n }, () => ({})) });
  const groups = [g(1), g(1), g(7), g(1), g(1)];
  // 1 + 1 lines, then the 7-line move whole, which reaches 5: stop there.
  assert.equal(L.previewGroups(groups, 5).length, 3);
  assert.equal(L.previewGroups([g(1), g(1)], 5).length, 2);
  assert.deepEqual(L.previewGroups(null, 5), []);
});

test("the quantity at a filtered location: empty is 0 and says so, unknown is never 0", () => {
  assert.deepEqual(L.atLocationCell({ code: "BC4", state: "stocked", qty: 2500 }, fmt), { text: "2,500", tone: "", title: "MYOB's quantity at BC4" });
  assert.equal(L.atLocationCell({ code: "BC2", state: "default_empty", qty: 0 }, fmt).note, "default, empty");
  assert.equal(L.atLocationCell({ code: "BH5", state: "receive_empty", qty: 0 }, fmt).note, "receive default, empty");
  assert.doesNotMatch(L.atLocationCell({ code: "BH5", state: "receive_empty", qty: 0 }, fmt).title, /default location/);
  assert.equal(L.locationItemQty({ state: "receive_empty", qty: 0 }, fmt).note, "receive default here, empty");
  assert.equal(L.atLocationCell({ code: "BC2", state: "not_known", qty: null }, fmt).text, "data missing");
  assert.equal(L.atLocationCell({ code: "BC2", state: "negative", qty: -30 }, fmt).tone, "neg");
  assert.equal(L.atLocationCell({ code: "BC2", state: "not_linked", qty: null }, fmt).text, "—");
  assert.equal(L.locationItemQty({ state: "not_known", qty: null }, fmt).text, "—");
  assert.equal(L.locationItemQty({ state: "default_empty", qty: 0 }, fmt).note, "default here, empty");
});

test("the Location cell: the default plus \"+N more\"; with no default, the first location, marked", () => {
  const withDefault = L.locationCellModel(
    { defaultCode: "BC2", more: 2, status: "rows", linked: [{ code: "BC2", qty: 100, isDefault: true }, { code: "BC4", qty: 5000 }, { code: "BH5", qty: null }] },
    fmt,
  );
  assert.deepEqual([withDefault.main, withDefault.more, withDefault.noDefault], ["BC2", 2, false]);
  assert.equal(withDefault.title, "Default BC2: 100\nBC4: 5,000\nBH5: not known");
  const none = L.locationCellModel({ defaultCode: null, more: 2, status: "rows", linked: [{ code: "BC4", qty: 50 }, { code: "BH5", qty: 5 }] }, fmt);
  assert.deepEqual([none.main, none.more, none.noDefault], ["BC4", 1, true]);
  const nothing = L.locationCellModel({ defaultCode: null, more: 0, status: "missing", linked: [] }, fmt);
  assert.deepEqual([nothing.main, nothing.title], [null, "Location data missing in MYOB"]);
});

test("a location MYOB names is called by its name, its code kept in the hover text", () => {
  const primary = { code: "location", name: "Primary Location" };
  assert.equal(L.locationShortName(primary), "Primary Location");
  assert.equal(L.locationShortName({ code: "AC3", name: null }), "AC3");
  assert.equal(L.locationShortName({ code: "AC3", name: "AC3" }), "AC3", "a name that repeats the code");
  assert.equal(L.locationShortName({ code: "AC3", name: "  " }), "AC3");
  assert.equal(L.locationShortName(null), "");
  assert.equal(L.locationHover(primary), "Primary Location (MYOB code: location)");
  assert.equal(L.locationHover({ code: "AC3", name: null }), "AC3");
  assert.equal(L.locationHover({ code: "unknown location", name: "Yard" }), "Yard", "no code to show for an unknown location MYOB gave none");
  // A transaction line's location, and a move, say it the same way.
  assert.equal(L.lineLocationText({ uid: "g", code: "location", name: "Primary Location", known: true }), "Primary Location");
  assert.equal(L.moveText({ from: ["location"], to: ["AA1"] }, (c: string) => (c === "location" ? "Primary Location" : c)), "Moved Primary Location → AA1");
  assert.equal(L.moveText({ from: ["BC4"], to: ["BC2"] }), "Moved BC4 → BC2", "codes as they are without names");
});

test("an item's other locations, in words: the default says so first, and empty is said, never a bare 0", () => {
  // The case that read badly: KITST620S is in AA1; its default, Primary Location (code "location"), is empty.
  const primary = { code: "location", name: "Primary Location", qty: 0, isDefault: true, isReceiveDefault: true };
  assert.equal(L.locationEntryText(primary, fmt), "Default Primary Location: empty");
  assert.equal(L.locationEntryText(primary, fmt, { hover: true }), "Default Primary Location (MYOB code: location): empty");
  assert.equal(L.locationEntryText({ code: "AC4", name: null, qty: 5565, isDefault: true }, fmt), "Default AC4: 5,565");
  assert.equal(L.locationEntryText({ code: "AA4", name: null, qty: 1650, isDefault: false }, fmt), "AA4: 1,650");
  assert.equal(L.locationEntryText({ code: "AB2", name: null, qty: 0, isDefault: false, isReceiveDefault: true }, fmt), "Receive default AB2: empty");
  assert.equal(L.locationEntryText({ code: "BC2", name: null, qty: -30, isDefault: false }, fmt), "BC2: -30 (below zero)");
  assert.equal(L.locationEntryText({ code: "BC2", name: null, qty: null, isDefault: true }, fmt), "Default BC2: not known", "not known is never 0 or empty");
  // The Location cell shows the name, and the hover lists every location with its code.
  const cell = L.locationCellModel(
    { defaultCode: "location", defaultName: "Primary Location", more: 1, status: "rows", linked: [{ ...primary }, { code: "AA1", name: null, qty: 22 }] },
    fmt,
  );
  assert.deepEqual([cell.main, cell.more], ["Primary Location", 1]);
  assert.equal(cell.title, "Default Primary Location (MYOB code: location): empty\nAA1: 22");
  // The At column's hover names it in full too.
  assert.match(L.atLocationCell({ code: "location", name: "Primary Location", state: "default_empty", qty: 0 }, fmt).title, /^Primary Location \(MYOB code: location\) is this item's default location/);
  // dashboard.js draws "Also at" from these words, one location per line, never a bare code.
  assert.match(
    dashboard,
    /it\.elsewhere\s*\.map\(\(e\) => `<span\$\{e\.qty != null && e\.qty < 0 \? ' class="neg"' : ""\} title="\$\{esc\(locationEntryText\(e, qty, \{ hover: true \}\)\)\}">\$\{esc\(locationEntryText\(e, qty\)\)\}<\/span>`\)\s*\.join\("<br \/>"\)/,
  );
  assert.doesNotMatch(dashboard, /esc\(e\.code\)/);
  assert.match(css, /\.loc-elsewhere span \{ white-space: nowrap; \}/);
  assert.match(css, /\.loc-elsewhere \.neg \{ color: var\(--fail\); \}/, "below zero is red there too");
  // A one-location page and its printout are headed by the name, the code beside it, never "Location location".
  assert.match(dashboard, /const printTitle = single \? \(named \? locationHover\(first\) : `Location \$\{title\}`\) : title;/);
});

test("the reconciliation lines: a data error and the dashboard's own figure, both when both apply", () => {
  const lines = L.reconcileLines(
    {
      dataError: { locationTotal: 950, myobOnHand: 1000, difference: -50 },
      dashboardDiffers: { dashboard: 1000, locations: 950, difference: 50, anchorDate: "12 Aug", anchorSource: "manual", lastCount: null },
    },
    fmt,
    day,
  );
  assert.equal(lines.length, 2);
  assert.equal(lines[0].tone, "fail");
  assert.match(lines[0].text, /add up to 950, but MYOB's on hand for the item is 1,000/);
  assert.equal(lines[1].text, "Locations add up to 950 (MYOB); dashboard on hand 1,000 (last count 12 Aug).");
  assert.equal(lines[1].linkToLedger, true);
  // Anchored on the opening balance: said so, with the last count or "never counted".
  const ob = L.reconcileLines({ dashboardDiffers: { dashboard: 5, locations: 0, anchorDate: "26 Aug", anchorSource: "opening_balance", lastCount: null } }, fmt, day);
  assert.equal(ob[0].text, "Locations add up to 0 (MYOB); dashboard on hand 5 (from the opening balance of 26 Aug; never counted).");
  assert.deepEqual(L.reconcileLines({ dataError: null, dashboardDiffers: null }, fmt, day), []);
  assert.deepEqual(L.reconcileLines(null, fmt, day), []);
});

test("the Locations page address and its search", () => {
  assert.equal(L.locationsHashFor({}), "#/locations");
  assert.equal(L.locationsHashFor({ location: "a b/c" }), "#/locations/a%20b%2Fc");
  assert.equal(L.locationsHashFor({ aisle: "A" }), "#/locations?aisle=A");
  assert.equal(L.locationMatches({ code: "AC3", name: null, notes: "pallet" }, "pal"), true);
  assert.equal(L.locationMatches({ code: "AC3", name: null, notes: null }, "bc"), false);
  assert.equal(L.locationLabel({ code: "location", name: "Primary Location" }), "location · Primary Location");
  assert.equal(L.locationLabel({ code: "AC3", name: null }), "AC3");
});

test("the three check chips are the three filters the server knows, in the filter menu too", () => {
  assert.deepEqual(L.LOCATION_CHECKS.map((c: { key: string }) => c.key), ["default_empty", "no_default", "negative_location"]);
  for (const c of L.LOCATION_CHECKS) assert.match(dashboard, new RegExp(`\\["${c.key}", "`));
});

test("dashboard.js draws locations only for a server that sends them, and keeps 1.20's panels otherwise", () => {
  // The top of the item page is drawn only when the server sent locations and open orders.
  assert.match(dashboard, /if \(d\.locations === undefined \|\| !d\.openOrders\) return "";/);
  // The old movements panel and commitments panel stay for a server before 1.21.
  assert.match(dashboard, /\$\{Array\.isArray\(d\.movementGroups\) \? "" : `<section class="panel">\n\s+<h2>Recent movements \(MYOB evidence\)<\/h2>/);
  assert.match(dashboard, /\$\{d\.openOrders \? "" : commitmentsHtml\(d\)\}/);
  // The Inventory table adds its columns only when the server sent the location checks, and says so
  // when a 1.21 server could not read them (null), rather than drawing an empty column.
  assert.match(dashboard, /const hasLocations = data\.locationChecks != null;/);
  assert.match(dashboard, /const locationsFailed = "locationChecks" in data && data\.locationChecks == null;/);
  // The location check chips can actually hide: .presets is display:flex.
  assert.match(css, /\.presets\[hidden\] \{ display: none; \}/);
  // A chip opens its check on a fresh view, so the list is exactly its count.
  assert.match(dashboard, /Object\.assign\(invState, overviewTileState\(btn\.dataset\.locCheck\)\);/);
  // The Locations page never reads the live MYOB console route.
  assert.doesNotMatch(dashboard, /\/api\/inventory\/locations/);
});
