import type { PoolClient } from "pg";
import { actorName } from "../auth/actor.js";
import { getPool } from "../db.js";
import { ensureInsightsSchema } from "../sync/schema.js";
import { inTransaction, logChange } from "./changeLog.js";
import type { ItemComputed } from "./queries.js";

/**
 * Kits and components (P7).
 *
 * Allied buy some items as complete kits from a supplier and make others here
 * from a bolt, a nut and two washers. The two forms are one item, and the
 * question that matters is how many kits they can field.
 *
 * THE COUNTING RULE, which the whole module is built on: a kit bought from a
 * supplier is never broken open. It sells as the kit it was bought as. So its
 * contents are NOT component stock, are never added into a component's on-hand
 * figure, and a component's order is never reduced because parts are "inside"
 * a pack — they are not available. A kit is counted as a kit, a component as a
 * component, and nothing is counted across the two.
 *
 * WHAT THAT MAKES AVAILABLE, and it is the headline the product reports:
 *
 *     total kits available = kits on hand + kits buildable from components
 *
 * Kits on hand are consumed first. Whether the kit is sold on its own or used
 * inside a bigger assembly, the stock already sitting there satisfies the need
 * before anything is built, so only the shortfall pulls on components. That
 * falls out of the arithmetic rather than needing a rule: a kit's own free
 * stock reduces its own requirement before any build is planned.
 *
 * ONE RULE, and it exists because of a real defect: an item Allied have never
 * bought complete is not put on a purchase order. There is no price to put on
 * it. BP1675S16 sat in the cart at NZ$34,692 priced off MYOB's average_cost,
 * which for a built item is the cost of having built it, not a purchase price.
 * Those requirements are real and are reported as a quantity to build.
 *
 * PREBUILT KITS ARE DETECTED FROM PURCHASE HISTORY, never from a flag. MYOB's
 * "I buy this item" checkbox sits on 51 recipe parents with no purchase behind
 * it and is ignored outright. 13 items have genuinely been bought complete.
 */

/** Two states. The default is derived from bills; Allied may override it. */
export type KitForm = "made_here" | "buy_allowed";

export const KIT_FORMS: KitForm[] = ["made_here", "buy_allowed"];

export function isKitForm(v: unknown): v is KitForm {
  return typeof v === "string" && (KIT_FORMS as string[]).includes(v);
}

