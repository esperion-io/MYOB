/**
 * AutoBuild (1.22, plan Part B), in the browser: the words the dashboard puts
 * on MYOB's recipes (public/autobuild.js), and how dashboard.js uses them.
 * A recipe line not in MYOB's recipe is never shown as if it were; a missing
 * location figure is never shown as 0; an incomplete recipe never gets a
 * buildable figure; buildable is never added up.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore: a plain browser module, with no types
import * as A from "../public/autobuild.js";

const ROOT = join(import.meta.dirname, "..");
const dashboard = readFileSync(join(ROOT, "public/dashboard.js"), "utf8");
const html = readFileSync(join(ROOT, "public/dashboard.html"), "utf8");
const css = readFileSync(join(ROOT, "public/dashboard.css"), "utf8");
const fmt = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-NZ", { maximumFractionDigits: 1 }));

const def = (code: string, qty: number | null, name: string | null = null) => ({ uid: code.toLowerCase(), code, name, qty, isDefault: true, isReceiveDefault: false });
const at = (code: string, qty: number | null, extra: Record<string, unknown> = {}) => ({ uid: code.toLowerCase(), code, name: null, qty, isDefault: false, isReceiveDefault: false, ...extra });
const summary = (linked: Record<string, unknown>[], status = "rows") => {
  const d = linked.find((l) => l.isDefault) as Record<string, unknown> | undefined;
  return {
    defaultUid: d?.uid ?? null,
    defaultCode: d?.code ?? null,
    defaultName: d?.name ?? null,
    defaultQty: d?.qty ?? null,
    more: linked.filter((l) => !l.isDefault).length,
    linked,
    status,
  };
};

test("recipe quantities keep four decimals, so a stud's share of a rod isn't rounded away", () => {
  assert.equal(A.recipeQty(1 / 11), "0.0909");
  assert.equal(A.recipeQty(2), "2");
  assert.equal(A.recipeQty(1234.5), "1,234.5");
  assert.equal(A.recipeQty(null), "—");
  assert.equal(A.recipeQty(Number.NaN), "—");
});

test("MYOB's recipe in MYOB's form: Makes 11 · uses 1 × 3THR20G (B2(b))", () => {
  assert.equal(A.makesText(11), "Makes 11");
  assert.equal(A.makesText(null), "");
  assert.equal(A.myobFormText(11, [{ inMyob: true, myobQty: 1, number: "3THR20G" }]), "Makes 11 · uses 1 × 3THR20G");
  const lines = [
    { inMyob: true, myobQty: 2, number: "B1665S16" },
    { inMyob: false, myobQty: null, number: "WR24503G" },
    { inMyob: true, myobQty: 2, number: "N16S16" },
    { inMyob: true, myobQty: 4, number: "WR16506G" },
    { inMyob: true, myobQty: 1, number: "CAP" },
    { inMyob: true, myobQty: 1, number: "PIN" },
  ];
  assert.equal(A.myobFormText(1, lines), "Makes 1 · uses 2 × B1665S16, 2 × N16S16, 4 × WR16506G, 1 × CAP and 1 more", "MYOB's lines only");
  assert.equal(A.myobFormText(null, lines), "", "no MYOB batch, no MYOB form");
  assert.equal(A.myobFormText(1, [{ inMyob: false, myobQty: null, number: "X" }]), "");
});

test("where a line comes from, honestly labelled (B4)", () => {
  assert.equal(A.lineSource({ kind: "myob" }, "myob").label, "MYOB recipe");
  assert.equal(A.lineSource({ kind: "allied_replaces", qtyPer: 3, myobQtyPer: 2 }, "myob").label, "Allied 3 · MYOB 2", "both quantities");
  assert.equal(A.lineSource({ kind: "allied_added" }, "myob").label, "Added by Allied");
  assert.equal(A.lineSource({ kind: "seen_in_builds", buildCount: 4 }, "myob").label, "Not in MYOB's recipe · seen in 4 builds");
  assert.equal(A.lineSource({ kind: "seen_in_builds", buildCount: 1 }, "myob").label, "Not in MYOB's recipe · seen in 1 build");
  // Without an MYOB recipe there is nothing to be "not in".
  assert.equal(A.lineSource({ kind: "seen_in_builds", buildCount: 12 }, "builds").label, "Seen in 12 builds");
  assert.equal(A.lineSource({ kind: "allied_added" }, "allied").label, "Allied-entered");
  assert.equal(A.lineSource({ kind: "seen_in_builds", buildCount: 4 }, "myob").tone, "warn");
});

test("every MYOB line shows, with what is wrong with it in MYOB's words (B2(d)), and a repeat says so", () => {
  assert.deepEqual(A.componentFlagWords(["missing"]), ["not found in MYOB"]);
  assert.deepEqual(A.componentFlagWords(["inactive", "not_stocked"]), ["inactive in MYOB", "not a stocked item"]);
  assert.deepEqual(A.componentFlagWords([]), []);
  assert.equal(
    A.repeatText({ myobQtys: [8, 6] }),
    "MYOB's recipe lists this twice (8 and 6 per batch); the dashboard counts the first line only (8).",
  );
  assert.match(A.repeatText({ myobQtys: [1, 2, 3] }), /^MYOB's recipe lists this 3 times/);
  assert.equal(A.repeatText({ myobQtys: [8] }), "");
});

test("a component's location cell follows A2's rules: empty is empty, not known is never 0 (B2(c))", () => {
  assert.deepEqual(A.componentLocationModel(summary([def("BC2", 1200), at("BH5", 500)]), fmt), {
    main: "BC2: 1,200", more: 1, title: "Default BC2: 1,200\nBH5: 500", tone: "", noDefault: false,
  });
  assert.equal(A.componentLocationModel(summary([def("BC2", 0)]), fmt).main, "BC2: empty");
  assert.equal(A.componentLocationModel(summary([def("BC2", null)], "missing"), fmt).main, "BC2: not known");
  assert.equal(A.componentLocationModel(summary([def("BC2", -30)]), fmt).tone, "neg");
  assert.equal(A.componentLocationModel(summary([def("location", 0, "Primary Location")]), fmt).main, "Primary Location: empty", "MYOB's name for a named location");
  // No default: the first linked location, marked.
  const none = A.componentLocationModel(summary([at("AB2", 40), at("AB3", 5)]), fmt);
  assert.deepEqual([none.main, none.more, none.noDefault], ["AB2: 40", 1, true]);
  assert.equal(A.componentLocationModel(summary([], "missing"), fmt).main, "location data missing");
  assert.equal(A.componentLocationModel(summary([], "held_nowhere"), fmt).main, "none");
  assert.equal(A.componentLocationModel(null, fmt).main, "—", "not in MYOB's item list");
});

test("the default-location note is neutral: it says where the stock is, never to move it (Q12)", () => {
  const line = (linked: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
    defaultShort: true, stockElsewhere: true, batchNeed: 11, location: summary(linked), ...extra,
  });
  assert.equal(
    A.batchNoteText(line([def("BC2", 0), at("BH5", 500)]), fmt),
    "Default BC2: empty · BH5: 500. One MYOB batch takes 11. Check where the build will draw from.",
  );
  // Nothing anywhere else: no note (Builds already reads 0), whatever the flags say.
  assert.equal(A.batchNoteText(line([def("BC2", 4)], { stockElsewhere: false }), fmt), "");
  assert.equal(A.batchNoteText(line([def("BC2", 4), at("BH5", 0)]), fmt), "", "an empty location is not stock elsewhere");
  // Most stock first, three at most; a receive default holding nothing is not listed.
  const many = A.batchNoteText(line([def("BC2", 0), at("A1", 5), at("A2", 50), at("A3", 20), at("A4", 1), at("R", 0, { isReceiveDefault: true })]), fmt);
  assert.equal(many, "Default BC2: empty · A2: 50 · A3: 20 · A1: 5 · 1 more. One MYOB batch takes 11. Check where the build will draw from.");
  assert.doesNotMatch(many, /move/i);
  assert.equal(A.batchNoteText(line([def("BC2", 0), at("BH5", 500)], { defaultShort: false }), fmt), "", "only when the server flags it");
  assert.equal(A.batchNoteText({ defaultShort: true, batchNeed: 11, location: null }, fmt), "");
});

test("used in at every level, with the way there (B2(e)); a component search says how each kit uses it (B3)", () => {
  assert.equal(A.usedInPathText({ depth: 1, via: [], number: "BP16100G" }), "directly");
  assert.equal(A.usedInPathText({ depth: 2, via: [{ uid: "bp", number: "BP16100G" }], number: "DS16" }), "in BP16100G, which is in DS16");
  assert.equal(
    A.usedInPathText({ depth: 3, via: [{ uid: "a", number: "A" }, { uid: "b", number: "B" }], number: "C" }),
    "in A, which is in B, which is in C",
  );
  assert.equal(A.componentMatchText({ by: "component", depth: 1, via: [] }, "N12S16"), "uses N12S16 directly");
  assert.equal(A.componentMatchText({ by: "component", depth: 2, via: [{ uid: "p", number: "BP16100G" }] }, "BN16100G"), "uses BN16100G in BP16100G");
  assert.equal(A.componentMatchText({ by: "item" }, "N12S16"), "");
  assert.equal(A.componentMatchText(null, "N12S16"), "");
});

test("an incomplete recipe has no buildable figure, whatever was sent", () => {
  assert.equal(A.buildableText(9, { incomplete: true }, fmt), "—");
  assert.equal(A.buildableText(null, { incomplete: false }, fmt), "—");
  assert.equal(A.buildableText(1500, { incomplete: false }, fmt), "1,500");
});

test("the table sorts by any column, empty figures last either way, ties by item code", () => {
  const rows = [
    { uid: "1", number: "KIT10", buildable: 5, buildableDeep: 5, incomplete: false, makes: 1, components: 2, subAssemblies: 0, freeStock: 3, policy: { form: "made_here", overridden: false }, location: { defaultCode: "BC2", defaultName: null } },
    { uid: "2", number: "KIT2", buildable: 50, buildableDeep: 60, incomplete: false, makes: 11, components: 3, subAssemblies: 1, freeStock: -2, policy: { form: "buy_allowed", overridden: true }, location: { defaultCode: null } },
    { uid: "3", number: "KIT1", buildable: 9, buildableDeep: 9, incomplete: true, makes: null, components: 1, subAssemblies: 0, freeStock: null, policy: null, location: null },
    { uid: "4", number: "KIT3", buildable: 5, buildableDeep: 7, incomplete: false, makes: 1, components: 2, subAssemblies: 0, freeStock: 0, policy: { form: "made_here", overridden: false }, location: { defaultCode: "AA1", defaultName: null } },
  ];
  const order = (key: string, dir?: string) => A.sortAutobuildRows(rows, key, dir).map((r: { number: string }) => r.number);
  assert.deepEqual(order("item"), ["KIT1", "KIT2", "KIT3", "KIT10"], "natural order: KIT2 before KIT10");
  assert.deepEqual(order("buildable"), ["KIT2", "KIT3", "KIT10", "KIT1"], "highest first; an incomplete recipe last, never sorted as 9");
  assert.deepEqual(order("buildable", "asc"), ["KIT3", "KIT10", "KIT2", "KIT1"], "still last the other way");
  assert.deepEqual(order("deep"), ["KIT2", "KIT3", "KIT10", "KIT1"]);
  assert.deepEqual(order("free", "asc"), ["KIT2", "KIT3", "KIT10", "KIT1"]);
  assert.deepEqual(order("location"), ["KIT3", "KIT10", "KIT1", "KIT2"], "no default location last, those two by item code");
  assert.deepEqual(order("makes"), ["KIT2", "KIT3", "KIT10", "KIT1"]);
  assert.deepEqual(order("nonsense"), order("item"), "an unknown column sorts by item");
  assert.deepEqual(rows.map((r) => r.number), ["KIT10", "KIT2", "KIT1", "KIT3"], "the rows given are left as they were");
  for (const key of Object.keys(A.AUTOBUILD_SORTS)) assert.ok(["asc", "desc"].includes(A.AUTOBUILD_SORTS[key].dir), key);
});

test("the page's address carries its search and filter, and drops what it doesn't know", () => {
  assert.equal(A.autobuildHashFor({}), "#/autobuild");
  assert.equal(A.autobuildHashFor({ q: " N12S16 ", include: ["builds", "allied", "nope"] }), "#/autobuild?q=N12S16&include=builds%2Callied");
  assert.deepEqual(A.parseAutobuildQuery("q=N12S16&include=builds%2Callied"), { q: "N12S16", include: ["builds", "allied"] });
  assert.deepEqual(A.parseAutobuildQuery("include=builds,builds,myob,x"), { q: "", include: ["builds"] });
  assert.deepEqual(A.parseAutobuildQuery(undefined), { q: "", include: [] });
  assert.deepEqual(A.AUTOBUILD_EXTRA_KINDS.map((k: { key: string }) => k.key), ["builds", "allied"]);
});

/* ---------- how dashboard.js uses them ---------- */

