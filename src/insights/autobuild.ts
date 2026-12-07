/**
 * AutoBuild visibility (1.22, plan Part B). Read-only: nothing here builds
 * anything in MYOB, edits a recipe or changes how a kit is counted.
 *
 * WHAT AN AUTOBUILD IS HERE. An item with a recipe in MYOB (its Bill of
 * Materials, the Auto-Build list), stored by the sync as myob_item_bom. The
 * dashboard's own recipe for an item (effective_bom) takes each component line
 * from an Allied-entered row first, then MYOB's recipe; lines seen in recorded
 * builds count only for an item with no MYOB recipe (from 1.23, plan B4,
 * Anthony 7 Dec 2026). So on an item with an MYOB recipe the only lines it
 * carries that MYOB doesn't list are Allied-entered ones, and the lines seen in
 * builds that MYOB doesn't list are read from platform_bom only to show them,
 * as not counted. This module labels where every line comes from; which lines
 * count is the view's to decide.
 *
 * WHAT IT REUSES, so no figure is worked out twice (plan B1, B5):
 *   - buildable now and with sub-builds: productRows (queries.ts), the same rows
 *     Products & BOM shows, at the same date;
 *   - the recipe graph: kits.ts loadKitGraph, for "used in" at every level and
 *     the search by component (B2(e), B3);
 *   - where a component is: locations.ts summaryForItem, so A2's rules for an
 *     empty default, missing data and unknown locations hold here too. This
 *     module never reads MYOB's location figures itself (A2.8).
 *
 * The pure functions below are what the tests hold to fixtures; the database
 * readers at the foot only fetch rows for them.
 */
import { getPool } from "../db.js";
import { ensureInsightsSchema } from "../sync/schema.js";
import type { KitEdge } from "./kits.js";
import { locationIndex, summaryForItem, type LocationIndex, type LocationSummaryForItem } from "./locations.js";

/** Depth cap for walking recipes up or down; also the cycle guard for malformed data. */
export const BOM_MAX_DEPTH = 6;