export interface KitFormRow {
  itemUid: string;
  form: KitForm;
  /** What the purchase bills say, before any override. */
  derivedForm: KitForm;
  /** True when Allied have set this by hand. */
  overridden: boolean;
  componentCount: number;
  boughtQty: number;
  boughtBills: number;
  lastBought: string | null;
  /** Weighted average actually paid, and who last supplied it. Null if never bought. */
  buyPrice: number | null;
  lastSupplier: string | null;
  builtQty: number;
  builtLines: number;
  lastBuilt: string | null;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface KitEdge {
  parentUid: string;
  componentUid: string;
  qtyPer: number;
}

/**
 * The build route for one recipe parent, priced and stock-checked.
 *
 * Computed from the item set the caller is already holding, NOT from a SQL
 * view. It used to come from `kit_build_option`, which read `item_position` —
 * today's position — while its output was attached to items computed at the
 * selected date. On any historical view the two halves of "total available"
 * then described different moments: BP1675G at 31 July reported 8,853 kits on
 * the shelf (correctly as at July) plus 825 buildable (today's parts), and
 * Products & BOM, which does bound by the date, said 835. Deriving it here
 * means buildable is always measured at the same moment as everything else on
 * the screen.
 */
export interface KitBuildOption {
  componentCount: number;
  costedComponents: number;
  componentCost: number;
  buildableNow: number;
  componentsOutOfStock: number;
}

export interface KitGraph {
  childrenOf: Map<string, KitEdge[]>;
  parentsOf: Map<string, KitEdge[]>;
  form: Map<string, KitFormRow>;
  /**
   * Every item that appears in a recipe, ordered parents before components.
   *
   * Requirements have to flow downhill in one pass — a sub-assembly cannot be
   * resolved until every recipe that calls for it has added its share, or the
   * shared pool gets spent twice. Computed once when the graph loads.
   */
  topoOrder: string[];
}

/**
 * Parents before components, over the whole recipe graph.
 *
 * Kahn's algorithm, and it does not assume the graph is clean: any item still
 * carrying unresolved parents at the end (which would mean a cycle) is appended
 * rather than dropped, so a bad recipe degrades the answer instead of silently
 * removing an item from every calculation. The live file has no cycles and a
 * maximum depth of 3, checked 27 Aug 2026.
 */
function topologicalOrder(
  childrenOf: Map<string, KitEdge[]>,
  parentsOf: Map<string, KitEdge[]>,
): string[] {
  const nodes = new Set<string>([...childrenOf.keys(), ...parentsOf.keys()]);
  const pending = new Map<string, number>();
  for (const node of nodes) {
    pending.set(node, new Set((parentsOf.get(node) ?? []).map((e) => e.parentUid)).size);
  }
  const queue = [...nodes].filter((n) => (pending.get(n) ?? 0) === 0);
  const order: string[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const node = queue.shift()!;
    if (seen.has(node)) continue;
    seen.add(node);
    order.push(node);
    for (const edge of childrenOf.get(node) ?? []) {
      const left = (pending.get(edge.componentUid) ?? 0) - 1;
      pending.set(edge.componentUid, left);
      if (left <= 0 && !seen.has(edge.componentUid)) queue.push(edge.componentUid);
    }
  }
  for (const node of nodes) if (!seen.has(node)) order.push(node);
  return order;
}

/**
 * Could we make `qty` of this item, using stock at every level?
 *
 * THE HARD PART IS THE SHARED POOL. A dressing set needs bolt packs, the bolt
 * packs are made from loose bolts, and the same loose bolts may also be called
 * for directly by the set. Asking each branch "can you manage on your own"
 * spends those bolts twice and reports a quantity that cannot actually be made.
 *
 * So this walks the requirement down the whole tree in one pass, parents first,
 * against a single private copy of free stock. Each item takes what it can from
 * that pool, and whatever it still lacks becomes a requirement on its own
 * components. A shortfall that reaches an item with no recipe is a real
 * shortage, and the answer is no.
 *
 * The parent itself deliberately does not draw on its own stock: units already
 * on the shelf are counted separately as kitsOnHand, and letting them satisfy
 * the requirement here would count the same kit twice.
 */
function canBuild(
  parentUid: string,
  qty: number,
  freeStockOf: (uid: string) => number,
  graph: KitGraph,
): boolean {
  if (qty <= 0) return true;
  const need = new Map<string, number>([[parentUid, qty]]);
  const drawn = new Map<string, number>();

  for (const uid of graph.topoOrder) {
    let outstanding = need.get(uid) ?? 0;
    if (outstanding <= 1e-9) continue;

    if (uid !== parentUid) {
      const available = Math.max(freeStockOf(uid), 0) - (drawn.get(uid) ?? 0);
      const take = Math.min(outstanding, Math.max(available, 0));
      drawn.set(uid, (drawn.get(uid) ?? 0) + take);
      outstanding -= take;
    }
    if (outstanding <= 1e-9) continue;

    const recipe = graph.childrenOf.get(uid);
    // Nothing left to make it from: a genuine shortage.
    if (!recipe?.length) return false;
    for (const edge of recipe) {
      need.set(edge.componentUid, (need.get(edge.componentUid) ?? 0) + outstanding * edge.qtyPer);
    }
  }
  return true;
}

/** How many recipe layers sit under an item; 1 when every component is raw. */
function depthOf(uid: string, graph: KitGraph, seen = new Set<string>()): number {
  const kids = graph.childrenOf.get(uid);
  if (!kids?.length || seen.has(uid)) return 0;
  seen.add(uid);
  let deepest = 0;
  for (const edge of kids) {
    deepest = Math.max(deepest, depthOf(edge.componentUid, graph, seen));
  }
  seen.delete(uid);
  return deepest + 1;
}

/** Largest quantity `canBuild` still says yes to. */
export function deepBuildable(
  parentUid: string,
  freeStockOf: (uid: string) => number,
  graph: KitGraph,
): number {
  if (!graph.childrenOf.get(parentUid)?.length) return 0;
  if (!canBuild(parentUid, 1, freeStockOf, graph)) return 0;

  // Grow until it fails, then bisect. Capped so a recipe whose components are
  // effectively unlimited cannot spin.
  const CAP = 1_000_000;
  let lo = 1;
  let hi = 2;
  while (hi <= CAP && canBuild(parentUid, hi, freeStockOf, graph)) {
    lo = hi;
    hi *= 2;
  }
  if (hi > CAP) return CAP;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (canBuild(parentUid, mid, freeStockOf, graph)) lo = mid;
    else hi = mid;
  }
  return lo;
}

