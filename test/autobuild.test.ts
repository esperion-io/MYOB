/**
 * AutoBuild visibility (1.22, plan Part B), on the server.
 *
 * Fixtures from Allied's own recipes: .255THR20G8 makes 11 studs from one
 * 3 m rod (3THR20G); SGMSKT lists component "4" twice (8 and 6) and the sync
 * keeps the first; BP24100G carries WR24503G, a line MYOB's recipe doesn't
 * list, seen in 12 builds. Plus a recipe naming a component missing from
 * MYOB's item list, kits with no MYOB recipe, and "used in" at every level.
 * No database: everything here is pure, or read from source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ancestorsOf,
  assembleAutobuildList,
  BOM_MAX_DEPTH,
  buildItemRecipe,
  componentFlags,
  parseInclude,
  parseMyobRecipe,
  productFiguresOf,
  recipeKind,
  round6,
  type EffectiveLine,
  type ProductFigures,
  type RecipeParent,
  type StoredMyobLine,
} from "../src/insights/autobuild.js";
import type { LocationSummaryForItem } from "../src/insights/locations.js";

const ROOT = join(import.meta.dirname, "..");
const source = (f: string) => readFileSync(join(ROOT, f), "utf8");

/* ---------- fixtures ---------- */

/** MYOB's stored BillOfMaterials line: { Item: { UID, Number, Name, URI }, Quantity }. */
const bomLine = (uid: string, number: string, qty: unknown) => ({
  Item: { UID: uid, Number: number, Name: `${number} name`, URI: `https://example/${uid}` },
  Quantity: qty,
});

function eff(uid: string, extra: Partial<EffectiveLine> = {}): EffectiveLine {
  return {
    componentUid: uid,
    qtyPer: 1,
    source: "myob",
    buildCount: 0,
    shadowedDerivedQty: null,
    shadowedBuildCount: null,
    known: true,
    number: uid.toUpperCase(),
    name: `${uid} name`,
    isActive: true,
    isInventoried: true,
    freeStock: 100,
    subComponents: 0,
    ...extra,
  };
}

const stored = (uid: string, qtyPer: number, makes: number | null = 1, number = uid.toUpperCase()): StoredMyobLine => ({
  componentUid: uid,
  qtyPer,
  makes,
  number,
  name: `${number} name`,
});

/** A component's locations as locations.ts summaryForItem gives them. */
function where(defaultQty: number | null, others: [string, number | null][] = [], status: LocationSummaryForItem["status"] = "rows"): LocationSummaryForItem {
  return {
    defaultUid: "bc2",
    defaultCode: "BC2",
    defaultName: null,
    defaultQty,
    more: others.length,
    linked: [
      { uid: "bc2", code: "BC2", name: null, qty: defaultQty, isDefault: true, isReceiveDefault: false },
      ...others.map(([code, qty]) => ({ uid: code.toLowerCase(), code, name: null, qty, isDefault: false, isReceiveDefault: false })),
    ],
    status,
  };
}

const noLocation = () => null;

/* ---------- MYOB's recipe as MYOB states it ---------- */

test("MYOB's recipe is read the way the sync reads it, keeping every line", () => {
  // .255THR20G8: one 3 m rod makes 11 studs.
  const stud = parseMyobRecipe({ Quantity: 11, Items: [bomLine("rod", "3THR20G", 1)] }, "stud");
  assert.deepEqual(stud, { makes: 11, lines: [{ uid: "rod", number: "3THR20G", name: "3THR20G name", qty: 1 }] });
  // A list: its first entry counts, as in engine.ts bomRows.
  assert.equal(parseMyobRecipe([{ Quantity: 2, Items: [bomLine("a", "A", "3")] }, { Quantity: 9 }], "p")?.makes, 2);
  assert.equal(parseMyobRecipe([{ Quantity: 2, Items: [bomLine("a", "A", "3")] }], "p")?.lines[0].qty, 3, "MYOB sends some numbers as strings");
  // SGMSKT: component "4" twice. The sync keeps the first line only; MYOB's form keeps both.
  const sgmskt = parseMyobRecipe({ Quantity: 1, Items: [bomLine("bn", "BN825G", 2), bomLine("four", "4", 8), bomLine("four", "4", 6)] }, "sgmskt");
  assert.deepEqual(sgmskt?.lines.map((l) => [l.number, l.qty]), [["BN825G", 2], ["4", 8], ["4", 6]]);
  // Left out as the sync leaves them out: no component, no quantity, the item itself.
  const odd = parseMyobRecipe(
    { Quantity: 1, Items: [bomLine("", "X", 1), bomLine("q", "Q", null), bomLine("self", "SELF", 1), { Quantity: 1 }, bomLine("ok", "OK", 1)] },
    "self",
  );
  assert.deepEqual(odd?.lines.map((l) => l.uid), ["ok"]);
  // No batch, or a batch of 0, is one (qty_per = qty when the batch is not above 0).
  assert.equal(parseMyobRecipe({ Items: [bomLine("a", "A", 1)] }, "p")?.makes, 1);
  assert.equal(parseMyobRecipe({ Quantity: 0, Items: [bomLine("a", "A", 1)] }, "p")?.makes, 1);
  // Nothing to read is no recipe, never an empty one.
  for (const none of [null, undefined, "x", 3, [], {}, { Quantity: 1, Items: [] }]) assert.equal(parseMyobRecipe(none, "p"), null, JSON.stringify(none));
});

