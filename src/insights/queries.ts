import { businessToday } from "./businessDate.js";
import { config } from "../config.js";
import { getPool } from "../db.js";
import { ensureInsightsSchema } from "../sync/schema.js";
import { OPEN_PO_DOC, OUTSTANDING, OUTSTANDING_LINE } from "../sync/openPo.js";
import { openPoSchedule, promisedHistory, scheduleFacts, summariseSchedule, type ScheduleRow } from "./incoming.js";
import {
  NO_GAP_FIELDS,
  projectionInput,
  projectItem,
  runsOutBeforeNextDelivery,
  type GapFields,
} from "./projection.js";
import type { PoolClient } from "pg";
import { actorName } from "../auth/actor.js";
import { inTransaction, logChange, supplierMetaOf, supplierStateOf } from "./changeLog.js";
import { ITEM_BILL_LINES_SQL, billLineCost, lastCostKey, latestLines } from "./lastCost.js";
import {
  applyKitRules,
  deepBuildable,
  EMPTY_KIT_SUMMARY,
  loadKitGraph,
  type KitFacts,
  type KitRuleSummary,
} from "./kits.js";
import {
  itemLocationsBlock,
  linkedTo,
  locationByCode,
  locationIndex,
  meetsCheck,
  summaryForItem,
  type LocationCheckKey,
  type LocationIndex,
} from "./locations.js";
import {
  assembleAutobuildList,
  BOM_MAX_DEPTH,
  itemRecipeBlock,
  itemSeenNotCountedIn,
  itemUsedInAll,
  locationsOrNull,
  parseInclude,
  productFiguresOf,
  readParentsOf,
  readRecipeItems,
  readRecipeParents,
  type ProductFigures,
} from "./autobuild.js";

/**
 * Analytics over the mirrored MYOB data.
 *
 * Interpretation rules (documented for Allied in the UI glossary):
 * - Position quantities (on hand / committed / on order / available) are MYOB
 *   facts taken from the item master, never recomputed by us.
 * - Direct demand = item-layout sales invoice lines. Credit notes carry
 *   negative quantities and net demand down automatically.
 * - Component consumption = negative lines on Inventory Build transactions.
 *   These are separate MYOB movements from sales, so adding them to direct
 *   demand does not double count.
 * - Transfers and inventory adjustments are never treated as demand.
 * - Weekly demand uses the trailing 90 days; if an item had no activity in 90
 *   days but did in 365, the 365-day rate is used (flagged "slow").
 * - MYOB's QuantityAvailable INCLUDES stock on order (verified against
 *   Allied's file: available = on hand - committed + on order for every item
 *   with an open PO). It is shown as a MYOB fact but never used in analysis.
 *   Cover, buildability and purchasing suggestions use free stock
 *   (on hand - committed) so incoming supply is only counted once, as
 *   "incoming" from open purchase orders.
 */

/**
 * Supplier regions are PLATFORM labels, not MYOB data. The label is derived
 * automatically from the supplier's MYOB address country and can be
 * overridden per supplier by Allied staff (platform_supplier_meta.region).
 * Fixed set keeps the split meaningful: the question Allied asks is
 * "NZ vs China (vs other) — where is our stock coming from?".
 */
export const SUPPLIER_REGIONS = ["NZ", "Australia", "China", "Overseas — other"] as const;
export type SupplierRegion = (typeof SUPPLIER_REGIONS)[number];

export function autoRegion(country: string | null | undefined): SupplierRegion | null {
  if (!country) return null;
  const c = country.trim().toLowerCase();
  if (!c) return null;
  if (["new zealand", "nz", "aotearoa", "new zealand (aotearoa)"].includes(c)) return "NZ";
  if (["australia", "au", "aus"].includes(c)) return "Australia";
  if (["china", "cn", "prc", "people's republic of china", "china (mainland)"].includes(c))
    return "China";
  return "Overseas — other";
}

/**
 * Demand window options.
 *
 * `windowMonths` is the rolling window Allied choose, 6 by default: a 12-month
 * average flattens their spiky demand profile, so the shorter window is the
 * one that reflects how the business actually moves. Wider views are one click
 * away in the control bar.
 *
 * `longMonths` is a wider look-back used only for items with no activity inside
 * the chosen window, so a genuine slow mover still gets a rate rather than a
 * blank. It must stay strictly wider than the window or that fallback can never
 * fire and nothing is ever detected as a slow mover — hence twice the window,
 * floored at 12 months.
 *
 * Everything is measured up to `asAt`, not to today, so demand and stock
 * position always describe the same moment.
 */
export interface DemandWindow {
  asAt: string;
  windowMonths: number;
  longMonths: number;
}

export const DEFAULT_WINDOW_MONTHS = 6;

/**
 * A date that exists, not merely one shaped like a date.
 *
 * The pattern alone let "2026-02-31" through to be interpolated into SQL, where
 * Postgres rejected it and the reader got a 500 carrying a raw database error.
 * Round-tripping through Date catches the impossible ones; the upper bound
 * catches a far-future date, which the picker prevents but a hand-edited or
 * bookmarked URL does not.
 */
function validAsAt(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return null;
  return v > businessToday() ? null : v;
}

export function resolveWindow(o?: Partial<DemandWindow>): DemandWindow {
  const windowMonths = clampMonths(o?.windowMonths, DEFAULT_WINDOW_MONTHS);
  return {
    asAt: validAsAt(o?.asAt) ?? businessToday(),
    windowMonths,
    longMonths: Math.max(
      clampMonths(o?.longMonths, 12),
      Math.min(windowMonths * 2, 60),
    ),
  };
}

/** Months are interpolated into SQL, so they must be whole and bounded. */
function clampMonths(v: unknown, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 60 ? n : fallback;
}

/**
 * The floor for the dead-stock test: a year, or the window when it is wider.
 *
 * The floor stops a narrow view redefining the term — at a 3-month window,
 * plenty of ordinary items have not moved, and none of them are dead. Above a
 * year the window takes over instead, because the reader can see those older
 * movements on screen and calling the item dead would contradict them.
 *
 * Safe as a FILTER over the long look-back because longMonths is floored at 12.
 */
const DEAD_STOCK_MONTHS = 12;

/*
 * THE WINDOW IS HALF-OPEN, and that is deliberate: `(asAt − N months, asAt]`.
 *
 * Both bounds used to be inclusive, which made a "6 month" window 184 days
 * long while the rate divided it by `weeksIn(6)` = 26.09 weeks, or 182.6 days.
 * Every demand rate in the product was therefore ~0.5% high, and with it every
 * cover figure, every excess calculation and every order quantity. Small, but
 * it was a bias rather than noise — it only ever leaned one way.
 */
const demandCte = (w: DemandWindow): string => `
  direct_demand AS (
    SELECT l.item_uid,
           COALESCE(SUM(l.qty) FILTER (WHERE i.date <= '${w.asAt}'::date AND i.date > '${w.asAt}'::date - make_interval(months => ${w.windowMonths})), 0)::float8 AS direct_window,
           COALESCE(SUM(l.qty) FILTER (WHERE i.date > '${w.asAt}'::date - make_interval(months => ${DEAD_STOCK_MONTHS})), 0)::float8 AS direct_year,
           COALESCE(SUM(l.qty), 0)::float8 AS direct_long
    FROM myob_sale_invoice_lines l
    JOIN myob_sale_invoices i ON i.uid = l.invoice_uid
    WHERE i.date <= '${w.asAt}'::date AND i.date > '${w.asAt}'::date - make_interval(months => ${w.longMonths}) AND l.item_uid IS NOT NULL
    GROUP BY l.item_uid
  ),
  component_demand AS (
    SELECT bl.item_uid,
           COALESCE(SUM(-bl.qty) FILTER (WHERE b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.windowMonths})), 0)::float8 AS comp_window,
           COALESCE(SUM(-bl.qty) FILTER (WHERE b.date > '${w.asAt}'::date - make_interval(months => ${DEAD_STOCK_MONTHS})), 0)::float8 AS comp_year,
           COALESCE(SUM(-bl.qty), 0)::float8 AS comp_long
    FROM myob_build_lines bl
    JOIN myob_builds b ON b.uid = bl.build_uid
    WHERE bl.qty < 0 AND bl.item_uid IS NOT NULL
      AND b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.longMonths})
    GROUP BY bl.item_uid
  ),
  /*
   * Incoming is NOT computed here.
   *
   * It used to be, with no as-at bound, while item_position_at bounded its own
   * on-order figure by the selected date. The two then disagreed on every
   * historical view: WR16301.5S16 at 31 July showed "On order 0" beside "Open
   * PO incoming 158,000", and the purchase suggestion was netted off against
   * 812,053 units of orders that had not been raised yet.
   *
   * One definition, in one place. incomingQty is read from pos.on_order, so
   * the two cannot drift apart again.
   */
  bom_usage AS (
    SELECT component_uid AS item_uid,
           COUNT(DISTINCT parent_uid)::int AS parent_count
    FROM effective_bom
    GROUP BY component_uid
  ),
  -- Products that depend on a component through any number of levels, e.g. a
  -- bolt inside a bolt pack inside a dressing set. Depth-capped and
  -- cycle-guarded; used for operational importance, not for quantities.
  bom_usage_deep AS (
    WITH RECURSIVE up AS (
      SELECT component_uid AS item_uid, parent_uid, 1 AS depth,
             ARRAY[component_uid, parent_uid] AS path
      FROM effective_bom
      UNION ALL
      SELECT u.item_uid, b.parent_uid, u.depth + 1, u.path || b.parent_uid
      FROM effective_bom b
      JOIN up u ON b.component_uid = u.parent_uid
      WHERE u.depth < 6 AND NOT b.parent_uid = ANY(u.path)
    )
    SELECT item_uid, COUNT(DISTINCT parent_uid)::int AS parent_count_deep
    FROM up
    GROUP BY item_uid
  ),
  bom_parents AS (
    SELECT parent_uid AS item_uid,
           COUNT(DISTINCT component_uid)::int AS component_count
    FROM effective_bom
    GROUP BY parent_uid
  ),
  built_output AS (
    SELECT bl.item_uid,
           COALESCE(SUM(bl.qty) FILTER (WHERE b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.windowMonths})), 0)::float8 AS built_window
    FROM myob_build_lines bl
    JOIN myob_builds b ON b.uid = bl.build_uid
    WHERE bl.qty > 0 AND bl.item_uid IS NOT NULL
      AND b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.longMonths})
    GROUP BY bl.item_uid
  ),
  purchased_qty AS (
    SELECT l.item_uid,
           COALESCE(SUM(l.qty) FILTER (WHERE b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.windowMonths})), 0)::float8 AS bought_window
    FROM myob_purchase_bill_lines l
    JOIN myob_purchase_bills b ON b.uid = l.bill_uid
    WHERE l.item_uid IS NOT NULL AND b.date <= '${w.asAt}'::date AND b.date > '${w.asAt}'::date - make_interval(months => ${w.longMonths})
    GROUP BY l.item_uid
  ),
  -- Parent units sold in the last 90 days that were NOT built or bought in
  -- the same window: they left the door out of finished stock made earlier.
  -- Replacing them by building would pull components that MYOB has not
  -- recorded yet, so this is POTENTIAL demand. It is reported separately and
  -- never added to measured demand, cover, suggestions or the risk score.
  parent_unexplained AS (
    SELECT b.parent_uid, b.component_uid, b.qty_per,
           GREATEST(
             COALESCE(dd.direct_window, 0) - COALESCE(bo.built_window, 0) - COALESCE(pq.bought_window, 0),
             0
           ) AS units
    FROM effective_bom b
    LEFT JOIN direct_demand dd ON dd.item_uid = b.parent_uid
    LEFT JOIN built_output bo ON bo.item_uid = b.parent_uid
    LEFT JOIN purchased_qty pq ON pq.item_uid = b.parent_uid
  ),
  potential_demand AS (
    SELECT component_uid AS item_uid,
           SUM(units * qty_per)::float8 AS potential_window,
           COUNT(*) FILTER (WHERE units > 0)::int AS potential_parents
    FROM parent_unexplained
    GROUP BY component_uid
  ),
  dominant_supplier AS (
    SELECT DISTINCT ON (l.item_uid)
           l.item_uid, b.supplier_uid, b.supplier_name
    FROM myob_purchase_bill_lines l
    JOIN myob_purchase_bills b ON b.uid = l.bill_uid
    WHERE l.item_uid IS NOT NULL AND b.supplier_uid IS NOT NULL
    GROUP BY l.item_uid, b.supplier_uid, b.supplier_name
    ORDER BY l.item_uid, SUM(COALESCE(l.total, 0)) DESC
  ),
  -- Allied's own supplier assignment for an item. The preferred row wins over
  -- MYOB's primary field and over the inferred supplier; alternates are
  -- counted so the UI can show "2 more suppliers on file".
  assigned_supplier AS (
    SELECT s.item_uid, s.supplier_uid, s.supplier_item_number,
           sup.name AS supplier_name,
           (SELECT COUNT(*)::int FROM platform_item_suppliers x WHERE x.item_uid = s.item_uid) AS assigned_count
    FROM platform_item_suppliers s
    JOIN myob_suppliers sup ON sup.uid = s.supplier_uid
    WHERE s.is_preferred
  ),
  assigned_any AS (
    SELECT item_uid, COUNT(*)::int AS assigned_count
    FROM platform_item_suppliers
    GROUP BY item_uid
  ),
  -- Allied's ruling that an item has no supplier at all. Without it, an
  -- unassigned item falls back to MYOB's primary field and then to purchase
  -- history, so a supplier they had deliberately removed would reappear.
  ruled_no_supplier AS (
    SELECT item_uid FROM platform_item_no_supplier
  )
`;

/*
 * The effective supplier, in one place because three joins hang off it.
 *
 * Allied's preferred assignment wins. Failing that, MYOB's primary field and
 * then the dominant supplier from purchase history — unless Allied have ruled
 * the item has none, which stops the fall-through dead.
 */
const EFFECTIVE_SUPPLIER_UID = `COALESCE(
    asg.supplier_uid,
    CASE WHEN nos.item_uid IS NULL
         THEN COALESCE(it.primary_supplier_uid, ds.supplier_uid) END
  )`;

const itemSelect = (w: DemandWindow): string => `
  SELECT it.uid, it.number, it.name, it.description,
         it.is_active, it.is_bought, it.is_sold, it.is_inventoried,
         pos.on_hand, pos.committed, pos.free_stock, pos.on_order,
         pos.anchor_date::text AS anchor_date, pos.anchor_source, pos.anchor_qty,
         pos.movements_since_anchor, pos.myob_on_hand, pos.myob_committed,
         pos.divergence,
         /*
          * Average cost AS AT THE DATE, not as at today.
          *
          * The myob_items.average_cost column is a live figure that moves with every
          * receipt, so valuing a historical shelf with it prices July's stock
          * at today's cost. B1675S16 moved from $2.04 to $1.05 in a single day
          * on a container arrival — enough to make a month-end valuation wrong
          * and, worse, to make this screen disagree with the daily snapshot
          * table, which has always stored the cost that applied on the day.
          *
          * The snapshot is the authority wherever one exists. Before the
          * history starts there is no cost history to consult, so it falls back
          * to the live figure — the best available answer, and the same one it
          * gave before.
          */
         COALESCE(dp.average_cost, it.average_cost) AS average_cost,
         it.current_value, it.base_selling_price,
         /*
          * MYOB's minimum is carried for reference only. The one that drives
          * the below-minimum flag, the risk score and the order quantity is
          * Allied's own, set on the Minimum Stock Review page — see the note
          * on platform_min_stock.
          */
         it.min_level AS myob_min_level,
         ms.min_level AS applied_min_level,
         ms.basis AS min_basis,
         ms.window_months AS min_window_months,
         ms.monthly_burn AS min_monthly_burn,
         ms.lead_time_days AS min_lead_time_days,
         ms.set_at AS min_set_at,
         it.reorder_qty,
         it.primary_supplier_uid, it.primary_supplier_name, it.supplier_item_number,
         it.product_type, it.product_finish,
         COALESCE(tg.tags, ARRAY[]::text[]) AS tags,
         it.synced_at,
         ds.supplier_uid AS inferred_supplier_uid,
         ds.supplier_name AS inferred_supplier_name,
         asg.supplier_uid AS assigned_supplier_uid,
         asg.supplier_name AS assigned_supplier_name,
         asg.supplier_item_number AS assigned_supplier_item_number,
         COALESCE(aa.assigned_count, 0) AS assigned_supplier_count,
         (nos.item_uid IS NOT NULL) AS supplier_ruled_none,
         sup.country AS supplier_country,
         sm.region AS supplier_region_override,
         /*
          * How long a replacement actually takes to arrive. Allied's own figure
          * wins over the measured one; the measured one excludes same-day
          * pairs, which are paperwork entered after the goods landed rather
          * than a wait. Null means never measured, and the arithmetic then
          * behaves exactly as it did before lead time existed.
          */
         COALESCE(ilt.lead_time_days, sm.lead_time_days, slt.median_lead_days)::float8 AS lead_time_days,
         ilt.lead_time_days::float8 AS item_lead_days,
         sm.lead_time_days::float8 AS supplier_lead_days,
         slt.median_lead_days::float8 AS measured_lead_days,
         slt.orders_measured AS lead_time_orders,
         COALESCE(dd.direct_window, 0) AS direct_window,
         COALESCE(dd.direct_year, 0) AS direct_year,
         COALESCE(dd.direct_long, 0) AS direct_long,
         COALESCE(cd.comp_window, 0) AS comp_window,
         COALESCE(cd.comp_year, 0) AS comp_year,
         COALESCE(cd.comp_long, 0) AS comp_long,
         COALESCE(u.parent_count, 0) AS parent_count,
         COALESCE(ud.parent_count_deep, 0) AS parent_count_deep,
         COALESCE(p.component_count, 0) AS component_count,
         COALESCE(pot.potential_window, 0) AS potential_window,
         COALESCE(pot.potential_parents, 0) AS potential_parents
  FROM myob_items it
  JOIN item_position_at('${w.asAt}'::date) pos ON pos.item_uid = it.uid
  LEFT JOIN (
    SELECT item_uid, ARRAY_AGG(tag ORDER BY tag) AS tags
    FROM platform_item_tags GROUP BY item_uid
  ) tg ON tg.item_uid = it.uid
  LEFT JOIN direct_demand dd ON dd.item_uid = it.uid
  LEFT JOIN component_demand cd ON cd.item_uid = it.uid
  LEFT JOIN bom_usage u ON u.item_uid = it.uid
  LEFT JOIN bom_usage_deep ud ON ud.item_uid = it.uid
  LEFT JOIN bom_parents p ON p.item_uid = it.uid
  LEFT JOIN potential_demand pot ON pot.item_uid = it.uid
  LEFT JOIN dominant_supplier ds ON ds.item_uid = it.uid
  LEFT JOIN assigned_supplier asg ON asg.item_uid = it.uid
  LEFT JOIN assigned_any aa ON aa.item_uid = it.uid
  LEFT JOIN ruled_no_supplier nos ON nos.item_uid = it.uid
  LEFT JOIN myob_suppliers sup
    ON sup.uid = ${EFFECTIVE_SUPPLIER_UID}
  LEFT JOIN platform_supplier_meta sm
    ON sm.supplier_uid = ${EFFECTIVE_SUPPLIER_UID}
  LEFT JOIN supplier_lead_time slt
    ON slt.supplier_uid = ${EFFECTIVE_SUPPLIER_UID}
  LEFT JOIN platform_daily_position dp
    ON dp.item_uid = it.uid AND dp.as_at_date = '${w.asAt}'::date
  LEFT JOIN platform_min_stock ms ON ms.item_uid = it.uid
  LEFT JOIN platform_item_lead_time ilt ON ilt.item_uid = it.uid
`;