let graphCache: { at: number; graph: KitGraph } | null = null;

/** Drop the cached graph after an override changes what the rules would do. */
export function invalidateKitGraph(): void {
  graphCache = null;
}

/**
 * Everything the rules need, in two small queries.
 *
 * Cached for the same 30 seconds as the computed item set — every
 * computedItems call needs it, and the Products page asks twice over.
 */
export async function loadKitGraph(): Promise<KitGraph> {
  if (graphCache && Date.now() - graphCache.at < 30_000) return graphCache.graph;
  await ensureInsightsSchema();
  const pool = getPool();

  const [edges, forms] = await Promise.all([
    pool.query(`SELECT parent_uid, component_uid, qty_per FROM effective_bom WHERE qty_per > 0`),
    pool.query(
      `SELECT item_uid, form, derived_form, overridden, component_count,
              bought_qty, bought_bills, last_bought::date::text AS last_bought,
              buy_price, last_supplier,
              built_qty, built_lines, last_built::date::text AS last_built,
              note, decided_by, decided_at::text AS decided_at
       FROM kit_form`,
    ),
  ]);

  const childrenOf = new Map<string, KitEdge[]>();
  const parentsOf = new Map<string, KitEdge[]>();
  for (const r of edges.rows) {
    const edge: KitEdge = {
      parentUid: String(r.parent_uid),
      componentUid: String(r.component_uid),
      qtyPer: Number(r.qty_per),
    };
    const kids = childrenOf.get(edge.parentUid) ?? [];
    kids.push(edge);
    childrenOf.set(edge.parentUid, kids);
    const owners = parentsOf.get(edge.componentUid) ?? [];
    owners.push(edge);
    parentsOf.set(edge.componentUid, owners);
  }

  const form = new Map<string, KitFormRow>();
  for (const r of forms.rows) {
    form.set(String(r.item_uid), {
      itemUid: String(r.item_uid),
      form: (r.form as KitForm) ?? "made_here",
      derivedForm: (r.derived_form as KitForm) ?? "made_here",
      overridden: Boolean(r.overridden),
      componentCount: Number(r.component_count ?? 0),
      boughtQty: Number(r.bought_qty ?? 0),
      boughtBills: Number(r.bought_bills ?? 0),
      lastBought: (r.last_bought as string) ?? null,
      buyPrice: r.buy_price == null ? null : Number(r.buy_price),
      lastSupplier: (r.last_supplier as string) ?? null,
      builtQty: Number(r.built_qty ?? 0),
      builtLines: Number(r.built_lines ?? 0),
      lastBuilt: (r.last_built as string) ?? null,
      note: (r.note as string) ?? null,
      decidedBy: (r.decided_by as string) ?? null,
      decidedAt: (r.decided_at as string) ?? null,
    });
  }

  const graph: KitGraph = {
    childrenOf,
    parentsOf,
    form,
    topoOrder: topologicalOrder(childrenOf, parentsOf),
  };
  graphCache = { at: Date.now(), graph };
  return graph;
}

/** Why a suggested purchase quantity was held back. */
export type WithheldReason = "never_bought";