const fnBody = (name: string) => {
  const at = dashboard.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  const next = dashboard.slice(at + 10).search(/\n(?:async )?function |\n\/\* -{5,}/);
  return dashboard.slice(at, next < 0 ? undefined : at + 10 + next);
};

test("the AutoBuild page: a link for everyone with Inventory, under the date controls, read only", () => {
  assert.match(html, /<a href="#\/locations" data-route="locations">Locations<\/a>\n\s*<a href="#\/autobuild" data-route="autobuild">AutoBuild<\/a>/);
  assert.match(dashboard, /autobuild: \(\) => renderAutobuild\(query\),/);
  assert.match(dashboard, /const VIEWS_USING_WINDOW = new Set\(\[[^\]]*"autobuild",[^\]]*\]\);/);
  const page = fnBody("renderAutobuild") + fnBody("loadAutobuildTable") + fnBody("drawAutobuildTable");
  assert.match(page, /\/api\/insights\/autobuild/);
  assert.match(page, /withWindow\(/, "free stock and buildable at the selected date");
  assert.doesNotMatch(page, /method:\s*"(POST|PUT|DELETE)"|bom\/import|data-add-bom|kit-form/, "no edits and no import on this page");
  assert.doesNotMatch(page, /reduce\(/, "nothing added up");
  assert.match(page, /seq !== abSeq/, "an old answer never replaces a newer search");
  // State is declared above the boot block, like prodState.
  assert.ok(dashboard.indexOf("const abState = ") < dashboard.indexOf("initWindowControls();\nroute();"), "abState before boot");
});