/* ---------- the recipe, line by line (B2, B4) ---------- */

test("an MYOB recipe in MYOB's form: makes 11, uses 1 rod; the dashboard's per-item quantity beside it", () => {
  const r = buildItemRecipe({
    stored: [stored("rod", 1 / 11, 11, "3THR20G")],
    myobRaw: parseMyobRecipe({ Quantity: 11, Items: [bomLine("rod", "3THR20G", 1)] }, "stud"),
    effective: [eff("rod", { qtyPer: 1 / 11, number: "3THR20G", freeStock: 5 })],
    locationOf: () => where(40),
    locationsAsOf: "2026-12-05T04:45:00.000Z",
  });
  assert.ok(r);
  assert.equal(r.kind, "myob");
  assert.equal(r.makes, 11);
  const [rod] = r.lines;
  assert.equal(rod.kind, "myob");
  assert.equal(rod.myobQty, 1, "MYOB's quantity for one batch, as MYOB states it");
  assert.deepEqual(rod.myobQtys, [1]);
  assert.equal(rod.qtyPer, 1 / 11, "what the dashboard counts per stud");
  assert.equal(rod.counts, true);
  assert.equal(rod.builds, Math.floor(5 / (1 / 11)), "the item page's Builds column, worked out as it always was");
  assert.equal(rod.batchNeed, 1);
  assert.equal(rod.defaultShort, false, "40 rods at the default is more than one batch takes");
  assert.equal(r.incomplete, false);
  assert.equal(r.locationsAsOf, "2026-12-05T04:45:00.000Z");
});

test("a blended recipe: MYOB's lines are the recipe, every other line is labelled, and all of them count", () => {
  // BP24100G-like: MYOB lists bolt and nut; builds also used WR24503G (12 builds); Allied replaced the nut's
  // quantity and added a cap. effective_bom takes user, then MYOB, then derived, line by line.
  const r = buildItemRecipe({
    stored: [stored("bolt", 1), stored("nut", 1)],
    myobRaw: parseMyobRecipe({ Quantity: 1, Items: [bomLine("nut", "NUT", 1), bomLine("bolt", "BOLT", 1)] }, "kit"),
    effective: [
      eff("bolt"),
      eff("nut", { source: "user", qtyPer: 2, shadowedDerivedQty: 1.5, shadowedBuildCount: 3 }),
      eff("washer", { source: "derived", qtyPer: 8, buildCount: 12, number: "WR24503G" }),
      eff("cap", { source: "user", qtyPer: 1 }),
    ],
    locationOf: noLocation,
  });
  assert.ok(r);
  // MYOB's lines first, in MYOB's own order; then the others, largest quantity first.
  assert.deepEqual(r.lines.map((l) => l.componentUid), ["nut", "bolt", "washer", "cap"]);
  assert.deepEqual(r.lines.map((l) => l.kind), ["allied_replaces", "myob", "seen_in_builds", "allied_added"]);
  const nut = r.lines[0];
  assert.equal(nut.qtyPer, 2, "Allied's quantity is what the dashboard uses");
  assert.equal(nut.myobQtyPer, 1, "MYOB's is shown beside it");
  assert.equal(nut.shadowedDerivedQty, 1.5);
  assert.equal(r.lines[2].buildCount, 12, "seen in 12 builds");
  assert.equal(r.lines[2].inMyob, false);
  assert.equal(r.lines[2].myobQty, null);
  assert.ok(r.lines.every((l) => l.counts), "B4 labels, it never changes which lines count");
  assert.equal(r.extraLines, 2);
  assert.equal(r.alliedOverrides, 1);
});

test("a component MYOB lists twice: both lines shown, one batch takes both, the dashboard counts the first", () => {
  const r = buildItemRecipe({
    stored: [stored("bn", 2), stored("four", 8, 1, "4")],
    myobRaw: parseMyobRecipe({ Quantity: 1, Items: [bomLine("bn", "BN825G", 2), bomLine("four", "4", 8), bomLine("four", "4", 6)] }, "sgmskt"),
    effective: [eff("bn", { qtyPer: 2 }), eff("four", { qtyPer: 8, number: "4" })],
    locationOf: () => where(10),
  });
  assert.ok(r);
  const four = r.lines.find((l) => l.componentUid === "four")!;
  assert.deepEqual(four.myobQtys, [8, 6]);
  assert.equal(four.myobQty, 14, "what MYOB's Auto-Build draws");
  assert.equal(four.qtyPer, 8, "what the dashboard counts (B7 would change this, and only with Anthony's yes)");
  assert.equal(four.batchNeed, 14);
  assert.equal(four.defaultShort, true, "10 at the default is less than the 14 one batch takes");
  assert.equal(r.repeated, 1);
});