export interface KitFacts {
  /** Set when the item has a recipe of its own. */
  form: KitForm | null;
  derivedForm: KitForm | null;
  /** True when Allied set the form by hand rather than taking the default. */
  overridden: boolean;
  /** Complete kits already on the shelf, bought or previously built. */
  kitsOnHand: number;
  /**
   * How many more could be made in ONE build, from components as they sit —
   * a sub-assembly counts only at its own shelf quantity.
   */
  buildableNow: number;
  /**
   * How many could be made counting every layer: sub-assemblies that are
   * themselves out of stock but could be built from their own components.
   *
   * Always at least buildableNow. The gap between them is work, not stock —
   * DSSSH/80P reads 0 buildable and 1,269 deep, because its bolt packs are
   * empty while the bolts, nuts and washers to make them are not.
   */
  buildableDeep: number;
  /** Layers below this item, 1 when every component is a raw part. */
  buildDepth: number;
  /** Components that are themselves buildable, and so hide depth. */
  subAssemblyCount: number;
  /** kitsOnHand + buildableNow — what Allied could field in one operation. */
  totalAvailable: number;
  /** kitsOnHand + buildableDeep — what Allied could field, sub-builds allowed. */
  totalAvailableDeep: number;
  /** What one costs to make from components, at average cost. */
  buildCost: number | null;
  /** False when the roll-up has uncosted components and cannot be trusted. */
  buildCostComplete: boolean;
  /**
   * What Allied have actually paid per unit, weighted across every bill, and
   * who last supplied it. Null on the 500 items never bought complete — there
   * is no purchase price for something never purchased, and inventing one from
   * average_cost is what put a NZ$34,692 phantom line in the cart.
   */
  buyPrice: number | null;
  lastSupplier: string | null;
  /** Units held back from the purchase suggestion, and why. */
  withheld: { qty: number; reason: WithheldReason } | null;
  /** Quantity this item needs, as something to build rather than order. */
  buildPlanQty: number;
  /** This kit and one of its components are both being ordered. */
  doubleOrder: boolean;
}

export interface KitRuleSummary {
  kitsWithRecipe: number;
  /** Items Allied have genuinely bought complete, detected from bills. */
  boughtFromSupplier: number;
  madeHere: number;
  /**
   * Complete kits sitting on the shelf, summed across every kit item.
   *
   * This one is additive because each is a distinct physical unit. Buildable
   * deliberately is NOT summed here: four of Allied's kits are made from the
   * same ST1240S16 and N12S16 pool and each reports 15,492 buildable, but the
   * parts only stretch to 15,492 in total across all four. Adding them would be
   * precisely the double-count this feature exists to prevent, so the buildable
   * figure is only ever reported per item.
   */
  kitsOnHand: number;
  /** Kit products that can be built at all from parts on hand right now. */
  kitsWithBuildable: number;
  /** Buildable only once a sub-assembly is built first — invisible one level up. */
  kitsWithBuildableDeep: number;
  /** Reads zero buildable but is makeable with an extra build. */
  kitsBlockedBySubAssembly: number;
  /** Requirements reported as something to build rather than order. */
  buildPlans: number;
  buildPlanUnits: number;
  /** Kit + component both being ordered — needs a person. */
  doubleOrders: number;
}

export const EMPTY_KIT_SUMMARY: KitRuleSummary = {
  kitsWithRecipe: 0,
  boughtFromSupplier: 0,
  madeHere: 0,
  kitsOnHand: 0,
  kitsWithBuildable: 0,
  kitsWithBuildableDeep: 0,
  kitsBlockedBySubAssembly: 0,
  buildPlans: 0,
  buildPlanUnits: 0,
  doubleOrders: 0,
};

const round = (v: number, dp = 2): number => Number(v.toFixed(dp));

/**
 * Attach kit facts to a fully computed item set, in place.
 *
 * Runs after every item has its own suggestion, because availability and the
 * double-order check are relationships between two items and cannot be decided
 * row by row. Returns a summary so the caller can report what happened rather
 * than leaving it invisible.
 */