export interface ItemComputed {
  uid: string;
  number: string | null;
  name: string | null;
  description: string | null;
  isActive: boolean | null;
  isInventoried: boolean | null;
  isBought: boolean | null;
  isSold: boolean | null;
  qtyOnHand: number | null;
  qtyCommitted: number | null;
  /** How this item's on-hand figure was reached — shown in the UI. */
  anchorDate: string | null;
  anchorSource: string | null;
  anchorQty: number | null;
  movementsSinceAnchor: number;
  /** MYOB's own figures, carried for comparison only. */
  myobOnHand: number | null;
  myobCommitted: number | null;
  divergence: number | null;
  qtyOnOrder: number | null;
  qtyAvailable: number | null;
  /** on hand - committed. MYOB's "available" also adds on-order stock. */
  qtyFreeStock: number | null;
  averageCost: number | null;
  /** Our on hand x average cost. Never MYOB's stored CurrentValue. */
  currentValue: number | null;
  /** MYOB's stored value, carried for comparison only. */
  myobStockValue: number | null;
  baseSellingPrice: number | null;
  /**
   * The minimum stock level in force: Allied's applied figure, or null when
   * none has been set. This is what below_min, the risk score and the order
   * quantity read. MYOB's own minimum is in myobMinLevel and drives nothing.
   */
  minLevel: number | null;
  /** How the minimum was arrived at, for the screens that show it. */
  minStock: {
    level: number;
    basis: "window" | "manual";
    windowMonths: number | null;
    monthlyBurn: number | null;
    leadTimeDays: number | null;
    setAt: string | null;
  } | null;
  /** MYOB's minimum level, shown for reference only. */
  myobMinLevel: number | null;
  reorderQty: number | null;
  /** Effective supplier, in precedence order: Allied's preferred assignment,
   * else MYOB's primary supplier, else the dominant supplier inferred from
   * purchase-bill history. `supplierSource` says which applied. */
  supplierUid: string | null;
  supplierName: string | null;
  supplierSource: "allied" | "myob" | "inferred" | null;
  /**
   * Allied have ruled this item has no supplier, so the MYOB and purchase
   * history fallbacks are suppressed. `supplierSource` is "allied" with a null
   * name — a deliberate blank, not an unknown one.
   */
  supplierRuledNone: boolean;
  supplierItemNumber: string | null;
  /** MYOB CustomList1/2, kept as independent facets — never concatenated. */
  productType: string | null;
  productFinish: string | null;
  /** Allied's own free-text tags. */
  tags: string[];
  /** How many suppliers Allied has recorded for this item (0 = none yet). */
  supplierCount: number;
  /** Platform label: user override, else auto from MYOB address country. */
  supplierRegion: string | null;
  supplierRegionSource: "user" | "auto" | null;
  syncedAt: string | null;
  demand: {
    /** Sales inside the chosen rolling window. */
    directWindow: number;
    /** Sales over the wider look-back, used when the window is empty. */
    directLong: number;
    componentWindow: number;
    componentLong: number;
    weekly: number;
    basis: "window" | "long" | "none";
    /** The window these figures were measured over, for labelling. */
    windowMonths: number;
    longMonths: number;
    asAt: string;
  };
  incomingQty: number;
  parentCount: number;
  /** Products depending on this item at any depth (bolt → pack → set). */
  parentCountDeep: number;
  componentCount: number;
  /**
   * Component pull implied by packs/kits that sold more than were built or
   * bought in the last 90 days. Inferred, never measured — reported alongside
   * demand but deliberately excluded from weekly, cover, suggestion and risk.
   */
  potential: {
    qtyWindow: number;
    weekly: number;
    parentCount: number;
    understatesMeasured: boolean;
  };
  coverWeeks: number | null;
  /**
   * Cover counting everything on order as if it were already on the shelf:
   * Available (free stock + on order) ÷ weekly demand, to 1 dp. Allied asked
   * to see it beside free-stock cover (1.3): BN1665G read 1.9w on free stock
   * alone and 14.0w with its 2,000 on order (live, 13 Oct). It says nothing
   * about WHEN that stock lands, so it is only ever compared with lead time
   * (coverBelowLeadTime, which reads the unrounded value and adds the 30-point
   * "below lead time" risk factor). Free-stock cover still drives the colours,
   * the low-cover risk points and the order of "Reorder now"; the suggestion
   * uses no cover figure, netting free stock and on order once each. Null
   * exactly when coverWeeks is.
   */
  coverWeeksInclOnOrder: number | null;
  /**
   * Measured wait between raising a purchase order and the goods being billed,
   * for this item's effective supplier. Allied's own override wins; null means
   * it has never been measured, and lead time then contributes nothing to any
   * calculation. Drives the order quantity and the cover_below_lead_time flag.
   */
  leadTimeDays: number | null;
  leadTimeWeeks: number | null;
  /**
   * Where the lead time came from, in precedence order: set by Allied on this
   * item, set by Allied on the supplier, or measured from their orders.
   */
  leadTimeSource: "item" | "supplier" | "measured" | null;
  leadTimeOrders: number;
  /** The three candidates, so a screen can show what an override is overriding. */
  leadTimeItemDays: number | null;
  leadTimeSupplierDays: number | null;
  leadTimeMeasuredDays: number | null;
  /** Cover runs out before a replacement can land. */
  coverBelowLeadTime: boolean;
  /**
   * Stock beyond the target cover, when it is material. Value tied up that
   * Allied could stop reordering — the counterpart to shortage risk.
   */
  excess: { units: number; value: number; coverWeeks: number } | null;
  flags: string[];
  risk: { score: number; factors: { label: string; points: number }[] };
  suggestion: {
    qty: number;
    rationale: Record<string, number | string | null>;
  } | null;
  /**
   * Prebuilt-kit relationships (P7). Set on any item that has a recipe, sits
   * inside someone else's, or had its suggestion changed by a kit rule; null
   * on the ~2,500 items with no kit relationship at all.
   *
   * Filled by applyKitRules after every row is computed, because these are
   * facts about the relationship between two items and cannot be decided one
   * row at a time.
   */
  kit: KitFacts | null;
  /*
   * Stock gaps (1.10): when free stock runs out against today's dated
   * deliveries (projection.ts). Attached by computedItems after the kit
   * rules, on every item, and null at a past date (MYOB keeps no PO
   * history), with GAP_ENABLED off, or after a failure. Optional only so
   * computeItem, which must never see them, can return without them.
   * Nothing calculates from them: not the suggestion, flags, risk, either
   * cover figure, the cart or the daily rows.
   */
  gap?: GapFields["gap"];
  gapStatus?: GapFields["gapStatus"];
  nextDelivery?: GapFields["nextDelivery"];
  incomingOverdueQty?: GapFields["incomingOverdueQty"];
}

/*
 * Weekly demand, unrounded, and the look-back it came from. Weeks per month
 * are averaged over a year, so a 6-month window is 26.09 weeks rather than a
 * rough 26: the rate feeds cover and order quantities. Nothing sold inside
 * the chosen window falls back to the wider look-back rather than reporting
 * a slow mover as having no demand at all.
 *
 * Shared (1.13) by computeItem and suggestionInputs. demand.weekly is served
 * to 3 dp (SPW12G 546.5845… a week on the 26 Aug copy, served as 546.585),
 * so the cart rebuilds a suggestion from the exact rate computeItem used,
 * not the served one, and its round trip is exact rather than nearly so.
 */
export function demandRate(d: {
  directWindow: number;
  componentWindow: number;
  directLong: number;
  componentLong: number;
  windowMonths: number;
  longMonths: number;
}): { weekly: number; basis: "window" | "long" | "none" } {
  const weeksIn = (months: number) => (months * 365.25) / 12 / 7;
  const totalWindow = d.directWindow + d.componentWindow;
  const totalLong = d.directLong + d.componentLong;
  if (totalWindow > 0) return { weekly: totalWindow / weeksIn(d.windowMonths), basis: "window" };
  if (totalLong > 0) return { weekly: totalLong / weeksIn(d.longMonths), basis: "long" };
  return { weekly: 0, basis: "none" };
}

/** Where a lead time came from, in precedence order: the item, the supplier, measured. */
function leadSourceOf(
  leadDays: number | null,
  itemLeadDays: number | null,
  supplierLeadDays: number | null,
): ItemComputed["leadTimeSource"] {
  if (leadDays == null) return null;
  if (itemLeadDays != null) return "item";
  if (supplierLeadDays != null) return "supplier";
  return "measured";
}

/** How a suggestion's rationale names where its lead time came from. */
export function leadSourceLabel(source: ItemComputed["leadTimeSource"], orders: number): string {
  if (source == null) return "not measured";
  if (source === "item") return "set by Allied on this item";
  if (source === "supplier") return "set by Allied on the supplier";
  return `measured over ${orders} orders`;
}

/** Everything one purchase suggestion is built from (suggestOrderQty). */
export interface SuggestionInputs {
  /** Weekly demand, unrounded (demandRate). */
  weekly: number;
  basis: "window" | "long" | "none";
  /** On hand − committed; null where the position isn't known, and then nothing is suggested. */
  freeStock: number | null;
  incoming: number;
  /** Free stock is below the applied minimum (the below_min flag). */
  belowMin: boolean;
  /** Allied's applied minimum as stored; null where none is applied. */
  minLevel: number | null;
  /**
   * The lead-time stock that minimum stands for, where it is not minLevel
   * itself: a window minimum re-derived at another supplier's lead (1.13,
   * cart.ts supplierSuggestion). Absent, the minimum is the lead-time stock.
   */
  minLeadStock?: number | null;
  /** The lead time the suggestion is built on; null where none is known. */
  leadDays: number | null;
  /** The rationale's words for where leadDays came from (leadSourceLabel). */
  leadSource: string;
  /** MYOB's reorder multiple; the quantity is rounded up to it. */
  reorderMultiple: number | null;
  targetCoverWeeks: number;
}

/**
 * The purchase suggestion: weekly × target cover + lead-time stock − free
 * stock − on order, rounded up to the reorder multiple. The lead-time stock
 * is the applied minimum where one is applied, else weekly × lead weeks (see
 * computeItem for why it is one or the other, never both).
 *
 * Pure, and the only place the arithmetic lives (1.13). computeItem calls it
 * on the item's effective supplier's lead; the cart calls it again on a
 * chosen supplier's own lead for a line under anyone else (cart.ts
 * supplierSuggestion). On the 26 Aug copy it gives every one of the 3,103
 * items exactly the suggestion computeItem gave before it was moved here.
 *
 * Null where nothing can be suggested: the position is unknown, or there is
 * no demand and the item is not below its minimum. Otherwise the working,
 * with qty 0 when free stock and on order already cover it (computeItem
 * then has no suggestion, as before; the cart shows 0).
 */
export function suggestOrderQty(i: SuggestionInputs): ItemComputed["suggestion"] {
  if (i.freeStock == null || !(i.weekly > 0 || i.belowMin)) return null;
  const leadWeeks = i.leadDays != null && i.leadDays > 0 ? i.leadDays / 7 : 0;
  const target = i.targetCoverWeeks;
  const leadStock =
    i.minLevel != null ? Math.max(i.minLeadStock ?? i.minLevel, 0) : i.weekly * leadWeeks;
  const raw = i.weekly * target + leadStock - i.freeStock - i.incoming;
  const multiple = i.reorderMultiple;
  const qty =
    raw <= 0 ? 0 : multiple && multiple > 0 ? Math.ceil(raw / multiple) * multiple : Math.ceil(raw);
  return {
    qty,
    rationale: {
      weeklyDemand: Number(i.weekly.toFixed(2)),
      demandBasis: i.basis,
      targetCoverWeeks: target,
      leadTimeWeeks: leadWeeks > 0 ? Number(leadWeeks.toFixed(1)) : 0,
      leadTimeDays: i.leadDays,
      leadTimeSource: i.leadSource,
      minLevel: i.minLevel ?? 0,
      /*
       * The lead-time stock the order is built around, and where it came
       * from: Allied's applied minimum, or the live rate × lead time
       * where none has been applied. One or the other, never both.
       */
      leadStock: Number(leadStock.toFixed(1)),
      leadStockSource: i.minLevel != null ? "minimum" : "lead time",
      freeStock: i.freeStock,
      incoming: i.incoming,
      rawNeed: Number(raw.toFixed(1)),
      reorderMultiple: multiple ?? null,
    },
  };
}

/**
 * The inputs computeItem gave suggestOrderQty for this item, read back off
 * the computed item (1.13), so the cart can change only the lead time.
 * suggestOrderQty(suggestionInputs(item)) is the item's own suggestion,
 * qty 0 included; test/suggest-qty.test.ts holds it to that.
 */
export function suggestionInputs(item: ItemComputed): SuggestionInputs {
  const { weekly, basis } = demandRate(item.demand);
  return {
    weekly,
    basis,
    freeStock: item.qtyFreeStock,
    incoming: item.incomingQty,
    belowMin: item.flags.includes("below_min"),
    minLevel: item.minLevel,
    leadDays: item.leadTimeDays,
    leadSource: leadSourceLabel(item.leadTimeSource, item.leadTimeOrders),
    reorderMultiple: item.reorderQty,
    targetCoverWeeks: config.insights.targetCoverWeeks,
  };
}

/** Exported for test/cover-incl.test.ts (1.3); the screens reach it through computedItems. */
export function computeItem(row: Record<string, unknown>, win: DemandWindow): ItemComputed {
  const n = (v: unknown): number | null =>
    v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null;
  const directWindow = n(row.direct_window) ?? 0;
  const directLong = n(row.direct_long) ?? 0;
  const compWindow = n(row.comp_window) ?? 0;
  const compLong = n(row.comp_long) ?? 0;

  const totalWindow = directWindow + compWindow;
  const totalLong = directLong + compLong;
  const { weekly, basis } = demandRate({
    directWindow,
    componentWindow: compWindow,
    directLong,
    componentLong: compLong,
    windowMonths: win.windowMonths,
    longMonths: win.longMonths,
  });

  // Every downstream figure — cover, below-minimum, suggestions, risk, sorting,
  // filters — hangs off these three. They come from the platform ledger; MYOB's
  // own quantities travel alongside only so divergence can be shown.
  const onHand = n(row.on_hand);
  const committed = n(row.committed);
  const myobOnHand = n(row.myob_on_hand);
  const myobCommitted = n(row.myob_committed);
  /*
   * The minimum in force is Allied's applied figure and nothing else. MYOB's
   * min_level used to sit here, and because Allied had stopped maintaining it
   * years ago it kept flagging the wrong items and inflating order quantities.
   * An item with no applied minimum simply has none — not MYOB's, not zero.
   */
  const minLevel = n(row.applied_min_level);
  const myobMinLevel = n(row.myob_min_level);
  const avgCost = n(row.average_cost);
  const parentCount = n(row.parent_count) ?? 0;
  const isActive = row.is_active as boolean | null;

  // Inferred pack-driven pull. Material when it would move the picture:
  // there is no measured demand at all, or it adds at least a quarter again.
  const potentialWindow = n(row.potential_window) ?? 0;
  const understatesMeasured =
    potentialWindow > 0 && (totalWindow <= 0 || potentialWindow >= totalWindow * 0.25);

  const freeStock = onHand == null ? null : onHand - (committed ?? 0);
  const onOrder = n(row.on_order) ?? 0;
  // Same number, same source. "On order" and "incoming" are two names Allied
  // use for one thing, and they were once computed twice — see the note in
  // demandCte for what that cost on historical dates.
  const incomingQty = onOrder;
  // Our own "available": free stock plus what is on the water. Kept distinct
  // from free stock, which is what every downstream calculation uses, so
  // un-arrived stock can never be counted as if it were on the shelf.
  const available = freeStock == null ? null : freeStock + onOrder;

  const coverWeeks =
    weekly > 0 && freeStock != null ? Math.max(freeStock, 0) / weekly : null;

  /*
   * A position we do not have is not a position of zero.
   *
   * `on_hand` comes back null in two cases: an item MYOB does not inventory at
   * all, and a date that sits before a physical count. Reading either as zero
   * invented demand, cover and a purchase suggestion out of nothing — the
   * non-stock placeholder codes NOTE ("Special Information") and MISC reached
   * the purchase cart that way, NOTE at 8 units and NZ$1,920 against MILSONS.
   * Nothing below the shelf line is decided for an item whose shelf we cannot
   * see.
   */
  const positionKnown = freeStock != null;

  const flags: string[] = [];
  if (positionKnown && minLevel != null && minLevel > 0 && freeStock < minLevel)
    flags.push("below_min");
  if ((onHand ?? 0) < 0) flags.push("negative_stock");
  if ((onHand ?? 0) > 0 && (avgCost ?? 0) === 0) flags.push("stock_no_cost");
  if (isActive === false && (onHand ?? 0) > 0) flags.push("inactive_with_stock");
  // Effective supplier: Allied's preferred assignment, else MYOB primary,
  // else inferred from purchase history — unless Allied have ruled the item
  // has no supplier, which stops the fall-through.
  const ruledNone = row.supplier_ruled_none === true;
  const supplierUid =
    (row.assigned_supplier_uid as string) ??
    (ruledNone
      ? null
      : ((row.primary_supplier_uid as string) ?? (row.inferred_supplier_uid as string) ?? null));
  if (weekly > 0 && !supplierUid) flags.push("no_supplier");

  /*
   * Slow mover and dead stock, decided together so an item can only ever be
   * one of them.
   *
   * Dead stock is "nothing has moved at all" — no sales, no builds consuming
   * it — over a year, or over the period being viewed when that is longer than
   * a year. The longer-of rule is what makes it read naturally at wide windows:
   * looking back 18 months at an item that last sold 14 months ago, the reader
   * can see the sale in the period they chose, so calling it dead contradicts
   * what is on screen. It is a slow mover there, and dead stock at a 6-month
   * window where that sale is out of view.
   *
   * Stock on hand is required: an item nobody buys and that Allied does not
   * hold is a dormant catalogue entry, not stock sitting still, and listing
   * thousands of them would bury the ones with money in them.
   */
  const movedInYear = (n(row.direct_year) ?? 0) + (n(row.comp_year) ?? 0) > 0;
  const movedInWindow = totalWindow > 0;
  const movedInDeadPeriod =
    win.windowMonths >= DEAD_STOCK_MONTHS ? movedInWindow : movedInYear;

  if (!movedInDeadPeriod && (onHand ?? 0) > 0) {
    flags.push("dead_stock");
  } else if (basis === "long" || (movedInWindow && !movedInYear)) {
    // Either the rate had to come from the wider look-back, or the only
    // movement inside a wide window is older than a year. Both mean the same
    // thing to the reader: still selling, just not lately.
    flags.push("slow_mover");
  }
  if (understatesMeasured) flags.push("understated_demand");

  /*
   * How long a replacement takes to arrive, and whether the shelf outlasts it.
   *
   * Allied's own figure for a supplier beats the measured one. Where nothing
   * has ever been measured this is zero and every calculation below behaves as
   * it did before lead time was wired in.
   */
  const leadDays = n(row.lead_time_days);
  const leadWeeks = leadDays != null && leadDays > 0 ? leadDays / 7 : 0;
  /*
   * Cover shorter than the wait to restock — the most actionable warning the
   * product can give about an import. Nothing ordered today can land before the
   * shelf is empty, so the stockout is already committed and the only question
   * left is how long it lasts.
   *
   * IT COUNTS GOODS ALREADY ON THE WATER, and it has to. Measured against free
   * stock alone this fired on 117 items, most of them false: BN16500LTG sells
   * 20 a week on a 16.7-week lead and looked critical at 2.5 weeks of cover,
   * while 2,260 units were already shipped and due. A warning that cannot tell
   * a real shortage from a container in transit gets ignored, and then the real
   * ones go with it.
   */
  const coverIncludingIncoming =
    weekly > 0 && available != null ? Math.max(available, 0) / weekly : null;
  const coverBelowLead =
    coverIncludingIncoming != null &&
    leadWeeks > 0 &&
    coverIncludingIncoming < leadWeeks;
  if (coverBelowLead) flags.push("cover_below_lead_time");

  const factors: { label: string; points: number }[] = [];
  if (flags.includes("below_min"))
    factors.push({ label: "Below minimum stock level", points: 30 });
  if (coverBelowLead && coverIncludingIncoming != null)
    factors.push({
      label: `${coverIncludingIncoming.toFixed(
        1,
      )}w of stock including incoming, against a ${leadWeeks.toFixed(
        1,
      )}w wait to restock`,
      points: 30,
    });
  if (coverWeeks != null) {
    if (coverWeeks < 2) factors.push({ label: `Cover ${coverWeeks.toFixed(1)}w (<2w)`, points: 25 });
    else if (coverWeeks < 4) factors.push({ label: `Cover ${coverWeeks.toFixed(1)}w (<4w)`, points: 15 });
    else if (coverWeeks < config.insights.targetCoverWeeks)
      factors.push({ label: `Cover ${coverWeeks.toFixed(1)}w (below target)`, points: 8 });
  }
  // Dependency breadth counts products that need this item at any depth, so a
  // bolt inside a pack inside a dressing set scores its true reach.
  const parentCountDeep = n(row.parent_count_deep) ?? 0;
  if (parentCountDeep > 0)
    factors.push({
      label:
        parentCountDeep > parentCount
          ? `Used in ${parentCountDeep} finished products (${parentCount} directly, rest via sub-assemblies)`
          : `Used in ${parentCountDeep} finished product${parentCountDeep === 1 ? "" : "s"}`,
      points: Math.min(20, parentCountDeep * 2),
    });
  if (flags.includes("negative_stock"))
    factors.push({ label: "Negative stock (data quality)", points: 20 });
  const weeklyValue = weekly * (avgCost ?? 0);
  if (weeklyValue > 0)
    factors.push({
      label: `~$${weeklyValue.toFixed(0)}/week consumption value`,
      points: Math.min(15, Math.round(weeklyValue / 50)),
    });
  const score = Math.min(
    100,
    factors.reduce((s, f) => s + f.points, 0),
  );

  // Excess: stock beyond the target cover. Only meaningful with real demand
  // and material value, so slow movers with a handful of cheap parts don't
  // crowd out genuine overstock.
  const excessThreshold = config.insights.excessCoverWeeks;
  let excess: ItemComputed["excess"] = null;
  if (weekly > 0 && coverWeeks != null && coverWeeks > excessThreshold) {
    const units = Math.max((freeStock ?? 0) - weekly * excessThreshold, 0);
    const value = units * (avgCost ?? 0);
    if (units > 0 && value >= config.insights.excessMinValue) {
      excess = {
        units: Number(units.toFixed(1)),
        value: Number(value.toFixed(2)),
        coverWeeks,
      };
    }
  }

  /*
   * Purchasing suggestion: enough to survive the wait, plus the cover target,
   * plus the minimum level, net of free stock and goods already on the water.
   *
   * THE LEAD-TIME TERM IS THE POINT. Ordering to a flat 8 weeks of cover is
   * only safe when a replacement arrives promptly. Allied import from China on
   * measured lead times of 100-131 days, and against those the flat rule is not
   * conservative, it is a stockout waiting to happen: MHS20EG sells 300 a week,
   * holds 3.2 weeks of cover, takes 14.3 weeks to arrive — and the flat rule
   * suggested ordering nothing at all, because free stock plus incoming already
   * exceeded eight weeks. MHS20LG was down to 0.1 weeks of cover on a 100-day
   * lead. Six more items sat below their own lead time with a suggestion of
   * zero.
   *
   * `supplier_lead_time` had measured all of this carefully and the number was
   * shown on screen; it simply never reached the arithmetic. Where it has never
   * been measured the term is zero, so those items behave exactly as before.
   *
   * THE MINIMUM STOCK LEVEL IS THAT SAME TERM, decided by Allied. Their
   * minimum is defined as monthly consumption × lead time — the stock that
   * carries the shelf through the wait — so where one has been applied it
   * replaces the live lead-time term rather than being added on top of it.
   * Adding both would count the wait twice: MHS20EG at 300 a week on a
   * 14.3-week lead would have been told to order 10,980 instead of 6,690.
   * Where no minimum has been applied the live term stands in, computed from
   * the demand window on screen, and the rationale says which applied.
   *
   * The arithmetic itself is suggestOrderQty (1.13), so the cart can rebuild
   * it on another supplier's lead with exactly this code. Nothing to order
   * (a raw need of zero or less) is no suggestion here, as it always was.
   */
  const leadSource = leadSourceOf(leadDays, n(row.item_lead_days), n(row.supplier_lead_days));
  const leadOrders = n(row.lead_time_orders) ?? 0;
  const worked = suggestOrderQty({
    weekly,
    basis,
    freeStock,
    incoming: incomingQty,
    belowMin: flags.includes("below_min"),
    minLevel,
    leadDays,
    leadSource: leadSourceLabel(leadSource, leadOrders),
    reorderMultiple: n(row.reorder_qty),
    targetCoverWeeks: config.insights.targetCoverWeeks,
  });
  const suggestion: ItemComputed["suggestion"] = worked && worked.qty > 0 ? worked : null;

  // Excess (demand-based) and a suggestion (driven by the minimum stock level)
  // can both be true when the minimum is far above what current demand
  // justifies — typically one set by hand, or from a window when the item was
  // selling faster than it is now. Both numbers are right; the contradiction
  // itself is the insight, so it is flagged rather than resolved by
  // suppressing one of them.
  if (excess && suggestion) flags.push("min_above_demand");

  return {
    uid: String(row.uid),
    number: (row.number as string) ?? null,
    name: (row.name as string) ?? null,
    description: (row.description as string) ?? null,
    isActive,
    isInventoried: row.is_inventoried as boolean | null,
    isBought: row.is_bought as boolean | null,
    isSold: row.is_sold as boolean | null,
    qtyOnHand: onHand,
    qtyCommitted: committed,
    qtyOnOrder: onOrder,
    qtyAvailable: available,
    qtyFreeStock: freeStock,
    // Derivation, so every figure can show its working in the UI.
    anchorDate: (row.anchor_date as string) ?? null,
    anchorSource: (row.anchor_source as string) ?? null,
    anchorQty: n(row.anchor_qty),
    movementsSinceAnchor: n(row.movements_since_anchor) ?? 0,
    myobOnHand,
    myobCommitted,
    divergence: n(row.divergence),
    averageCost: avgCost,
    /*
     * Stock value is computed here, not read from MYOB's CurrentValue.
     *
     * Two reasons. After P1 on hand is ours, so reading MYOB's stored value
     * would silently value our quantity at their quantity — a count entered by
     * Allied would move the stock figure but not the money. And MYOB's stored
     * value is not always right: SW101616G4 holds 180 at $1.8667 and is
     * recorded as $3.36 rather than $336.00, out by exactly 100x.
     */
    currentValue: onHand == null || avgCost == null ? null : onHand * avgCost,
    myobStockValue: n(row.current_value),
    baseSellingPrice: n(row.base_selling_price),
    minLevel,
    minStock:
      minLevel == null
        ? null
        : {
            level: minLevel,
            basis: row.min_basis === "manual" ? "manual" : "window",
            windowMonths: n(row.min_window_months),
            monthlyBurn: n(row.min_monthly_burn),
            leadTimeDays: n(row.min_lead_time_days),
            setAt: row.min_set_at ? new Date(row.min_set_at as string).toISOString() : null,
          },
    myobMinLevel,
    reorderQty: n(row.reorder_qty),
    supplierUid,
    supplierName:
      (row.assigned_supplier_name as string) ??
      (ruledNone
        ? null
        : ((row.primary_supplier_name as string) ??
          (row.inferred_supplier_name as string) ??
          null)),
    supplierSource: row.assigned_supplier_uid
      ? "allied"
      : ruledNone
        ? "allied"
        : row.primary_supplier_uid
          ? "myob"
          : row.inferred_supplier_uid
            ? "inferred"
            : null,
    supplierRuledNone: ruledNone,
    productType: (row.product_type as string) ?? null,
    productFinish: (row.product_finish as string) ?? null,
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    supplierItemNumber:
      (row.assigned_supplier_item_number as string) ??
      (row.supplier_item_number as string) ??
      null,
    supplierCount: n(row.assigned_supplier_count) ?? 0,
    supplierRegion:
      (row.supplier_region_override as string) ??
      autoRegion(row.supplier_country as string | null),
    supplierRegionSource: row.supplier_region_override
      ? "user"
      : autoRegion(row.supplier_country as string | null)
        ? "auto"
        : null,
    syncedAt: row.synced_at ? new Date(row.synced_at as string).toISOString() : null,
    demand: {
      directWindow,
      directLong,
      componentWindow: compWindow,
      componentLong: compLong,
      weekly: Number(weekly.toFixed(3)),
      basis,
      windowMonths: win.windowMonths,
      longMonths: win.longMonths,
      asAt: win.asAt,
    },
    incomingQty,
    parentCount,
    parentCountDeep: n(row.parent_count_deep) ?? 0,
    componentCount: n(row.component_count) ?? 0,
    potential: {
      qtyWindow: Number(potentialWindow.toFixed(1)),
      weekly: Number((potentialWindow / ((win.windowMonths * 365.25) / 12 / 7)).toFixed(3)),
      parentCount: n(row.potential_parents) ?? 0,
      understatesMeasured,
    },
    coverWeeks: coverWeeks == null ? null : Number(coverWeeks.toFixed(1)),
    coverWeeksInclOnOrder:
      coverIncludingIncoming == null ? null : Number(coverIncludingIncoming.toFixed(1)),
    leadTimeDays: leadDays,
    leadTimeWeeks: leadWeeks > 0 ? Number(leadWeeks.toFixed(1)) : null,
    leadTimeSource: leadSource,
    leadTimeOrders: leadOrders,
    leadTimeItemDays: n(row.item_lead_days),
    leadTimeSupplierDays: n(row.supplier_lead_days),
    leadTimeMeasuredDays: n(row.measured_lead_days),
    coverBelowLeadTime: coverBelowLead,
    excess,
    flags,
    risk: { score, factors },
    suggestion,
    kit: null,
  };
}