test("the default-location note: only when MYOB's default is known to hold less than one MYOB batch", () => {
  const recipe = (loc: LocationSummaryForItem | null, makes = 1, qty = 5) =>
    buildItemRecipe({
      stored: [stored("c", qty / makes, makes)],
      myobRaw: parseMyobRecipe({ Quantity: makes, Items: [bomLine("c", "C", qty)] }, "p"),
      effective: [eff("c", { qtyPer: qty / makes })],
      locationOf: () => loc,
    })!.lines[0];
  assert.equal(recipe(where(0, [["BH5", 500]])).defaultShort, true, "Default BC2: empty, BH5: 500");
  assert.equal(recipe(where(0, [["BH5", 500]])).stockElsewhere, true);
  assert.equal(recipe(where(0, [["BH5", 0]])).stockElsewhere, false, "an empty location is not stock elsewhere");
  assert.equal(recipe(where(0)).stockElsewhere, false);
  assert.equal(recipe(where(-3)).defaultShort, true, "below zero is less");
  assert.equal(recipe(where(4.999)).defaultShort, true);
  assert.equal(recipe(where(5)).defaultShort, false, "exactly one batch is enough");
  assert.equal(recipe(where(null, [], "missing")).defaultShort, false, "not known is never less: no note");
  assert.equal(recipe({ ...where(0), defaultUid: null, defaultCode: null, defaultQty: null }).defaultShort, false, "no default, no note");
  assert.equal(recipe(null).defaultShort, false);
  // 25 per batch of 11, stored as 25/11: the need is MYOB's own 25, so a default holding exactly 25 is enough.
  assert.equal(recipe(where(25), 11, 25).batchNeed, 25);
  assert.equal(recipe(where(25), 11, 25).defaultShort, false);
});

test("MYOB's lines fall back to the stored quantity × batch, rounded, when the stored item can't be read", () => {
  const r = buildItemRecipe({
    stored: [stored("a", 25 / 11, 11, "A"), stored("b", 15 / 11, 11, "B")],
    myobRaw: null,
    effective: [eff("a", { qtyPer: 25 / 11 }), eff("b", { qtyPer: 15 / 11 })],
    locationOf: noLocation,
  })!;
  assert.deepEqual(r.lines.map((l) => l.myobQty), [25, 15]);
  assert.equal(round6(25 / 11 * 11), 25);
});

test("every MYOB line shows: missing from MYOB's items, inactive, not stocked (B2(d)); a missing one makes the recipe incomplete", () => {
  assert.deepEqual(componentFlags({ known: false, isActive: null, isInventoried: null }), ["missing"]);
  assert.deepEqual(componentFlags({ known: true, isActive: false, isInventoried: true }), ["inactive"]);
  assert.deepEqual(componentFlags({ known: true, isActive: true, isInventoried: false }), ["not_stocked"]);
  assert.deepEqual(componentFlags({ known: true, isActive: null, isInventoried: null }), ["inactive", "not_stocked"]);
  assert.deepEqual(componentFlags({ known: true, isActive: true, isInventoried: true }), []);
  const located: string[] = [];
  const r = buildItemRecipe({
    stored: [stored("ok", 1), stored("ghost", 2, 1, "GHOST1")],
    myobRaw: parseMyobRecipe({ Quantity: 1, Items: [bomLine("ok", "OK", 1), bomLine("ghost", "GHOST1", 2)] }, "p"),
    effective: [eff("ok"), eff("ghost", { known: false, number: null, name: null, isActive: null, isInventoried: null, freeStock: null })],
    locationOf: (uid) => (located.push(uid), where(10)),
  })!;
  const ghost = r.lines.find((l) => l.componentUid === "ghost")!;
  assert.deepEqual(ghost.flags, ["missing"]);
  assert.equal(ghost.number, "GHOST1", "named from MYOB's recipe line");
  assert.equal(ghost.location, null, "no location for an item MYOB doesn't list");
  assert.equal(ghost.builds, null);
  assert.equal(r.incomplete, true);
  assert.deepEqual(located, ["ok"]);
});

test("a kit with no MYOB recipe: seen only in builds, or entered by Allied; no item has no recipe", () => {
  const builds = buildItemRecipe({
    stored: [],
    myobRaw: null,
    effective: [eff("a", { source: "derived", buildCount: 4 }), eff("b", { source: "derived", qtyPer: 3 })],
    locationOf: noLocation,
  })!;
  assert.equal(builds.kind, "builds");
  assert.equal(builds.makes, null);
  assert.equal(builds.extraLines, 0, "nothing is 'extra' without an MYOB recipe");
  assert.deepEqual(builds.lines.map((l) => l.kind), ["seen_in_builds", "seen_in_builds"]);
  assert.ok(builds.lines.every((l) => l.batchNeed == null && !l.defaultShort), "no MYOB batch, no note");
  const allied = buildItemRecipe({ stored: [], myobRaw: null, effective: [eff("a", { source: "user" })], locationOf: noLocation })!;
  assert.equal(allied.kind, "allied");
  assert.equal(buildItemRecipe({ stored: [], myobRaw: null, effective: [], locationOf: noLocation }), null);
});

/* ---------- used in, at every level (B2(e), B3) ---------- */

/** parentsOf from (parent, component) pairs, as kits.ts loadKitGraph builds it. */
function parents(pairs: [string, string][]) {
  const m = new Map<string, { parentUid: string }[]>();
  for (const [p, c] of pairs) m.set(c, [...(m.get(c) ?? []), { parentUid: p }]);
  return m;
}

test("every product an item ends up in, once each, by its shortest way there", () => {
  // bolt is in pack and in set directly; pack is in set and in crate; set is in pallet.
  const g = parents([["pack", "bolt"], ["set", "bolt"], ["set", "pack"], ["crate", "pack"], ["pallet", "set"]]);
  const a = ancestorsOf("bolt", g);
  assert.deepEqual(
    a.map((x) => [x.uid, x.depth, x.via.join(">")]),
    [["pack", 1, ""], ["set", 1, ""], ["crate", 2, "pack"], ["pallet", 2, "set"]],
  );
  // The order rows arrive in never changes the way shown.
  const reversed = parents([["pallet", "set"], ["crate", "pack"], ["set", "pack"], ["set", "bolt"], ["pack", "bolt"]]);
  assert.deepEqual(ancestorsOf("bolt", reversed), a);
  assert.deepEqual(ancestorsOf("pallet", g), [], "nothing above the top");
  assert.deepEqual(ancestorsOf("unknown", g), []);
});