export function applyKitRules(items: ItemComputed[], graph: KitGraph): KitRuleSummary {
  const byUid = new Map(items.map((i) => [i.uid, i]));
  const summary: KitRuleSummary = { ...EMPTY_KIT_SUMMARY, kitsWithRecipe: graph.form.size };
  /*
   * One reading of free stock for the whole pass. A position we cannot see is
   * zero here, not "skip": an unknown shelf is not a full one, and treating it
   * as absent would let a deep build assume components it may not have.
   */
  const freeStockOf = (uid: string): number => Math.max(byUid.get(uid)?.qtyFreeStock ?? 0, 0);

  /*
   * The build route for one parent, measured against the item set in hand — so
   * at whatever date the caller asked for, never at today's.
   *
   * The scarcest component sets the ceiling. A component whose position we
   * cannot see (not inventoried, or a date before its last count) contributes
   * zero rather than being skipped: an unknown shelf is not a full one.
   * `costedComponents` is carried so the UI can refuse to draw a conclusion
   * from a roll-up with holes in it, since an uncosted part would otherwise
   * make an item look free to build.
   */
  const buildOptionFor = (parentUid: string): KitBuildOption | null => {
    const edges = graph.childrenOf.get(parentUid);
    if (!edges?.length) return null;
    let componentCost = 0;
    let costedComponents = 0;
    let componentsOutOfStock = 0;
    let buildableNow = Infinity;
    for (const e of edges) {
      const c = byUid.get(e.componentUid);
      const cost = c?.averageCost ?? 0;
      if (cost > 0) costedComponents += 1;
      componentCost += e.qtyPer * cost;
      const free = Math.max(c?.qtyFreeStock ?? 0, 0);
      if (free <= 0) componentsOutOfStock += 1;
      buildableNow = Math.min(buildableNow, Math.floor(free / e.qtyPer));
    }
    return {
      componentCount: edges.length,
      costedComponents,
      componentCost,
      buildableNow: Number.isFinite(buildableNow) ? buildableNow : 0,
      componentsOutOfStock,
    };
  };

  for (const item of items) {
    const row = graph.form.get(item.uid);
    if (!row) continue;
    const build = buildOptionFor(item.uid);

    /*
     * Availability, which is the whole point of the feature.
     *
     * Kits on hand are complete kits — bought from a supplier or built here
     * earlier, it makes no difference once they are on the shelf. Buildable is
     * what the scarcest component allows on top of that. Their sum is what
     * Allied can actually field, and it is the number the brief asks for.
     */
    const kitsOnHand = Math.max(item.qtyFreeStock ?? 0, 0);
    const buildableNow = Math.max(build?.buildableNow ?? 0, 0);
    /*
     * The same question asked through every layer.
     *
     * One level is the right answer to "what can we make this afternoon".
     * It is the wrong answer to "how many can we supply", and on the live file
     * it was wrong 155 times, 108 of them reading a flat zero against a kit
     * that was perfectly makeable given one extra build. Both figures are now
     * carried so the screen can say which it means.
     */
    const buildableDeep = Math.max(deepBuildable(item.uid, freeStockOf, graph), buildableNow);

    const facts: KitFacts = {
      form: row.form,
      derivedForm: row.derivedForm,
      overridden: row.overridden,
      kitsOnHand: round(kitsOnHand, 1),
      buildableNow: round(buildableNow, 1),
      buildableDeep: round(buildableDeep, 1),
      buildDepth: depthOf(item.uid, graph),
      subAssemblyCount: (graph.childrenOf.get(item.uid) ?? []).filter((e) =>
        graph.childrenOf.has(e.componentUid),
      ).length,
      totalAvailable: round(kitsOnHand + buildableNow, 1),
      totalAvailableDeep: round(kitsOnHand + buildableDeep, 1),
      buildCost: build && build.componentCount > 0 ? round(build.componentCost, 4) : null,
      buildCostComplete: build ? build.costedComponents === build.componentCount : false,
      buyPrice: row.buyPrice,
      lastSupplier: row.lastSupplier,
      withheld: null,
      buildPlanQty: 0,
      doubleOrder: false,
    };

    if (row.form === "made_here") summary.madeHere += 1;
    else summary.boughtFromSupplier += 1;
    summary.kitsOnHand += kitsOnHand;
    if (buildableNow > 0) summary.kitsWithBuildable += 1;
    if (buildableDeep > 0) summary.kitsWithBuildableDeep += 1;
    if (buildableNow === 0 && buildableDeep > 0) summary.kitsBlockedBySubAssembly += 1;

    /*
     * The one rule: something never bought complete is not put on a purchase
     * order, because there is no price to put on it. The requirement is real
     * and survives as a quantity to build.
     */
    if (row.form === "made_here" && item.suggestion && item.suggestion.qty > 0) {
      facts.withheld = { qty: item.suggestion.qty, reason: "never_bought" };
      facts.buildPlanQty = item.suggestion.qty;
      summary.buildPlans += 1;
      summary.buildPlanUnits += item.suggestion.qty;
      item.suggestion = null;
    }

    item.kit = facts;
  }

  summary.kitsOnHand = round(summary.kitsOnHand, 1);
  summary.buildPlanUnits = round(summary.buildPlanUnits, 1);

  /*
   * The double order.
   *
   * A kit Allied genuinely buy can be ordered while its components are also
   * ordered, and that is sometimes right — but it is also how one requirement
   * gets bought twice, in two forms. Flagged on both sides so it is visible
   * from whichever line they are looking at.
   */
  for (const [parentUid, edges] of graph.childrenOf) {
    const kit = byUid.get(parentUid);
    if (!kit?.suggestion || !kit.kit) continue;
    const clashing = edges
      .map((e) => byUid.get(e.componentUid))
      .filter((c): c is ItemComputed => Boolean(c?.suggestion));
    if (!clashing.length) continue;
    kit.kit.doubleOrder = true;
    kit.flags.push("kit_double_order");
    summary.doubleOrders += 1;
    for (const c of clashing) {
      if (c.kit) c.kit.doubleOrder = true;
      if (!c.flags.includes("kit_double_order")) c.flags.push("kit_double_order");
    }
  }

  return summary;
}