let itemsCache: {
  key: string;
  at: number;
  items: ItemComputed[];
  kitSummary: KitRuleSummary;
} | null = null;

/** The computation currently running, so concurrent callers can share it. */
let inFlight: { key: string; promise: Promise<ItemComputed[]> } | null = null;

/**
 * What the kit rules did to the last computed set — how many purchase lines
 * became build plans, how much was withheld, how many double orders are still
 * unresolved. Reported on screen so a rule that changes a number is never
 * silent about it.
 */
export async function kitRuleSummary(
  opts?: Partial<DemandWindow>,
): Promise<KitRuleSummary> {
  await computedItems(opts);
  // The fallback is only reachable if the cache is cleared between the two
  // statements, by a decision saved on another request. An empty summary is
  // honest there: the numbers it would describe have just been superseded.
  return itemsCache?.kitSummary ?? EMPTY_KIT_SUMMARY;
}

/**
 * The switch-off for stock gaps (1.10). Rollback is newest-first only
 * (FEEDBACK-PLAN §4.2), so once a later release ships, the way to withdraw
 * gaps is a one-line release setting this false: no schedule query runs and
 * every gap field is null, which every screen already reads as "—".
 */
export const GAP_ENABLED = true;

/**
 * Whether a cache build projects gaps: the switch on, and as-at the business
 * date (the schedule's statuses are today's; a past date has no schedule).
 * Exported with the switch passed in, so a test runs the off path without
 * the constant being pinned: a switch-off release must build.
 */
export function gapsRunFor(asAt: string, today: string, enabled: boolean = GAP_ENABLED): boolean {
  return enabled && asAt === today;
}

/**
 * Put the gap fields on every item (1.10). `schedule` is today's PO schedule,
 * null at a past date or with GAP_ENABLED off, or the Error its query failed
 * with.
 *
 * FAIL-SAFE. Every screen reads computedItems: the Order list, the minimum
 * review, kits, the Overview, Inventory. A projection that throws must cost
 * the gap fields and nothing else, so the whole set is worked out first and
 * only then assigned: on any error every item gets null fields, the error is
 * logged once for this cache build, and nothing is thrown. Exported, with
 * the projection passed in, so a test can make it throw.
 */