test("used in stops at six levels and survives a cycle, as the Inventory Used in count does", () => {
  assert.equal(BOM_MAX_DEPTH, 6);
  const chain = parents(Array.from({ length: 8 }, (_, i) => [`l${i + 1}`, `l${i}`] as [string, string]));
  const up = ancestorsOf("l0", chain);
  assert.deepEqual(up.map((x) => x.uid), ["l1", "l2", "l3", "l4", "l5", "l6"]);
  assert.deepEqual(up.at(-1)?.via, ["l1", "l2", "l3", "l4", "l5"]);
  const cycle = parents([["b", "a"], ["c", "b"], ["a", "c"]]);
  assert.deepEqual(ancestorsOf("a", cycle).map((x) => x.uid), ["b", "c"], "never reaches itself, never loops");
  // The same set the Inventory "Used in" count walks (queries.ts bom_usage_deep: depth < 6, no repeats on a path).
  const q = source("src/insights/queries.ts");
  assert.match(q, /WHERE u\.depth < 6 AND NOT b\.parent_uid = ANY\(u\.path\)/);
});

/* ---------- the AutoBuild list (B1, B3, B5) ---------- */

function parent(uid: string, extra: Partial<RecipeParent> = {}): RecipeParent {
  return {
    uid,
    number: uid.toUpperCase(),
    name: `${uid} name`,
    description: null,
    isActive: true,
    makes: 1,
    myobLines: 2,
    lines: 2,
    userLines: 0,
    extraLines: 0,
    overriddenLines: 0,
    missing: 0,
    inactive: 0,
    notStocked: 0,
    freeStock: 10,
    ...extra,
  };
}

const fig = (buildable: number, buildableDeep = buildable, extra: Partial<ProductFigures> = {}): ProductFigures => ({
  buildable,
  buildableDeep,
  subAssemblies: 0,
  form: "made_here",
  overridden: false,
  ...extra,
});

const ITEMS = new Map<string, { number: string | null; name: string | null }>(
  [["n12s16", "N12S16"], ["bp1240s16", "BP1240S16"], ["kit1", "KIT1"], ["kit2", "KIT2"], ["set", "SET"], ["seen", "SEEN"], ["allied", "ALLIED"], ["broken", "BROKEN"], ["bare", "BARE"]].map(
    ([uid, number]) => [uid, { number, name: `${number} name` }],
  ),
);

function list(opts: { include?: string; q?: string } = {}) {
  const parentsOf = parents([
    ["bp1240s16", "n12s16"], // a pack of M12 bolts and nuts
    ["kit1", "n12s16"], // and a kit using the nut directly
    ["set", "bp1240s16"], // a set made from the pack
    ["kit2", "other"],
  ]);
  return assembleAutobuildList({
    parents: [
      parent("bp1240s16", { number: "BP1240S16", extraLines: 1, lines: 3 }),
      parent("kit1", { number: "KIT1", makes: 11 }),
      parent("kit2", { number: "KIT2", name: "Hex kit", description: "for N12 work" }),
      parent("set", { number: "SET" }),
      parent("broken", { number: "BROKEN", missing: 1 }),
      parent("bare", { number: "BARE" }),
      parent("seen", { number: "SEEN", myobLines: 0, makes: null }),
      parent("allied", { number: "ALLIED", myobLines: 0, makes: null, userLines: 1 }),
    ],
    figures: new Map([
      ["bp1240s16", fig(15, 15)],
      ["kit1", fig(3, 3, { form: "buy_allowed", overridden: true })],
      ["kit2", fig(0, 7, { subAssemblies: 1 })],
      ["set", fig(2)],
      ["broken", fig(9, 9)],
      ["seen", fig(1)],
      ["allied", fig(4)],
    ]),
    locationOf: (uid) => (uid === "kit1" ? where(0, [["BH5", 500]]) : null),
    include: parseInclude(opts.include),
    q: opts.q,
    items: ITEMS,
    parentsOf,
  });
}

test("the AutoBuild list: every MYOB recipe by default, incomplete ones included, with Products & BOM's own figures", () => {
  const l = list();
  assert.deepEqual(l.rows.map((r) => r.number), ["BP1240S16", "KIT1", "KIT2", "SET", "BROKEN", "BARE"]);
  assert.deepEqual(l.counts, { myob: 6, allied: 1, builds: 1 }, "counts cover every kind, whatever is shown");
  assert.deepEqual(l.include, ["myob"]);
  assert.equal(l.component, null);
  const by = new Map(l.rows.map((r) => [r.uid, r]));
  // Figures are passed through, never reworked.
  assert.deepEqual([by.get("kit2")?.buildable, by.get("kit2")?.buildableDeep, by.get("kit2")?.subAssemblies], [0, 7, 1]);
  assert.deepEqual(by.get("kit1")?.policy, { form: "buy_allowed", overridden: true });
  assert.equal(by.get("kit1")?.makes, 11);
  assert.equal(by.get("kit1")?.location?.defaultQty, 0);
  assert.equal(by.get("bp1240s16")?.extraLines, 1);
  assert.equal(by.get("bp1240s16")?.components, 3, "the dashboard's recipe lines, extra lines included");
  // An incomplete recipe is listed, with no buildable figure, even where Products & BOM has one.
  assert.equal(by.get("broken")?.incomplete, true);
  assert.equal(by.get("broken")?.buildable, null);
  assert.equal(by.get("broken")?.buildableDeep, null);
  assert.equal(by.get("broken")?.freeStock, 10, "its own free stock still shows");
  // A recipe parent Products & BOM's rows don't hold is listed too, with no figures.
  assert.equal(by.get("bare")?.buildable, null);
  assert.equal(by.get("bare")?.policy, null);
});