/**
 * Record Allied's override of what the purchase bills imply.
 *
 * This is the conversion mechanism the brief asks for: an item moves between
 * kit and component tracking by changing this one field, and every figure
 * downstream recomputes from it.
 */
export async function setKitForm(params: {
  itemUid: string;
  form: KitForm;
  note?: string | null;
}): Promise<void> {
  await ensureInsightsSchema();
  await inTransaction(getPool(), (client) => setKitFormOn(client, params));
  invalidateKitGraph();
}

/** Drop the override, so the item falls back to what its bills say. */
export async function clearKitForm(itemUid: string): Promise<void> {
  await ensureInsightsSchema();
  await inTransaction(getPool(), (client) => clearKitFormOn(client, itemUid));
  invalidateKitGraph();
}

/*
 * The override is one of Allied's decisions and left no record until 1.20:
 * setting it overwrote who had decided and when, and clearing it deleted the
 * row. Each write now logs the row as it was and as it is
 * (platform_change_log), on the same client, so the two commit together.
 *
 * The `...On(client, ...)` halves are the write and its log row; the functions
 * above open the transaction and drop the cached graph once it has committed.
 * They are separate so the tests can run a write against a recording client:
 * `npm test` has no database.
 */

/** Allied's override for one item as stored, or null when its bills decide. */
async function kitPolicyOf(
  db: Pick<PoolClient, "query">,
  itemUid: string,
): Promise<Record<string, unknown> | null> {
  const r = await db.query(
    `SELECT item_uid, form, note, decided_by, decided_at
     FROM platform_kit_policy WHERE item_uid = $1`,
    [itemUid],
  );
  return (r.rows[0] as Record<string, unknown>) ?? null;
}

export async function setKitFormOn(
  client: PoolClient,
  params: { itemUid: string; form: KitForm; note?: string | null },
): Promise<void> {
  const before = await kitPolicyOf(client, params.itemUid);
  // decided_by is whoever is signed in (1.20), never a name the browser sent.
  await client.query(
    `INSERT INTO platform_kit_policy (item_uid, form, note, decided_by, decided_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (item_uid) DO UPDATE
       SET form = EXCLUDED.form, note = EXCLUDED.note,
           decided_by = EXCLUDED.decided_by, decided_at = NOW()`,
    [params.itemUid, params.form, params.note ?? null, actorName()],
  );
  await logChange(client, {
    entity: "kit_form",
    itemUid: params.itemUid,
    action: "set_kit_form",
    before,
    after: await kitPolicyOf(client, params.itemUid),
    detail: { form: params.form },
  });
}

export async function clearKitFormOn(client: PoolClient, itemUid: string): Promise<void> {
  const before = await kitPolicyOf(client, itemUid);
  await client.query(`DELETE FROM platform_kit_policy WHERE item_uid = $1`, [itemUid]);
  await logChange(client, {
    entity: "kit_form",
    itemUid,
    action: "clear_kit_form",
    before,
    after: await kitPolicyOf(client, itemUid),
    // No form of Allied's own any more: the purchase bills decide again.
    detail: { form: null },
  });
}