/* ------------------------------------------------------------------ pure */

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** A number MYOB actually sent, or null (the sync's rule: engine.ts num). */
function numberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" && typeof v !== "string") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Six decimal places: enough for any recipe quantity, and rid of float noise (25/11×11). */
export const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** One line of MYOB's recipe, as MYOB states it: so many of a component per batch. */
export interface MyobRecipeLine {
  uid: string;
  number: string | null;
  name: string | null;
  /** MYOB's quantity for one batch ("Quantity to build"). */
  qty: number;
}

export interface MyobRecipe {
  /** How many one batch makes: MYOB's "Quantity to build" (1 when MYOB sends none). */
  makes: number;
  /** In MYOB's own order. A component MYOB lists twice appears twice. */
  lines: MyobRecipeLine[];
}

/**
 * MYOB's recipe from the item's stored BillOfMaterials, read the way the sync
 * reads it (engine.ts bomRows: an object, or a list whose first entry counts;
 * lines without a component or a quantity, or naming the item itself, are
 * left out) but keeping every line, so a component MYOB lists twice shows
 * both times. The sync stores only the first of them (plan B0(c), B7).
 */
export function parseMyobRecipe(bom: unknown, parentUid: string): MyobRecipe | null {
  const first = Array.isArray(bom) ? bom[0] : bom;
  if (first === null || typeof first !== "object" || Array.isArray(first)) return null;
  const b = first as Record<string, unknown>;
  const buildQty = numberOrNull(b.Quantity) ?? 1;
  const makes = buildQty > 0 ? buildQty : 1;
  const lines: MyobRecipeLine[] = [];
  for (const raw of Array.isArray(b.Items) ? b.Items : []) {
    const line = obj(raw);
    const item = obj(line.Item);
    const uid = text(item.UID);
    const qty = numberOrNull(line.Quantity);
    if (!uid || qty == null || uid === parentUid) continue;
    lines.push({ uid, number: text(item.Number), name: text(item.Name), qty });
  }
  return lines.length ? { makes, lines } : null;
}

/** Where an item's recipe comes from, as a whole. */
export type RecipeKind =
  /** MYOB has a recipe for it: it is on MYOB's Auto-Build list. */
  | "myob"
  /** No MYOB recipe; Allied entered one on the dashboard. */
  | "allied"
  /** No MYOB recipe; known only from builds MYOB recorded. */
  | "builds";

export const RECIPE_KINDS: RecipeKind[] = ["myob", "allied", "builds"];

export function isRecipeKind(v: unknown): v is RecipeKind {
  return typeof v === "string" && (RECIPE_KINDS as string[]).includes(v);
}

/** What is wrong with a recipe line's component, as MYOB's item list has it (plan B2(d)). */
export type ComponentFlag = "missing" | "inactive" | "not_stocked";

export function componentFlags(c: { known: boolean; isActive: boolean | null; isInventoried: boolean | null }): ComponentFlag[] {
  if (!c.known) return ["missing"];
  const flags: ComponentFlag[] = [];
  if (c.isActive !== true) flags.push("inactive");
  if (c.isInventoried !== true) flags.push("not_stocked");
  return flags;
}

/**
 * Where one line of the recipe comes from (plan B4):
 *   myob             MYOB's recipe line, at MYOB's quantity;
 *   allied_replaces  MYOB lists it, and an Allied-entered row sets the quantity the dashboard uses;
 *   allied_added     MYOB's recipe doesn't list it; Allied added it;
 *   seen_in_builds   MYOB's recipe doesn't list it; it was seen in builds MYOB recorded.
 * For an item with no MYOB recipe every line is allied_added or seen_in_builds.
 */
export type RecipeLineKind = "myob" | "allied_replaces" | "allied_added" | "seen_in_builds";

/** A component line of the dashboard's recipe (effective_bom), with what MYOB's item list says about the component. */
export interface EffectiveLine {
  componentUid: string;
  /** Per one of the item. Null when the dashboard's recipe has no line for a component MYOB lists. */
  qtyPer: number | null;
  source: string | null;
  /** Builds MYOB recorded this line in (a line seen in builds). */
  buildCount: number;
  /** How sure the dashboard is of a line seen in builds (0–1, growing with builds that agree); 1 for MYOB and Allied lines. */
  confidence?: number | null;
  /** An Allied-entered row hides a line seen in builds: its quantity and builds. */
  shadowedDerivedQty: number | null;
  shadowedBuildCount: number | null;
  /**
   * The line as seen in builds MYOB recorded (platform_bom, source derived), whether or not it counts.
   * From 1.23 a line seen in builds that MYOB's recipe doesn't list doesn't count on an item MYOB has a
   * recipe for: it comes with qtyPer null and these filled, so the page can still show it.
   */
  seenQtyPer?: number | null;
  seenBuildCount?: number | null;
  seenConfidence?: number | null;
  known: boolean;
  number: string | null;
  name: string | null;
  isActive: boolean | null;
  isInventoried: boolean | null;
  /** Free stock (on hand − committed) at the date viewed; null when not known. */
  freeStock: number | null;
  /** Lines in the component's own recipe: a sub-assembly when above 0. */
  subComponents: number;
}

/** MYOB's own recipe as the sync stored it (myob_item_bom): one row per component. */
export interface StoredMyobLine {
  componentUid: string;
  /** Per one of the item: MYOB's first line for the component ÷ the batch. */
  qtyPer: number;
  makes: number | null;
  number: string | null;
  name: string | null;
}

export interface RecipeLine {
  componentUid: string;
  number: string | null;
  name: string | null;
  flags: ComponentFlag[];
  kind: RecipeLineKind;
  inMyob: boolean;
  /** MYOB's quantity for one batch, every line MYOB lists for the component added up. Null when MYOB doesn't list it. */
  myobQty: number | null;
  /** Each of MYOB's lines for the component, in MYOB's order: two or more when MYOB repeats it. */
  myobQtys: number[];
  /** MYOB's quantity per one of the item, as the dashboard stores it (the first line ÷ the batch). */
  myobQtyPer: number | null;
  /** What the dashboard uses per one of the item. Null when its recipe has no line for the component. */
  qtyPer: number | null;
  /** Per one of the item as seen in builds, for a line shown but not counted (1.23). */
  seenQtyPer: number | null;
  /**
   * The line counts in the dashboard's buildable figures: it is in the
   * dashboard's recipe with a quantity above 0, and its component is in
   * MYOB's item list (a missing one makes the recipe incomplete instead).
   */
  counts: boolean;
  source: string | null;
  buildCount: number;
  confidence: number | null;
  shadowedDerivedQty: number | null;
  shadowedBuildCount: number | null;
  freeStock: number | null;
  /** How many of the item the component's free stock alone allows (whole units). */
  builds: number | null;
  subComponents: number;
  /** Where the component is: MYOB location figures, as at the last sync (A2's rules). Null when not in MYOB's item list. */
  location: LocationSummaryForItem | null;
  /** What one MYOB batch takes of the component, for the default-location note. Null when MYOB's recipe doesn't list it. */
  batchNeed: number | null;
  /**
   * MYOB's default location for the component is known to hold less than one
   * MYOB batch takes (plan B2(c)). A neutral note, not a rule: whether an
   * Auto-Build draws from the default location is Allied's question (Q12).
   */
  defaultShort: boolean;
  /**
   * Another location MYOB links the component to holds some of it. The page
   * shows the note only then: with nothing anywhere else, "check where the
   * build will draw from" has no answer, and Builds already reads 0 (on the
   * 5 Dec copy, 260 of the 282 short lines).
   */
  stockElsewhere: boolean;
}

export interface ItemRecipe {
  kind: RecipeKind;
  /** How many one MYOB batch makes ("Makes 11"). Null without an MYOB recipe. */
  makes: number | null;
  lines: RecipeLine[];
  /** A line of MYOB's recipe names a component missing from MYOB's item list. */
  incomplete: boolean;
  /** Lines the dashboard counts that MYOB's recipe doesn't list (MYOB recipes only). */
  extraLines: number;
  /** MYOB lines whose quantity an Allied-entered row replaces. */
  alliedOverrides: number;
  /** Lines seen in builds that MYOB's recipe doesn't list, shown but not counted (1.23; MYOB recipes only). */
  seenNotCounted: number;
  /**
   * Those lines themselves (1.23). Kept apart from `lines`, which holds exactly
   * what it held in 1.22 (MYOB's lines and the lines the dashboard's recipe
   * has), so a tab still running 1.22 never draws one as if it counted.
   */
  notCountedLines: RecipeLine[];
  /** Components MYOB lists more than once; the dashboard counts the first line only. */
  repeated: number;
  /** When MYOB's location figures were last read: the items sync. */
  locationsAsOf: string | null;
  /** False when MYOB's location figures could not be read this time: every location is then unknown, not absent. */
  locationsRead: boolean;
  /**
   * Where each component of the full structure is kept (plan B2: "a two-level
   * kit shows both levels, each component with its default location"), by
   * uid; only for items with sub-assemblies. Null for one not in MYOB's item list.
   */
  structureLocations?: Record<string, LocationSummaryForItem | null>;
}

/**
 * One item's recipe, line by line, labelled (plan B2, B4). MYOB's lines come
 * first, in MYOB's order; then the lines MYOB's recipe doesn't list, largest
 * quantity first. `myobRaw` is MYOB's recipe read from the stored item (null
 * when it can't be read); `stored` is what the sync kept (myob_item_bom),
 * which decides whether the item has an MYOB recipe at all (plan B1).
 */
export function buildItemRecipe(input: {
  stored: StoredMyobLine[];
  myobRaw: MyobRecipe | null;
  effective: EffectiveLine[];
  locationOf: (uid: string) => LocationSummaryForItem | null;
  locationsAsOf?: string | null;
  /** False when the location figures could not be read (default true). */
  locationsRead?: boolean;
}): ItemRecipe | null {
  const { stored, myobRaw, effective, locationOf } = input;
  if (!stored.length && !effective.some((l) => l.qtyPer != null)) return null;

  const hasMyob = stored.length > 0;
  const storedBy = new Map(stored.map((s) => [s.componentUid, s]));
  const effBy = new Map(effective.map((e) => [e.componentUid, e]));
  // MYOB's batch; a batch of 0 or none is one, as the sync divides by it (engine.ts bomRows).
  const storedMakes = stored.find((s) => s.makes != null)?.makes ?? myobRaw?.makes ?? 1;
  const makes = hasMyob ? (storedMakes > 0 ? storedMakes : 1) : null;

  // MYOB's lines per component, in MYOB's order, from the stored item. A
  // component the sync kept but the stored item doesn't show (it can't be
  // read) falls back to the stored quantity × batch, rounded.
  const myobOrder: string[] = [];
  const myobQtys = new Map<string, number[]>();
  if (hasMyob && myobRaw) {
    for (const l of myobRaw.lines) {
      if (!storedBy.has(l.uid)) continue;
      if (!myobQtys.has(l.uid)) {
        myobQtys.set(l.uid, []);
        myobOrder.push(l.uid);
      }
      myobQtys.get(l.uid)!.push(l.qty);
    }
  }
  for (const s of [...stored].sort((a, b) => (a.number ?? "").localeCompare(b.number ?? ""))) {
    if (myobQtys.has(s.componentUid)) continue;
    myobQtys.set(s.componentUid, [round6(s.qtyPer * (makes ?? 1))]);
    myobOrder.push(s.componentUid);
  }

  const lineFor = (uid: string): RecipeLine => {
    const e = effBy.get(uid);
    const s = storedBy.get(uid);
    const inMyob = s != null;
    const qtys = myobQtys.get(uid) ?? [];
    const source = e?.source ?? (inMyob ? "myob" : null);
    const kind: RecipeLineKind = inMyob
      ? source === "user" ? "allied_replaces" : "myob"
      : source === "user" ? "allied_added" : "seen_in_builds";
    const qtyPer = e?.qtyPer ?? null;
    // Shown but not counted (1.23): seen in builds, not in MYOB's recipe, on an item MYOB has a recipe for.
    const seenOnly = !inMyob && qtyPer == null && e?.seenQtyPer != null;
    const freeStock = e?.freeStock ?? null;
    const known = e?.known ?? false;
    const location = known ? locationOf(uid) : null;
    const batchNeed = inMyob && qtys.length ? round6(qtys.reduce((a, b) => a + b, 0)) : null;
    const defaultShort =
      batchNeed != null && location != null && location.defaultUid != null && location.defaultQty != null &&
      location.defaultQty < batchNeed;
    const stockElsewhere = (location?.linked ?? []).some((e) => !e.isDefault && e.qty != null && e.qty > 0);
    return {
      componentUid: uid,
      number: e?.number ?? s?.number ?? null,
      name: e?.name ?? s?.name ?? null,
      flags: componentFlags({ known, isActive: e?.isActive ?? null, isInventoried: e?.isInventoried ?? null }),
      kind,
      inMyob,
      myobQty: batchNeed,
      myobQtys: qtys,
      myobQtyPer: s?.qtyPer ?? null,
      qtyPer,
      seenQtyPer: seenOnly ? (e?.seenQtyPer ?? null) : null,
      counts: known && qtyPer != null && qtyPer > 0,
      source: seenOnly ? "derived" : source,
      buildCount: seenOnly ? (e?.seenBuildCount ?? 0) : (e?.buildCount ?? 0),
      confidence: seenOnly ? (e?.seenConfidence ?? null) : (e?.confidence ?? null),
      shadowedDerivedQty: e?.shadowedDerivedQty ?? null,
      shadowedBuildCount: e?.shadowedBuildCount ?? null,
      freeStock,
      // The item page's Builds column as it has always been worked out: whole units, no rounding up.
      builds: qtyPer != null && qtyPer > 0 && freeStock != null ? Math.floor(Math.max(freeStock, 0) / qtyPer) : null,
      subComponents: e?.subComponents ?? 0,
      location,
      batchNeed,
      defaultShort,
      stockElsewhere,
    };
  };

  const lines = myobOrder.map(lineFor);
  // Lines MYOB's recipe doesn't list: those the dashboard counts, then (1.23) those seen in builds but not counted.
  const extraQty = (e: EffectiveLine) => e.qtyPer ?? e.seenQtyPer ?? 0;
  const byQty = (a: EffectiveLine, b: EffectiveLine) => extraQty(b) - extraQty(a) || (a.number ?? "").localeCompare(b.number ?? "");
  const extras = effective
    .filter((e) => !storedBy.has(e.componentUid) && e.qtyPer != null)
    .sort(byQty)
    .map((e) => lineFor(e.componentUid));
  lines.push(...extras);
  const notCountedLines = effective
    .filter((e) => !storedBy.has(e.componentUid) && e.qtyPer == null && e.seenQtyPer != null)
    .sort(byQty)
    .map((e) => lineFor(e.componentUid));

  const kind: RecipeKind = hasMyob ? "myob" : effective.some((e) => e.source === "user" && e.qtyPer != null) ? "allied" : "builds";
  return {
    kind,
    makes,
    lines,
    // Any line of the recipe (MYOB's, or one the dashboard counts) naming a component missing from MYOB's
    // item list, as the AutoBuild list counts it (readRecipeParents); a line shown but not counted is not one.
    incomplete: lines.some((l) => l.flags.includes("missing")),
    extraLines: hasMyob ? extras.length : 0,
    alliedOverrides: lines.filter((l) => l.kind === "allied_replaces").length,
    seenNotCounted: notCountedLines.length,
    notCountedLines,
    repeated: lines.filter((l) => l.myobQtys.length > 1).length,
    locationsAsOf: input.locationsAsOf ?? null,
    locationsRead: input.locationsRead ?? true,
  };
}

/** A product an item ends up in, and the way there (plan B2(e), B3). */
export interface Ancestor {
  uid: string;
  /** 1 for a direct parent. */
  depth: number;
  /** The products between the item and this one, nearest the item first; empty for a direct parent. */
  via: string[];
}

/**
 * Every product an item ends up in, up to `maxDepth` levels, each once, by
 * its shortest way there (breadth first). Parents are taken in uid order so
 * the way shown never depends on the order rows came back in. Cycle-safe: an
 * item never reaches itself, and nothing is visited twice.
 */
export function ancestorsOf(
  uid: string,
  parentsOf: Map<string, Pick<KitEdge, "parentUid">[]>,
  maxDepth = BOM_MAX_DEPTH,
): Ancestor[] {
  const out: Ancestor[] = [];
  const seen = new Set<string>([uid]);
  let frontier: { uid: string; via: string[] }[] = [{ uid, via: [] }];
  for (let depth = 1; depth <= maxDepth && frontier.length; depth += 1) {
    const next: { uid: string; via: string[] }[] = [];
    for (const node of frontier) {
      const parents = [...new Set((parentsOf.get(node.uid) ?? []).map((e) => e.parentUid))].sort();
      for (const p of parents) {
        if (seen.has(p)) continue;
        seen.add(p);
        const via = depth === 1 ? [] : [...node.via, node.uid];
        out.push({ uid: p, depth, via });
        next.push({ uid: p, via });
      }
    }
    frontier = next;
  }
  return out;
}

/** A recipe parent as the list reads it from the database. */
export interface RecipeParent {
  uid: string;
  number: string | null;
  name: string | null;
  description: string | null;
  isActive: boolean | null;
  /** MYOB's batch ("Quantity to build"); null without an MYOB recipe. */
  makes: number | null;
  /** Components in MYOB's recipe as the sync stored it (0: no MYOB recipe). */
  myobLines: number;
  /** Lines of the dashboard's recipe (what its figures count). */
  lines: number;
  /** Allied-entered lines. */
  userLines: number;
  /** Lines of the dashboard's recipe that MYOB's recipe doesn't list. */
  extraLines: number;
  /** MYOB lines whose quantity an Allied-entered row replaces. */
  overriddenLines: number;
  /** Lines seen in builds that MYOB's recipe doesn't list, shown but not counted (1.23; MYOB recipes only). */
  seenLines?: number;
  /** Recipe lines (MYOB's or the dashboard's) whose component is missing from MYOB's item list. */
  missing: number;
  inactive: number;
  notStocked: number;
  /** Free stock of the item itself at the date viewed. */
  freeStock: number | null;
}

export function recipeKind(p: Pick<RecipeParent, "myobLines" | "userLines">): RecipeKind {
  if (p.myobLines > 0) return "myob";
  return p.userLines > 0 ? "allied" : "builds";
}

/** What Products & BOM works out for a recipe parent (queries.ts productRows), reused as it is. */
export interface ProductFigures {
  buildable: number | null;
  buildableDeep: number | null;
  subAssemblies: number;
  form: string | null;
  overridden: boolean;
}

/** Products & BOM's row for a recipe parent (productRows), as the list reads it: no figure reworked. */
export function productFiguresOf(r: Record<string, unknown>): ProductFigures {
  return {
    buildable: r.buildable == null ? null : Number(r.buildable),
    buildableDeep: r.buildable_deep == null ? null : Number(r.buildable_deep),
    subAssemblies: Number(r.sub_assembly_count ?? 0),
    form: (r.kit_form as string | null) ?? null,
    overridden: Boolean(r.kit_overridden),
  };
}

/** How a row matched a search. */
export type AutobuildMatch =
  | { by: "item" }
  | { by: "component"; depth: number; via: { uid: string; number: string | null }[] };

export interface AutobuildRow {
  uid: string;
  number: string | null;
  name: string | null;
  isActive: boolean | null;
  kind: RecipeKind;
  makes: number | null;
  components: number;
  extraLines: number;
  alliedOverrides: number;
  /** Lines seen in builds that MYOB's recipe doesn't list: shown on the item page, not counted (1.23). */
  seenLines: number;
  subAssemblies: number;
  freeStock: number | null;
  /** Null for an incomplete recipe ("—"), never a number worked out without a line. */
  buildable: number | null;
  buildableDeep: number | null;
  incomplete: boolean;
  flags: { missing: number; inactive: number; notStocked: number };
  policy: { form: string; overridden: boolean } | null;
  /** The item's own default location: MYOB location figures, as at the last sync. */
  location: LocationSummaryForItem | null;
  /** How a search found it; null without a search. */
  match: AutobuildMatch | null;
}

export interface AutobuildList {
  rows: AutobuildRow[];
  /** Recipe parents of each kind, whatever is shown. */
  counts: Record<RecipeKind, number>;
  include: RecipeKind[];
  /** A search that is a component's code: the component, and how many shown use it each way. */
  component: {
    uid: string;
    number: string | null;
    name: string | null;
    direct: number;
    through: number;
    /** False for a component missing from MYOB's item list (its page can't open); absent otherwise. */
    known?: boolean;
    /** False for an item that is in no recipe the dashboard counts (no AutoBuild can use it); absent otherwise. */
    inAnyRecipe?: boolean;
  } | null;
}

/** The kinds a request asks for: MYOB's always, plus any of the other two named. */
export function parseInclude(v: unknown): RecipeKind[] {
  const asked = new Set(
    String(typeof v === "string" ? v : "")
      .split(",")
      .map((s) => s.trim().toLowerCase()),
  );
  if (asked.has("all")) return [...RECIPE_KINDS];
  return RECIPE_KINDS.filter((k) => k === "myob" || asked.has(k));
}

/**
 * The AutoBuild list (plan B1, B3). Every recipe parent of the kinds asked
 * for, even one whose recipe names a component missing from MYOB's item list
 * (then "incomplete recipe", buildable "—"). Figures come from Products &
 * BOM's own rows, unchanged; a parent those rows don't hold keeps its free
 * stock and shows no buildable.
 *
 * A search matches the item's code, name or description, or names a
 * component's code exactly: then every product that uses the component,
 * directly or through sub-assemblies up to BOM_MAX_DEPTH levels, is listed
 * with the way it does.
 */
export function assembleAutobuildList(input: {
  parents: RecipeParent[];
  figures: Map<string, ProductFigures>;
  locationOf: (uid: string) => LocationSummaryForItem | null;
  include: RecipeKind[];
  q?: string | null;
  /** Every item in a recipe, as MYOB names it: to find a component by its code and name the ways. */
  items: Map<string, { number: string | null; name: string | null; known?: boolean }>;
  parentsOf: Map<string, Pick<KitEdge, "parentUid">[]>;
}): AutobuildList {
  const counts: Record<RecipeKind, number> = { myob: 0, allied: 0, builds: 0 };
  for (const p of input.parents) counts[recipeKind(p)] += 1;
  const include = new Set(input.include);

  const q = input.q?.trim().toLowerCase() ?? "";
  let component: AutobuildList["component"] = null;
  const viaComponent = new Map<string, Ancestor>();
  if (q) {
    for (const [uid, it] of input.items) {
      if ((it.number ?? "").trim().toLowerCase() !== q || !input.parentsOf.has(uid)) continue;
      component = { uid, number: it.number, name: it.name, direct: 0, through: 0, ...(it.known === false ? { known: false } : {}) };
      for (const a of ancestorsOf(uid, input.parentsOf)) viaComponent.set(a.uid, a);
      break;
    }
  }

  const rows: AutobuildRow[] = [];
  for (const p of input.parents) {
    const kind = recipeKind(p);
    if (!include.has(kind)) continue;
    let match: AutobuildMatch | null = null;
    if (q) {
      const anc = viaComponent.get(p.uid);
      if (anc) {
        match = {
          by: "component",
          depth: anc.depth,
          via: anc.via.map((uid) => ({ uid, number: input.items.get(uid)?.number ?? null })),
        };
      } else if (`${p.number ?? ""} ${p.name ?? ""} ${p.description ?? ""}`.toLowerCase().includes(q)) {
        match = { by: "item" };
      } else continue;
    }
    const f = input.figures.get(p.uid) ?? null;
    const incomplete = p.missing > 0;
    rows.push({
      uid: p.uid,
      number: p.number,
      name: p.name,
      isActive: p.isActive,
      kind,
      makes: p.makes,
      components: p.lines,
      extraLines: kind === "myob" ? p.extraLines : 0,
      alliedOverrides: p.overriddenLines,
      seenLines: kind === "myob" ? (p.seenLines ?? 0) : 0,
      subAssemblies: f?.subAssemblies ?? 0,
      freeStock: p.freeStock,
      buildable: incomplete || !f ? null : f.buildable,
      buildableDeep: incomplete || !f ? null : f.buildableDeep,
      incomplete,
      flags: { missing: p.missing, inactive: p.inactive, notStocked: p.notStocked },
      policy: f?.form ? { form: f.form, overridden: f.overridden } : null,
      location: input.locationOf(p.uid),
      match,
    });
    if (component && match?.by === "component") {
      if (match.depth === 1) component.direct += 1;
      else component.through += 1;
    }
  }
  return { rows, counts, include: RECIPE_KINDS.filter((k) => include.has(k)), component };
}

/* ----------------------------------------------------------- database */

const num = (v: unknown): number | null => (v == null ? null : Number(v));

/** The location index, or null when it can't be read: a failure blanks a location column, never the page. */
export async function locationsOrNull(): Promise<LocationIndex | null> {
  try {
    return await locationIndex();
  } catch (err) {
    console.error("Locations could not be read for AutoBuild:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Every recipe parent (MYOB's, Allied's, or seen only in builds), with what
 * the list shows about its recipe, and the item's own free stock at `asAt`.
 * `asAt` is a date resolveWindow has checked.
 */
export async function readRecipeParents(asAt: string): Promise<RecipeParent[]> {
  const r = await getPool().query(
    `WITH parents AS (
       SELECT parent_uid FROM myob_item_bom
       UNION
       SELECT parent_uid FROM effective_bom
     ),
     myob AS (
       SELECT b.parent_uid,
              -- A batch of 0 or none is one, as the sync divides by it (engine.ts bomRows).
              COALESCE(NULLIF(GREATEST(MAX(b.build_qty), 0), 0), 1)::float8 AS makes,
              COUNT(*)::int AS lines
       FROM myob_item_bom b
       GROUP BY b.parent_uid
     ),
     eff AS (
       SELECT e.parent_uid, COUNT(*)::int AS lines,
              COUNT(*) FILTER (WHERE e.source = 'user')::int AS user_lines,
              COUNT(*) FILTER (WHERE m.component_uid IS NULL)::int AS extra_lines,
              COUNT(*) FILTER (WHERE m.component_uid IS NOT NULL AND e.source = 'user')::int AS overridden_lines
       FROM effective_bom e
       LEFT JOIN myob_item_bom m ON m.parent_uid = e.parent_uid AND m.component_uid = e.component_uid
       GROUP BY e.parent_uid
     ),
     -- 1.23: lines seen in builds that the dashboard's recipe doesn't count (the view decides, so the
     -- list and the item page always agree): shown on the item page, not counted.
     seen AS (
       SELECT d.parent_uid, COUNT(*)::int AS seen_lines
       FROM platform_bom d
       WHERE d.source = 'derived'
         AND NOT EXISTS (SELECT 1 FROM effective_bom e WHERE e.parent_uid = d.parent_uid AND e.component_uid = d.component_uid)
       GROUP BY d.parent_uid
     ),
     comp AS (
       SELECT parent_uid, component_uid FROM myob_item_bom
       UNION
       SELECT parent_uid, component_uid FROM effective_bom
     ),
     flags AS (
       SELECT c.parent_uid,
              COUNT(*) FILTER (WHERE i.uid IS NULL)::int AS missing,
              COUNT(*) FILTER (WHERE i.uid IS NOT NULL AND i.is_active IS NOT TRUE)::int AS inactive,
              COUNT(*) FILTER (WHERE i.uid IS NOT NULL AND i.is_inventoried IS NOT TRUE)::int AS not_stocked
       FROM comp c
       LEFT JOIN myob_items i ON i.uid = c.component_uid
       GROUP BY c.parent_uid
     )
     SELECT p.parent_uid AS uid, i.number, i.name, i.description, i.is_active,
            m.makes, COALESCE(m.lines, 0) AS myob_lines,
            COALESCE(e.lines, 0) AS lines, COALESCE(e.user_lines, 0) AS user_lines,
            COALESCE(e.extra_lines, 0) AS extra_lines, COALESCE(e.overridden_lines, 0) AS overridden_lines,
            COALESCE(sn.seen_lines, 0) AS seen_lines,
            COALESCE(f.missing, 0) AS missing, COALESCE(f.inactive, 0) AS inactive,
            COALESCE(f.not_stocked, 0) AS not_stocked,
            pos.free_stock::float8 AS free_stock
     FROM parents p
     LEFT JOIN myob_items i ON i.uid = p.parent_uid
     LEFT JOIN myob m ON m.parent_uid = p.parent_uid
     LEFT JOIN eff e ON e.parent_uid = p.parent_uid
     LEFT JOIN flags f ON f.parent_uid = p.parent_uid
     LEFT JOIN seen sn ON sn.parent_uid = p.parent_uid
     LEFT JOIN item_position_at('${asAt}'::date) pos ON pos.item_uid = p.parent_uid`,
  );
  return r.rows.map((row) => ({
    uid: String(row.uid),
    number: (row.number as string | null) ?? null,
    name: (row.name as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    isActive: row.is_active == null ? null : Boolean(row.is_active),
    makes: num(row.makes),
    myobLines: Number(row.myob_lines),
    lines: Number(row.lines),
    userLines: Number(row.user_lines),
    extraLines: Number(row.extra_lines),
    overriddenLines: Number(row.overridden_lines),
    seenLines: Number(row.seen_lines),
    missing: Number(row.missing),
    inactive: Number(row.inactive),
    notStocked: Number(row.not_stocked),
    freeStock: num(row.free_stock),
  }));
}

/** Every item in a recipe, by uid, as MYOB names it. */
export async function readRecipeItems(): Promise<Map<string, { number: string | null; name: string | null; known?: boolean }>> {
  // A component missing from MYOB's item list (an incomplete recipe) keeps the code MYOB's recipe
  // gives it, so a search for that code still finds the recipe.
  const r = await getPool().query(
    `SELECT uid, number, name, true AS known FROM myob_items
     WHERE uid IN (SELECT component_uid FROM effective_bom UNION SELECT parent_uid FROM effective_bom)
     UNION ALL
     SELECT * FROM (
       SELECT DISTINCT ON (b.component_uid) b.component_uid, b.component_number, b.component_name, false AS known
       FROM myob_item_bom b
       WHERE NOT EXISTS (SELECT 1 FROM myob_items i WHERE i.uid = b.component_uid)
       ORDER BY b.component_uid, b.synced_at DESC
     ) missing`,
  );
  return new Map(
    r.rows.map((row) => [
      String(row.uid),
      { number: row.number ?? null, name: row.name ?? null, ...(row.known === false ? { known: false } : {}) },
    ]),
  );
}

/**
 * One item's recipe for its page (plan B2, B4): MYOB's lines and the
 * dashboard's, every component with its free stock at `asAt` and where it is.
 * Null when the item has no recipe. `asAt` is a date resolveWindow has checked.
 */
export async function itemRecipeBlock(uid: string, asAt: string, structureUids: string[] = []): Promise<ItemRecipe | null> {
  await ensureInsightsSchema();
  const pool = getPool();
  const [comp, stored, raw] = await Promise.all([
    pool.query(
      `WITH comp AS (
         SELECT component_uid FROM effective_bom WHERE parent_uid = $1
         UNION
         SELECT component_uid FROM myob_item_bom WHERE parent_uid = $1
         UNION
         -- 1.23: lines seen in builds that no longer count still show, marked.
         SELECT component_uid FROM platform_bom WHERE parent_uid = $1 AND source = 'derived'
       )
       SELECT comp.component_uid AS uid,
              s.qty_per::float8 AS seen_qty_per, s.build_count AS seen_build_count,
              s.confidence::float8 AS seen_confidence,
              e.qty_per::float8 AS qty_per, e.source, COALESCE(e.build_count, 0) AS build_count,
              e.confidence::float8 AS confidence,
              d.qty_per::float8 AS shadowed_derived_qty, d.build_count AS shadowed_build_count,
              i.uid IS NOT NULL AS known, i.number, i.name, i.is_active, i.is_inventoried,
              pos.free_stock::float8 AS free_stock,
              (SELECT COUNT(*)::int FROM effective_bom x WHERE x.parent_uid = comp.component_uid) AS sub_components
       FROM comp
       LEFT JOIN effective_bom e ON e.parent_uid = $1 AND e.component_uid = comp.component_uid
       LEFT JOIN myob_items i ON i.uid = comp.component_uid
       LEFT JOIN item_position_at('${asAt}'::date) pos ON pos.item_uid = comp.component_uid
       LEFT JOIN platform_bom d ON d.parent_uid = $1 AND d.component_uid = comp.component_uid
         AND d.source = 'derived' AND e.source = 'user'
       LEFT JOIN platform_bom s ON s.parent_uid = $1 AND s.component_uid = comp.component_uid
         AND s.source = 'derived'`,
      [uid],
    ),
    pool.query(
      `SELECT component_uid, qty_per::float8 AS qty_per, build_qty::float8 AS build_qty,
              component_number, component_name
       FROM myob_item_bom WHERE parent_uid = $1`,
      [uid],
    ),
    pool.query(`SELECT raw->'BillOfMaterials' AS bom FROM myob_items WHERE uid = $1`, [uid]),
  ]);
  if (!comp.rows.length) return null;
  const index = await locationsOrNull();
  const recipe = buildItemRecipe({
    stored: stored.rows.map((r) => ({
      componentUid: String(r.component_uid),
      qtyPer: Number(r.qty_per),
      makes: num(r.build_qty),
      number: (r.component_number as string | null) ?? null,
      name: (r.component_name as string | null) ?? null,
    })),
    myobRaw: parseMyobRecipe(raw.rows[0]?.bom ?? null, uid),
    effective: comp.rows.map((r) => ({
      componentUid: String(r.uid),
      qtyPer: num(r.qty_per),
      source: (r.source as string | null) ?? null,
      buildCount: Number(r.build_count ?? 0),
      confidence: num(r.confidence),
      shadowedDerivedQty: num(r.shadowed_derived_qty),
      shadowedBuildCount: num(r.shadowed_build_count),
      seenQtyPer: num(r.seen_qty_per),
      seenBuildCount: num(r.seen_build_count),
      seenConfidence: num(r.seen_confidence),
      known: Boolean(r.known),
      number: (r.number as string | null) ?? null,
      name: (r.name as string | null) ?? null,
      isActive: r.is_active == null ? null : Boolean(r.is_active),
      isInventoried: r.is_inventoried == null ? null : Boolean(r.is_inventoried),
      freeStock: num(r.free_stock),
      subComponents: Number(r.sub_components ?? 0),
    })),
    locationOf: (u) => (index ? summaryForItem(index, u) : null),
    locationsAsOf: index?.asOf ?? null,
    locationsRead: index != null,
  });
  if (recipe && structureUids.length && index) {
    recipe.structureLocations = Object.fromEntries([...new Set(structureUids)].map((u) => [u, summaryForItem(index, u)]));
  }
  return recipe;
}

/**
 * Who uses what, over every line of the dashboard's recipe: the same links
 * the Inventory "Used in" count walks (queries.ts bom_usage_deep) and the item
 * page's direct Used in list reads, so "all levels" always agrees with both.
 * (kits.ts loadKitGraph leaves out lines with no quantity, as buildable must.)
 */
export async function readParentsOf(): Promise<Map<string, { parentUid: string }[]>> {
  const r = await getPool().query(`SELECT parent_uid, component_uid FROM effective_bom`);
  const parentsOf = new Map<string, { parentUid: string }[]>();
  for (const row of r.rows) {
    const c = String(row.component_uid);
    const list = parentsOf.get(c) ?? [];
    list.push({ parentUid: String(row.parent_uid) });
    parentsOf.set(c, list);
  }
  return parentsOf;
}

/** A product an item ends up in, for its page's "Used in", all levels (plan B2(e)). */
export interface UsedInEntry {
  uid: string;
  number: string | null;
  name: string | null;
  isActive: boolean | null;
  depth: number;
  via: { uid: string; number: string | null }[];
  /** The product has an MYOB recipe (it is an AutoBuild). */
  autobuild: boolean;
}

/** An AutoBuild whose builds used an item that MYOB's recipe for it doesn't list (1.23: shown on its page, not counted). */
export interface SeenNotCountedIn {
  uid: string;
  number: string | null;
  name: string | null;
  buildCount: number;
}

/**
 * 1.23: the items with an MYOB recipe whose builds used this item though their
 * recipe doesn't list it. Those lines no longer count (effective_bom leaves them
 * out), so Used in and the search don't reach them; the item page names them,
 * so a part that only builds used doesn't read "not used anywhere". A kit that
 * still reaches the item through a sub-assembly is left out: there it counts
 * (it is in usedInAll). On a 1.22 view every derived row is still counted, so
 * this is empty there.
 */
export async function itemSeenNotCountedIn(uid: string): Promise<SeenNotCountedIn[]> {
  const r = await getPool().query(
    `SELECT d.parent_uid AS uid, i.number, i.name, COALESCE(d.build_count, 0)::int AS build_count
     FROM platform_bom d
     JOIN myob_items i ON i.uid = d.parent_uid
     WHERE d.component_uid = $1 AND d.source = 'derived'
       AND EXISTS (SELECT 1 FROM myob_item_bom m WHERE m.parent_uid = d.parent_uid)
       AND NOT EXISTS (SELECT 1 FROM effective_bom e WHERE e.parent_uid = d.parent_uid AND e.component_uid = d.component_uid)
     ORDER BY i.number`,
    [uid],
  );
  // Kits that use the item through a counted line anywhere below them still count it.
  const reached = new Set(ancestorsOf(uid, await readParentsOf()).map((a) => a.uid));
  return r.rows.filter((row) => !reached.has(String(row.uid))).map((row) => ({
    uid: String(row.uid),
    number: (row.number as string | null) ?? null,
    name: (row.name as string | null) ?? null,
    buildCount: Number(row.build_count ?? 0),
  }));
}

/** Every product an item ends up in, up to BOM_MAX_DEPTH levels, nearest first. */
export async function itemUsedInAll(uid: string): Promise<UsedInEntry[]> {
  const found = ancestorsOf(uid, await readParentsOf());
  if (!found.length) return [];
  const uids = [...new Set(found.flatMap((a) => [a.uid, ...a.via]))];
  const r = await getPool().query(
    `SELECT i.uid, i.number, i.name, i.is_active,
            EXISTS (SELECT 1 FROM myob_item_bom b WHERE b.parent_uid = i.uid) AS autobuild
     FROM myob_items i WHERE i.uid = ANY($1::text[])`,
    [uids],
  );
  const by = new Map(r.rows.map((row) => [String(row.uid), row]));
  return found
    .map((a) => {
      const row = by.get(a.uid);
      return {
        uid: a.uid,
        number: (row?.number as string | null) ?? null,
        name: (row?.name as string | null) ?? null,
        isActive: row?.is_active == null ? null : Boolean(row.is_active),
        depth: a.depth,
        via: a.via.map((v) => ({ uid: v, number: (by.get(v)?.number as string | null) ?? null })),
        autobuild: Boolean(row?.autobuild),
      };
    })
    .sort((a, b) => a.depth - b.depth || (a.number ?? "").localeCompare(b.number ?? "", "en", { numeric: true }));
}