test("the item page: the badge, the recipe panel when the server sends one, the old panel otherwise", () => {
  const item = fnBody("renderItem");
  assert.match(item, /\$\{autobuildBadgeHtml\(d\)\}/);
  assert.match(item, /\$\{d\.recipe \? recipePanelHtml\(d, i\) : componentsPanelBodyHtml\(d, i\)\}/);
  assert.match(item, /\$\{usedInPanelHtml\(d\)\}/);
  assert.match(item, /wireUsedInLevels\(\);/);
  const badge = fnBody("autobuildBadgeHtml");
  assert.match(badge, /d\.recipe\?\.kind !== "myob"/, "the badge is for MYOB recipes only");
  assert.match(badge, /viewAllowed\("autobuild", session\?\.can\)/, "a link only for someone who may open the page");
  const recipe = fnBody("recipePanelHtml");
  assert.match(recipe, /from free stock across all locations, using the dashboard's recipe/);
  assert.match(recipe, /buildabilityHtml\(d\.buildability\)/, "the same buildable figures as before");
  assert.match(recipe, /fullStructureHtml\(d, i, recipeQty, r\.structureLocations \?\? null\)/, "the full structure stays, its quantities in the recipe's format");
  assert.match(fnBody("componentsPanelBodyHtml"), /fullStructureHtml\(d, i\)/, "and as before on the old panel");
  const old = fnBody("componentsPanelBodyHtml");
  assert.match(old, /sourceBadge\(c\.source, c\.confidence, c\.build_count, c\.shadowed_derived_qty, c\.shadowed_build_count\)/);
  const used = fnBody("usedInPanelHtml");
  assert.match(used, /Array\.isArray\(d\.usedInAll\) \? d\.usedInAll : \[\]/, "a server from before 1.22 sends none");
  assert.match(used, /also a component/, "the direct list as it was");
});

test("Products & BOM names MYOB's recipe first, and labels an MYOB recipe as one", () => {
  assert.match(dashboard, /The recipe is MYOB's own AutoBuild recipe \(its Bill of\n\s*Materials\) where MYOB has one/);
  assert.doesNotMatch(dashboard, /Relationships are derived from MYOB build\n\s*transactions \(with confidence\) or entered by Allied staff/);
  const cell = fnBody("productRecipeSourceCell");
  assert.match(cell, /p\.has_myob_rows/);
  assert.match(cell, /RECIPE_KIND_LABEL\.myob/, "the item page's own words: AutoBuild (MYOB recipe)");
  assert.equal(A.RECIPE_KIND_LABEL.myob, "AutoBuild (MYOB recipe)");
});

test("the AutoBuild styles are there", () => {
  for (const sel of [".ab-list .ab-how", ".recipe-head", ".recipe-table tr.recipe-note td", ".used-in-switch"]) assert.ok(css.includes(sel), sel);
});

/* ---------- review fixes (6 Dec 2026) ---------- */

test("MYOB's form lists a repeated component as MYOB does, once per line", () => {
  assert.equal(
    A.myobFormText(1, [{ inMyob: true, myobQty: 2, myobQtys: [2], number: "BN825G" }, { inMyob: true, myobQty: 14, myobQtys: [8, 6], number: "4" }]),
    "Makes 1 · uses 2 × BN825G, 8 × 4, 6 × 4",
  );
});

test("a line seen in builds keeps its confidence, and an Allied row says what it replaced, on hover", () => {
  assert.match(A.lineSource({ kind: "seen_in_builds", buildCount: 2, confidence: 0.6667 }, "builds").title, /Confidence 67%/);
  assert.match(A.lineSource({ kind: "seen_in_builds", buildCount: 2, confidence: 1 }, "myob").title, /Confidence 100%/);
  assert.match(A.lineSource({ kind: "allied_added", shadowedDerivedQty: 1.5, shadowedBuildCount: 3 }, "builds").title, /replaces 1\.5 per item seen in builds \(3 builds\)/);
  assert.doesNotMatch(A.lineSource({ kind: "allied_added" }, "myob").title, /replaces/);
});

test("no location: missing from MYOB, or figures that couldn't be read, are told apart", () => {
  assert.match(A.componentLocationModel(null, fmt, { missing: true }).title, /Not in MYOB's item list/);
  assert.match(A.componentLocationModel(null, fmt, { unavailable: true }).title, /could not be read/);
  assert.doesNotMatch(A.componentLocationModel(null, fmt, { unavailable: true }).title, /item list/);
});

test("the item page: an incomplete recipe shows no buildable figure; a note sits with its row; a failed search says so", () => {
  const recipe = fnBody("recipePanelHtml");
  assert.match(recipe, /r\.incomplete\n\s*\? '<p class="hint">Buildable: <strong>—<\/strong> \(incomplete recipe\)/);
  assert.match(recipe, /batchNoteText\(l, recipeQty\)/, "the note's quantities in the recipe's own format");
  assert.match(recipe, /"has-note"/);
  assert.match(css, /\.recipe-table tr\.has-note td \{ border-bottom: none; \}/);
  const load = fnBody("loadAutobuildTable");
  assert.match(load, /catch \(err\) \{[\s\S]*if \(seq !== abSeq/, "only the newest request reports a failure");
  assert.match(load, /could not be loaded/);
  const draw = fnBody("drawAutobuildTable");
  assert.match(draw, /const uses = comp \? comp\.direct \+ comp\.through : 0;[\s\S]*uses === 0\s*\?\s*`no AutoBuild listed uses it/, "never 'used in 0 … all directly'");
  // One label for an item with an MYOB recipe, wherever the item as a whole is named.
  assert.match(fnBody("usedInPanelHtml"), /RECIPE_KIND_LABEL\.myob/);
  assert.match(fnBody("productRecipeSourceCell"), /RECIPE_KIND_LABEL\.myob/);
});

test("a two-level kit shows each component's default location at every level (B2 acceptance)", () => {
  assert.match(fnBody("recipePanelHtml"), /fullStructureHtml\(d, i, recipeQty, r\.structureLocations \?\? null\)/);
  const full = fnBody("fullStructureHtml");
  assert.match(full, /componentLocationHtml\(locations\[t\.component_uid\] \?\? null\)/);
  assert.match(full, /where \? "<th>Default location<\/th>" : ""/, "the old panel, with no locations, is drawn as before");
  const q = readFileSync(join(ROOT, "src/insights/queries.ts"), "utf8");
  assert.match(q, /itemRecipeBlock\(uid, win\.asAt, buildability\?\.multiLevel \? tree\.map\(\(r\) => String\(r\.component_uid\)\) : \[\]\)/);
});

test("one label per concept: a line or kit known from builds says so the same way everywhere", () => {
  const badge = fnBody("sourceBadge");
  assert.match(badge, /Seen in \$\{n\} build\$\{n === 1 \? "" : "s"\}/, "Used in and the old Components panel");
  assert.doesNotMatch(badge, /Derived · /);
  assert.match(badge, /replaces \$\{qty\(shadowedQty\)\} seen in builds/);
  const cell = fnBody("productRecipeSourceCell");
  assert.match(cell, /RECIPE_KIND_LABEL\.builds/);
  assert.match(cell, /RECIPE_KIND_LABEL\.allied/);
  assert.match(cell, /p\.has_myob_rows === undefined/, "a server from before 1.22 still gets the old words");
  // The buying-policy column carries the glossary's name for it, as on Products & BOM.
  assert.match(fnBody("drawAutobuildTable"), /abSortTh\("policy", esc\(TERMS\.kit_form\.label\)/);
  // Products & BOM decides "MYOB recipe" as the AutoBuild page does: from MYOB's recipe itself.
  const q = readFileSync(join(ROOT, "src/insights/queries.ts"), "utf8");
  assert.match(q, /EXISTS \(SELECT 1 FROM myob_item_bom m WHERE m\.parent_uid = p\.parent_uid\) AS has_myob_rows/);
});

test("the ticks and the list summary use the filter's own words, Allied's name as it is spelt", () => {
  assert.deepEqual(A.AUTOBUILD_EXTRA_KINDS.map((k: { tick: string }) => k.tick), ["Also kits seen only in builds", "Also Allied-entered kits"]);
  assert.equal(A.includedKindsText(["myob"]), "");
  assert.equal(A.includedKindsText(["myob", "builds"]), "(with kits seen only in builds)");
  assert.equal(A.includedKindsText(["myob", "allied", "builds"]), "(with kits seen only in builds and Allied-entered kits)");
  assert.equal(A.untickedKindsText(["myob", "builds", "allied"]), "");
  assert.equal(A.untickedKindsText(["myob", "builds"]), "Tick “Also Allied-entered kits” above to include those too.");
  assert.equal(
    A.untickedKindsText(["myob"]),
    "Tick “Also kits seen only in builds” and “Also Allied-entered kits” above to include them too.",
  );
  assert.doesNotMatch(dashboard, /k\.label\.charAt\(0\)\.toLowerCase\(\)/);
  assert.doesNotMatch(dashboard, /RECIPE_KIND_LABEL\[k\]\.toLowerCase\(\)/);
  // A recognised component nothing listed uses is said once, above the list, never with "type a component's code" under it.
  assert.match(dashboard, /no AutoBuild listed uses it/);
  assert.match(dashboard, /comp\s*\n?\s*\?\s*""/);
});

test("Full structure is drawn depth first: each part under its own sub-assembly", () => {
  // As the server sends them: by level, then quantity. BN16100G and WR16343G belong to BP16100G, not FG100P.
  const row = (path: string[], number: string) => ({ path, number, depth: path.length - 1 });
  const sent = [
    row(["set", "bp16100g"], "BP16100G"),
    row(["set", "fg100p"], "FG100P"),
    row(["set", "bp16100g", "wr16343g"], "WR16343G"),
    row(["set", "bp16100g", "bn16100g"], "BN16100G"),
  ];
  assert.deepEqual(A.structureInOrder(sent).map((r: { number: string }) => r.number), ["BP16100G", "WR16343G", "BN16100G", "FG100P"]);
  // The same sub-assembly on two paths keeps each child under its own path.
  const twice = [
    row(["kit", "a"], "A"),
    row(["kit", "x"], "X"),
    row(["kit", "a", "x"], "X"),
    row(["kit", "x", "n"], "N1"),
    row(["kit", "a", "x", "n"], "N2"),
  ];
  assert.deepEqual(A.structureInOrder(twice).map((r: { number: string }) => r.number), ["A", "X", "N2", "X", "N1"]);
  // Rows from an older server (no path), or a tree with a missing link, are kept as sent.
  const old = sent.map(({ number, depth }) => ({ number, depth }));
  assert.deepEqual(A.structureInOrder(old), old);
  const broken = [row(["set", "bp16100g"], "BP16100G"), row(["set", "gone", "n"], "N")];
  assert.deepEqual(A.structureInOrder(broken), broken);
  assert.deepEqual(A.structureInOrder([]), []);
  assert.match(dashboard, /structureInOrder\(d\.componentTree\)/);
});

test("Used in gives MYOB's per-item quantity to four decimals, as the recipe does", () => {
  assert.match(dashboard, /<td class="num">\$\{esc\(recipeQty\(p\.qty_per\)\)\}<\/td>/);
});

test("search messages: a kind with no kits is never suggested; an item in no counted recipe or missing from MYOB says so", () => {
  assert.equal(A.untickedKindsText(["myob"], { myob: 499, builds: 14, allied: 0 }), "Tick “Also kits seen only in builds” above to include those too.");
  assert.equal(A.untickedKindsText(["myob", "builds"], { myob: 499, builds: 14, allied: 0 }), "");
  const draw = fnBody("drawAutobuildTable");
  assert.match(draw, /untickedKindsText\(data\.include, data\.counts\)/);
  assert.match(draw, /comp\.inAnyRecipe === false\s*\?\s*"it isn't in any recipe the dashboard counts, so no AutoBuild uses it\./);
  assert.match(draw, /comp\.known === false \? "" : ` <a href="#\/item\//, "no link to a page that can't open");
  assert.match(draw, /The \$\{uses \? "other " : ""\}item below matches/, "never 'the other 1 item'");
});

test("the recipe import preview names what a saved line replaces: MYOB's quantity, or the one seen in builds", () => {
  const imp = fnBody("runBomImport");
  assert.match(imp, /override_myob: "Replaces MYOB's quantity"/);
});

test("1.23: a line shown but not counted says so, faded, with the quantity builds used", () => {
  const line = { kind: "seen_in_builds", counts: false, seenQtyPer: 8, buildCount: 12, confidence: 1 };
  const src = A.lineSource(line, "myob");
  assert.equal(src.label, "Not counted · seen in 12 builds");
  assert.match(src.title, /8 per item/);
  assert.match(src.title, /counts only MYOB's recipe/);
  // A 1.22 server's line (counted) keeps its 1.22 words.
  assert.equal(A.lineSource({ kind: "seen_in_builds", counts: true, buildCount: 12 }, "myob").label, "Not in MYOB's recipe · seen in 12 builds");
  const recipe = fnBody("recipePanelHtml");
  assert.match(recipe, /r\.seenNotCounted/);
  assert.match(recipe, /For an item MYOB has a recipe for, the dashboard counts only MYOB's recipe/);
  assert.doesNotMatch(recipe, /Since 1\.23/, "a lasting rule isn't tied to a version number");
  assert.match(recipe, /l\.seenQtyPer != null\n\s*\? `<span class="muted" title="Seen in builds; not counted">/);
  assert.match(fnBody("drawAutobuildTable"), /r\.seenLines \?/);
  assert.match(recipe, /\[\.\.\.r\.lines, \.\.\.\(Array\.isArray\(r\.notCountedLines\) \? r\.notCountedLines : \[\]\)\]/, "kept apart, drawn after the recipe's own lines");
});

test("1.23: a part only builds used beside MYOB's recipe says where it was seen, instead of 'not used anywhere'", () => {
  const seen = fnBody("seenNotCountedHtml");
  assert.match(seen, /Array\.isArray\(d\.seenNotCountedIn\)/, "a 1.22 server sends no list: nothing is drawn");
  assert.match(seen, /isn't counted there/);
  const used = fnBody("usedInPanelHtml");
  assert.match(used, /Not in any counted recipe\./);
  assert.match(used, /Not used in any tracked finished product\./);
  assert.match(used, /\$\{direct\}\$\{seen\}<\/section>/);
  assert.match(used, /up to six levels\.<\/p>\n\s*<\/div>\n\s*\$\{seen\}\n\s*<\/section>/, "at the foot of the panel, in both views");
});