test("the extra kinds: kits seen only in builds and Allied-entered kits, on request", () => {
  assert.deepEqual(parseInclude(undefined), ["myob"]);
  assert.deepEqual(parseInclude(""), ["myob"]);
  assert.deepEqual(parseInclude("builds"), ["myob", "builds"]);
  assert.deepEqual(parseInclude(" Allied , builds,nonsense"), ["myob", "allied", "builds"]);
  assert.deepEqual(parseInclude("all"), ["myob", "allied", "builds"]);
  assert.deepEqual(parseInclude(["builds"]), ["myob"], "only a string is read");
  assert.equal(recipeKind({ myobLines: 1, userLines: 3 }), "myob", "MYOB's recipe decides, Allied rows or not");
  assert.equal(recipeKind({ myobLines: 0, userLines: 1 }), "allied");
  assert.equal(recipeKind({ myobLines: 0, userLines: 0 }), "builds");
  assert.deepEqual(list({ include: "builds" }).rows.map((r) => r.number).slice(-1), ["SEEN"]);
  const all = list({ include: "builds,allied" });
  assert.equal(all.rows.length, 8);
  assert.equal(all.rows.find((r) => r.uid === "seen")?.kind, "builds");
  assert.equal(all.rows.find((r) => r.uid === "seen")?.makes, null);
});

test("search: an item's code, name or description; a component's code lists every AutoBuild using it, through sub-assemblies (B3)", () => {
  const byItem = list({ q: "kit" });
  assert.deepEqual(byItem.rows.map((r) => r.number), ["KIT1", "KIT2"]);
  assert.ok(byItem.rows.every((r) => r.match?.by === "item"));
  assert.deepEqual(list({ q: "hex KIT" }).rows.map((r) => r.number), ["KIT2"], "by name");
  assert.deepEqual(list({ q: "for n12" }).rows.map((r) => r.number), ["KIT2"], "by description");

  const byComponent = list({ q: " n12s16 " });
  assert.deepEqual(byComponent.component, { uid: "n12s16", number: "N12S16", name: "N12S16 name", direct: 2, through: 1 });
  const how = new Map(byComponent.rows.map((r) => [r.number, r.match]));
  assert.deepEqual(how.get("BP1240S16"), { by: "component", depth: 1, via: [] });
  assert.deepEqual(how.get("KIT1"), { by: "component", depth: 1, via: [] });
  assert.deepEqual(how.get("SET"), { by: "component", depth: 2, via: [{ uid: "bp1240s16", number: "BP1240S16" }] });
  assert.equal(how.has("KIT2"), false, "a description mentioning N12 is not a use of N12S16");

  // A kit that is itself a component: the kit by its code, and what it goes into.
  const pack = list({ q: "BP1240S16" });
  assert.deepEqual(pack.rows.map((r) => [r.number, r.match?.by]), [["BP1240S16", "item"], ["SET", "component"]]);
  assert.deepEqual(list({ q: "nothing like it" }).rows, []);
});