export function attachGaps(
  items: ItemComputed[],
  schedule: ScheduleRow[] | Error | null,
  today: string,
  project: typeof projectItem = projectItem,
  log: (message: string) => void = (m) => console.error(m),
): void {
  let fields: GapFields[] | null = null;
  if (schedule instanceof Error) {
    log(`Stock gaps left blank for this build: the PO schedule failed (${schedule.message}).`);
  } else if (schedule) {
    try {
      const byItem = new Map<string, ScheduleRow[]>();
      for (const r of schedule) {
        const list = byItem.get(r.itemUid);
        if (list) list.push(r);
        else byItem.set(r.itemUid, [r]);
      }
      fields = items.map((i) => project(projectionInput(i, byItem.get(i.uid) ?? [], today)));
    } catch (err) {
      fields = null;
      log(`Stock gaps left blank for this build: the projection failed (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  items.forEach((i, k) => Object.assign(i, fields ? fields[k] : NO_GAP_FIELDS));
}

export async function computedItems(
  opts?: Partial<DemandWindow> | boolean,
): Promise<ItemComputed[]> {
  // Historic callers passed `force` as a boolean; keep that working.
  const force = opts === true;
  const win = resolveWindow(typeof opts === "object" ? opts : undefined);
  const key = `${win.asAt}|${win.windowMonths}|${win.longMonths}`;
  if (!force && itemsCache?.key === key && Date.now() - itemsCache.at < 30_000) {
    return itemsCache.items;
  }
  /*
   * Concurrent callers share one computation.
   *
   * The cache is only written when the work finishes, so simultaneous requests
   * all missed it and all recomputed the whole 3,100-item set. The Kits page
   * asks for three things at once and turned a two-second page into twenty,
   * and under load the pool ran dry and the requests failed outright. Holding
   * the in-flight promise means the second and third callers wait on the first.
   */
  if (!force && inFlight?.key === key) return inFlight.promise;

  const promise = (async () => {
    await ensureInsightsSchema();
    // Today's PO schedule for the gap projection (1.10), started beside the
    // item query rather than after it. Its failure is caught here, never
    // awaited bare: a bad schedule must cost the gap fields, not the build.
    const today = businessToday();
    const schedule: Promise<ScheduleRow[] | Error> | null =
      gapsRunFor(win.asAt, today)
        ? openPoSchedule(undefined, today).catch((err: unknown) =>
            err instanceof Error ? err : new Error(String(err)),
          )
        : null;
    const result = await getPool().query(
      `WITH ${demandCte(win)} ${itemSelect(win)}`,
    );
    const items = result.rows.map((r) => computeItem(r, win));
    /*
     * Kit rules run here, on the whole set, before anything is cached.
     *
     * Every consumer — the inventory list, the overview, the cart, an item page
     * — comes through computedItems, so this is the one place a kit rule can be
     * applied without some screen quietly disagreeing with another about
     * whether a component still needs ordering.
     */
    const kitSummary = applyKitRules(items, await loadKitGraph());
    // After the kit rules: a kit made here is told apart by its kit facts.
    attachGaps(items, schedule ? await schedule : null, today);
    itemsCache = { key, at: Date.now(), items, kitSummary };
    return items;
  })();

  inFlight = { key, promise };
  try {
    return await promise;
  } finally {
    if (inFlight?.promise === promise) inFlight = null;
  }
}

export function invalidateItemsCache(): void {
  itemsCache = null;
  // Any computation already running was started against the old data, so it
  // must not be handed to a caller who asked after the change.
  inFlight = null;
}

export interface ListParams extends Partial<DemandWindow> {
  q?: string;
  /** Independent facets — never combined into one compound category. */
  productType?: string;
  productFinish?: string;
  tag?: string;
  /** Return every matching row, bypassing the page cap. Exports only. */
  all?: boolean;
  filter?: string;
  region?: string;
  /** A location's uid (1.21, plan A2.3): only items linked to it, with their quantity there. */
  location?: string;
  sort?: string;
  dir?: string;
  page?: number;
  pageSize?: number;
}

/**
 * Sortable columns. Values are extracted once per row; `null` always sorts
 * last regardless of direction, so "no demand" items never masquerade as the
 * best or worst of a list.
 */
const SORT_VALUES: Record<string, (i: ItemComputed) => number | string | null> = {
  risk: (i) => i.risk.score,
  number: (i) => i.number ?? "",
  name: (i) => i.name ?? "",
  on_hand: (i) => i.qtyOnHand,
  committed: (i) => i.qtyCommitted,
  /*
   * `available` sorts by FREE STOCK (on hand − committed), not by Available
   * (free stock + on order). The key predates the distinction and is in
   * bookmarks and open tabs, so it is never renamed, and no `free` alias is
   * added beside it: two names for one key is a trap of its own.
   */
  available: (i) => i.qtyFreeStock,
  incoming: (i) => i.incomingQty,
  cover: (i) => i.coverWeeks,
  cover_incl: (i) => i.coverWeeksInclOnOrder,
  weekly: (i) => i.demand.weekly,
  value: (i) => i.currentValue,
  min_level: (i) => i.minLevel,
  excess: (i) => i.excess?.value ?? null,
  potential: (i) => (i.potential.qtyWindow > 0 ? i.potential.qtyWindow : null),
  used_in: (i) => Math.max(i.parentCountDeep, i.parentCount),
  // Soonest run-out first (1.10): the day free stock runs out before a
  // counted delivery, for gap and gap_open; everything else has no gap and
  // sorts last. ISO dates, so string order is date order.
  gap: (i) => (runsOutBeforeNextDelivery(i.gapStatus) ? (i.gap?.start ?? null) : null),
};

/**
 * Direction that is most useful when a column is first chosen; any key not
 * listed starts highest first. Exported (1.7) so a test can hold Purchasing's
 * sortable headers to the same first click as Inventory's for the columns the
 * two share (public/order-list.js, PURCHASING_SORTS).
 */
export const SORT_DEFAULT_DIR: Record<string, "asc" | "desc"> = {
  number: "asc",
  name: "asc",
  cover: "asc",
  cover_incl: "asc",
  available: "asc",
  on_hand: "asc",
  gap: "asc",
};

/**
 * Whether the selected date has a stored daily snapshot.
 *
 * On hand reconstructs cleanly from the ledger either way, but committed
 * cannot: MYOB records an order's status now, never when it changed, so for a
 * date with no snapshot we can only count orders still open today and the
 * figure is understated. Every view that reports an as-at position returns
 * this so the UI can say so on exactly the dates where it is true. Exported
 * for the Order list (1.5), which reports the same provenance as Inventory.
 */
export async function snapshotState(asAt: string) {
  const snap = await getPool().query(
    `SELECT EXISTS (SELECT 1 FROM platform_daily_position WHERE as_at_date = $1::date) AS has_snapshot,
            MIN(as_at_date)::text AS snapshots_from
     FROM platform_daily_position`,
    [asAt],
  );
  return {
    hasSnapshot: Boolean(snap.rows[0]?.has_snapshot),
    snapshotsFrom: (snap.rows[0]?.snapshots_from as string) ?? null,
  };
}

/** What narrows a list of items: everything in ListParams but the order and the page. */
export type ItemSelection = Pick<ListParams, "q" | "productType" | "productFinish" | "tag" | "region" | "location" | "filter">;

/**
 * The items a view holds (1.15): the search, the facets, the region and then
 * the filter, in that order, moved verbatim out of listItems. Inventory's list
 * (listItems, and items.csv through it) and Purchasing's By item filter
 * (matchItems) both select through here, so the order list can never hold a
 * different set of items from the Inventory view with the same choices.
 * Pure: a test can run it without a database.
 */
export function selectItems(
  all: ItemComputed[],
  params: ItemSelection,
  /*
   * MYOB's location figures (1.21, plan A2.3 and A2.5), from locations.ts.
   * Null when they could not be read: the search still finds text, and the
   * location filter and the location checks list nothing.
   */
  locations: LocationIndex | null = null,
): { rows: ItemComputed[]; applied: string } {
  const q = params.q?.trim().toLowerCase();
  let rows = all;

  if (q) {
    // A search that is exactly a location's code (BC4), or its MYOB name
    // ("Primary Location", code "location"), also finds every item linked to
    // that location. Exactly, never part of a code: "B1" must not find
    // everything in B1675…. Text matches still come back beside them. One
    // location answers the search (locationByCode), the one the "At" column
    // and the note name.
    const searched = locations ? locationByCode(locations, q) : null;
    rows = rows.filter(
      (r) =>
        `${r.number ?? ""} ${r.name ?? ""} ${r.description ?? ""} ${r.supplierName ?? ""}`
          .toLowerCase()
          .includes(q) || (searched != null && linkedTo(locations!, r.uid, searched.uid)),
    );
  }

  /*
   * Independent facets. Product type and finish are separate dimensions and are
   * never combined into one label: Allied currently stack them by hand into
   * compound categories like "bolt and nut stainless" purely to keep the list
   * workable, and that workaround must not be rebuilt here. Finish is a
   * commercial dimension — stainless is high value, bought from two suppliers
   * and managed far more closely than galvanised.
   *
   * "(not set)" is a selectable value rather than a hidden one, so the 113 items
   * with no finish and 53 with no type stay reachable instead of vanishing.
   */
  const NOT_SET = "(not set)";
  if (params.productType) {
    rows = rows.filter((r) =>
      params.productType === NOT_SET ? !r.productType : r.productType === params.productType,
    );
  }
  if (params.productFinish) {
    rows = rows.filter((r) =>
      params.productFinish === NOT_SET ? !r.productFinish : r.productFinish === params.productFinish,
    );
  }
  if (params.tag) {
    const wanted = params.tag.trim().toLowerCase();
    rows = rows.filter((r) => r.tags.some((t) => t.toLowerCase() === wanted));
  }

  if (params.region) {
    rows =
      params.region === "none"
        ? rows.filter((r) => r.supplierRegion == null)
        : rows.filter((r) => r.supplierRegion === params.region);
  }

  // Items linked to one location by the linking rule (locations.ts).
  if (params.location) {
    const uid = params.location;
    rows = locations ? rows.filter((r) => linkedTo(locations, r.uid, uid)) : [];
  }

  return applyFilter(rows, params.filter, locations);
}

/**
 * MYOB's location figures for the Inventory table, or null when they could not
 * be read: the table still loads, without them (1.21).
 */
async function locationsForList(): Promise<LocationIndex | null> {
  try {
    return await locationIndex();
  } catch (err) {
    console.error("Location figures could not be read:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function listItems(params: ListParams) {
  const win = resolveWindow(params);
  const [all, locations] = await Promise.all([computedItems(win), locationsForList()]);
  const filtered = selectItems(all, params, locations);
  let rows = filtered.rows;

  const sortKey = params.sort && SORT_VALUES[params.sort] ? params.sort : "risk";
  const dir =
    params.dir === "asc" || params.dir === "desc"
      ? params.dir
      : (SORT_DEFAULT_DIR[sortKey] ?? "desc");
  const value = SORT_VALUES[sortKey];
  rows = [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // missing values always last
    if (vb == null) return -1;
    const c =
      typeof va === "string" && typeof vb === "string"
        ? va.localeCompare(vb)
        : Number(va) - Number(vb);
    return dir === "asc" ? c : -c;
  });

  /*
   * The 200 cap protects the browser from a runaway page, but an export must
   * never be silently truncated — a spreadsheet missing 2,900 of 3,100 rows
   * looks complete and is not. `all` opts out, and only the export uses it.
   */
  const pageSize = params.all
    ? rows.length
    : Math.min(Math.max(params.pageSize ?? 50, 10), 200);
  const page = params.all ? 1 : Math.max(params.page ?? 1, 1);
  const start = (page - 1) * pageSize;
  const where = locationContext(locations, params);

  return {
    total: rows.length,
    page,
    pageSize,
    window: win,
    ...(await snapshotState(win.asAt)),
    sort: sortKey,
    dir,
    // The filter actually applied (1.14), "all" for an unknown key, as sort
    // above echoes the order used. A 1.14 tab asks for cover_lt2 and reads
    // this to tell whether it got it: no item shape gives a 1.13 server away,
    // and a guess from the page missed a Cover-sorted first page (all 50
    // under 2 weeks out of 3,103 unfiltered).
    filter: filtered.applied,
    targetCoverWeeks: config.insights.targetCoverWeeks,
    // Each row's linked locations (1.21): the default plus "+N more", and its
    // quantity at the location filtered to or searched for. Copies: the rows
    // are the shared item set.
    items: rows.slice(start, start + pageSize).map((i) =>
      locations ? { ...i, locationSummary: summaryForItem(locations, i.uid, where.atUid) } : i,
    ),
    // 1.21, additive. The location applied (echoed, as filter is), the one a
    // search named by its code or name, and the three location checks' counts over
    // every item, with when MYOB's figures were read.
    ...where.echo,
    locationChecks: locations ? locations.checkCounts : null,
    locationsAsOf: locations?.asOf ?? null,
  };
}

/** The location a list is filtered to, or searched by, for the rows' "at" quantity and the echo. */
function locationContext(locations: LocationIndex | null, params: Pick<ListParams, "q" | "location">) {
  const brief = (loc: { uid: string; code: string; name: string | null } | null | undefined) =>
    loc ? { uid: loc.uid, code: loc.code, name: loc.name } : null;
  const filtered = params.location ? brief(locations?.locations.get(params.location)) ?? null : null;
  const searched = locations ? brief(locationByCode(locations, params.q)) : null;
  return {
    atUid: filtered?.uid ?? (params.location ? params.location : searched?.uid ?? null),
    echo: {
      location: params.location ? (filtered ?? { uid: params.location, code: null, name: null }) : null,
      searchLocation: searched
        ? { ...searched, linked: locations?.byLocation.get(searched.uid)?.length ?? 0 }
        : null,
    },
  };
}

/**
 * Which items a view holds, by uid only (1.15): what Purchasing's By item
 * reads to narrow the order list to Inventory's search, filter, region and
 * facets. The same selection as listItems (selectItems), from the same
 * computed items at the same date and window, without the order, the page
 * or the item bodies: 3,100 uids, not 3,100 items. `filter` is the key
 * applied, "all" for an unknown one, as /items echoes it.
 */
export async function matchItems(params: ItemSelection & Partial<DemandWindow>) {
  const win = resolveWindow(params);
  const [all, locations] = await Promise.all([computedItems(win), locationsForList()]);
  const selected = selectItems(all, params, locations);
  return {
    total: selected.rows.length,
    window: win,
    filter: selected.applied,
    uids: selected.rows.map((r) => r.uid),
  };
}

/*
 * A minimum stock above zero (1.15). Allied's two quick views split every
 * item on it: "Min stock 0" (min_zero) is every item without one, which is
 * an item with no minimum set (the "—" in the Min stock column) or one set
 * to 0, and "Min stock above 0" (min_set) is the rest. One predicate, so
 * the two lists always add up to all items.
 */
export function hasMinAboveZero(i: Pick<ItemComputed, "minLevel">): boolean {
  return i.minLevel != null && i.minLevel > 0;
}

/*
 * Cover under two weeks (1.14), on the served cover (excl. on order, 1 dp):
 * what the Overview's "Cover < 2 weeks" tile counts and the cover_lt2 filter
 * its click opens lists. One predicate for both, so the tile and its list
 * can't drift apart again: the tile used to open low_cover (under 4 weeks),
 * a longer list than the number on the tile.
 */
export function coverUnderTwoWeeks(i: Pick<ItemComputed, "coverWeeks">): boolean {
  return i.coverWeeks != null && i.coverWeeks < 2;
}

/**
 * The Inventory filter (the `filter` key of /items and items.csv), applied
 * after the search, facets and region. Pure, and exported (1.14) so a test
 * can hold an Overview tile's count to the list its click opens. An unknown
 * key lists everything: an older tab, or a bookmark, still opens a list.
 */
export function filterItems(
  rows: ItemComputed[],
  filter: string | undefined,
  locations: LocationIndex | null = null,
): ItemComputed[] {
  return applyFilter(rows, filter, locations).rows;
}

/** filterItems, plus the key it applied: the one asked for, or "all" when unknown. */
function applyFilter(
  rows: ItemComputed[],
  filter: string | undefined,
  locations: LocationIndex | null = null,
): { rows: ItemComputed[]; applied: string } {
  switch (filter) {
    // The location checks (1.21, plan A2.5), by locations.ts's one rule each,
    // so a filter lists exactly the items its count counts. Nothing when
    // MYOB's location figures could not be read.
    case "default_empty":
    case "no_default":
    case "negative_location": {
      const key: LocationCheckKey = filter;
      rows = locations ? rows.filter((r) => meetsCheck(locations, r.uid, key)) : [];
      break;
    }
    case "attention":
      rows = rows.filter((r) => r.risk.score >= 25);
      break;
    case "below_min":
      rows = rows.filter((r) => r.flags.includes("below_min"));
      break;
    // Min stock 0 or not set, and above 0 (1.15): see hasMinAboveZero.
    case "min_zero":
      rows = rows.filter((r) => !hasMinAboveZero(r));
      break;
    case "min_set":
      rows = rows.filter(hasMinAboveZero);
      break;
    case "cover_lt2":
      rows = rows.filter(coverUnderTwoWeeks);
      break;
    case "low_cover":
      rows = rows.filter((r) => r.coverWeeks != null && r.coverWeeks < 4);
      break;
    // Short even counting everything on order (1.3): exactly the items
    // carrying the cover_below_lead_time flag, 119 on the 26 Aug copy.
    case "below_lead":
      rows = rows.filter((r) => r.coverBelowLeadTime);
      break;
    case "negative":
      rows = rows.filter((r) => r.flags.includes("negative_stock"));
      break;
    case "no_supplier":
      rows = rows.filter((r) => r.flags.includes("no_supplier"));
      break;
    case "inactive_stock":
      rows = rows.filter((r) => r.flags.includes("inactive_with_stock"));
      break;
    case "parents":
      rows = rows.filter((r) => r.componentCount > 0);
      break;
    case "components":
      rows = rows.filter((r) => r.parentCount > 0);
      break;
    case "suggested":
      rows = rows.filter((r) => r.suggestion != null);
      break;
    case "understated":
      rows = rows.filter((r) => r.flags.includes("understated_demand"));
      break;
    // P7. One filter, not four: a kit and its own parts both being ordered is
    // the only one of these worth a worklist of its own. "Made here" and
    // "covered by pack stock" are per-item facts, shown on the item itself.
    case "kit_double_order":
      rows = rows.filter((r) => r.flags.includes("kit_double_order"));
      break;
    case "excess":
      rows = rows.filter((r) => r.excess != null);
      break;
    // No dead-stock exclusion needed: computeItem sets one flag or the other,
    // never both, so the two worklists cannot overlap.
    case "slow_mover":
      rows = rows.filter((r) => r.flags.includes("slow_mover"));
      break;
    case "stock_no_cost":
      rows = rows.filter((r) => r.flags.includes("stock_no_cost"));
      break;
    case "min_above_demand":
      rows = rows.filter((r) => r.flags.includes("min_above_demand"));
      break;
    // Money sitting in stock that is barely selling — the combination is what
    // makes it worth acting on, so it gets its own view.
    case "dead_stock":
      rows = rows.filter((r) => r.flags.includes("dead_stock"));
      break;
    case "committed":
      rows = rows.filter((r) => (r.qtyCommitted ?? 0) > 0);
      break;
    // Stock gaps (1.10), today only: runs out before the next counted
    // delivery, end known or not (gap + gap_open); and incoming that has
    // missed its date, overdue against a Promised Date or late against an
    // estimate. Both list nothing at a past date, where the fields are null.
    case "gap":
      rows = rows.filter((r) => runsOutBeforeNextDelivery(r.gapStatus));
      break;
    case "incoming_overdue":
      rows = rows.filter((r) => (r.incomingOverdueQty ?? 0) > 0);
      break;
    default:
      return { rows, applied: "all" };
  }
  return { rows, applied: filter };
}

export async function overview(opts?: Partial<DemandWindow>) {
  const win = resolveWindow(opts);
  const items = await computedItems(win);
  const snap = await snapshotState(win.asAt);
  const pool = getPool();

  const active = items.filter((i) => i.isActive !== false);
  const belowMin = items.filter((i) => i.flags.includes("below_min"));
  // How many items have a minimum in force at all. Zero means the below-min
  // count above is zero for want of a decision, not for want of stock, and
  // the Overview says so.
  const minStockSet = items.filter((i) => i.minLevel != null).length;
  // The same predicate as the cover_lt2 filter this tile opens (1.14).
  const lowCover = items.filter(coverUnderTwoWeeks);
  const negative = items.filter((i) => i.flags.includes("negative_stock"));
  const suggested = items.filter((i) => i.suggestion != null);
  const stockValue = items.reduce((s, i) => s + (i.currentValue ?? 0), 0);
  const parents = items.filter((i) => i.componentCount > 0);
  const excessItems = items.filter((i) => i.excess != null);
  const excessValue = excessItems.reduce((s, i) => s + (i.excess?.value ?? 0), 0);
  // 1.10: null, not 0, when there is no projection (a past date, gaps
  // switched off, or a failed build), so nothing reads "none run out".
  const gapsKnown = items.some((i) => i.gapStatus != null);
  const runsOutBeforeNext = gapsKnown
    ? items.filter((i) => runsOutBeforeNextDelivery(i.gapStatus)).length
    : null;

  const attention = [...items]
    .sort((a, b) => b.risk.score - a.risk.score)
    .filter((i) => i.risk.score > 0)
    .slice(0, 15);

  const [constraints, relationships, freshness, openPoRegions, adjustments] = await Promise.all([
    // Blocking counts every product that depends on the component at any
    // depth, so a bolt short inside a pack also blocks the sets using it.
    pool.query(`
      WITH RECURSIVE up AS (
        SELECT component_uid AS item_uid, parent_uid, qty_per, 1 AS depth,
               ARRAY[component_uid, parent_uid] AS path
        FROM effective_bom
        UNION ALL
        SELECT u.item_uid, b.parent_uid, u.qty_per, u.depth + 1, u.path || b.parent_uid
        FROM effective_bom b
        JOIN up u ON b.component_uid = u.parent_uid
        WHERE u.depth < 6 AND NOT b.parent_uid = ANY(u.path)
      )
      SELECT u.item_uid AS uid, i.number, i.name,
             COALESCE(p.free_stock, 0)::float8 AS stock_free,
             COUNT(DISTINCT u.parent_uid)::int AS blocked_parents,
             MAX(u.depth)::int AS max_depth
      FROM up u
      JOIN myob_items i ON i.uid = u.item_uid
      JOIN item_position_at('${win.asAt}'::date) p ON p.item_uid = u.item_uid
      WHERE COALESCE(p.free_stock, 0) < u.qty_per
      GROUP BY u.item_uid, i.number, i.name, p.free_stock
      ORDER BY blocked_parents DESC
      LIMIT 8
    `),
    // Counted from the effective BOM, so this reflects the recipes actually in
    // use after user > myob > derived precedence, not every row ever recorded.
    pool.query(`
      SELECT source, COUNT(*)::int AS count FROM effective_bom GROUP BY source
    `),
    pool.query(`
      SELECT MIN(last_synced_at) AS oldest, MAX(last_synced_at) AS newest
      FROM sync_state
    `),
    // Open POs by region: the documents that count as stock on order
    // (openPo.ts, 1.2). MYOB's reversal twins used to be counted here too, 6
    // extra documents on 13 Oct (4 Hanova, 2 Steelgal); each pair nets to
    // nothing, so dropping them moves the count and not the value.
    pool.query(`
      SELECT s.country, m.region AS override,
             COALESCE(SUM(o.total), 0)::float8 AS value, COUNT(*)::int AS orders
      FROM myob_purchase_orders o
      LEFT JOIN myob_suppliers s ON s.uid = o.supplier_uid
      LEFT JOIN platform_supplier_meta m ON m.supplier_uid = o.supplier_uid
      WHERE ${OPEN_PO_DOC("o")}
      GROUP BY s.country, m.region
    `),
    // Largest stock adjustments in the 30 days to the selected date, by
    // absolute value — the write-offs, stocktake corrections and reversals
    // worth a second look. Anchored to asAt so a historical view does not list
    // adjustments that had not happened yet.
    //
    // Netted per document and item, not listed line by line. A location move
    // is one adjustment carrying a -30,000 line and six positive lines that
    // give the same 30,000 back; ranking the lines separately put a -30,000
    // "write-off" at the top of the table that no single movement on the item
    // page matched. HAVING drops those net-zero moves entirely — nothing
    // actually left the building.
    pool.query(`
      SELECT a.number, a.date, a.memo AS doc_memo,
             MIN(NULLIF(al.memo, '')) AS line_memo,
             SUM(al.qty)::float8 AS qty,
             COUNT(*)::int AS lines,
             i.uid, i.number AS item_number, i.name AS item_name,
             (ABS(SUM(al.qty))
              * COALESCE(AVG(NULLIF(al.unit_cost, 0)), i.average_cost, 0))::float8 AS value
      FROM myob_adjustment_lines al
      JOIN myob_adjustments a ON a.uid = al.adjustment_uid
      JOIN myob_items i ON i.uid = al.item_uid
      WHERE a.date <= '${win.asAt}'::date
        AND a.date >= '${win.asAt}'::date - INTERVAL '30 days'
      GROUP BY a.uid, a.number, a.date, a.memo, i.uid, i.number, i.name, i.average_cost
      HAVING ABS(SUM(al.qty)) > 1e-6
      ORDER BY value DESC
      LIMIT 10
    `),
  ]);

  // Stock value by supplier region (items' primary supplier) + open-PO value
  // by the ordering supplier's region. Region labels are platform data.
  const regionRows = new Map<
    string,
    { region: string; skus: number; stockValue: number; openPoValue: number; openPoOrders: number }
  >();
  const regionRow = (label: string) => {
    if (!regionRows.has(label))
      regionRows.set(label, { region: label, skus: 0, stockValue: 0, openPoValue: 0, openPoOrders: 0 });
    return regionRows.get(label)!;
  };
  for (const i of items) {
    const label = i.supplierRegion ?? (i.supplierUid ? "Unlabelled" : "No supplier");
    const r = regionRow(label);
    r.skus += 1;
    r.stockValue += i.currentValue ?? 0;
  }
  for (const row of openPoRegions.rows) {
    const label =
      (row.override as string) ??
      autoRegion(row.country as string | null) ??
      "Unlabelled";
    const r = regionRow(label);
    r.openPoValue += Number(row.value) || 0;
    r.openPoOrders += Number(row.orders) || 0;
  }
  const regions = [...regionRows.values()].sort((a, b) => b.stockValue - a.stockValue);

  return {
    generatedAt: new Date().toISOString(),
    kpis: {
      totalSkus: items.length,
      activeSkus: active.length,
      stockValue,
      belowMin: belowMin.length,
      minStockSet,
      coverUnder2w: lowCover.length,
      negativeStock: negative.length,
      suggestedOrders: suggested.length,
      trackedParents: parents.length,
      excessItems: excessItems.length,
      excessValue,
      runsOutBeforeNextDelivery: runsOutBeforeNext,
    },
    relationships: relationships.rows,
    attention,
    constraints: constraints.rows,
    regions,
    adjustments: adjustments.rows,
    freshness: freshness.rows[0] ?? null,
    targetCoverWeeks: config.insights.targetCoverWeeks,
    excessCoverWeeks: config.insights.excessCoverWeeks,
    window: win,
    ...snap,
  };
}

async function relationshipRows(uid: string, asAt: string) {
  const pool = getPool();
  const [components, whereUsed] = await Promise.all([
    pool.query(
      `SELECT b.component_uid AS uid, b.qty_per::float8 AS qty_per, b.source,
              b.build_count, b.confidence::float8 AS confidence, b.last_observed,
              d.qty_per::float8 AS shadowed_derived_qty, d.build_count AS shadowed_build_count,
              i.number, i.name,
              COALESCE(p.free_stock, 0)::float8 AS stock_free,
              (SELECT COUNT(*)::int FROM effective_bom x WHERE x.parent_uid = b.component_uid) AS sub_components
       FROM effective_bom b
       JOIN myob_items i ON i.uid = b.component_uid
       JOIN item_position_at('${asAt}'::date) p ON p.item_uid = b.component_uid
       LEFT JOIN platform_bom d ON d.parent_uid = b.parent_uid
         AND d.component_uid = b.component_uid AND d.source = 'derived' AND b.source = 'user'
       WHERE b.parent_uid = $1
       ORDER BY b.qty_per DESC`,
      [uid],
    ),
    pool.query(
      `SELECT b.parent_uid AS uid, b.qty_per::float8 AS qty_per, b.source,
              b.build_count, b.confidence::float8 AS confidence,
              i.number, i.name,
              COALESCE(p.free_stock, 0)::float8 AS stock_free,
              (SELECT COUNT(*)::int FROM effective_bom x WHERE x.component_uid = b.parent_uid) AS used_higher
       FROM effective_bom b
       JOIN myob_items i ON i.uid = b.parent_uid
       JOIN item_position_at('${asAt}'::date) p ON p.item_uid = b.parent_uid
       WHERE b.component_uid = $1
       ORDER BY b.qty_per DESC`,
      [uid],
    ),
  ]);
  return { components: components.rows, whereUsed: whereUsed.rows };
}

export async function relationships(uid: string, opts?: Partial<DemandWindow>) {
  await ensureInsightsSchema();
  return relationshipRows(uid, resolveWindow(opts).asAt);
}

/* Depth cap for BOM explosion, and the cycle guard for malformed data: BOM_MAX_DEPTH, from autobuild.ts (1.22). */

/**
 * Explode a parent through sub-assemblies to its base components.
 * Returns the tree (for display) and the flattened base requirement per unit,
 * which is what "buildable if sub-assemblies are built first" rests on.
 */
async function explodeBom(uid: string, asAt: string): Promise<BomTreeRow[]> {
  const result = await getPool().query(
    `WITH RECURSIVE tree AS (
       SELECT b.parent_uid, b.component_uid, b.qty_per::float8 AS qty_per,
              b.qty_per::float8 AS qty_total, 1 AS depth,
              ARRAY[b.parent_uid, b.component_uid] AS path
       FROM effective_bom b
       WHERE b.parent_uid = $1
       UNION ALL
       SELECT b.parent_uid, b.component_uid, b.qty_per::float8,
              (t.qty_total * b.qty_per)::float8, t.depth + 1,
              t.path || b.component_uid
       FROM effective_bom b
       JOIN tree t ON b.parent_uid = t.component_uid
       WHERE t.depth < ${BOM_MAX_DEPTH}
         AND NOT b.component_uid = ANY(t.path)
     )
     SELECT t.parent_uid, t.component_uid, t.qty_per, t.qty_total, t.depth, t.path,
            i.number, i.name,
            COALESCE(p.free_stock, 0)::float8 AS stock_free,
            EXISTS (SELECT 1 FROM effective_bom c WHERE c.parent_uid = t.component_uid) AS has_children
     FROM tree t
     JOIN myob_items i ON i.uid = t.component_uid
     JOIN item_position_at('${asAt}'::date) p ON p.item_uid = t.component_uid
     ORDER BY t.depth, t.qty_total DESC`,
    [uid],
  );
  return result.rows;
}

interface BomTreeRow {
  parent_uid: string;
  component_uid: string;
  /**
   * The uids from the exploded item down to this component (1.22, additive): the page draws the
   * Full structure depth first from it, so a part sits under its own sub-assembly. The rows'
   * order (depth, then quantity) is unchanged.
   */
  path: string[];
  number: string | null;
  name: string | null;
  qty_per: number;
  qty_total: number;
  stock_free: number | null;
  has_children: boolean;
  depth: number;
}

type BuildAnswer = {
  maxUnits: number;
  constraint: { uid: string; number: string | null; name: string | null } | null;
} | null;

/**
 * Two buildability answers, both from free stock (on hand − committed):
 *  - asIs: sub-assemblies counted only as finished units already on the shelf.
 *  - withSubBuilds: a sub-assembly also contributes what could be made from
 *    its own components — "what could we supply if we did the work first?".
 *    Always >= asIs.
 *
 * `withSubBuilds` USED TO BE AN UPPER BOUND, and the caveat was printed on the
 * screen: each branch was solved on its own, so a base component feeding two
 * of them was spent twice. DSSSH/80P read 1,269 that way against a true 979.
 *
 * It is now exact. The quantity comes from `deepBuildable`, which walks the
 * requirement down the whole tree against one shared pool — the same function
 * the kits page and the item set use, so the two screens cannot drift apart
 * again. `asIs` stays here because it is a one-level question about this
 * item's own tree, and the constraint (which component runs out first) is
 * still read off the tree for both.
 */
function computeBuildability(rows: BomTreeRow[], rootUid: string, exactDeep: number) {
  const children = new Map<string, BomTreeRow[]>();
  for (const r of rows) {
    const list = children.get(r.parent_uid);
    if (list) list.push(r);
    else children.set(r.parent_uid, [r]);
  }

  const answer = (uid: string, useSubBuilds: boolean, seen: Set<string>): BuildAnswer => {
    const kids = children.get(uid);
    if (!kids?.length || seen.has(uid)) return null;
    const nextSeen = new Set(seen).add(uid);
    let maxUnits: number | null = null;
    let constraint: NonNullable<BuildAnswer>["constraint"] = null;
    for (const k of kids) {
      if (!(k.qty_per > 0)) continue;
      const onShelf = Math.max(k.stock_free ?? 0, 0);
      const extra = useSubBuilds
        ? (answer(k.component_uid, true, nextSeen)?.maxUnits ?? 0)
        : 0;
      const possible = Math.floor((onShelf + extra) / k.qty_per);
      if (maxUnits == null || possible < maxUnits) {
        maxUnits = possible;
        constraint = { uid: k.component_uid, number: k.number, name: k.name };
      }
    }
    return maxUnits == null ? null : { maxUnits, constraint };
  };

  const asIs = answer(rootUid, false, new Set());
  const approxDeep = answer(rootUid, true, new Set());
  return {
    asIs,
    /*
     * The exact quantity, with the tree's own constraint carried alongside so
     * the UI can still say which component runs out first. The approximate
     * walk is kept only for that constraint — never for the number.
     */
    withSubBuilds:
      approxDeep == null
        ? null
        : { maxUnits: exactDeep, constraint: approxDeep.constraint },
  };
}

/** Lines of latest movements an item page shows, counted in whole documents (1.21). */
export const MOVEMENT_LINES = 60;
/** Open sale-order lines an item page lists; the totals cover all of them (1.21). */
export const OPEN_ORDER_LINES = 50;

/** The location MYOB recorded on a line: null when it recorded none ("location not recorded"). */
export function lineLocation(r: { location_uid?: unknown; location_code?: unknown; location_name?: unknown }) {
  if (r.location_uid == null) return null;
  const known = r.location_code != null;
  return {
    uid: String(r.location_uid),
    code: known ? String(r.location_code) : null,
    name: r.location_name == null || r.location_name === "" ? null : String(r.location_name),
    known,
  };
}

export interface MovementGroup {
  kind: string;
  doc: string | null;
  docUid: string;
  date: string | null;
  counterparty: string | null;
  /** The document's lines for this item added up. */
  net: number;
  lines: { seq: number; delta: number; description: string | null; location: ReturnType<typeof lineLocation> }[];
  /**
   * A stock move between locations: an adjustment whose lines for this item
   * go both ways, add up to nothing, and name where each line was, with the
   * stock leaving one place for another (-5,000 BC4, +2,500 BC2, +2,500 BH5).
   * `from` and `to` are the codes. Null otherwise, a re-costing included.
   */
  move: { from: string[]; to: string[] } | null;
}

/**
 * One group per document, from lines in document order (the query's). Pure,
 * exported for a test: never re-limits, so a group always has all its lines.
 */
export function groupMovements(lines: Record<string, unknown>[]): MovementGroup[] {
  const groups: MovementGroup[] = [];
  const byKey = new Map<string, MovementGroup>();
  for (const l of lines) {
    const key = `${l.kind}|${l.doc_uid}`;
    let g = byKey.get(key);
    if (!g) {
      g = {
        kind: String(l.kind),
        doc: (l.doc as string | null) ?? null,
        docUid: String(l.doc_uid),
        date: l.date == null ? null : new Date(l.date as string).toISOString(),
        counterparty: (l.counterparty as string | null) ?? null,
        net: 0,
        lines: [],
        move: null,
      };
      byKey.set(key, g);
      groups.push(g);
    }
    const delta = Number(l.delta);
    g.net += delta;
    g.lines.push({
      seq: Number(l.seq),
      delta,
      description: (l.description as string | null) ?? null,
      location: lineLocation(l),
    });
  }
  for (const g of groups) {
    g.net = Math.round(g.net * 1e6) / 1e6;
    const out = g.lines.filter((l) => l.delta < 0);
    const into = g.lines.filter((l) => l.delta > 0);
    /*
     * A move only when MYOB recorded where each line was and the stock left
     * one place for another. Allied also post net-zero adjustments that only
     * re-cost stock (out and back in at the same location, or with no
     * location recorded); those are shown as their lines, never as a move.
     */
    const code = (l: MovementGroup["lines"][number]) => l.location?.code ?? null;
    const known = g.lines.every((l) => code(l) != null);
    if (g.kind === "adjustment" && out.length && into.length && Math.abs(g.net) < 0.0005 && known) {
      const from = [...new Set(out.map((l) => code(l) as string))];
      const to = [...new Set(into.map((l) => code(l) as string))];
      const same = from.length === to.length && from.every((c) => to.includes(c));
      if (!same) g.move = { from, to };
    }
  }
  return groups;
}

export async function itemDetail(uid: string, opts?: Partial<DemandWindow>) {
  await ensureInsightsSchema();
  const win = resolveWindow(opts);
  const pool = getPool();

  /*
   * The item comes from the whole computed set, not from a single-row recompute.
   *
   * The kit rules (P7) are relationships between two items — a pack and the
   * bolt inside it — so they can only be applied over the full set. Computing
   * one row here in isolation would leave this page showing a purchase
   * suggestion the inventory list and the cart had already withdrawn, which is
   * precisely the kind of disagreement between screens the rules exist to end.
   * The set is cached for 30 seconds, so this is a map lookup in practice.
   */
  const item = (await computedItems(win)).find((i) => i.uid === uid);
  if (!item) return null;
  // When the shared item set was worked out (1.21): a sync since then makes its
  // on hand older than MYOB's location figures read below, so no difference is claimed.
  const computedAt = itemsCache?.key === `${win.asAt}|${win.windowMonths}|${win.longMonths}` ? new Date(itemsCache.at).toISOString() : null;
  const chartMonths = Math.max(12, win.windowMonths);

  const [monthly, movements, commitments, incoming, purchases, rels, freshness, potentialParents, schedule, promised,
    groupLines, openOrderLines, openOrderTotals, locations] =
    await Promise.all([
      // The bar chart ends at the selected date and spans at least a year, or
      // the whole window when that is wider — so the chart and the window
      // figures underneath it always describe the same stretch of time.
      pool.query(
        `SELECT month, SUM(direct)::float8 AS direct, SUM(component)::float8 AS component FROM (
           SELECT date_trunc('month', i.date) AS month, l.qty AS direct, 0 AS component
           FROM myob_sale_invoice_lines l JOIN myob_sale_invoices i ON i.uid = l.invoice_uid
           WHERE l.item_uid = $1
             AND i.date <= '${win.asAt}'::date
             AND i.date > '${win.asAt}'::date - make_interval(months => ${chartMonths})
           UNION ALL
           SELECT date_trunc('month', b.date), 0, -bl.qty
           FROM myob_build_lines bl JOIN myob_builds b ON b.uid = bl.build_uid
           WHERE bl.item_uid = $1 AND bl.qty < 0
             AND b.date <= '${win.asAt}'::date
             AND b.date > '${win.asAt}'::date - make_interval(months => ${chartMonths})
         ) x GROUP BY month ORDER BY month`,
        [uid],
      ),
      // Capped at the selected date: movements after it would contradict the
      // on-hand figure in the header, which is reconstructed to that date.
      //
      // doc_uid and seq are sort keys, not display fields. Ordering by date
      // alone left same-day lines in whatever order the planner produced, so
      // the seven lines of one location move scattered through the list and
      // its -30,000 line could fall below the fold while its positive halves
      // sat at the top. Keeping a document's lines adjacent and in MYOB's own
      // line order makes a move read as a move.
      pool.query(
        `SELECT kind, doc, date, delta, counterparty, description FROM (
           SELECT 'sale' AS kind, i.number AS doc, i.date, -l.qty::float8 AS delta,
                  i.customer_name AS counterparty, l.description,
                  i.uid AS doc_uid, l.idx AS seq
           FROM myob_sale_invoice_lines l JOIN myob_sale_invoices i ON i.uid = l.invoice_uid
           WHERE l.item_uid = $1 AND i.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'purchase', b.number, b.date, l.qty::float8,
                  b.supplier_name, l.description, b.uid, l.idx
           FROM myob_purchase_bill_lines l JOIN myob_purchase_bills b ON b.uid = l.bill_uid
           WHERE l.item_uid = $1 AND b.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'build', b.number, b.date, bl.qty::float8, b.memo, NULL, b.uid, bl.idx
           FROM myob_build_lines bl JOIN myob_builds b ON b.uid = bl.build_uid
           WHERE bl.item_uid = $1 AND b.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'adjustment', a.number, a.date, al.qty::float8, a.memo, al.memo,
                  a.uid, al.idx
           FROM myob_adjustment_lines al JOIN myob_adjustments a ON a.uid = al.adjustment_uid
           WHERE al.item_uid = $1 AND a.date <= '${win.asAt}'::date
         ) m
         ORDER BY date DESC NULLS LAST, kind, doc_uid, seq
         LIMIT 60`,
        [uid],
      ),
      pool.query(
        `SELECT o.number, o.date, o.promised_date, o.customer_name, l.qty::float8 AS qty
         FROM myob_sale_order_lines l JOIN myob_sale_orders o ON o.uid = l.order_uid
         WHERE l.item_uid = $1 AND UPPER(COALESCE(o.status,'')) = 'OPEN'
         ORDER BY o.date DESC LIMIT 20`,
        [uid],
      ),
      // The PO lines behind On order (1.2): the same documents and the same
      // outstanding quantity item_position_at counts, so the rows add up to
      // the On order figure today. A line with nothing left to arrive is not
      // shown, nor is a reversal document: BP1675G listed five rows here
      // totalling 34,600 ordered while one PO, 00023060, has 11,000 coming.
      // No cap, or the rows would stop adding up. qty and received_qty stay
      // for a tab loaded before 1.2, which shows qty.
      pool.query(
        `SELECT o.uid AS po_uid, o.number, o.date, o.promised_date, o.supplier_name,
                l.qty::float8 AS qty, l.received_qty::float8 AS received_qty,
                ${OUTSTANDING("l")}::float8 AS outstanding
         FROM myob_purchase_order_lines l JOIN myob_purchase_orders o ON o.uid = l.order_uid
         WHERE l.item_uid = $1 AND ${OPEN_PO_DOC("o")} AND ${OUTSTANDING_LINE("l")}
           AND ${OUTSTANDING("l")} > 0
         ORDER BY o.date DESC, o.number, l.idx`,
        [uid],
      ),
      pool.query(
        `SELECT b.date, b.supplier_name, l.qty::float8 AS qty, l.unit_price::float8 AS unit_price
         FROM myob_purchase_bill_lines l JOIN myob_purchase_bills b ON b.uid = l.bill_uid
         WHERE l.item_uid = $1 AND b.date <= '${win.asAt}'::date
         ORDER BY b.date DESC LIMIT 15`,
        [uid],
      ),
      relationshipRows(uid, win.asAt),
      pool.query(`SELECT entity, last_synced_at FROM sync_state ORDER BY entity`),
      // Which packs/kits drive this component's potential demand, and the
      // sold/built/bought arithmetic behind each one. Uses the same window as
      // the headline figure — pinned to a fixed 90 days these rows silently
      // failed to add up to the total shown above them.
      pool.query(
        `WITH sold AS (
           SELECT l.item_uid, SUM(l.qty)::float8 AS qty
           FROM myob_sale_invoice_lines l JOIN myob_sale_invoices i ON i.uid = l.invoice_uid
           WHERE i.date <= '${win.asAt}'::date
             AND i.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
             AND l.item_uid IS NOT NULL
           GROUP BY l.item_uid
         ), built AS (
           SELECT bl.item_uid, SUM(bl.qty)::float8 AS qty
           FROM myob_build_lines bl JOIN myob_builds b ON b.uid = bl.build_uid
           WHERE bl.qty > 0 AND bl.item_uid IS NOT NULL
             AND b.date <= '${win.asAt}'::date
             AND b.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
           GROUP BY bl.item_uid
         ), bought AS (
           SELECT l.item_uid, SUM(l.qty)::float8 AS qty
           FROM myob_purchase_bill_lines l JOIN myob_purchase_bills b ON b.uid = l.bill_uid
           WHERE l.item_uid IS NOT NULL
             AND b.date <= '${win.asAt}'::date
             AND b.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
           GROUP BY l.item_uid
         )
         SELECT eb.parent_uid AS uid, i.number, i.name, eb.qty_per::float8 AS qty_per,
                COALESCE(s.qty, 0) AS sold_window,
                COALESCE(bt.qty, 0) AS built_window,
                COALESCE(bo.qty, 0) AS bought_window,
                GREATEST(COALESCE(s.qty,0) - COALESCE(bt.qty,0) - COALESCE(bo.qty,0), 0) AS unexplained_units,
                GREATEST(COALESCE(s.qty,0) - COALESCE(bt.qty,0) - COALESCE(bo.qty,0), 0) * eb.qty_per AS potential_qty
         FROM effective_bom eb
         JOIN myob_items i ON i.uid = eb.parent_uid
         LEFT JOIN sold s ON s.item_uid = eb.parent_uid
         LEFT JOIN built bt ON bt.item_uid = eb.parent_uid
         LEFT JOIN bought bo ON bo.item_uid = eb.parent_uid
         WHERE eb.component_uid = $1
           AND GREATEST(COALESCE(s.qty,0) - COALESCE(bt.qty,0) - COALESCE(bo.qty,0), 0) > 0
         ORDER BY potential_qty DESC`,
        [uid],
      ),
      // When the stock on order is expected (1.9; incoming.ts): the same lines
      // as `incoming`, one row each, with their PO's expected date.
      openPoSchedule([uid]),
      promisedHistory(),
      // Latest movements by document (1.21, plan A2.2), each line with the
      // location MYOB recorded on it. Limited by whole documents, never by
      // lines, so a split move (-5,000 BC4, +2,500 BC2, +2,500 BH5) is never
      // shown with half its lines: documents are taken newest first while
      // fewer than MOVEMENT_LINES lines are already in. `movements` above is
      // left as 1.20 served it, for a tab from before 1.21.
      pool.query(
        `WITH m AS (
           SELECT 'sale' AS kind, i.number AS doc, i.date, -l.qty::float8 AS delta,
                  i.customer_name AS counterparty, l.description,
                  i.uid AS doc_uid, l.idx AS seq, l.location_uid
           FROM myob_sale_invoice_lines l JOIN myob_sale_invoices i ON i.uid = l.invoice_uid
           WHERE l.item_uid = $1 AND i.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'purchase', b.number, b.date, l.qty::float8,
                  b.supplier_name, l.description, b.uid, l.idx, l.location_uid
           FROM myob_purchase_bill_lines l JOIN myob_purchase_bills b ON b.uid = l.bill_uid
           WHERE l.item_uid = $1 AND b.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'build', b.number, b.date, bl.qty::float8, b.memo, NULL, b.uid, bl.idx, bl.location_uid
           FROM myob_build_lines bl JOIN myob_builds b ON b.uid = bl.build_uid
           WHERE bl.item_uid = $1 AND b.date <= '${win.asAt}'::date
           UNION ALL
           SELECT 'adjustment', a.number, a.date, al.qty::float8, a.memo, al.memo,
                  a.uid, al.idx, al.location_uid
           FROM myob_adjustment_lines al JOIN myob_adjustments a ON a.uid = al.adjustment_uid
           WHERE al.item_uid = $1 AND a.date <= '${win.asAt}'::date
         ),
         docs AS (
           SELECT kind, doc_uid, MAX(date) AS date, COUNT(*) AS n FROM m GROUP BY kind, doc_uid
         ),
         ranked AS (
           SELECT kind, doc_uid,
                  ROW_NUMBER() OVER w AS rank,
                  COALESCE(SUM(n) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS lines_before,
                  COUNT(*) OVER () AS documents
           FROM docs
           WINDOW w AS (ORDER BY date DESC NULLS LAST, kind, doc_uid)
         )
         SELECT m.kind, m.doc, m.date, m.delta, m.counterparty, m.description,
                m.doc_uid, m.seq, m.location_uid,
                loc.identifier AS location_code, loc.name AS location_name,
                r.rank::int AS rank, r.documents::int AS documents
         FROM m
         JOIN ranked r ON r.kind = m.kind AND r.doc_uid = m.doc_uid
         LEFT JOIN myob_locations loc ON loc.uid = m.location_uid
         WHERE r.lines_before < ${MOVEMENT_LINES}
         ORDER BY r.rank, m.seq`,
        [uid],
      ),
      // The open orders holding the committed stock (1.21, plan A2.2), with
      // the location each line picks from. Every open line, as Committed
      // counts them today, up to OPEN_ORDER_LINES; the totals below are over
      // all of them. `commitments` above is left as 1.20 served it.
      pool.query(
        `SELECT o.uid AS order_uid, o.number, o.date, o.promised_date, o.customer_name,
                l.idx AS line, l.qty::float8 AS qty, l.location_uid,
                loc.identifier AS location_code, loc.name AS location_name
         FROM myob_sale_order_lines l JOIN myob_sale_orders o ON o.uid = l.order_uid
         LEFT JOIN myob_locations loc ON loc.uid = l.location_uid
         WHERE l.item_uid = $1 AND UPPER(COALESCE(o.status,'')) = 'OPEN'
         ORDER BY o.date DESC NULLS LAST, o.number, l.idx
         LIMIT ${OPEN_ORDER_LINES}`,
        [uid],
      ),
      pool.query(
        `SELECT COUNT(DISTINCT o.uid)::int AS orders, COUNT(*)::int AS lines,
                COALESCE(SUM(l.qty), 0)::float8 AS qty
         FROM myob_sale_order_lines l JOIN myob_sale_orders o ON o.uid = l.order_uid
         WHERE l.item_uid = $1 AND UPPER(COALESCE(o.status,'')) = 'OPEN'`,
        [uid],
      ),
      // Where the stock is (1.21, plan A2.1, A2.6): MYOB's location figures,
      // read now, and the ledger's comparison with on hand. A failure costs
      // the panel, never the page.
      itemLocationsBlock(
        uid,
        { onHand: item.qtyOnHand, anchorDate: item.anchorDate, anchorSource: item.anchorSource, computedAt },
        win.asAt,
      ).catch((err: unknown) => {
        console.error("Item locations could not be read:", err instanceof Error ? err.message : err);
        return null;
      }),
    ]);

  /*
   * The schedule is today's, like `incoming`: MYOB keeps no history of open
   * POs or their Promised Dates. At a past date the lines are still listed
   * (they are what is open now) but as facts only, with no expected date,
   * status or summary, because "overdue 28 days" on a page about 1 Sep would
   * be false on 1 Sep (FEEDBACK-PLAN §4.7).
   */
  const today = businessToday();
  const scheduleToday = win.asAt === today;
  const incomingSchedule = scheduleToday ? schedule : schedule.map(scheduleFacts);

  // Buildability from free stock, two ways: sub-assemblies as they sit today,
  // or exploded to base components assuming sub-assemblies get built first.
  const tree = rels.components.length ? await explodeBom(uid, win.asAt) : [];
  /*
   * One definition of "with sub-builds", shared with the kits page and the item
   * set, so the same kit cannot report two different numbers on two screens.
   */
  const kitGraph = rels.components.length ? await loadKitGraph() : null;
  /*
   * Free stock for everything in this item's tree. The exploded rows already
   * carry it at the date being viewed, so the deep answer is measured at the
   * same moment as the rest of the page rather than at today.
   */
  const treeStock = new Map<string, number>();
  for (const row of tree) {
    treeStock.set(String(row.component_uid), Math.max(Number(row.stock_free ?? 0), 0));
  }
  const exactDeep = kitGraph
    ? deepBuildable(uid, (u: string) => treeStock.get(u) ?? 0, kitGraph)
    : 0;
  const buildability = rels.components.length
    ? {
        ...computeBuildability(tree, uid, exactDeep),
        maxDepth: tree.reduce((m, r) => Math.max(m, Number(r.depth)), 0),
        multiLevel: tree.some((r) => Number(r.depth) > 1),
      }
    : null;

  /*
   * AutoBuild (1.22, plan B2, B4): the recipe line by line, MYOB's lines first
   * and every other line labelled, each component with where it is; and every
   * product the item ends up in, at every level, with the way there. Both are
   * additions beside components, componentTree and whereUsed, which are left
   * exactly as they were. A failure costs the addition, never the page.
   */
  const [recipe, usedInAll, seenNotCountedIn] = await Promise.all([
    // The full structure's components too, when there is more than one level (B2: each component with its default location).
    itemRecipeBlock(uid, win.asAt, buildability?.multiLevel ? tree.map((r) => String(r.component_uid)) : []).catch((err: unknown) => {
      console.error("Item recipe could not be read:", err instanceof Error ? err.message : err);
      return null;
    }),
    itemUsedInAll(uid).catch((err: unknown) => {
      console.error("Item used-in (all levels) could not be read:", err instanceof Error ? err.message : err);
      return null;
    }),
    // 1.23, additive: the AutoBuilds whose builds used this item though MYOB's recipe doesn't list it (not counted).
    itemSeenNotCountedIn(uid).catch((err: unknown) => {
      console.error("Item seen-not-counted could not be read:", err instanceof Error ? err.message : err);
      return null;
    }),
  ]);

  const asAtOf = (...entities: string[]) => {
    const times = freshness.rows
      .filter((r) => entities.includes(String(r.entity)) && r.last_synced_at != null)
      .map((r) => new Date(r.last_synced_at).toISOString());
    // The oldest of the sources a panel reads: nothing it shows is newer.
    return times.length === entities.length ? times.sort()[0] : null;
  };
  const totals = openOrderTotals.rows[0] ?? { orders: 0, lines: 0, qty: 0 };

  return {
    item,
    monthlyDemand: monthly.rows,
    movements: movements.rows,
    // 1.21, additive (plan A2.1, A2.2, A2.6, A2.7).
    locations,
    movementGroups: groupMovements(groupLines.rows),
    movementDocuments: Number(groupLines.rows[0]?.documents ?? 0),
    openOrders: {
      rows: openOrderLines.rows.map((r) => ({
        orderUid: r.order_uid,
        number: r.number,
        date: r.date,
        promisedDate: r.promised_date,
        customer: r.customer_name,
        line: r.line,
        qty: r.qty,
        location: lineLocation(r),
      })),
      orders: Number(totals.orders),
      lines: Number(totals.lines),
      qty: Number(totals.qty),
    },
    // When each source was last read from MYOB: "as at" for each panel.
    sourcesAsAt: {
      locations: locations?.asOf ?? null,
      openOrders: asAtOf("sale_orders"),
      onOrder: asAtOf("purchase_orders"),
      purchases: asAtOf("purchase_bills"),
      movements: asAtOf("sale_invoices", "purchase_bills", "builds", "adjustments"),
    },
    commitments: commitments.rows,
    incoming: incoming.rows,
    // 1.9, additive. `incoming` above is unchanged for tabs from before 1.9.
    incomingSchedule,
    incomingSummary: scheduleToday ? { ...summariseSchedule(schedule), promisedHistory: promised } : null,
    incomingScheduleDate: today,
    purchases: purchases.rows,
    components: rels.components,
    componentTree: tree,
    whereUsed: rels.whereUsed,
    buildability,
    // 1.22, additive (plan B2, B4): the recipe, labelled line by line, and "Used in" at every level.
    recipe,
    usedInAll,
    // 1.23, additive: where this item was seen in builds but isn't counted (MYOB's recipe doesn't list it).
    seenNotCountedIn,
    potentialParents: potentialParents.rows,
    freshness: freshness.rows,
    window: win,
    chartMonths,
    ...(await snapshotState(win.asAt)),
  };
}

export async function productsList(
  params: { q?: string; page?: number } & Partial<DemandWindow>,
) {
  await ensureInsightsSchema();
  const win = resolveWindow(params);
  let { rows } = await productRows(win);
  const q = params.q?.trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) =>
      `${r.number ?? ""} ${r.name ?? ""}`.toLowerCase().includes(q),
    );
  }
  const pageSize = 50;
  const page = Math.max(params.page ?? 1, 1);
  return {
    total: rows.length,
    page,
    pageSize,
    window: win,
    parents: rows.slice((page - 1) * pageSize, page * pageSize),
    // Only ~500 of 3,100 items have a recipe, so a search that matches a real
    // item still comes back empty here. Say which it is rather than leaving
    // staff to guess whether they mistyped the number.
    noRecipeMatches:
      q && rows.length === 0 ? await itemsWithoutRecipe(likeEscape(q)) : [],
  };
}

/**
 * Every recipe parent as Products & BOM shows it, at the window's date: the
 * one place its figures are worked out. Products & BOM pages and searches
 * these rows; the AutoBuild list (1.22, plan B1, B5) reads the same rows, so
 * the two can never show one kit two ways. Split out of productsList in 1.22
 * with no change to what it computes.
 */
async function productRows(win: DemandWindow) {
  const pool = getPool();
  // Stock is read at the selected date and sales over the selected window, the
  // same as every other view. Read from today's position instead, this page
  // quietly contradicted the inventory page it links to.
  const result = await pool.query(`
    WITH parent_build AS (
      SELECT b.parent_uid,
             COUNT(*)::int AS component_count,
             MIN(FLOOR(GREATEST(COALESCE(cp.free_stock,0), 0) / NULLIF(b.qty_per,0)))::float8 AS buildable,
             BOOL_OR(b.source = 'user') AS has_user_rows,
             -- 1.22: whether build-seen lines are in it, for the source label only.
             BOOL_OR(b.source = 'derived') AS has_derived_rows,
             MIN(b.confidence)::float8 AS min_confidence,
             -- P7: what one costs made from parts, and whether every part is
             -- priced. An incomplete roll-up would make an item look free to
             -- build, so the UI needs to know not to draw a conclusion from it.
             SUM(b.qty_per * COALESCE(ci.average_cost, 0))::float8 AS build_cost,
             (COUNT(*) FILTER (WHERE COALESCE(ci.average_cost, 0) > 0) = COUNT(*)) AS build_cost_complete
      FROM effective_bom b
      JOIN myob_items ci ON ci.uid = b.component_uid
      JOIN item_position_at('${win.asAt}'::date) cp ON cp.item_uid = b.component_uid
      GROUP BY b.parent_uid
    )
    SELECT p.*, i.number, i.name,
           -- 1.22: MYOB has a recipe for it (it is on MYOB's Auto-Build list), as the AutoBuild page decides it.
           EXISTS (SELECT 1 FROM myob_item_bom m WHERE m.parent_uid = p.parent_uid) AS has_myob_rows,
           kf.buy_price::float8 AS buy_price,
           kf.form AS kit_form, kf.overridden AS kit_overridden,
           kf.bought_qty::float8 AS bought_qty, kf.built_qty::float8 AS built_qty,
           COALESCE(ip.free_stock, 0)::float8 AS stock_free,
           COALESCE(ip.committed, 0)::float8 AS committed, i.is_active,
           (SELECT COALESCE(SUM(l.qty),0)::float8
              FROM myob_sale_invoice_lines l
              JOIN myob_sale_invoices si ON si.uid = l.invoice_uid
             WHERE l.item_uid = p.parent_uid
               AND si.date <= '${win.asAt}'::date
               AND si.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
            ) AS sold_window
    FROM parent_build p
    JOIN myob_items i ON i.uid = p.parent_uid
    JOIN item_position_at('${win.asAt}'::date) ip ON ip.item_uid = p.parent_uid
    LEFT JOIN kit_form kf ON kf.item_uid = p.parent_uid
    ORDER BY sold_window DESC NULLS LAST
  `);

  /*
   * The deep answer, attached in JS because SQL cannot walk a shared pool.
   *
   * The `buildable` column above is one level — MIN over direct components —
   * so this page reported 0 for DSSSH/80P while the kits page and the item page
   * both said 1,269. Three screens, one kit, two answers. The deep figure comes
   * from the same `deepBuildable` they use, so all three now agree.
   */
  const graph = await loadKitGraph();
  const stock = new Map<string, number>();
  for (const r of result.rows) {
    stock.set(String(r.parent_uid), Math.max(Number(r.stock_free ?? 0), 0));
  }
  /*
   * Components are not in the parents result set, so their stock has to be read
   * separately or every deep answer would come back zero.
   */
  const componentStock = await pool.query(
    `SELECT p.item_uid, GREATEST(COALESCE(p.free_stock, 0), 0)::float8 AS free_stock
     FROM item_position_at('${win.asAt}'::date) p
     WHERE p.item_uid IN (SELECT DISTINCT component_uid FROM effective_bom)`,
  );
  for (const r of componentStock.rows) {
    stock.set(String(r.item_uid), Number(r.free_stock ?? 0));
  }
  const freeStockOf = (uid: string): number => stock.get(uid) ?? 0;

  const rows = result.rows.map((r) => {
    const uid = String(r.parent_uid);
    const deep = deepBuildable(uid, freeStockOf, graph);
    return {
      ...r,
      buildable_deep: Math.max(deep, Number(r.buildable ?? 0)),
      sub_assembly_count: (graph.childrenOf.get(uid) ?? []).filter((e) =>
        graph.childrenOf.has(e.componentUid),
      ).length,
    };
  });
  return { rows, graph };
}

/**
 * The AutoBuild page (1.22, plan B1, B3): every item with an MYOB AutoBuild
 * recipe, and on request the kits seen only in builds and Allied-entered
 * kits, with Products & BOM's own figures at the same date (productRows,
 * unchanged), the item's default location (MYOB location figures, as at the
 * last sync) and, for a component's code, every AutoBuild that uses it.
 * Read-only, for everyone with Inventory.
 */
export async function autobuildList(params: { q?: string; include?: string } & Partial<DemandWindow>) {
  await ensureInsightsSchema();
  const win = resolveWindow(params);
  const [{ rows }, parents, items, index, parentsOf] = await Promise.all([
    productRows(win),
    readRecipeParents(win.asAt),
    readRecipeItems(),
    locationsOrNull(),
    readParentsOf(),
  ]);
  const figures = new Map<string, ProductFigures>(rows.map((r) => [String(r.parent_uid), productFiguresOf(r)]));
  const list = assembleAutobuildList({
    parents,
    figures,
    locationOf: (uid) => (index ? summaryForItem(index, uid) : null),
    include: parseInclude(params.include),
    q: params.q,
    items,
    parentsOf,
  });
  // A search that is an item's full code, when no recipe the dashboard counts uses that item: say so,
  // rather than "no AutoBuild matches" (the item exists; nothing is built from it). Not for an item that
  // has a recipe itself (the AutoBuild tag on its page searches its code): it is listed, and that is all.
  if (params.q?.trim() && !list.component) {
    const recipeParents = new Set(parents.map((p) => p.uid));
    // Codes can differ only in case ("DS", a kit, and "Ds"): if any item with this code has a recipe, no note;
    // otherwise name the one whose code is exactly what was typed, if there is one.
    const r = await getPool().query(
      `SELECT uid, number, name FROM myob_items WHERE UPPER(TRIM(number)) = UPPER(TRIM($1)) ORDER BY uid`,
      [params.q],
    );
    const typed = params.q.trim();
    const it = r.rows.some((row) => recipeParents.has(String(row.uid)))
      ? null
      : (r.rows.find((row) => String(row.number ?? "").trim() === typed) ?? r.rows[0]);
    if (it) list.component = { uid: String(it.uid), number: it.number ?? null, name: it.name ?? null, direct: 0, through: 0, inAnyRecipe: false };
  }
  return {
    ...list,
    total: list.rows.length,
    q: params.q?.trim() ?? "",
    window: win,
    maxDepth: BOM_MAX_DEPTH,
    // MYOB's location figures are today's, as at the last sync, whatever the date.
    locationsAsOf: index?.asOf ?? null,
  };
}

/**
 * Items matching a products search that have no composition on file, so the
 * empty result can name them. Whether the item is used as a component
 * elsewhere is the useful distinction: a nut that is only ever a component is
 * a different situation from a pack nobody has recorded a recipe for.
 */
const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function itemsWithoutRecipe(q: string) {
  const result = await getPool().query(
    `SELECT i.uid, i.number, i.name, i.is_active,
            (SELECT COUNT(*)::int FROM effective_bom b WHERE b.component_uid = i.uid) AS used_in_count
     FROM myob_items i
     WHERE (COALESCE(i.number, '') || ' ' || COALESCE(i.name, ''))
             ILIKE '%' || $1 || '%' ESCAPE '\\'
       AND NOT EXISTS (SELECT 1 FROM effective_bom b WHERE b.parent_uid = i.uid)
     ORDER BY i.is_active DESC NULLS LAST, i.number
     LIMIT 6`,
    [q],
  );
  return result.rows;
}


export async function dataStatus() {
  await ensureInsightsSchema();
  const pool = getPool();
  const [state, runs, counts] = await Promise.all([
    pool.query(`SELECT * FROM sync_state ORDER BY entity`),
    pool.query(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT 8`),
    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM myob_items) AS items,
        (SELECT COUNT(*)::int FROM myob_sale_invoices) AS invoices,
        (SELECT COUNT(*)::int FROM myob_sale_orders) AS sale_orders,
        (SELECT COUNT(*)::int FROM myob_purchase_bills) AS bills,
        (SELECT COUNT(*)::int FROM myob_purchase_orders) AS purchase_orders,
        (SELECT COUNT(*)::int FROM myob_builds) AS builds,
        (SELECT COUNT(*)::int FROM myob_adjustments) AS adjustments,
        (SELECT COUNT(*)::int FROM myob_suppliers) AS suppliers,
        (SELECT COUNT(*)::int FROM myob_locations) AS locations,
        (SELECT COUNT(*)::int FROM platform_bom WHERE source='derived') AS bom_derived,
        (SELECT COUNT(*)::int FROM platform_bom WHERE source='user') AS bom_user,
        (SELECT COUNT(*)::int FROM effective_bom) AS bom_effective,
        (SELECT COUNT(DISTINCT parent_uid)::int FROM effective_bom) AS bom_parents,
        (SELECT COUNT(*)::int FROM myob_item_bom) AS bom_myob,
        (SELECT COUNT(DISTINCT parent_uid)::int FROM myob_item_bom) AS bom_myob_parents,
        /*
         * What the on-hand figures are actually standing on.
         *
         * Until a stocktake is confirmed, every anchor is the cutover balance
         * and every position reads 'reconstructed' — the ledger is faithfully
         * reproducing MYOB rather than correcting it, which is honest but is
         * not what "stocktake-anchored" implies. Reporting the counts makes the
         * difference visible instead of leaving it to be assumed.
         */
        (SELECT COUNT(*)::int FROM platform_stocktake_confirmation
           WHERE is_stocktake) AS stocktakes_confirmed,
        (SELECT COUNT(DISTINCT a.uid)::int FROM myob_adjustments a
           WHERE a.memo ~* 'stock ?take|stock ?count|count qty|counted|recount'
             AND NOT EXISTS (SELECT 1 FROM platform_stocktake_confirmation c
                             WHERE c.adjustment_uid = a.uid)) AS stocktakes_awaiting_review,
        (SELECT COUNT(*)::int FROM platform_stock_count
           WHERE source <> 'opening_balance') AS physical_count_anchors,
        (SELECT COUNT(*)::int FROM platform_stock_count
           WHERE source = 'opening_balance') AS opening_balance_anchors
    `),
  ]);

  /*
   * Quantity freshness. MYOB does not bump Item.LastModified on stock movement,
   * so a stale item is not a cosmetic lag — it means every quantity-derived
   * figure for that item is wrong. The items entity is always fully refreshed,
   * so a non-zero staleItems here is a bug in the sync, not a data condition,
   * and the dashboard says so loudly.
   */
  const freshness = await pool.query(`
    WITH newest AS (SELECT MAX(quantities_as_of) AS at FROM myob_items)
    SELECT
      (SELECT last_synced_at FROM sync_state WHERE entity = 'items') AS items_last_synced,
      MIN(quantities_as_of) AS oldest_quantities_as_of,
      MAX(quantities_as_of) AS newest_quantities_as_of,
      COUNT(*) FILTER (
        WHERE is_inventoried
          AND (quantities_as_of IS NULL
               OR quantities_as_of < (SELECT at FROM newest) - INTERVAL '1 hour')
      )::int AS stale_items,
      COUNT(*) FILTER (WHERE is_inventoried)::int AS inventoried_items
    FROM myob_items
  `);

  const items = await computedItems();
  const dq = {
    negativeStock: items.filter((i) => i.flags.includes("negative_stock")).length,
    stockNoCost: items.filter((i) => i.flags.includes("stock_no_cost")).length,
    inactiveWithStock: items.filter((i) => i.flags.includes("inactive_with_stock")).length,
    demandNoSupplier: items.filter((i) => i.flags.includes("no_supplier")).length,
    understatedDemand: items.filter((i) => i.flags.includes("understated_demand")).length,
  };

  return {
    entities: state.rows,
    recentRuns: runs.rows,
    counts: counts.rows[0],
    dataQuality: dq,
    freshness: freshness.rows[0],
    settings: {
      syncWindowDays: config.insights.syncWindowDays,
      syncSince: config.insights.syncSince,
      targetCoverWeeks: config.insights.targetCoverWeeks,
      syncIntervalHours: config.insights.syncIntervalHours,
    },
  };
}

/**
 * Suppliers with purchasing context and Allied-managed attributes.
 * MYOB facts (name, address, activity) + platform labels (region, lead time,
 * notes) + derived promised lead time (median PO date → promised date).
 */
export async function suppliersList(params: { q?: string } & Partial<DemandWindow>) {
  await ensureInsightsSchema();
  const win = resolveWindow(params);
  const pool = getPool();
  const result = await pool.query(`
    SELECT s.uid, s.name, s.display_id, s.is_active, s.city, s.country,
           s.phone, s.email, s.synced_at,
           m.region AS region_override, m.lead_time_days, m.notes,
           m.updated_at AS meta_updated_at,
           (SELECT COUNT(*)::int FROM myob_items i WHERE i.primary_supplier_uid = s.uid) AS primary_items,
           (SELECT COALESCE(SUM(b.total), 0)::float8 FROM myob_purchase_bills b
             WHERE b.supplier_uid = s.uid
               AND b.date <= '${win.asAt}'::date
               AND b.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
           ) AS purchase_value_window,
           (SELECT COUNT(*)::int FROM myob_purchase_bills b
             WHERE b.supplier_uid = s.uid
               AND b.date <= '${win.asAt}'::date
               AND b.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
           ) AS bills_window,
           po.open_value AS open_po_value, po.open_count AS open_po_count,
           lead.promised_days, lead.lead_po_count
    FROM myob_suppliers s
    LEFT JOIN platform_supplier_meta m ON m.supplier_uid = s.uid
    -- Open POs that count as stock on order (openPo.ts, 1.2). The reversal
    -- twins MYOB leaves Open came off: Hanova 6 -> 2 and Steelgal 2 -> 0 on
    -- 13 Oct, with the open value unchanged because each pair nets to nothing.
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(o.total), 0)::float8 AS open_value, COUNT(*)::int AS open_count
      FROM myob_purchase_orders o
      WHERE o.supplier_uid = s.uid AND ${OPEN_PO_DOC("o")}
    ) po ON TRUE
    LEFT JOIN LATERAL (
      SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (
               ORDER BY EXTRACT(EPOCH FROM (o.promised_date - o.date)) / 86400.0
             )::float8 AS promised_days,
             COUNT(*)::int AS lead_po_count
      FROM myob_purchase_orders o
      WHERE o.supplier_uid = s.uid
        AND o.date IS NOT NULL AND o.promised_date IS NOT NULL
        AND o.promised_date > o.date
    ) lead ON TRUE
    ORDER BY purchase_value_window DESC NULLS LAST, s.name
  `);

  // Items supplied per supplier under the effective rule (MYOB primary when
  // set, else dominant supplier inferred from purchase bills).
  const items = await computedItems();
  const suppliedCounts = new Map<string, number>();
  for (const i of items) {
    if (i.supplierUid)
      suppliedCounts.set(i.supplierUid, (suppliedCounts.get(i.supplierUid) ?? 0) + 1);
  }

  let rows = result.rows.map((r) => ({
    ...r,
    supplied_items: suppliedCounts.get(r.uid as string) ?? 0,
    auto_region: autoRegion(r.country as string | null),
    region: (r.region_override as string) ?? autoRegion(r.country as string | null),
    region_source: r.region_override
      ? "user"
      : autoRegion(r.country as string | null)
        ? "auto"
        : null,
  }));
  const q = params.q?.trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) =>
      `${r.name ?? ""} ${r.display_id ?? ""} ${r.city ?? ""} ${r.country ?? ""} ${r.region ?? ""}`
        .toLowerCase()
        .includes(q),
    );
  }
  return {
    total: rows.length,
    window: win,
    regions: SUPPLIER_REGIONS,
    suppliers: rows,
  };
}

/**
 * Every supplier known for one item, from three angles:
 *  - assigned: Allied's own records (multiple allowed, one preferred)
 *  - MYOB primary: the item-master field, if Allied ever sets it
 *  - purchase history: who has actually billed this item, with volumes and
 *    the latest price, so alternates can be confirmed from evidence
 */
export async function itemSuppliers(itemUid: string) {
  await ensureInsightsSchema();
  const pool = getPool();
  const [item, assigned, history, lines] = await Promise.all([
    pool.query(
      `SELECT i.uid, i.number, i.name,
              i.primary_supplier_uid, i.primary_supplier_name, i.supplier_item_number,
              (n.item_uid IS NOT NULL) AS ruled_no_supplier,
              n.reason AS no_supplier_reason, n.set_by AS no_supplier_set_by,
              n.set_at AS no_supplier_set_at
       FROM myob_items i
       LEFT JOIN platform_item_no_supplier n ON n.item_uid = i.uid
       WHERE i.uid = $1`,
      [itemUid],
    ),
    pool.query(
      `SELECT s.supplier_uid, s.is_preferred, s.supplier_item_number, s.notes, s.updated_at,
              sup.name AS supplier_name, sup.is_active, sup.country,
              m.region AS region_override
       FROM platform_item_suppliers s
       JOIN myob_suppliers sup ON sup.uid = s.supplier_uid
       LEFT JOIN platform_supplier_meta m ON m.supplier_uid = s.supplier_uid
       WHERE s.item_uid = $1
       ORDER BY s.is_preferred DESC, sup.name`,
      [itemUid],
    ),
    pool.query(
      `SELECT b.supplier_uid, b.supplier_name,
              COUNT(DISTINCT b.uid)::int AS bills,
              SUM(l.qty)::float8 AS qty,
              SUM(COALESCE(l.total, 0))::float8 AS value,
              MAX(b.date) AS last_date,
              NULL::float8 AS last_unit_price, -- the latest line's, set below (1.18)
              sup.country, m.region AS region_override
       FROM myob_purchase_bill_lines l
       JOIN myob_purchase_bills b ON b.uid = l.bill_uid
       LEFT JOIN myob_suppliers sup ON sup.uid = b.supplier_uid
       LEFT JOIN platform_supplier_meta m ON m.supplier_uid = b.supplier_uid
       WHERE l.item_uid = $1 AND b.supplier_uid IS NOT NULL
       GROUP BY b.supplier_uid, b.supplier_name, sup.country, m.region
       ORDER BY value DESC`,
      [itemUid],
    ),
    // Every line of the item's bills, $0 lines included, for each supplier's
    // last price: one line, always the same one, as the cart's (lastCost.ts).
    pool.query(ITEM_BILL_LINES_SQL, [itemUid]),
  ]);
  if (!item.rows.length) return null;
  // While ruled "no supplier", say which supplier Undo would make preferred again.
  if (item.rows[0].ruled_no_supplier) {
    const prior = await preferredUnmarkedByRuling(pool, itemUid);
    item.rows[0].prior_preferred_uid = prior;
    item.rows[0].prior_preferred_name =
      (prior && assigned.rows.find((a) => a.supplier_uid === prior)?.supplier_name) ?? null;
  }

  const withRegion = (r: Record<string, unknown>) => ({
    ...r,
    region: (r.region_override as string) ?? autoRegion(r.country as string | null),
    region_source: r.region_override
      ? "user"
      : autoRegion(r.country as string | null)
        ? "auto"
        : null,
  });

  const assignedUids = new Set(assigned.rows.map((r) => r.supplier_uid as string));
  // Keyed by supplier: a supplier's bills all carry one name (checked 25 Nov 2026).
  const latest = latestLines(lines.rows.map(billLineCost));
  return {
    item: item.rows[0],
    assigned: assigned.rows.map(withRegion),
    // Suppliers seen in bills that Allied has not recorded yet — one click to add.
    history: history.rows.map((r) => ({
      ...withRegion({
        ...r,
        last_unit_price: latest.get(lastCostKey(itemUid, r.supplier_uid as string))?.unitPrice ?? null,
      }),
      already_assigned: assignedUids.has(r.supplier_uid as string),
    })),
  };
}

/** Add or update one Allied supplier record for an item. */
export async function setItemSupplier(
  itemUid: string,
  supplierUid: string,
  patch: { isPreferred?: boolean; supplierItemNumber?: string | null; notes?: string | null },
): Promise<void> {
  await ensureInsightsSchema();
  const pool = getPool();
  const exists = await pool.query(
    `SELECT (SELECT COUNT(*)::int FROM myob_items WHERE uid = $1) AS item,
            (SELECT COUNT(*)::int FROM myob_suppliers WHERE uid = $2) AS supplier`,
    [itemUid, supplierUid],
  );
  if (!Number(exists.rows[0].item)) throw new Error("Item not found in synced data.");
  if (!Number(exists.rows[0].supplier)) throw new Error("Supplier not found in synced data.");

  await inTransaction(pool, async (client) => {
    const before = await supplierStateOf(client, itemUid);
    // Only one preferred supplier per item (a partial unique index enforces it).
    if (patch.isPreferred) {
      await client.query(
        `UPDATE platform_item_suppliers SET is_preferred = FALSE, updated_at = NOW()
         WHERE item_uid = $1 AND supplier_uid <> $2 AND is_preferred`,
        [itemUid, supplierUid],
      );
    }
    // Naming a supplier contradicts "this item has no supplier", so the ruling
    // goes. This is also the UI's undo: assign anyone and the item rejoins the
    // normal fall-through.
    if (patch.isPreferred) {
      await client.query(`DELETE FROM platform_item_no_supplier WHERE item_uid = $1`, [itemUid]);
    }
    const notes = patch.notes === undefined ? null : (patch.notes?.trim().slice(0, 500) || null);
    const ref =
      patch.supplierItemNumber === undefined
        ? null
        : (patch.supplierItemNumber?.trim().slice(0, 100) || null);
    await client.query(
      `INSERT INTO platform_item_suppliers
         (item_uid, supplier_uid, is_preferred, supplier_item_number, notes, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (item_uid, supplier_uid) DO UPDATE SET
         is_preferred = CASE WHEN $6 THEN $3 ELSE platform_item_suppliers.is_preferred END,
         supplier_item_number = CASE WHEN $7 THEN $4 ELSE platform_item_suppliers.supplier_item_number END,
         notes = CASE WHEN $8 THEN $5 ELSE platform_item_suppliers.notes END,
         updated_at = NOW()`,
      [
        itemUid,
        supplierUid,
        patch.isPreferred ?? false,
        ref,
        notes,
        patch.isPreferred !== undefined,
        patch.supplierItemNumber !== undefined,
        patch.notes !== undefined,
      ],
    );
    await logChange(client, {
      entity: "item_supplier",
      itemUid,
      action: patch.isPreferred ? "make_preferred" : "set_supplier",
      before,
      after: await supplierStateOf(client, itemUid),
      detail: { supplierUid, patch },
    });
  });
  invalidateItemsCache();
}

/**
 * Record — or lift — Allied's ruling that an item has no supplier.
 *
 * Setting it clears any preferred assignment, since the two contradict each
 * other, and suppresses the MYOB-primary and purchase-history fallbacks so a
 * removed supplier cannot creep back in.
 */
export async function setItemNoSupplier(
  itemUid: string,
  ruled: boolean,
  opts: { reason?: string | null } = {},
): Promise<void> {
  await ensureInsightsSchema();
  const pool = getPool();
  const exists = await pool.query(`SELECT 1 FROM myob_items WHERE uid = $1`, [itemUid]);
  if (!exists.rows.length) throw new Error("Item not found in synced data.");

  await inTransaction(pool, async (client) => {
    const before = await supplierStateOf(client, itemUid);
    let restoredPreferred: string | null = null;
    if (!ruled) {
      /*
       * Lifting the ruling puts back the preferred supplier it unmarked, so
       * "No supplier" followed by Undo leaves the item exactly as it was rather
       * than quietly falling back to MYOB's supplier. Only if that supplier is
       * still on file and nothing has been made preferred since. Looked up
       * before the ruling goes, because the ruling is what identifies it.
       */
      restoredPreferred = await preferredUnmarkedByRuling(client, itemUid);
      await client.query(`DELETE FROM platform_item_no_supplier WHERE item_uid = $1`, [itemUid]);
      if (restoredPreferred && !before.suppliers.some((s) => s.is_preferred)) {
        const r = await client.query(
          `UPDATE platform_item_suppliers SET is_preferred = TRUE, updated_at = NOW()
           WHERE item_uid = $1 AND supplier_uid = $2`,
          [itemUid, restoredPreferred],
        );
        if (!r.rowCount) restoredPreferred = null;
      } else {
        restoredPreferred = null;
      }
    } else {
      await client.query(
        `UPDATE platform_item_suppliers SET is_preferred = FALSE, updated_at = NOW()
         WHERE item_uid = $1 AND is_preferred`,
        [itemUid],
      );
      // Ruling an item that is already ruled keeps the original reason and
      // date: they are Allied's record of when and why, not this click's.
      // set_by is whoever is signed in (1.20), never a name the browser sent.
      await client.query(
        `INSERT INTO platform_item_no_supplier (item_uid, reason, set_by, set_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (item_uid) DO NOTHING`,
        [itemUid, opts.reason?.trim().slice(0, 500) || null, actorName()],
      );
    }
    await logChange(client, {
      entity: "item_supplier",
      itemUid,
      action: ruled ? "rule_no_supplier" : "lift_no_supplier",
      before,
      after: await supplierStateOf(client, itemUid),
      detail: { reason: opts.reason ?? null, restoredPreferred },
    });
  });
  invalidateItemsCache();
}

/**
 * The supplier that was preferred when the item's current no-supplier ruling
 * was made, from the change log. Null for rulings made before the log existed
 * (the September sheet), or where nothing was preferred at the time.
 */
async function preferredUnmarkedByRuling(
  db: Pick<PoolClient, "query">,
  itemUid: string,
): Promise<string | null> {
  // Only the entry that made THIS ruling counts: same set_at. After a restore
  // or a lift-and-rule-again, an older entry describes a different ruling.
  const ruling = await db.query(`SELECT set_at FROM platform_item_no_supplier WHERE item_uid = $1`, [itemUid]);
  const setAt = ruling.rows[0]?.set_at ? new Date(ruling.rows[0].set_at as string).toISOString() : null;
  if (!setAt) return null;
  const r = await db.query(
    `SELECT before FROM platform_change_log
     WHERE entity = 'item_supplier' AND item_uid = $1 AND action = 'rule_no_supplier'
       AND (before->'ruledNone') = 'null'::jsonb
       AND after->'ruledNone'->>'set_at' = $2
     ORDER BY id DESC LIMIT 1`,
    [itemUid, setAt],
  );
  const suppliers = (r.rows[0]?.before?.suppliers ?? []) as { supplier_uid: string; is_preferred: boolean }[];
  return suppliers.find((s) => s.is_preferred)?.supplier_uid ?? null;
}

export async function removeItemSupplier(
  itemUid: string,
  supplierUid: string,
): Promise<void> {
  await ensureInsightsSchema();
  await inTransaction(getPool(), async (client) => {
    const before = await supplierStateOf(client, itemUid);
    await client.query(
      `DELETE FROM platform_item_suppliers WHERE item_uid = $1 AND supplier_uid = $2`,
      [itemUid, supplierUid],
    );
    await logChange(client, {
      entity: "item_supplier",
      itemUid,
      action: "remove_supplier",
      before,
      after: await supplierStateOf(client, itemUid),
      detail: { supplierUid },
    });
  });
  invalidateItemsCache();
}

/**
 * Supplier picker source. Allied has a few hundred suppliers, so the whole
 * list is returned once and filtered as the user types — no round trip per
 * keystroke, and an empty search still shows everyone.
 */
export async function supplierOptions(q: string | undefined) {
  await ensureInsightsSchema();
  const term = `%${(q ?? "").trim()}%`;
  const result = await getPool().query(
    `SELECT s.uid, s.name, s.is_active, s.country, s.display_id,
            m.region AS region_override
     FROM myob_suppliers s
     LEFT JOIN platform_supplier_meta m ON m.supplier_uid = s.uid
     WHERE $1 = '%%' OR s.name ILIKE $1 OR COALESCE(s.display_id,'') ILIKE $1
     ORDER BY s.is_active DESC NULLS LAST, s.name`,
    [term],
  );
  return {
    suppliers: result.rows.map((r) => ({
      ...r,
      region: (r.region_override as string) ?? autoRegion(r.country as string | null),
    })),
  };
}

export async function setSupplierMeta(
  supplierUid: string,
  patch: { region?: string | null; leadTimeDays?: number | null; notes?: string | null },
): Promise<void> {
  await ensureInsightsSchema();
  const pool = getPool();
  const exists = await pool.query(`SELECT 1 FROM myob_suppliers WHERE uid = $1`, [supplierUid]);
  if (!exists.rows.length) throw new Error("Supplier not found in synced data.");

  if (patch.region != null && patch.region !== "" &&
      !SUPPLIER_REGIONS.includes(patch.region as SupplierRegion)) {
    throw new Error(`Region must be one of: ${SUPPLIER_REGIONS.join(", ")} (or empty for auto).`);
  }
  const region = patch.region === "" ? null : (patch.region ?? undefined);
  if (patch.leadTimeDays != null && !(patch.leadTimeDays > 0 && patch.leadTimeDays <= 365)) {
    throw new Error("leadTimeDays must be between 1 and 365, or null to clear.");
  }
  const notes =
    patch.notes === undefined ? undefined : (patch.notes?.trim().slice(0, 500) || null);

  // COALESCE-based partial update: only fields present in the patch change.
  // Logged with the row before and after (1.1): a supplier's lead time sets
  // every window minimum under it, and nothing else records the old figure.
  await inTransaction(pool, async (client) => {
    const before = await supplierMetaOf(client, supplierUid);
    await client.query(
      `INSERT INTO platform_supplier_meta (supplier_uid, region, lead_time_days, notes, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (supplier_uid) DO UPDATE SET
         region = CASE WHEN $5 THEN $2 ELSE platform_supplier_meta.region END,
         lead_time_days = CASE WHEN $6 THEN $3 ELSE platform_supplier_meta.lead_time_days END,
         notes = CASE WHEN $7 THEN $4 ELSE platform_supplier_meta.notes END,
         updated_at = NOW()`,
      [
        supplierUid,
        region ?? null,
        patch.leadTimeDays ?? null,
        notes ?? null,
        patch.region !== undefined,
        patch.leadTimeDays !== undefined,
        patch.notes !== undefined,
      ],
    );
    await logChange(client, {
      entity: "supplier_meta",
      itemUid: null,
      action: "set_supplier_meta",
      before,
      after: await supplierMetaOf(client, supplierUid),
      detail: { supplierUid, patch },
    });
  });
  invalidateItemsCache();
}

/** True when adding parent→component would create a loop, i.e. the parent is
 * already reachable from the component through the effective BOM. */
async function wouldCreateCycle(
  parentUid: string,
  componentUid: string,
): Promise<boolean> {
  const result = await getPool().query(
    `WITH RECURSIVE walk AS (
       SELECT component_uid AS node, 1 AS depth FROM effective_bom WHERE parent_uid = $1
       UNION ALL
       SELECT b.component_uid, w.depth + 1
       FROM effective_bom b JOIN walk w ON b.parent_uid = w.node
       WHERE w.depth < 8
     )
     SELECT 1 FROM walk WHERE node = $2 LIMIT 1`,
    [componentUid, parentUid],
  );
  return result.rows.length > 0;
}

/*
 * Writes that left no record until 1.20: Allied's own BOM rows, tags, and the
 * bulk region apply further down.
 *
 * Each now has two halves. The `...On(client, ...)` half is the write and its
 * platform_change_log row, on whatever client it is handed. The outer half
 * opens the transaction, so the two commit together or not at all, and drops
 * the caches only once they have. They are separate so the tests can run the
 * first half against a recording client: `npm test` has no database.
 */

interface BomPair {
  parentUid: string;
  componentUid: string;
}

/** Allied's own rows for these parent and component pairs, as stored: what a BOM change logs on each side. */
async function userBomRowsOf(
  db: Pick<PoolClient, "query">,
  pairs: BomPair[],
): Promise<Record<string, unknown>[]> {
  const r = await db.query(
    `SELECT parent_uid, component_uid, qty_per
     FROM platform_bom
     WHERE source = 'user'
       AND (parent_uid, component_uid) IN (
         SELECT p, c FROM UNNEST($1::text[], $2::text[]) AS pair(p, c)
       )
     ORDER BY parent_uid, component_uid`,
    [pairs.map((p) => p.parentUid), pairs.map((p) => p.componentUid)],
  );
  return r.rows as Record<string, unknown>[];
}

const upsertUserBom = (
  db: Pick<PoolClient, "query">,
  parentUid: string,
  componentUid: string,
  qtyPer: number,
) =>
  db.query(
    `INSERT INTO platform_bom (parent_uid, component_uid, source, qty_per, confidence, updated_at)
     VALUES ($1, $2, 'user', $3, 1.0, NOW())
     ON CONFLICT (parent_uid, component_uid, source)
     DO UPDATE SET qty_per = EXCLUDED.qty_per, updated_at = NOW()`,
    [parentUid, componentUid, qtyPer],
  );

export async function addUserBom(
  parentUid: string,
  componentUid: string,
  qtyPer: number,
): Promise<void> {
  await ensureInsightsSchema();
  if (parentUid === componentUid) throw new Error("An item cannot contain itself.");
  if (!(qtyPer > 0)) throw new Error("qtyPer must be positive.");
  const pool = getPool();
  const exists = await pool.query(
    `SELECT COUNT(*)::int AS c FROM myob_items WHERE uid = ANY($1)`,
    [[parentUid, componentUid]],
  );
  if (Number(exists.rows[0].c) !== 2)
    throw new Error("Both items must exist in the synced item list.");
  if (await wouldCreateCycle(parentUid, componentUid))
    throw new Error("That relationship would create a loop (the component already contains the parent).");
  await inTransaction(pool, (client) => addUserBomOn(client, parentUid, componentUid, qtyPer));
  invalidateItemsCache();
}

/** Add or update one of Allied's own BOM rows, logged against the parent. */
export async function addUserBomOn(
  client: PoolClient,
  parentUid: string,
  componentUid: string,
  qtyPer: number,
): Promise<void> {
  const pair = [{ parentUid, componentUid }];
  const before = await userBomRowsOf(client, pair);
  await upsertUserBom(client, parentUid, componentUid, qtyPer);
  const after = await userBomRowsOf(client, pair);
  await logChange(client, {
    entity: "bom",
    itemUid: parentUid,
    action: "add_bom",
    before: before[0] ?? null,
    after: after[0] ?? null,
    detail: { componentUid },
  });
}

export async function removeUserBom(
  parentUid: string,
  componentUid: string,
): Promise<void> {
  await ensureInsightsSchema();
  await inTransaction(getPool(), (client) => removeUserBomOn(client, parentUid, componentUid));
  invalidateItemsCache();
}

/** Remove one of Allied's own BOM rows, logged against the parent. A derived row is never touched. */
export async function removeUserBomOn(
  client: PoolClient,
  parentUid: string,
  componentUid: string,
): Promise<void> {
  const pair = [{ parentUid, componentUid }];
  const before = await userBomRowsOf(client, pair);
  await client.query(
    `DELETE FROM platform_bom WHERE parent_uid = $1 AND component_uid = $2 AND source = 'user'`,
    [parentUid, componentUid],
  );
  const after = await userBomRowsOf(client, pair);
  await logChange(client, {
    entity: "bom",
    itemUid: parentUid,
    action: "remove_bom",
    before: before[0] ?? null,
    after: after[0] ?? null,
    detail: { componentUid },
  });
}

// ---- Bulk BOM import (user rows only; preview before commit) ----

export interface BomImportInputRow {
  parent: string;
  component: string;
  qtyPer: number;
}

export interface BomImportRowResult {
  idx: number;
  parent: string;
  component: string;
  qtyPer: number;
  status: "ok" | "error";
  action: "new" | "update" | "override_myob" | "override_derived" | null;
  detail: string;
  parentName?: string | null;
  componentName?: string | null;
}

const BOM_IMPORT_MAX_ROWS = 2000;

/**
 * Validate (and optionally apply) a batch of user BOM rows.
 * Never touches derived rows; committed rows land as source='user' and win
 * over derived rows via the effective_bom view. Preview (commit=false)
 * returns exactly what commit would do, row by row.
 */
export async function bomImport(
  input: BomImportInputRow[],
  commit: boolean,
): Promise<{
  commit: boolean;
  applied: number;
  okCount: number;
  errorCount: number;
  rows: BomImportRowResult[];
}> {
  await ensureInsightsSchema();
  if (input.length > BOM_IMPORT_MAX_ROWS)
    throw new Error(`Too many rows (max ${BOM_IMPORT_MAX_ROWS} per import).`);
  const pool = getPool();

  // Resolve item numbers case-insensitively in one query.
  const numbers = [
    ...new Set(
      input.flatMap((r) => [r.parent?.trim().toUpperCase(), r.component?.trim().toUpperCase()])
        .filter(Boolean),
    ),
  ];
  const itemsResult = numbers.length
    ? await pool.query(
        `SELECT uid, number, name FROM myob_items WHERE UPPER(number) = ANY($1)`,
        [numbers],
      )
    : { rows: [] as Record<string, unknown>[] };
  const byNumber = new Map<string, { uid: string; number: string; name: string | null }[]>();
  for (const r of itemsResult.rows) {
    const key = String(r.number).toUpperCase();
    if (!byNumber.has(key)) byNumber.set(key, []);
    byNumber.get(key)!.push({ uid: String(r.uid), number: String(r.number), name: (r.name as string) ?? null });
  }

  // Existing rows for the referenced pairs (user + derived).
  const existing = await pool.query(
    `SELECT parent_uid, component_uid, source, qty_per::float8 AS qty_per, build_count
     FROM platform_bom`,
  );
  // 1.23: on an item MYOB has a recipe for, a line seen in builds that MYOB's recipe doesn't list
  // doesn't count, so an Allied row for it adds a counted line rather than overriding one.
  const myobParents = new Set(
    (await pool.query(`SELECT DISTINCT parent_uid FROM myob_item_bom`)).rows.map((r) => String(r.parent_uid)),
  );
  const userRows = new Map<string, number>();
  const derivedRows = new Map<string, { qty: number; builds: number }>();
  // MYOB's own recipe lines: an Allied row for one of these replaces MYOB's quantity (Allied rows come first).
  const myobPairs = new Map<string, number>();
  for (const r of (await pool.query(`SELECT parent_uid, component_uid, qty_per::float8 AS qty_per FROM myob_item_bom`)).rows) {
    myobPairs.set(`${r.parent_uid}|${r.component_uid}`, Number(r.qty_per));
  }
  /** A recipe quantity as the recipe shows it: up to four decimals. */
  const q4 = (n: number) => String(Number(n.toFixed(4)));
  for (const r of existing.rows) {
    const key = `${r.parent_uid}|${r.component_uid}`;
    if (r.source === "user") userRows.set(key, Number(r.qty_per));
    else derivedRows.set(key, { qty: Number(r.qty_per), builds: Number(r.build_count) });
  }

  const results: BomImportRowResult[] = [];
  const lastOccurrence = new Map<string, number>(); // pair key -> last row idx
  const resolved: ({ parentUid: string; componentUid: string } | null)[] = [];

  input.forEach((row, idx) => {
    const parentKey = row.parent?.trim().toUpperCase() ?? "";
    const componentKey = row.component?.trim().toUpperCase() ?? "";
    const res: BomImportRowResult = {
      idx,
      parent: row.parent?.trim() ?? "",
      component: row.component?.trim() ?? "",
      qtyPer: row.qtyPer,
      status: "error",
      action: null,
      detail: "",
    };
    results.push(res);
    resolved.push(null);

    const parents = byNumber.get(parentKey) ?? [];
    const components = byNumber.get(componentKey) ?? [];
    if (!parentKey || !componentKey) return void (res.detail = "Missing item number.");
    if (!Number.isFinite(row.qtyPer) || row.qtyPer <= 0)
      return void (res.detail = "Qty per unit must be a positive number.");
    if (!parents.length) return void (res.detail = `Parent "${res.parent}" not found in synced items.`);
    if (parents.length > 1) return void (res.detail = `Parent "${res.parent}" is ambiguous (${parents.length} items).`);
    if (!components.length) return void (res.detail = `Component "${res.component}" not found in synced items.`);
    if (components.length > 1) return void (res.detail = `Component "${res.component}" is ambiguous.`);
    const parentUid = parents[0].uid;
    const componentUid = components[0].uid;
    res.parentName = parents[0].name;
    res.componentName = components[0].name;
    if (parentUid === componentUid) return void (res.detail = "An item cannot contain itself.");

    const pairKey = `${parentUid}|${componentUid}`;
    lastOccurrence.set(pairKey, idx);
    resolved[idx] = { parentUid, componentUid };
    res.status = "ok";
  });

  // Within-batch duplicates: last occurrence wins, earlier become errors.
  results.forEach((res, idx) => {
    const r = resolved[idx];
    if (!r || res.status !== "ok") return;
    const pairKey = `${r.parentUid}|${r.componentUid}`;
    if (lastOccurrence.get(pairKey) !== idx) {
      res.status = "error";
      res.detail = `Duplicate of row ${lastOccurrence.get(pairKey)! + 1} (last occurrence wins).`;
      resolved[idx] = null;
    }
  });

  // Cycle check against existing effective BOM (memoised per pair).
  for (let idx = 0; idx < results.length; idx++) {
    const res = results[idx];
    const r = resolved[idx];
    if (!r || res.status !== "ok") continue;
    if (await wouldCreateCycle(r.parentUid, r.componentUid)) {
      res.status = "error";
      res.detail = "Would create a loop: the component already contains this parent.";
      resolved[idx] = null;
      continue;
    }
    const pairKey = `${r.parentUid}|${r.componentUid}`;
    if (userRows.has(pairKey)) {
      res.action = "update";
      const prev = userRows.get(pairKey)!;
      res.detail =
        prev === res.qtyPer
          ? "Unchanged (same qty already entered)."
          : `Updates existing Allied row (was ${prev}).`;
    } else if (myobPairs.has(pairKey)) {
      res.action = "override_myob";
      res.detail = `Replaces MYOB's quantity (${q4(myobPairs.get(pairKey)!)} per item); MYOB's recipe itself is not changed.`;
    } else if (derivedRows.has(pairKey) && myobParents.has(r.parentUid)) {
      const d = derivedRows.get(pairKey)!;
      res.action = "new";
      res.detail = `Adds a line MYOB's recipe doesn't list. Builds used it (${q4(d.qty)} per item, ${d.builds} build${d.builds === 1 ? "" : "s"}), but it isn't counted now; once saved it counts in buildable.`;
    } else if (derivedRows.has(pairKey)) {
      const d = derivedRows.get(pairKey)!;
      res.action = "override_derived";
      res.detail = `Replaces the quantity seen in builds (${q4(d.qty)} per item, across ${d.builds} build${d.builds === 1 ? "" : "s"}).`;
    } else {
      res.action = "new";
      res.detail = "New line.";
    }
  }

  const okRows = results.filter((r) => r.status === "ok");
  let applied = 0;
  // A preview writes nothing, so it logs nothing: only a commit reaches the transaction.
  if (commit && okRows.length) {
    applied = await inTransaction(pool, (client) =>
      importUserBomOn(
        client,
        okRows.map((res) => ({ ...resolved[res.idx]!, qtyPer: res.qtyPer })),
      ),
    );
    invalidateItemsCache();
  }

  return {
    commit,
    applied,
    okCount: okRows.length,
    errorCount: results.length - okRows.length,
    rows: results,
  };
}

/**
 * Write an import's validated rows and log them as one change: the import is
 * one decision, and it lands whole or not at all. Returns how many were written.
 */
export async function importUserBomOn(
  client: PoolClient,
  rows: (BomPair & { qtyPer: number })[],
): Promise<number> {
  const before = await userBomRowsOf(client, rows);
  for (const r of rows) await upsertUserBom(client, r.parentUid, r.componentUid, r.qtyPer);
  await logChange(client, {
    entity: "bom",
    itemUid: null,
    action: "import_bom",
    before,
    after: await userBomRowsOf(client, rows),
    // No single item, so the parents are listed: detail.items is where
    // supplier-rollback.mjs `log --item` looks for a row that covers several.
    detail: { rows: rows.length, items: [...new Set(rows.map((r) => r.parentUid))] },
  });
  return rows.length;
}

/**
 * Blind-spot worklist: items that sold inside the wider look-back, look like
 * assembled products (name/number heuristic — labelled as such in the UI), and
 * have no known composition in the effective BOM. Sits on the Products page,
 * so it answers to the same date and window controls as everything there.
 */
export async function bomBlindspots(opts?: Partial<DemandWindow>) {
  await ensureInsightsSchema();
  const win = resolveWindow(opts);
  const result = await getPool().query(`
    WITH sold AS (
      SELECT l.item_uid,
             COALESCE(SUM(l.qty) FILTER (
               WHERE si.date > '${win.asAt}'::date - make_interval(months => ${win.windowMonths})
             ), 0)::float8 AS sold_window,
             COALESCE(SUM(l.qty), 0)::float8 AS sold_long
      FROM myob_sale_invoice_lines l
      JOIN myob_sale_invoices si ON si.uid = l.invoice_uid
      WHERE si.date <= '${win.asAt}'::date
        AND si.date > '${win.asAt}'::date - make_interval(months => ${win.longMonths})
        AND l.item_uid IS NOT NULL
      GROUP BY l.item_uid
    )
    SELECT i.uid, i.number, i.name,
           COALESCE(p.free_stock, 0)::float8 AS stock_free,
           s.sold_window, s.sold_long,
           COUNT(*) OVER ()::int AS total_count
    FROM myob_items i
    JOIN item_position_at('${win.asAt}'::date) p ON p.item_uid = i.uid
    JOIN sold s ON s.item_uid = i.uid AND s.sold_long > 0
    WHERE i.is_active IS NOT FALSE
      AND COALESCE(i.is_sold, TRUE)
      AND NOT EXISTS (SELECT 1 FROM effective_bom b WHERE b.parent_uid = i.uid)
      AND (i.name ~* '(pack|kit|dressing|assembl)' OR i.number ~* '^(BP|DS)')
    ORDER BY s.sold_window DESC, s.sold_long DESC
    LIMIT 100
  `);
  return {
    window: win,
    heuristic:
      `Active items sold in the ${win.longMonths} months to ${win.asAt} whose name contains pack/kit/dressing/assembly (or number starts BP/DS) and that have no known composition.`,
    total: result.rows.length ? Number(result.rows[0].total_count) : 0,
    items: result.rows.map(({ total_count, ...r }) => r),
  };
}


/**
 * Every value each facet actually holds, with counts — the input to the filter
 * menus.
 *
 * Nothing is suppressed. The brief assumed only galvanised and stainless were
 * live, but the data disagrees (ZINC PLATED alone is on 381 items), so the
 * choice of what matters is Allied's to make from real numbers rather than ours
 * to hardcode. Items with no value are surfaced as "(not set)" so they stay
 * reachable.
 */
export async function facetValues(): Promise<{
  productType: { value: string; items: number; withStock: number }[];
  productFinish: { value: string; items: number; withStock: number }[];
  tags: { value: string; items: number }[];
}> {
  await ensureInsightsSchema();
  const pool = getPool();
  const facet = async (column: "product_type" | "product_finish") => {
    const r = await pool.query(
      `SELECT COALESCE(NULLIF(i.${column}, ''), '(not set)') AS value,
              COUNT(*)::int AS items,
              COUNT(*) FILTER (WHERE p.on_hand > 0)::int AS with_stock
       FROM myob_items i
       LEFT JOIN item_position p ON p.item_uid = i.uid
       GROUP BY 1 ORDER BY 2 DESC`,
    );
    return r.rows.map((x) => ({
      value: x.value as string,
      items: x.items as number,
      withStock: x.with_stock as number,
    }));
  };
  const tags = await pool.query(
    `SELECT t.tag AS value, COUNT(*)::int AS items
     FROM platform_item_tags t
     GROUP BY t.tag ORDER BY 2 DESC, 1`,
  );
  return {
    productType: await facet("product_type"),
    productFinish: await facet("product_finish"),
    tags: tags.rows.map((x) => ({ value: x.value as string, items: x.items as number })),
  };
}

/** A tag as it is stored: trimmed, and any run of whitespace as one space. */
const cleanTag = (raw: string): string => raw.trim().replace(/\s+/g, " ");

/**
 * Why a tag would be refused, or null when it is fine.
 *
 * The last rule is new in 1.20. Tags go out in the inventory export, and a
 * spreadsheet runs a cell that starts with =, +, - or @ as a formula. Until
 * now only people holding the shared key could add a tag; from 1.20 a staff
 * login can be given the tick, and it is an admin who opens the export. A
 * leading tab or line break, the other two ways into a formula, cannot get
 * this far: cleanTag has already trimmed them off.
 */
export function tagProblem(raw: string): string | null {
  const tag = cleanTag(raw);
  if (!tag) return "Tag cannot be empty.";
  if (tag.length > 60) return "Tag must be 60 characters or fewer.";
  if (/^[=+\-@]/.test(tag)) return "A tag can't start with =, +, - or @.";
  return null;
}

/** One item's tags as stored, in a fixed order: what a tag change logs on each side. */
async function itemTagsOf(db: Pick<PoolClient, "query">, itemUid: string): Promise<string[]> {
  const r = await db.query(
    `SELECT tag FROM platform_item_tags WHERE item_uid = $1 ORDER BY tag_key`,
    [itemUid],
  );
  return r.rows.map((x) => x.tag as string);
}

/** Add a tag to an item. Case-insensitive, so one tag cannot become two. */
export async function addItemTag(params: {
  itemUid: string;
  tag: string;
}): Promise<{ tag: string }> {
  // Checked here as well as in the route, and before the database is touched,
  // so no caller can store a tag the rule refuses.
  const problem = tagProblem(params.tag);
  if (problem) throw new Error(problem);
  await ensureInsightsSchema();
  const tag = cleanTag(params.tag);
  await inTransaction(getPool(), (client) => addItemTagOn(client, params.itemUid, tag));
  return { tag };
}

/** Store one tag (already cleaned and checked) and log the item's tags before and after. */
export async function addItemTagOn(client: PoolClient, itemUid: string, tag: string): Promise<void> {
  const before = await itemTagsOf(client, itemUid);
  // created_by is whoever is signed in (1.20), and stays the person who first
  // added the tag: adding it again only changes how it is written.
  await client.query(
    `INSERT INTO platform_item_tags (item_uid, tag_key, tag, created_by)
     VALUES ($1, LOWER($2), $2, $3)
     ON CONFLICT (item_uid, tag_key) DO UPDATE SET tag = EXCLUDED.tag`,
    [itemUid, tag, actorName()],
  );
  await logChange(client, {
    entity: "item_tag",
    itemUid,
    action: "add_tag",
    before,
    after: await itemTagsOf(client, itemUid),
    detail: { tag },
  });
}

export async function removeItemTag(itemUid: string, tag: string): Promise<void> {
  await ensureInsightsSchema();
  await inTransaction(getPool(), (client) => removeItemTagOn(client, itemUid, tag));
}

/** Take one tag off an item and log the item's tags before and after. */
export async function removeItemTagOn(client: PoolClient, itemUid: string, tag: string): Promise<void> {
  const before = await itemTagsOf(client, itemUid);
  await client.query(
    `DELETE FROM platform_item_tags WHERE item_uid = $1 AND tag_key = LOWER($2)`,
    [itemUid, tag],
  );
  await logChange(client, {
    entity: "item_tag",
    itemUid,
    action: "remove_tag",
    before,
    after: await itemTagsOf(client, itemUid),
    detail: { tag },
  });
}

/* ---- Seeding multi-supplier tagging from real purchase history ---- */

export interface SupplierSuggestion {
  itemUid: string;
  itemNumber: string | null;
  itemName: string | null;
  productFinish: string | null;
  suppliers: {
    supplierUid: string;
    supplierName: string | null;
    bills: number;
    qty: number;
    value: number;
    sharePct: number;
    lastBought: string;
    isMyobPrimary: boolean;
    preferred: boolean;
  }[];
}

/**
 * Items Allied have genuinely bought from more than one supplier, read from
 * purchase-bill history.
 *
 * The multi-supplier cart (P6) has nothing to work with until items carry more
 * than one supplier, and asking Allied to tag 264 items by hand is work they
 * have already done once — every one of those sourcing decisions is recorded in
 * their own purchase history.
 *
 * Two thresholds keep it honest rather than noisy:
 *
 *  - **share** — a supplier must account for at least `minSharePct` of that
 *    item's purchase spend. BN12110G has eight suppliers on paper, but two of
 *    them are single top-ups of 34 and 12 units at 0.1% of spend. Those are not
 *    sourcing options, they are what someone grabbed when they ran short.
 *  - **recency** — bought within `withinYears`, so a supplier Allied stopped
 *    using years ago is not presented as a live choice.
 *
 * This is inference from history, not a statement of fact, so every row is
 * labelled as such and Allied can remove any of them.
 */
export async function suggestSuppliersFromHistory(opts?: {
  minSharePct?: number;
  withinYears?: number;
}): Promise<SupplierSuggestion[]> {
  await ensureInsightsSchema();
  const minShare = opts?.minSharePct ?? 5;
  const withinYears = opts?.withinYears ?? 2;

  const result = await getPool().query(
    `WITH buys AS (
       SELECT l.item_uid, b.supplier_uid,
              COUNT(*)::int AS bills,
              SUM(l.qty)::float8 AS qty,
              SUM(COALESCE(l.total, 0))::float8 AS value,
              MAX(b.date)::date AS last_bought
       FROM myob_purchase_bill_lines l
       JOIN myob_purchase_bills b ON b.uid = l.bill_uid
       WHERE l.item_uid IS NOT NULL AND b.supplier_uid IS NOT NULL AND l.qty > 0
       GROUP BY 1, 2
     ),
     shared AS (
       SELECT *,
              100.0 * value / NULLIF(SUM(value) OVER (PARTITION BY item_uid), 0) AS share_pct
       FROM buys
     ),
     qualifying AS (
       SELECT * FROM shared
       WHERE share_pct >= $1
         AND last_bought > (CURRENT_DATE - make_interval(years => $2))
     ),
     multi AS (
       SELECT item_uid FROM qualifying GROUP BY item_uid HAVING COUNT(*) > 1
     )
     SELECT q.item_uid, i.number AS item_number, i.name AS item_name,
            i.product_finish, q.supplier_uid, s.name AS supplier_name,
            q.bills, q.qty, q.value, q.share_pct, q.last_bought::text AS last_bought,
            (i.primary_supplier_uid = q.supplier_uid) AS is_myob_primary
     FROM qualifying q
     JOIN multi m ON m.item_uid = q.item_uid
     JOIN myob_items i ON i.uid = q.item_uid
     LEFT JOIN myob_suppliers s ON s.uid = q.supplier_uid
     ORDER BY i.number, q.value DESC`,
    [minShare, withinYears],
  );

  const byItem = new Map<string, SupplierSuggestion>();
  for (const r of result.rows) {
    const uid = r.item_uid as string;
    if (!byItem.has(uid)) {
      byItem.set(uid, {
        itemUid: uid,
        itemNumber: r.item_number as string | null,
        itemName: r.item_name as string | null,
        productFinish: r.product_finish as string | null,
        suppliers: [],
      });
    }
    byItem.get(uid)!.suppliers.push({
      supplierUid: r.supplier_uid as string,
      supplierName: r.supplier_name as string | null,
      bills: r.bills as number,
      qty: Number(r.qty),
      value: Number(r.value),
      sharePct: Number(Number(r.share_pct).toFixed(1)),
      lastBought: r.last_bought as string,
      isMyobPrimary: Boolean(r.is_myob_primary),
      preferred: false,
    });
  }

  // Preferred is MYOB's own primary supplier where Allied have set one — that is
  // their stated choice. Otherwise the supplier they have spent the most with.
  for (const s of byItem.values()) {
    const chosen = s.suppliers.find((x) => x.isMyobPrimary) ?? s.suppliers[0];
    if (chosen) chosen.preferred = true;
  }
  return [...byItem.values()];
}

/**
 * Write the suggestions into `platform_item_suppliers`.
 *
 * Never overwrites a row Allied created: existing pairs keep their preferred
 * flag and notes. Seeding is a starting point, not an authority.
 */
export async function applySupplierSuggestions(opts?: {
  minSharePct?: number;
  withinYears?: number;
}): Promise<{ items: number; links: number; skippedExisting: number }> {
  const suggestions = await suggestSuppliersFromHistory(opts);
  const pool = getPool();

  // One statement rather than a round-trip per link: 641 sequential inserts
  // against a remote database took minutes and timed out.
  const rows = suggestions.flatMap((s) =>
    s.suppliers.map((sup) => [
      s.itemUid,
      sup.supplierUid,
      sup.preferred,
      `Suggested from purchase history: ${sup.bills} bill(s), ${Math.round(sup.qty)} units, ${sup.sharePct}% of spend, last bought ${sup.lastBought}.`,
    ]),
  );
  if (!rows.length) return { items: 0, links: 0, skippedExisting: 0 };

  const values: unknown[] = [];
  const tuples = rows
    .map((r, i) => {
      values.push(...r);
      const b = i * 4;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},NOW())`;
    })
    .join(",");
  // The rows actually inserted are logged, so a bulk seed can be taken back out
  // exactly — existing rows are never touched by it, so only these can differ.
  const res = await inTransaction(pool, async (client) => {
    const inserted = await client.query(
      `INSERT INTO platform_item_suppliers
         (item_uid, supplier_uid, is_preferred, notes, updated_at)
       VALUES ${tuples}
       ON CONFLICT (item_uid, supplier_uid) DO NOTHING
       RETURNING item_uid, supplier_uid, is_preferred`,
      values,
    );
    await logChange(client, {
      entity: "item_supplier",
      itemUid: null,
      action: "apply_suggestions",
      before: null,
      after: null,
      detail: { inserted: inserted.rows },
    });
    return inserted;
  });
  const links = res.rowCount ?? 0;
  invalidateItemsCache();
  return { items: suggestions.length, links, skippedExisting: rows.length - links };
}

/* ---- Inferring supplier region from the details Allied already hold ---- */

export interface RegionSuggestion {
  supplierUid: string;
  name: string | null;
  region: SupplierRegion | null;
  /** Each signal that fired, so the conclusion can be checked rather than trusted. */
  evidence: string[];
  /** Left null when signals conflict or none fire — never guessed. */
  conflict: boolean;
  bills: number;
  purchaseValue: number;
}

/**
 * Work out where a supplier is from the details already on their MYOB card.
 *
 * Only 37 of 292 suppliers have a country set, but 242 have an email, 276 a
 * phone and 250 a city — and for a New Zealand wholesaler those are strong
 * signals. `accounts@anzor.co.nz` with an Auckland address and an 09 number is
 * not ambiguous.
 *
 * Signals are gathered independently and only agreed conclusions are kept.
 * Where they disagree — an Auckland branch of an Australian firm carrying a
 * .com.au address — the region is left unset rather than guessed, because a
 * wrong region silently misstates Allied's China-versus-NZ exposure, which is
 * one of the questions the Overview exists to answer.
 */
export async function suggestSupplierRegions(): Promise<RegionSuggestion[]> {
  await ensureInsightsSchema();
  const result = await getPool().query(
    `SELECT s.uid, s.name, s.country, s.city, s.email, s.phone,
            COALESCE(b.bills, 0)::int AS bills,
            COALESCE(b.value, 0)::float8 AS purchase_value,
            m.region AS existing_region
     FROM myob_suppliers s
     LEFT JOIN (
       SELECT supplier_uid, COUNT(*)::int AS bills, SUM(COALESCE(total, 0)) AS value
       FROM myob_purchase_bills WHERE supplier_uid IS NOT NULL GROUP BY 1
     ) b ON b.supplier_uid = s.uid
     LEFT JOIN platform_supplier_meta m ON m.supplier_uid = s.uid
     ORDER BY COALESCE(b.value, 0) DESC`,
  );

  const NZ_CITIES = [
    "auckland", "wellington", "christchurch", "hamilton", "tauranga", "dunedin",
    "napier", "palmerston north", "nelson", "rotorua", "whangarei", "invercargill",
    "new plymouth", "manukau", "north shore", "waitakere", "rolleston", "porirua",
    "hastings", "gisborne", "timaru", "blenheim", "masterton", "levin", "pukekohe",
    "papakura", "takanini", "penrose", "onehunga", "mt wellington", "east tamaki",
  ];
  const AU_CITIES = [
    "sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra",
    "newcastle", "wollongong", "geelong", "gold coast", "darwin", "hobart",
  ];
  const CN_CITIES = [
    "shanghai", "beijing", "shenzhen", "guangzhou", "ningbo", "qingdao",
    "tianjin", "hangzhou", "suzhou", "dongguan", "xiamen", "wenzhou", "handan",
    "shandong", "jiangsu", "zhejiang", "hebei",
  ];

  return result.rows.map((r) => {
    const evidence: string[] = [];
    const votes = new Set<SupplierRegion>();
    const add = (region: SupplierRegion, why: string) => {
      votes.add(region);
      evidence.push(why);
    };

    const country = (r.country as string | null)?.trim();
    if (country) {
      // autoRegion matches exact names; Allied's values are inconsistently cased
      // and include a typo ("Tawain"), so normalise before asking.
      const normalised = country.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
      const reg =
        normalised.includes("new zealand") ? "NZ"
        : normalised.includes("australia") ? "Australia"
        : normalised.includes("china") ? "China"
        : autoRegion(normalised) ?? "Overseas — other";
      add(reg as SupplierRegion, `Country on the MYOB card: ${country}`);
    }

    const email = ((r.email as string | null) ?? "").toLowerCase();
    if (email.includes("@")) {
      if (/\.nz(\b|$)/.test(email)) add("NZ", `Email domain ends .nz (${email})`);
      else if (/\.au(\b|$)/.test(email)) add("Australia", `Email domain ends .au (${email})`);
      else if (/\.cn(\b|$)/.test(email)) add("China", `Email domain ends .cn (${email})`);
    }

    const phone = ((r.phone as string | null) ?? "").replace(/[^\d+]/g, "");
    if (phone) {
      if (/^\+?64/.test(phone)) add("NZ", `Phone begins +64 (${r.phone})`);
      else if (/^\+?61/.test(phone)) add("Australia", `Phone begins +61 (${r.phone})`);
      else if (/^\+?86/.test(phone)) add("China", `Phone begins +86 (${r.phone})`);
      // Bare NZ landline/mobile prefixes, which is how Allied record local numbers.
      else if (/^0(3|4|6|7|9|21|22|27)/.test(phone)) add("NZ", `New Zealand dialling code (${r.phone})`);
    }

    const city = ((r.city as string | null) ?? "").toLowerCase().trim();
    if (city) {
      if (NZ_CITIES.some((c) => city.includes(c))) add("NZ", `City is in New Zealand: ${r.city}`);
      else if (AU_CITIES.some((c) => city.includes(c))) add("Australia", `City is in Australia: ${r.city}`);
      else if (CN_CITIES.some((c) => city.includes(c))) add("China", `City is in China: ${r.city}`);
    }

    const conflict = votes.size > 1;
    return {
      supplierUid: r.uid as string,
      name: r.name as string | null,
      region: conflict || votes.size === 0 ? null : [...votes][0],
      evidence,
      conflict,
      bills: r.bills as number,
      purchaseValue: Number(r.purchase_value),
    };
  });
}

/**
 * Store the confident conclusions. Anything conflicting or unevidenced is left
 * alone, and a region Allied set by hand is never overwritten.
 */
export async function applySupplierRegions(): Promise<{
  assigned: number;
  skippedConflict: number;
  skippedNoSignal: number;
  skippedExisting: number;
}> {
  const suggestions = await suggestSupplierRegions();
  const pool = getPool();
  const confident = suggestions.filter((s) => s.region && !s.conflict);
  if (!confident.length) {
    return {
      assigned: 0,
      skippedConflict: suggestions.filter((s) => s.conflict).length,
      skippedNoSignal: suggestions.filter((s) => !s.region && !s.conflict).length,
      skippedExisting: 0,
    };
  }

  const assigned = await inTransaction(pool, (client) => applySupplierRegionsOn(client, confident));
  invalidateItemsCache();
  return {
    assigned,
    skippedConflict: suggestions.filter((s) => s.conflict).length,
    skippedNoSignal: suggestions.filter((s) => !s.region && !s.conflict).length,
    skippedExisting: confident.length - assigned,
  };
}

/** These suppliers' platform rows as stored, the columns supplierMetaOf logs. A supplier with no row is absent. */
async function supplierMetaRowsOf(
  db: Pick<PoolClient, "query">,
  supplierUids: string[],
): Promise<Record<string, unknown>[]> {
  const r = await db.query(
    `SELECT supplier_uid, region, lead_time_days, notes, updated_at
     FROM platform_supplier_meta WHERE supplier_uid = ANY($1) ORDER BY supplier_uid`,
    [supplierUids],
  );
  return r.rows as Record<string, unknown>[];
}

/**
 * Store the confident regions and log the rows that changed, as one change.
 * Returns the statement's row count, which is what applySupplierRegions has
 * always reported as "assigned".
 */
export async function applySupplierRegionsOn(
  client: PoolClient,
  confident: Pick<RegionSuggestion, "supplierUid" | "region">[],
): Promise<number> {
  const uids = confident.map((s) => s.supplierUid);
  const before = await supplierMetaRowsOf(client, uids);

  const values: unknown[] = [];
  const tuples = confident
    .map((s, i) => {
      values.push(s.supplierUid, s.region);
      const b = i * 2;
      return `($${b + 1},$${b + 2},NOW())`;
    })
    .join(",");
  const res = await client.query(
    `INSERT INTO platform_supplier_meta (supplier_uid, region, updated_at)
     VALUES ${tuples}
     ON CONFLICT (supplier_uid) DO UPDATE SET
       region = COALESCE(platform_supplier_meta.region, EXCLUDED.region),
       updated_at = CASE WHEN platform_supplier_meta.region IS NULL THEN NOW()
                         ELSE platform_supplier_meta.updated_at END`,
    values,
  );

  // Only the suppliers whose region this set are logged: one that already had
  // a region kept it, and listing it would read as a change that never happened.
  const regionWas = new Map(before.map((r) => [r.supplier_uid, r.region]));
  const after = (await supplierMetaRowsOf(client, uids)).filter(
    (r) => regionWas.get(r.supplier_uid) !== r.region,
  );
  const changed = new Set(after.map((r) => r.supplier_uid));
  await logChange(client, {
    entity: "supplier_meta",
    itemUid: null,
    action: "apply_regions",
    before: before.filter((r) => changed.has(r.supplier_uid)),
    after,
    // About suppliers, not items: an empty list keeps the row out of every
    // item's history in supplier-rollback.mjs `log --item`.
    detail: { suppliers: after.length, items: [] },
  });
  return res.rowCount ?? 0;
}

/** How a minimum was set, in the words the review page uses. */
export function minStockBasisLabel(m: ItemComputed["minStock"]): string {
  if (!m) return "";
  return m.basis === "manual" ? "Set by hand" : `${m.windowMonths}-month consumption x lead time`;
}

/*
 * The items.csv stock-gap columns (1.11). One list and one function, so the
 * header and the cells can never fall out of step, and the guard in
 * test/incoming.test.ts can see that the export reads the gap fields here
 * and nowhere else in it.
 */
export const GAP_CSV_COLUMNS = [
  "Next delivery date", "Next delivery qty", "ETA basis",
  "Gap start", "Gap end", "Gap days", "Units short", "Overdue qty",
] as const;

export function gapCsvCells(i: Pick<ItemComputed, "gap" | "gapStatus" | "nextDelivery" | "incomingOverdueQty">): (string | number | null)[] {
  const next = i.nextDelivery ?? null;
  // Only an item that runs out before its next counted delivery has a gap
  // to report; nothing_on_order carries a run-out but no delivery to end it.
  const g = runsOutBeforeNextDelivery(i.gapStatus) ? (i.gap ?? null) : null;
  return [
    next?.eta ?? null, next?.qty ?? null, next?.etaBasis ?? null,
    g?.start ?? null, g?.end ?? null, g?.days ?? null, g?.unitsShort ?? null,
    i.incomingOverdueQty ?? null,
  ];
}

/**
 * The inventory list as a spreadsheet, honouring whatever filters are applied.
 *
 * The brief asks for an export on every view this work touches, because Allied's
 * whole existing workflow lives in spreadsheets — a number they cannot get out
 * of the tool is a number they will go back to Excel to recreate. Exporting the
 * *filtered* list matters: "stainless washers below minimum" is the view they
 * built, so that is what should land in the file.
 */
export async function itemsCsv(params: ListParams): Promise<string> {
  const data = await listItems({ ...params, all: true });
  const esc = (v: unknown): string => {
    if (v == null) return "";
    const s = typeof v === "number" ? String(Number(v.toFixed(4))) : String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const header = [
    "Item number", "Item name", "Product type", "Product finish", "Tags",
    "Supplier", "Supplier source", "Region",
    "On hand", "Committed", "Free stock", "On order", "Available",
    "Average cost", "Stock value", "Min stock", "Min stock basis", "MYOB min level",
    "Weekly demand", "Demand window (months)", "Demand basis", "Cover (weeks)",
    "Suggested order qty", "Risk score", "Flags",
    "Reference point", "Reference date", "MYOB on hand", "Difference vs MYOB",
    // Appended, never inserted beside Cover (weeks) (1.3): columns are only
    // ever added at the end, so a sheet built on an earlier export still
    // lines up column for column.
    "Cover incl. on order (weeks)",
    // Stock gaps (1.11), appended likewise: the next counted delivery, the
    // gap before it and what is overdue, exactly as the item page reads
    // them. Today only, so every one is blank at a past date (FEEDBACK-PLAN
    // §4.7), and blank where the item has no gap. An open gap (gap_open) has
    // its run-out day as Gap start but no Gap end or Gap days, and Units
    // short is blank too when it starts after today: its depth is not known
    // (projection.ts).
    ...GAP_CSV_COLUMNS,
  ];
  const lines = [header.join(",")];
  for (const i of data.items) {
    lines.push([
      esc(i.number), esc(i.name), esc(i.productType), esc(i.productFinish),
      esc(i.tags.join(" ")),
      esc(i.supplierName), esc(i.supplierSource), esc(i.supplierRegion),
      esc(i.qtyOnHand), esc(i.qtyCommitted), esc(i.qtyFreeStock),
      esc(i.qtyOnOrder), esc(i.qtyAvailable),
      esc(i.averageCost), esc(i.currentValue), esc(i.minLevel),
      esc(minStockBasisLabel(i.minStock)), esc(i.myobMinLevel),
      esc(i.demand.weekly), esc(i.demand.windowMonths), esc(i.demand.basis),
      esc(i.coverWeeks), esc(i.suggestion?.qty ?? 0), esc(i.risk.score),
      esc(i.flags.join(" ")),
      esc(i.anchorSource), esc(i.anchorDate), esc(i.myobOnHand), esc(i.divergence),
      esc(i.coverWeeksInclOnOrder),
      ...gapCsvCells(i).map(esc),
    ].join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** The supplier list as a spreadsheet, with the measured lead time. */
export async function suppliersCsv(): Promise<string> {
  await ensureInsightsSchema();
  const r = await getPool().query(
    `SELECT s.name, s.display_id, s.city, s.country, s.email, s.phone,
            m.region, l.median_lead_days, l.orders_measured, l.same_day_excluded,
            COALESCE(b.bills, 0)::int AS bills,
            COALESCE(b.value, 0)::float8 AS purchase_value,
            COALESCE(pi.items, 0)::int AS items_tagged,
            (SELECT COUNT(*)::int FROM myob_items i WHERE i.primary_supplier_uid = s.uid) AS items_myob_primary
     FROM myob_suppliers s
     LEFT JOIN platform_supplier_meta m ON m.supplier_uid = s.uid
     LEFT JOIN supplier_lead_time l ON l.supplier_uid = s.uid
     LEFT JOIN (SELECT supplier_uid, COUNT(*)::int AS bills, SUM(COALESCE(total,0)) AS value
                FROM myob_purchase_bills WHERE supplier_uid IS NOT NULL GROUP BY 1) b
       ON b.supplier_uid = s.uid
     LEFT JOIN (SELECT supplier_uid, COUNT(*)::int AS items
                FROM platform_item_suppliers GROUP BY 1) pi ON pi.supplier_uid = s.uid
     ORDER BY COALESCE(b.value, 0) DESC`,
  );
  const esc = (v: unknown): string => {
    if (v == null) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const header = [
    "Supplier", "MYOB ID", "City", "Country", "Region", "Email", "Phone",
    "Lead time (days)", "Orders measured", "Same-day ignored",
    "Bills", "Purchase value", "Items tagged here", "Items where MYOB primary",
  ];
  const lines = [header.join(",")];
  for (const s of r.rows) {
    lines.push([
      // COALESCE, not m.region alone: the screen shows an auto label derived
      // from the address wherever nobody has overridden it, and a column that
      // is blank in the file but filled on screen reads as missing data.
      esc(s.name), esc(s.display_id), esc(s.city), esc(s.country),
      esc((s.region as string | null) ?? autoRegion(s.country as string | null)),
      esc(s.email), esc(s.phone),
      esc(s.median_lead_days), esc(s.orders_measured), esc(s.same_day_excluded),
      esc(s.bills), esc(Number(s.purchase_value).toFixed(2)),
      esc(s.items_tagged), esc(s.items_myob_primary),
    ].join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}