test("buildable is never added up across kits: the list carries no total", () => {
  const l = list();
  assert.deepEqual(Object.keys(l).sort(), ["component", "counts", "include", "rows"]);
  const q = source("src/insights/queries.ts");
  const fn = q.slice(q.indexOf("export async function autobuildList("), q.indexOf("async function itemsWithoutRecipe("));
  assert.ok(fn.length > 0);
  assert.doesNotMatch(fn, /reduce\(|SUM\(/, "the AutoBuild answer sums nothing");
});

/* ---------- reuse, not new figures (B1, B5) ---------- */

test("the AutoBuild list and Products & BOM read one set of rows; productsList is unchanged but for where its rows come from", () => {
  const q = source("src/insights/queries.ts");
  const products = q.slice(q.indexOf("export async function productsList("), q.indexOf("async function productRows("));
  assert.match(products, /await productRows\(win\)/);
  const rows = q.slice(q.indexOf("async function productRows("), q.indexOf("export async function autobuildList("));
  // The figures are worked out where they always were: one-level MIN in SQL, deep with deepBuildable.
  assert.match(rows, /MIN\(FLOOR\(GREATEST\(COALESCE\(cp\.free_stock,0\), 0\) \/ NULLIF\(b\.qty_per,0\)\)\)::float8 AS buildable/);
  assert.match(rows, /buildable_deep: Math\.max\(deep, Number\(r\.buildable \?\? 0\)\)/);
  assert.match(rows, /ORDER BY sold_window DESC NULLS LAST/);
  const ab = q.slice(q.indexOf("export async function autobuildList("), q.indexOf("async function itemsWithoutRecipe("));
  assert.match(ab, /productRows\(win\)/);
  assert.doesNotMatch(ab, /deepBuildable|FLOOR\(/, "no second calculation");
});

test("item pages: recipe and usedInAll are added beside components, componentTree and whereUsed, which stay as they were", () => {
  const q = source("src/insights/queries.ts");
  const detail = q.slice(q.indexOf("export async function itemDetail("), q.indexOf("export async function productsList("));
  for (const key of ["components: rels.components,", "componentTree: tree,", "whereUsed: rels.whereUsed,", "buildability,", "recipe,", "usedInAll,"]) {
    assert.ok(detail.includes(key), key);
  }
  // A failure costs the addition, never the page.
  assert.match(detail, /itemRecipeBlock\(uid, win\.asAt, [^\n]*\)\.catch\(/);
  assert.match(detail, /itemUsedInAll\(uid\)\.catch\(/);
  // relationshipRows and explodeBom keep their joins: the existing panels are unchanged.
  const rels = q.slice(q.indexOf("async function relationshipRows("), q.indexOf("export async function relationships("));
  assert.match(rels, /JOIN myob_items i ON i\.uid = b\.component_uid/);
});

test("the AutoBuild module reads where components are only through the location module, and writes nothing", () => {
  const ab = source("src/insights/autobuild.ts");
  assert.match(ab, /import \{ locationIndex, summaryForItem, type LocationIndex, type LocationSummaryForItem \} from "\.\/locations\.js";/);
  assert.doesNotMatch(ab, /default_sell_location_uid|location_details/i);
  assert.doesNotMatch(ab, /\b(INSERT|UPDATE|DELETE)\b/, "read only");
  assert.match(ab, /raw->'BillOfMaterials'/, "MYOB's recipe as stored with the item");
  // One depth cap, shared with the item page's structure.
  const q = source("src/insights/queries.ts");
  assert.doesNotMatch(q, /const BOM_MAX_DEPTH = /);
  assert.match(q, /WHERE t\.depth < \$\{BOM_MAX_DEPTH\}/);
});

test("GET /autobuild is Inventory's, read only, and passes the window through", () => {
  const r = source("src/routes/insights.ts");
  assert.match(r, /insightsRouter\.get\("\/autobuild", can\("inventory"\), async \(req, res\) => \{\n  if \(!requireDb\(res\)\) return;/);
  const body = r.slice(r.indexOf('insightsRouter.get("/autobuild"'), r.indexOf('insightsRouter.get("/facets"'));
  assert.match(body, /\.\.\.windowParams\(req\)/);
  assert.match(body, /include: typeof req\.query\.include === "string"/);
  // Products & BOM keeps its own tick, and its import.
  assert.match(r, /insightsRouter\.get\("\/products", can\("products"\)/);
  assert.match(r, /insightsRouter\.post\("\/bom\/import", can\("products"\)/);
});

/* ---------- review fixes (6 Dec 2026) ---------- */

test("one rule for an incomplete recipe: any line naming a component missing from MYOB's item list, as the list counts it", () => {
  // An MYOB recipe whose only problem is a line seen in builds that names an item MYOB no longer lists.
  const r = buildItemRecipe({
    stored: [stored("a", 1)],
    myobRaw: parseMyobRecipe({ Quantity: 1, Items: [bomLine("a", "A", 1)] }, "p"),
    effective: [eff("a"), eff("ghost", { source: "derived", buildCount: 2, known: false, number: null, name: null, isActive: null, isInventoried: null, freeStock: null })],
    locationOf: () => where(10),
  })!;
  assert.equal(r.incomplete, true);
  const ghost = r.lines.find((l) => l.componentUid === "ghost")!;
  assert.equal(ghost.counts, false, "a missing component's line is not counted as if it were fine");
  assert.equal(r.lines.find((l) => l.componentUid === "a")!.counts, true);
  // The list's own rule: missing counts every line, MYOB's or the dashboard's.
  const q = source("src/insights/autobuild.ts");
  assert.match(q, /comp AS \(\n\s*SELECT parent_uid, component_uid FROM myob_item_bom\n\s*UNION\n\s*SELECT parent_uid, component_uid FROM effective_bom\n\s*\)/);
});

test("a line with no quantity is in the recipe but not counted; a batch of 0 is one", () => {
  const r = buildItemRecipe({
    stored: [stored("a", 2, 0), stored("z", 0, 0)],
    myobRaw: parseMyobRecipe({ Quantity: 0, Items: [bomLine("a", "A", 2), bomLine("z", "Z", 0)] }, "p"),
    effective: [eff("a", { qtyPer: 2 }), eff("z", { qtyPer: 0 })],
    locationOf: noLocation,
  })!;
  assert.equal(r.makes, 1, "never 'Makes 0'");
  assert.deepEqual(r.lines.map((l) => [l.componentUid, l.counts, l.builds]), [["a", true, 50], ["z", false, null]]);
  assert.match(source("src/insights/autobuild.ts"), /COALESCE\(NULLIF\(GREATEST\(MAX\(b\.build_qty\), 0\), 0\), 1\)::float8 AS makes/, "the list's batch follows the same rule");
});

test("a line seen in builds carries its confidence; the page says when location figures could not be read", () => {
  const r = buildItemRecipe({
    stored: [],
    myobRaw: null,
    effective: [eff("a", { source: "derived", buildCount: 2, confidence: 0.6667 })],
    locationOf: noLocation,
    locationsRead: false,
  })!;
  assert.equal(r.lines[0].confidence, 0.6667);
  assert.equal(r.locationsRead, false);
  assert.equal(buildItemRecipe({ stored: [], myobRaw: null, effective: [eff("a", { source: "derived" })], locationOf: noLocation })!.locationsRead, true);
});

test("Products & BOM's row is read as it is, for the list's figures and buying policy", () => {
  assert.deepEqual(
    productFiguresOf({ buildable: 4196, buildable_deep: 4196, sub_assembly_count: 0, kit_form: "buy_allowed", kit_overridden: true, stock_free: 11800 }),
    { buildable: 4196, buildableDeep: 4196, subAssemblies: 0, form: "buy_allowed", overridden: true },
  );
  assert.deepEqual(productFiguresOf({ buildable: null, buildable_deep: 0 }), { buildable: null, buildableDeep: 0, subAssemblies: 0, form: null, overridden: false });
  assert.match(source("src/insights/queries.ts"), /rows\.map\(\(r\) => \[String\(r\.parent_uid\), productFiguresOf\(r\)\]\)/);
});

test("Used in at every level and the component search walk every line of the dashboard's recipe, as the Inventory count does", () => {
  const ab = source("src/insights/autobuild.ts");
  assert.match(ab, /SELECT parent_uid, component_uid FROM effective_bom`/, "every line, quantity or not (kits.ts keeps only quantities above 0)");
  assert.match(ab, /const found = ancestorsOf\(uid, await readParentsOf\(\)\);/);
  const q = source("src/insights/queries.ts");
  const fn = q.slice(q.indexOf("export async function autobuildList("), q.indexOf("async function itemsWithoutRecipe("));
  assert.match(fn, /readParentsOf\(\)/);
  assert.doesNotMatch(fn, /graph\.parentsOf/);
});

test("the recipe import preview checks MYOB's own lines first, and a search for an item no counted recipe uses says so", () => {
  const q = readFileSync(join(ROOT, "src/insights/queries.ts"), "utf8");
  const imp = q.slice(q.indexOf("export async function bomImport"), q.indexOf("export async function bomImport") + 9000);
  assert.match(imp, /FROM myob_item_bom/);
  assert.match(imp, /\} else if \(myobPairs\.has\(pairKey\)\) \{\s*res\.action = "override_myob";/);
  assert.ok(imp.indexOf("myobPairs.has(pairKey)") < imp.indexOf("derivedRows.has(pairKey)"), "MYOB's line before the one seen in builds");
  const list = q.slice(q.indexOf("export async function autobuildList"), q.indexOf("export async function autobuildList") + 2500);
  assert.match(list, /inAnyRecipe: false/);
  assert.match(list, /r\.rows\.some\(\(row\) => recipeParents\.has\(String\(row\.uid\)\)\)/, "codes that differ only in case: a kit with this code wins");
  const ab = readFileSync(join(ROOT, "src/insights/autobuild.ts"), "utf8");
  assert.match(ab, /ORDER BY b\.component_uid, b\.synced_at DESC/, "one code per missing component, the latest MYOB sent");
});

test("a search for a kit's own code (the AutoBuild tag on its page) never says no AutoBuild uses it", () => {
  const q = readFileSync(join(ROOT, "src/insights/queries.ts"), "utf8");
  const list = q.slice(q.indexOf("export async function autobuildList"), q.indexOf("export async function autobuildList") + 2500);
  assert.match(list, /const recipeParents = new Set\(parents\.map\(\(p\) => p\.uid\)\);/);
  assert.match(list, /if \(it\) list\.component = \{/);
});

/* ---------- 1.23: an item MYOB has a recipe for counts only MYOB's lines and Allied's ---------- */

test("the dashboard's recipe leaves out lines seen in builds on an item MYOB has a recipe for, and only those", () => {
  const schema = source("src/sync/schema.ts");
  const view = schema.slice(schema.indexOf("`CREATE OR REPLACE VIEW effective_bom AS"), schema.indexOf("CASE source WHEN 'user' THEN 0 WHEN 'myob' THEN 1 ELSE 2 END`"));
  assert.match(view, /FROM platform_bom pb\n\s*WHERE pb\.source <> 'derived'\n\s*OR NOT EXISTS \(SELECT 1 FROM myob_item_bom m WHERE m\.parent_uid = pb\.parent_uid\)\n\s*UNION ALL/);
  // Columns unchanged, so a 1.22 boot (CREATE OR REPLACE with the old body) puts it back, and kit_form still reads it.
  assert.match(view, /SELECT DISTINCT ON \(parent_uid, component_uid\)\n\s*parent_uid, component_uid, source, qty_per, build_count,\n\s*last_observed, confidence, updated_at/);
  assert.match(schema, /CASE source WHEN 'user' THEN 0 WHEN 'myob' THEN 1 ELSE 2 END`/, "user, then MYOB, then derived, as before");
});

test("a line seen in builds but not counted is shown, faded, with its builds; it doesn't make the recipe incomplete", () => {
  // BP24100G on the 5 Dec copy: MYOB lists the bolt and WR24443G; builds also used WR24503G (12 builds).
  const r = buildItemRecipe({
    stored: [stored("bolt", 4), stored("wr44", 8)],
    myobRaw: parseMyobRecipe({ Quantity: 1, Items: [bomLine("bolt", "BN24100G", 4), bomLine("wr44", "WR24443G", 8)] }, "bp"),
    effective: [
      eff("bolt", { qtyPer: 4 }),
      eff("wr44", { qtyPer: 8 }),
      // No longer in effective_bom: qtyPer null, seen in builds filled.
      eff("wr50", { qtyPer: null, source: null, number: "WR24503G", seenQtyPer: 8, seenBuildCount: 12, seenConfidence: 1, freeStock: 16 }),
      eff("ghost", { qtyPer: null, source: null, known: false, number: null, isActive: null, isInventoried: null, freeStock: null, seenQtyPer: 1, seenBuildCount: 1 }),
      // An Allied line still counts.
      eff("cap", { source: "user", qtyPer: 1 }),
    ],
    locationOf: () => where(10),
  })!;
  const by = new Map([...r.lines, ...r.notCountedLines].map((l) => [l.componentUid, l]));
  const wr50 = by.get("wr50")!;
  assert.deepEqual([wr50.kind, wr50.counts, wr50.qtyPer, wr50.seenQtyPer, wr50.buildCount, wr50.confidence, wr50.builds], ["seen_in_builds", false, null, 8, 12, 1, null]);
  assert.equal(by.get("cap")!.counts, true);
  assert.equal(r.extraLines, 1, "only the Allied line is an extra the dashboard counts");
  assert.equal(r.seenNotCounted, 2);
  assert.equal(r.incomplete, false, "a missing component on a line that doesn't count doesn't make the recipe incomplete");
  // The recipe's lines are what they were in 1.22; the ones shown but not counted are kept apart, so a 1.22 tab never draws them.
  assert.deepEqual(r.lines.map((l) => l.componentUid), ["bolt", "wr44", "cap"]);
  assert.deepEqual(r.notCountedLines.map((l) => l.componentUid), ["wr50", "ghost"]);
  // A kit with no MYOB recipe keeps counting what builds used: nothing there is "not counted".
  const builds = buildItemRecipe({ stored: [], myobRaw: null, effective: [eff("a", { source: "derived", seenQtyPer: 1, seenBuildCount: 3 })], locationOf: noLocation })!;
  assert.deepEqual([builds.lines[0].counts, builds.seenNotCounted, builds.lines[0].seenQtyPer, builds.notCountedLines], [true, 0, null, []]);
});

test("the list says how many lines are shown but not counted, on MYOB recipes only", () => {
  const l = assembleAutobuildList({
    parents: [parent("k", { seenLines: 2 }), parent("b", { myobLines: 0, makes: null, seenLines: 3 })],
    figures: new Map(),
    locationOf: () => null,
    include: parseInclude("all"),
    items: new Map(),
    parentsOf: new Map(),
  });
  assert.deepEqual(l.rows.map((r) => [r.uid, r.seenLines]), [["k", 2], ["b", 0]]);
  const ab = source("src/insights/autobuild.ts");
  assert.match(ab, /AND NOT EXISTS \(SELECT 1 FROM effective_bom e WHERE e\.parent_uid = d\.parent_uid AND e\.component_uid = d\.component_uid\)/, "the view decides what counts, so the list and the item page agree");
  const q = source("src/insights/queries.ts");
  assert.match(q, /derivedRows\.has\(pairKey\) && myobParents\.has\(r\.parentUid\)/, "the import preview says a line on an MYOB recipe adds a counted line, not that it overrides one");
});

test("1.23: item pages add seenNotCountedIn, the MYOB-recipe kits whose builds used the item but don't count it", () => {
  const q = readFileSync(join(ROOT, "src/insights/queries.ts"), "utf8");
  const ab = readFileSync(join(ROOT, "src/insights/autobuild.ts"), "utf8");
  assert.match(q, /\n\s+seenNotCountedIn,\n\s+potentialParents/, "an added key beside recipe and usedInAll");
  assert.match(q, /itemSeenNotCountedIn\(uid\)\.catch\(/, "a failure costs the addition, never the page");
  const fn = ab.slice(ab.indexOf("export async function itemSeenNotCountedIn"), ab.indexOf("export async function itemUsedInAll"));
  assert.match(fn, /d\.source = 'derived'/);
  assert.match(fn, /EXISTS \(SELECT 1 FROM myob_item_bom m WHERE m\.parent_uid = d\.parent_uid\)/);
  assert.match(fn, /NOT EXISTS \(SELECT 1 FROM effective_bom e WHERE e\.parent_uid = d\.parent_uid AND e\.component_uid = d\.component_uid\)/,
    "only lines the dashboard's recipe leaves out, so a 1.22 view (which counts them) gives none");
});

test("1.23: a kit that still reaches the part through a sub-assembly is not named as 'not counted there'", () => {
  const ab = readFileSync(join(ROOT, "src/insights/autobuild.ts"), "utf8");
  const fn = ab.slice(ab.indexOf("export async function itemSeenNotCountedIn"), ab.indexOf("export async function itemUsedInAll"));
  // 1THR16G on the 8 Dec copy: SBKIT16510G's builds used it as a line of its own (not counted), and it counts there through SB16510G.
  assert.match(fn, /const reached = new Set\(ancestorsOf\(uid, await readParentsOf\(\)\)\.map\(\(a\) => a\.uid\)\);/);
  assert.match(fn, /\.filter\(\(row\) => !reached\.has\(String\(row\.uid\)\)\)/);
  const parentsOf = new Map([["1thr", [{ parentUid: "sb16510g" }]], ["sb16510g", [{ parentUid: "sbkit16510g" }]]]);
  assert.ok(ancestorsOf("1thr", parentsOf).some((a) => a.uid === "sbkit16510g"), "the walk the filter uses reaches the kit through the sub-assembly");
});
