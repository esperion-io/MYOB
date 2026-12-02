/**
 * The Activity reader (1.20, src/insights/activity.ts). Run with `npm test`.
 *
 * An owner who is not technical reads these lines, so the wording is pinned
 * word for word: one fixture for every kind of row the app and the rollback
 * script write (1.19's, plus the sign-in, login and newly logged writes of
 * 1.20), starting with the acceptance line "min stock N12S16 500 → 600".
 * Around that:
 *
 *   - no kind of row is missing from the fixtures, and none falls back to
 *     its raw entity and action;
 *   - a uid never shows where a number or a name is known, and the lookups a
 *     page fetches are exactly the ones its lines use;
 *   - rows older or odder than their writers (JSON null detail, no before or
 *     after, lists where objects were expected, an entity nobody knows)
 *     still come out as a sentence, never a throw;
 *   - the default view leaves sign-ins and sign-outs out, a renamed login is
 *     still one person, and every value from the request is bound.
 *
 * No database: listActivity takes the thing it queries, and here that is a
 * fake answering from arrays. The time zone is passed in, so the result does
 * not depend on the environment the tests run under.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ACTIVITY_GROUPS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_LINES,
  activityQuery,
  activityRecord,
  activityRow,
  describeChange,
  groupOf,
  listActivity,
  lookupsNeeded,
  noChange,
  parseActivityQuery,
  peopleList,
  whoLabel,
  type ActivityLookups,
  type ChangeRow,
} from "../src/insights/activity.js";

const ROOT = join(import.meta.dirname, "..");
const NZ = "Pacific/Auckland";

/* ---------- fixtures ---------- */

const N12 = "uid-n12";
const BN = "uid-bn";
const WR = "uid-wr";
const KIT = "uid-kit";
const HANOVA = "uid-hanova";
const STEEL = "uid-steel";

const LOOKUPS: ActivityLookups = {
  items: new Map([
    [N12, { number: "N12S16", name: "Nut M12 316" }],
    [BN, { number: "BN1665G", name: "Bolt & nut 16x65 galv" }],
    [WR, { number: "WR16503G", name: "Washer 16 galv" }],
    [KIT, { number: "KIT-A", name: "Kit A" }],
  ]),
  suppliers: new Map<string, string | null>([
    [HANOVA, "HANOVA INTERNATIONAL LTD"],
    [STEEL, "STEEL & TUBE"],
  ]),
  users: new Map([
    [3, "Paul"],
    [4, "Gwendolyn"],
    [7, "Darren"],
  ]),
};
const NO_LOOKUPS: ActivityLookups = { items: new Map(), suppliers: new Map(), users: new Map() };

/** What 1.20 stamps on a row written by a signed-in person. */
const STAMP = { release: "1.20.0", commit: "local", userId: 3 };

let nextId = 1000;
function row(entity: string, action: string, over: Partial<ChangeRow> = {}): ChangeRow {
  return {
    id: nextId++,
    entity,
    action,
    item_uid: null,
    before: null,
    after: null,
    detail: STAMP,
    changed_by: "Paul",
    changed_at: "2026-12-15T21:42:10.000Z",
    ...over,
  };
}

const min = (uid: string, level: number, more: Record<string, unknown> = {}) => ({
  item_uid: uid, min_level: level, basis: "manual", window_months: null, monthly_burn: null,
  lead_time_days: null, set_by: "Paul", set_at: "2026-12-15T21:42:10.000Z", ...more,
});
const lead = (uid: string, d: number) => ({ item_uid: uid, lead_time_days: d, set_by: "Paul", set_at: "2026-12-15T21:42:10.000Z" });
const sup = (uid: string, preferred = false, more: Record<string, unknown> = {}) => ({
  supplier_uid: uid, is_preferred: preferred, supplier_item_number: null, notes: null, ...more,
});
const suppliers = (rows: unknown[], ruledNone: unknown = null) => ({ suppliers: rows, ruledNone });
const RULING = { reason: "Made in house", set_by: "Paul", set_at: "2026-12-01T01:00:00.000Z" };
const line = (supplierUid: string, qty: number | null, state = "edited", note: string | null = null) => ({
  item_uid: N12, supplier_uid: supplierUid, qty, state, note, updated_by: "Paul", updated_at: "2026-12-15T21:42:10.000Z",
});
const cart = (rows: unknown[], over: Record<string, unknown> = {}) => ({ rows, ack: null, takenOff: false, takenOffAt: null, ...over });
const meta = (uid: string, more: Record<string, unknown> = {}) => ({
  supplier_uid: uid, region: null, lead_time_days: null, notes: null, updated_at: "2026-12-15T21:42:10.000Z", ...more,
});
const person = (id: number, name: string, role: string, more: Record<string, unknown> = {}) => ({
  id, name, role, email: null, active: true, locked: false, lockedUntil: null, failedAttempts: 0,
  mustChangeSecret: false, grants: {}, can: { admin: false, inventory: true, overview: false, products: false,
    suppliers: false, purchasing: false, item_edits: false, tags: false, approve_counts: false, approve_moves: false },
  ...more,
});
const can = (over: Record<string, boolean>) => ({ ...person(4, "Gwen", "staff").can, ...over });
const count = (uid: string, counted: number) => ({
  id: 9, item_uid: uid, count_date: "2026-12-15T00:00:00.000Z", counted_qty: counted, drift_qty: null,
  source: "manual", source_ref: null, entered_by: "Paul", note: null,
});
const bom = (component: string, per: number) => ({ parent_uid: KIT, component_uid: component, qty_per: per });

type Case = { row: ChangeRow; summary: string; lines?: string[] };

/** Every kind of row, with the line it must read as. `lines` defaults to none. */
const CASES: Case[] = [
  // ---- minimum stock (minStock.ts) ----
  {
    row: row("min_stock", "set_manual", { item_uid: N12, before: [min(N12, 500)], after: [min(N12, 600)], detail: { minLevel: 600, ...STAMP } }),
    summary: "min stock N12S16 500 → 600",
  },
  {
    row: row("min_stock", "set_manual", { item_uid: N12, before: [], after: [min(N12, 600)], detail: { minLevel: 600, ...STAMP } }),
    summary: "min stock N12S16 none → 600",
  },
  {
    row: row("min_stock", "set_manual", { item_uid: N12, before: [min(N12, 600)], after: [min(N12, 600, { set_at: "2026-12-16T00:00:00.000Z" })] }),
    summary: "min stock N12S16 600 (unchanged)",
  },
  {
    row: row("min_stock", "apply_window", {
      item_uid: N12, before: [min(N12, 500)], after: [min(N12, 620.4, { basis: "window", window_months: 12 })],
      detail: { windowMonths: 12, minLevel: 620.4, ...STAMP },
    }),
    summary: "min stock N12S16 500 → 620.4 (12-month figure)",
  },
  {
    row: row("min_stock", "clear", { item_uid: N12, before: [min(N12, 500)], after: [], detail: STAMP }),
    summary: "min stock N12S16 500 → none",
  },
  {
    row: row("min_stock", "apply_window_to_view", {
      before: [min(N12, 500)], after: [min(BN, 2771), min(N12, 600)],
      detail: { windowMonths: 18, filters: { q: "galv" }, skippedManual: 1, skippedNoFigure: 0, items: [N12, BN], ...STAMP },
    }),
    summary: "min stock: 18-month figure applied to 2 items",
    lines: ["N12S16 500 → 600", "BN1665G none → 2771"],
  },
  {
    row: row("min_stock", "apply_window_to_view", {
      before: [min(BN, 2771), min(N12, 500)], after: [min(BN, 2771), min(N12, 600)],
      detail: { windowMonths: 6, filters: {}, skippedManual: 0, skippedNoFigure: 0, items: [N12, BN], ...STAMP },
    }),
    summary: "min stock: 6-month figure applied to 2 items, 1 changed",
    lines: ["N12S16 500 → 600"],
  },
  {
    // A view that held one item logs against that item, with no detail.items.
    row: row("min_stock", "apply_window_to_view", {
      item_uid: N12, before: [min(N12, 500)], after: [min(N12, 600)],
      detail: { windowMonths: 18, filters: {}, skippedManual: 0, skippedNoFigure: 0, ...STAMP },
    }),
    summary: "min stock N12S16 500 → 600 (18-month figure)",
  },
  {
    row: row("min_stock", "recalculate", {
      before: [min(BN, 2771), min(N12, 500)], after: [min(BN, 1916), min(N12, 520)],
      detail: { unchanged: 40, noFigure: 2, items: [BN, N12], ...STAMP },
    }),
    summary: "min stock: 2 items recalculated",
    lines: ["BN1665G 2771 → 1916", "N12S16 500 → 520"],
  },
  {
    row: row("min_stock", "recalculate", { item_uid: N12, before: [min(N12, 500)], after: [min(N12, 520)], detail: { unchanged: 0, noFigure: 0, ...STAMP } }),
    summary: "min stock N12S16 500 → 520 (recalculated)",
  },
  {
    row: row("min_stock", "refresh_after_lead_time", {
      before: [min(BN, 2771), min(N12, 500)], after: [min(BN, 1916), min(N12, 620)],
      detail: { cause: "apply_lead_time_to_view", items: [BN, N12], ...STAMP },
    }),
    summary: "min stock: 2 items re-worked after a lead time change",
    lines: ["BN1665G 2771 → 1916", "N12S16 500 → 620"],
  },
  {
    row: row("min_stock", "refresh_after_lead_time", { item_uid: N12, before: [min(N12, 500)], after: [min(N12, 620)], detail: { cause: "set_lead_time", ...STAMP } }),
    summary: "min stock N12S16 500 → 620 (after a lead time change)",
  },

  // ---- item lead times (minStock.ts) ----
  {
    row: row("item_lead_time", "set_lead_time", { item_uid: N12, before: [], after: [lead(N12, 90)], detail: { leadTimeDays: 90, ...STAMP } }),
    summary: "lead time N12S16 supplier's figure → 90 days",
  },
  {
    row: row("item_lead_time", "set_lead_time", { item_uid: N12, before: [lead(N12, 120)], after: [lead(N12, 1)], detail: { leadTimeDays: 1, ...STAMP } }),
    summary: "lead time N12S16 120 days → 1 day",
  },
  {
    row: row("item_lead_time", "clear_lead_time", { item_uid: N12, before: [lead(N12, 90)], after: [], detail: STAMP }),
    summary: "lead time N12S16 90 days → supplier's figure",
  },
  {
    row: row("item_lead_time", "apply_lead_time_to_view", {
      before: [lead(WR, 120)], after: [lead(N12, 107), lead(WR, 107)],
      detail: { leadTimeDays: 107, filters: {}, items: [N12, WR], ...STAMP },
    }),
    summary: "lead time: 107 days set on 2 items",
    lines: ["N12S16 supplier's figure → 107 days", "WR16503G 120 days → 107 days"],
  },
  {
    row: row("item_lead_time", "clear_lead_time_in_view", {
      before: [lead(N12, 107), lead(WR, 107)], after: [],
      detail: { leadTimeDays: null, filters: {}, items: [N12, WR], ...STAMP },
    }),
    summary: "lead time: cleared on 2 items (back to each supplier's figure)",
    lines: ["N12S16 107 days → supplier's figure", "WR16503G 107 days → supplier's figure"],
  },

  // ---- supplier details (queries.ts setSupplierMeta, applySupplierRegions) ----
  {
    row: row("supplier_meta", "set_supplier_meta", {
      before: meta(HANOVA, { lead_time_days: 120 }), after: meta(HANOVA, { lead_time_days: 83 }),
      detail: { supplierUid: HANOVA, patch: { leadTimeDays: 83 }, ...STAMP },
    }),
    summary: "supplier HANOVA INTERNATIONAL LTD: lead time 120 days → 83 days",
  },
  {
    // The first edit of a supplier: there was no row before.
    row: row("supplier_meta", "set_supplier_meta", {
      before: null, after: meta(HANOVA, { lead_time_days: 90, region: "China", notes: "Ships monthly" }),
      detail: { supplierUid: HANOVA, patch: { leadTimeDays: 90, region: "China", notes: "Ships monthly" }, ...STAMP },
    }),
    summary: "supplier HANOVA INTERNATIONAL LTD: lead time not set → 90 days, region auto → China, notes added",
  },
  {
    row: row("supplier_meta", "set_supplier_meta", {
      before: meta(HANOVA, { region: "China" }), after: meta(HANOVA, { region: "China", updated_at: "2026-12-16T00:00:00.000Z" }),
      detail: { supplierUid: HANOVA, patch: { region: "China" }, ...STAMP },
    }),
    summary: "supplier HANOVA INTERNATIONAL LTD: saved with no change",
  },
  {
    row: row("supplier_meta", "apply_regions", {
      before: [meta(HANOVA)], after: [meta(HANOVA, { region: "China" }), meta(STEEL, { region: "NZ" })],
      detail: { suppliers: 2, items: [], ...STAMP },
    }),
    summary: "supplier regions: suggested regions applied to 2 suppliers",
    lines: ["HANOVA INTERNATIONAL LTD: region auto → China", "STEEL & TUBE: region auto → NZ"],
  },

  // ---- an item's suppliers (queries.ts) ----
  {
    row: row("item_supplier", "set_supplier", {
      item_uid: N12, before: suppliers([]), after: suppliers([sup(HANOVA)]),
      detail: { supplierUid: HANOVA, patch: {}, ...STAMP },
    }),
    summary: "supplier for N12S16: HANOVA INTERNATIONAL LTD added",
  },
  {
    row: row("item_supplier", "set_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA)]),
      after: suppliers([sup(HANOVA, false, { supplier_item_number: "HX-12", notes: "MOQ 500" })]),
      detail: { supplierUid: HANOVA, patch: { supplierItemNumber: "HX-12", notes: "MOQ 500" }, ...STAMP },
    }),
    summary: "supplier for N12S16: HANOVA INTERNATIONAL LTD, their item number none → HX-12, notes added",
  },
  {
    row: row("item_supplier", "set_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA, true)]), after: suppliers([sup(HANOVA, false)]),
      detail: { supplierUid: HANOVA, patch: { isPreferred: false }, ...STAMP },
    }),
    summary: "supplier for N12S16: HANOVA INTERNATIONAL LTD, no longer preferred",
  },
  {
    row: row("item_supplier", "set_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA)]), after: suppliers([sup(HANOVA)]),
      detail: { supplierUid: HANOVA, patch: { notes: null }, ...STAMP },
    }),
    summary: "supplier for N12S16: HANOVA INTERNATIONAL LTD saved with no change",
  },
  {
    row: row("item_supplier", "make_preferred", {
      item_uid: N12, before: suppliers([sup(HANOVA), sup(STEEL, true)]), after: suppliers([sup(HANOVA, true), sup(STEEL)]),
      detail: { supplierUid: HANOVA, patch: { isPreferred: true }, ...STAMP },
    }),
    summary: "preferred supplier N12S16 STEEL & TUBE → HANOVA INTERNATIONAL LTD",
  },
  {
    row: row("item_supplier", "make_preferred", {
      item_uid: N12, before: suppliers([]), after: suppliers([sup(HANOVA, true)]),
      detail: { supplierUid: HANOVA, patch: { isPreferred: true }, ...STAMP },
    }),
    summary: "preferred supplier N12S16 none → HANOVA INTERNATIONAL LTD (newly added)",
  },
  {
    // Making a supplier preferred lifts the ruling that nobody supplies the item.
    row: row("item_supplier", "make_preferred", {
      item_uid: N12, before: suppliers([sup(HANOVA)], RULING), after: suppliers([sup(HANOVA, true)]),
      detail: { supplierUid: HANOVA, patch: { isPreferred: true }, ...STAMP },
    }),
    summary: "preferred supplier N12S16 no supplier (ruled) → HANOVA INTERNATIONAL LTD",
  },
  {
    row: row("item_supplier", "remove_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA, true), sup(STEEL)]), after: suppliers([sup(HANOVA, true)]),
      detail: { supplierUid: STEEL, ...STAMP },
    }),
    summary: "supplier for N12S16: STEEL & TUBE removed",
  },
  {
    row: row("item_supplier", "remove_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA, true)]), after: suppliers([]),
      detail: { supplierUid: HANOVA, ...STAMP },
    }),
    summary: "supplier for N12S16: HANOVA INTERNATIONAL LTD removed (it was the preferred supplier)",
  },
  {
    row: row("item_supplier", "remove_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA, true)]), after: suppliers([sup(HANOVA, true)]),
      detail: { supplierUid: STEEL, ...STAMP },
    }),
    summary: "supplier for N12S16: STEEL & TUBE was not on file",
  },
  {
    row: row("item_supplier", "rule_no_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA, true)]), after: suppliers([sup(HANOVA)], RULING),
      detail: { reason: "Made in house", restoredPreferred: null, ...STAMP },
    }),
    summary: "supplier for N12S16: ruled that nobody supplies it (was HANOVA INTERNATIONAL LTD; reason: Made in house)",
  },
  {
    row: row("item_supplier", "rule_no_supplier", {
      item_uid: N12, before: suppliers([]), after: suppliers([], { ...RULING, reason: null }),
      detail: { reason: null, restoredPreferred: null, ...STAMP },
    }),
    summary: "supplier for N12S16: ruled that nobody supplies it",
  },
  {
    row: row("item_supplier", "rule_no_supplier", {
      item_uid: N12, before: suppliers([], RULING), after: suppliers([], RULING),
      detail: { reason: "Again", restoredPreferred: null, ...STAMP },
    }),
    summary: "supplier for N12S16: already ruled that nobody supplies it",
  },
  {
    row: row("item_supplier", "lift_no_supplier", {
      item_uid: N12, before: suppliers([sup(HANOVA)], RULING), after: suppliers([sup(HANOVA, true)]),
      detail: { reason: null, restoredPreferred: HANOVA, ...STAMP },
    }),
    summary: "supplier for N12S16: no-supplier ruling lifted, HANOVA INTERNATIONAL LTD preferred again",
  },
  {
    row: row("item_supplier", "lift_no_supplier", {
      item_uid: N12, before: suppliers([]), after: suppliers([]),
      detail: { reason: null, restoredPreferred: null, ...STAMP },
    }),
    summary: "supplier for N12S16: no ruling to lift",
  },
  {
    row: row("item_supplier", "apply_suggestions", {
      detail: {
        inserted: [
          { item_uid: N12, supplier_uid: HANOVA, is_preferred: true },
          { item_uid: N12, supplier_uid: STEEL, is_preferred: false },
          { item_uid: BN, supplier_uid: STEEL, is_preferred: true },
        ],
        ...STAMP,
      },
    }),
    summary: "suppliers: suggestions from purchase history added 3 suppliers across 2 items",
    lines: ["N12S16: HANOVA INTERNATIONAL LTD (preferred)", "N12S16: STEEL & TUBE", "BN1665G: STEEL & TUBE (preferred)"],
  },
  {
    row: row("item_supplier", "apply_suggestions", { detail: { inserted: [], ...STAMP } }),
    summary: "suppliers: suggestions from purchase history applied, nothing new to add",
  },
  {
    row: row("item_supplier", "undo_change", {
      item_uid: N12, before: suppliers([sup(HANOVA, true)]), after: suppliers([sup(STEEL, true)]),
      detail: { undid: 412, forced: false, onlyItems: null, savedAs: null }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "undid change #412: suppliers for N12S16 put back",
  },

  // ---- the Order list (cart.ts) ----
  {
    row: row("cart", "edit_line", {
      item_uid: N12, before: cart([]), after: cart([line(HANOVA, 600)]),
      detail: { itemUid: N12, supplierUid: HANOVA, qty: 600, ...STAMP },
    }),
    summary: "order list N12S16, HANOVA INTERNATIONAL LTD: quantity suggested → 600",
  },
  {
    row: row("cart", "edit_line", {
      item_uid: N12, before: cart([line(HANOVA, 500)]), after: cart([line(HANOVA, 600, "edited", "Ask for the galv")]),
      detail: { itemUid: N12, supplierUid: HANOVA, qty: 600, note: "Ask for the galv", ...STAMP },
    }),
    summary: "order list N12S16, HANOVA INTERNATIONAL LTD: quantity 500 → 600, note added",
  },
  {
    row: row("cart", "edit_line", {
      item_uid: N12, before: cart([line(HANOVA, 500, "edited", "Old")]), after: cart([line(HANOVA, 500, "edited", "New")]),
      detail: { itemUid: N12, supplierUid: HANOVA, note: "New", ...STAMP },
    }),
    summary: "order list N12S16, HANOVA INTERNATIONAL LTD: note changed",
  },
  {
    row: row("cart", "edit_line", {
      item_uid: N12, before: cart([line(HANOVA, 500)]), after: cart([{ ...line(HANOVA, 500), updated_at: "2026-12-16T00:00:00.000Z" }]),
      detail: { itemUid: N12, supplierUid: HANOVA, qty: 500, ...STAMP },
    }),
    summary: "order list N12S16, HANOVA INTERNATIONAL LTD: quantity 500 (unchanged)",
  },
  {
    // An item nobody is known to supply sits under the cart's own "none" bucket.
    row: row("cart", "edit_line", {
      item_uid: N12, before: cart([]), after: cart([line("none", 40)]),
      detail: { itemUid: N12, supplierUid: "none", qty: 40, ...STAMP },
    }),
    summary: "order list N12S16, No known supplier: quantity suggested → 40",
  },
  {
    row: row("cart", "remove_line", {
      item_uid: N12, before: cart([]), after: cart([line(STEEL, null, "removed")]),
      detail: { itemUid: N12, supplierUid: STEEL, state: "removed", ...STAMP },
    }),
    summary: "order list N12S16, STEEL & TUBE: taken off this supplier's order",
  },
  {
    // Striking the last part of a split takes the whole item off.
    row: row("cart", "remove_line", {
      item_uid: N12, before: cart([line(STEEL, 200, "split")]), after: cart([line(STEEL, 200, "split")], { takenOff: true, takenOffAt: "2026-12-15T21:42:10.000Z" }),
      detail: { itemUid: N12, supplierUid: STEEL, state: "removed", ...STAMP },
    }),
    summary: "order list N12S16: taken off this order",
  },
  {
    row: row("cart", "select_supplier", {
      item_uid: N12, before: cart([line(STEEL, 600)]), after: cart([line(HANOVA, 600, "selected")]),
      detail: { supplierUid: HANOVA, ...STAMP },
    }),
    summary: "order list N12S16: HANOVA INTERNATIONAL LTD chosen as the supplier, quantity 600",
  },
  {
    row: row("cart", "select_supplier", {
      item_uid: N12, before: cart([]), after: cart([line(HANOVA, null, "selected")]),
      detail: { supplierUid: HANOVA, ...STAMP },
    }),
    summary: "order list N12S16: HANOVA INTERNATIONAL LTD chosen as the supplier",
  },
  {
    row: row("cart", "split", {
      item_uid: N12, before: cart([]), after: cart([line(HANOVA, 300, "split"), line(STEEL, 200, "split")]),
      detail: { parts: [{ supplierUid: HANOVA, qty: 300 }, { supplierUid: STEEL, qty: 200 }], ...STAMP },
    }),
    summary: "order list N12S16: split HANOVA INTERNATIONAL LTD 300, STEEL & TUBE 200",
  },
  {
    // Rows from before 1.0 hold JSON null where later ones hold the release stamp.
    row: row("cart", "take_off", {
      item_uid: N12, before: cart([]), after: cart([], { takenOff: true, takenOffAt: "2026-10-12T00:00:00.000Z" }),
      detail: null, changed_by: "dashboard",
    }),
    summary: "order list N12S16: taken off this order",
  },
  {
    row: row("cart", "take_off", {
      item_uid: N12, before: cart([], { takenOff: true, takenOffAt: "2026-10-12T00:00:00.000Z" }),
      after: cart([], { takenOff: true, takenOffAt: "2026-10-12T00:00:00.000Z" }), detail: STAMP,
    }),
    summary: "order list N12S16: already off this order",
  },
  {
    row: row("cart", "put_back", {
      item_uid: N12, before: cart([], { takenOff: true, takenOffAt: "2026-10-12T00:00:00.000Z" }), after: cart([]),
      detail: null, changed_by: "dashboard",
    }),
    summary: "order list N12S16: put back on this order",
  },
  {
    // An older release took an item off by striking each of its lines.
    row: row("cart", "put_back", {
      item_uid: N12, before: cart([line(HANOVA, null, "removed"), line(STEEL, null, "removed")]), after: cart([]), detail: STAMP,
    }),
    summary: "order list N12S16: put back on this order",
  },
  {
    row: row("cart", "put_back", { item_uid: N12, before: cart([line(HANOVA, 500)]), after: cart([line(HANOVA, 500)]), detail: STAMP }),
    summary: "order list N12S16: nothing to put back",
  },
  {
    row: row("cart", "use_preferred", {
      item_uid: N12, before: cart([line(STEEL, 450, "selected")]), after: cart([line(HANOVA, 450)]),
      detail: { preferredSupplierUid: HANOVA, ...STAMP },
    }),
    summary: "order list N12S16: moved to the preferred supplier HANOVA INTERNATIONAL LTD, quantity 450",
  },
  {
    row: row("cart", "keep_pick", {
      item_uid: N12, before: cart([line(STEEL, 450, "selected")]),
      after: cart([line(STEEL, 450, "selected")], { ack: { preferred_supplier_uid: HANOVA, acked_at: "2026-12-15T21:42:10.000Z" } }),
      detail: { preferredSupplierUid: HANOVA, ...STAMP },
    }),
    summary: "order list N12S16: earlier pick kept over the preferred supplier HANOVA INTERNATIONAL LTD",
  },
  {
    row: row("cart", "undo_decision", { item_uid: N12, before: cart([line(STEEL, 450, "selected")]), after: cart([]), detail: null, changed_by: "dashboard" }),
    summary: "order list N12S16: supplier choice undone",
  },
  {
    row: row("cart", "reset_cart", {
      before: {
        rows: [line(HANOVA, 300, "split"), line(STEEL, 200, "split"), { ...line(STEEL, 10), item_uid: BN }],
        acks: [{ item_uid: WR, preferred_supplier_uid: HANOVA, acked_at: "2026-12-01T00:00:00.000Z" }],
        takenOff: [KIT],
        takenOffAt: { [KIT]: "2026-12-01T00:00:00.000Z" },
      },
      after: { rows: [], acks: [], takenOff: [] },
      detail: null, changed_by: "dashboard",
    }),
    summary: "order list: started again, saved choices cleared on 4 items",
  },
  {
    row: row("cart", "undo_change", {
      item_uid: N12, before: cart([]), after: cart([line(STEEL, 450, "selected")]),
      detail: { undid: 77, forced: false, onlyItems: null, savedAs: null }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "undid change #77: order list choices for N12S16 put back",
  },
  {
    row: row("cart", "undo_change", {
      before: { rows: [], acks: [], takenOff: [], takenOffAt: {} }, after: { rows: [line(STEEL, 450)], acks: [], takenOff: [], takenOffAt: {} },
      detail: { undid: 78, forced: true, onlyItems: null, savedAs: "pre_undo_20261201" }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "undid change #78: the whole order list put back",
  },
  {
    row: row("cart", "prepare_main_rollback", {
      item_uid: N12, before: cart([], { takenOff: true }), after: cart([line(HANOVA, null, "removed")], { takenOff: true }),
      detail: { savedAs: "pre_main_rollback_20261201" }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "order list N12S16: struck off line by line, ready for a change back to the previous version",
  },

  // ---- the rollback script's restore: before and after are SQL NULL ----
  {
    row: row("restore", "restore", {
      detail: { scope: "all", from: "pre_preferred_fix", items: null, savedAs: "pre_restore_20261201" }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "restored suppliers and the order list from backup pre_preferred_fix for every item",
  },
  {
    row: row("restore", "restore", {
      detail: { scope: "suppliers", from: "pre_preferred_fix", items: [N12, BN], savedAs: "pre_restore_20261201" }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "restored suppliers from backup pre_preferred_fix for 2 items",
    lines: ["N12S16", "BN1665G"],
  },
  {
    row: row("restore", "restore", {
      detail: { scope: "cart", from: "pre_undo_20261201", items: [N12], savedAs: "pre_restore_20261202" }, changed_by: "supplier-rollback.mjs",
    }),
    summary: "restored the order list from backup pre_undo_20261201 for 1 item",
    lines: ["N12S16"],
  },

  // ---- writes that log from 1.20 ----
  {
    row: row("item_tag", "add_tag", { item_uid: N12, before: ["slow mover"], after: ["Clearance", "slow mover"], detail: { tag: "Clearance", ...STAMP } }),
    summary: 'tag "Clearance" added to N12S16',
  },
  {
    row: row("item_tag", "remove_tag", { item_uid: N12, before: ["Clearance", "slow mover"], after: ["slow mover"], detail: { tag: "clearance", ...STAMP } }),
    summary: 'tag "clearance" removed from N12S16',
  },
  {
    row: row("kit_form", "set_kit_form", {
      item_uid: KIT, before: null, after: { item_uid: KIT, form: "made_here", note: null, decided_by: "Paul", decided_at: "2026-12-15T21:42:10.000Z" },
      detail: { form: "made_here", ...STAMP },
    }),
    summary: "kit KIT-A: set by hand to Made here",
  },
  {
    row: row("kit_form", "set_kit_form", {
      item_uid: KIT, before: { item_uid: KIT, form: "made_here" }, after: { item_uid: KIT, form: "buy_allowed" },
      detail: { form: "buy_allowed", ...STAMP },
    }),
    summary: "kit KIT-A: set by hand, Made here → Bought complete",
  },
  {
    row: row("kit_form", "clear_kit_form", { item_uid: KIT, before: { item_uid: KIT, form: "made_here" }, after: null, detail: { form: null, ...STAMP } }),
    summary: "kit KIT-A: back to what the purchase bills say (was Made here)",
  },
  {
    row: row("bom", "add_bom", { item_uid: KIT, before: null, after: bom(N12, 4), detail: { componentUid: N12, ...STAMP } }),
    summary: "BOM KIT-A: N12S16 added, 4 per unit",
  },
  {
    row: row("bom", "add_bom", { item_uid: KIT, before: bom(N12, 2), after: bom(N12, 4), detail: { componentUid: N12, ...STAMP } }),
    summary: "BOM KIT-A: N12S16 2 → 4 per unit",
  },
  {
    row: row("bom", "remove_bom", { item_uid: KIT, before: bom(N12, 4), after: null, detail: { componentUid: N12, ...STAMP } }),
    summary: "BOM KIT-A: N12S16 removed",
  },
  {
    row: row("bom", "remove_bom", { item_uid: KIT, before: null, after: null, detail: { componentUid: N12, ...STAMP } }),
    summary: "BOM KIT-A: N12S16 was not in it",
  },
  {
    row: row("bom", "import_bom", {
      before: [bom(N12, 2), bom(WR, 8)], after: [bom(N12, 4), bom(BN, 1), bom(WR, 8)],
      detail: { rows: 3, items: [KIT], ...STAMP },
    }),
    summary: "BOM import: 3 rows across 1 product",
    lines: ["KIT-A: N12S16 2 → 4 per unit", "KIT-A: BN1665G 1 per unit"],
  },
  {
    row: row("stock_count", "record_count", { item_uid: N12, before: null, after: count(N12, 480), detail: { countDate: "2026-12-15", ...STAMP } }),
    summary: "stock count N12S16: 480 counted for 15 Dec 2026",
  },
  {
    row: row("stock_count", "record_count", { item_uid: N12, before: count(N12, 480), after: count(N12, 500), detail: { countDate: "2026-12-15", ...STAMP } }),
    summary: "stock count N12S16: 480 → 500 for 15 Dec 2026",
  },
  {
    row: row("stock_count", "import_counts", {
      before: [count(N12, 480)], after: [count(N12, 500), count(BN, 1200)],
      detail: { countDate: "2026-12-01", written: 2, items: [N12, BN], ...STAMP },
    }),
    summary: "stock counts: import for 1 Dec 2026 recorded 2 items",
    lines: ["N12S16 480 → 500", "BN1665G 1200"],
  },
  {
    row: row("stocktake", "confirm_stocktake", {
      before: { confirmation: null, counts: 0 },
      after: { confirmation: { adjustment_uid: "uid-adj", is_stocktake: true, confirmed_by: "Paul", note: null }, counts: 57 },
      detail: { adjustmentUid: "uid-adj", isStocktake: true, items: [], ...STAMP },
    }),
    summary: "stocktake: a MYOB adjustment confirmed as a physical count (57 item counts added)",
  },
  {
    row: row("stocktake", "confirm_stocktake", {
      before: { confirmation: { adjustment_uid: "uid-adj", is_stocktake: true }, counts: 57 },
      after: { confirmation: { adjustment_uid: "uid-adj", is_stocktake: false }, counts: 0 },
      detail: { adjustmentUid: "uid-adj", isStocktake: false, items: [], ...STAMP },
    }),
    summary: "stocktake: a MYOB adjustment ruled not a physical count (57 item counts removed)",
  },
  {
    row: row("snapshot", "take_snapshot", { before: { rows: 0 }, after: { rows: 3101 }, detail: { date: "2026-12-15", overwrite: false, items: [], ...STAMP } }),
    summary: "snapshot: stock positions saved for 15 Dec 2026, 3101 items",
  },
  {
    row: row("snapshot", "take_snapshot", { before: { rows: 3101 }, after: { rows: 3101 }, detail: { date: "2026-12-15", overwrite: true, items: [], ...STAMP } }),
    summary: "snapshot: stock positions saved for 15 Dec 2026, 3101 items (replaced the earlier snapshot)",
  },
  // The row is written when the button is pressed, before any sync is known to have started: "requested".
  { row: row("sync", "run_sync", { detail: { mode: "full", items: [], ...STAMP } }), summary: "sync: Full sync requested" },
  { row: row("sync", "run_sync", { detail: { mode: "incremental", items: [], ...STAMP } }), summary: "sync: Incremental sync requested" },
  {
    row: row("myob_connection", "connect", { before: { businessIds: [] }, after: { businessIds: ["uid-file"] }, detail: { businessId: "uid-file", items: [], ...STAMP } }),
    summary: "MYOB: company file connected",
  },
  {
    row: row("myob_connection", "set_active", { before: { businessIds: ["uid-file", "uid-file2"] }, after: { businessIds: ["uid-file", "uid-file2"] }, detail: { businessId: "uid-file2", items: [], ...STAMP } }),
    summary: "MYOB: active company file changed",
  },
  {
    row: row("myob_connection", "remove_connection", { before: { businessIds: ["uid-file", "uid-file2"] }, after: { businessIds: ["uid-file"] }, detail: { businessId: "uid-file2", items: [], ...STAMP } }),
    summary: "MYOB: a company file connection removed",
  },
  {
    row: row("myob_connection", "disconnect_all", { before: { businessIds: ["uid-file", "uid-file2"] }, after: { businessIds: [] }, detail: { items: [], ...STAMP } }),
    summary: "MYOB: disconnected (2 company files)",
  },

  // ---- sign-ins (src/auth/signIn.ts) ----
  { row: row("session", "sign_in", { detail: { userId: 3, kind: "admin", address: "203.0.113.9", items: [] } }), summary: "Signed in" },
  {
    row: row("session", "sign_in", { detail: { userId: 3, kind: "admin", remember: true, address: "203.0.113.9", items: [] } }),
    summary: "Signed in (staying signed in for 30 days)",
  },
  {
    // Wrong codes a right one took off the count: typed on this computer in the ten minutes before it.
    row: row("session", "sign_in", { changed_by: "Darren", detail: { userId: 7, kind: "staff", forgiven: 2, address: "203.0.113.9", items: [] } }),
    summary: "Signed in (2 wrong codes typed just before, on the same computer)",
  },
  {
    row: row("session", "sign_in", { changed_by: "Darren", detail: { userId: 7, kind: "staff", forgiven: 1, address: "203.0.113.9", items: [] } }),
    summary: "Signed in (1 wrong code typed just before, on the same computer)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Darren", detail: { userId: 7, kind: "staff", reason: "wrong_secret", attempts: 3, address: "203.0.113.9", items: [] } }),
    summary: "Failed sign-in for Darren (wrong code, 3 of 5)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Darren", detail: { userId: 7, kind: "staff", reason: "wrong_secret", attempts: 5, lockedNow: true, address: "203.0.113.9", items: [] } }),
    summary: "Darren's login locked after five wrong codes",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Paul", detail: { userId: 3, kind: "admin", reason: "wrong_secret", attempts: 2, address: "203.0.113.9", items: [] } }),
    summary: "Failed sign-in for Paul (wrong password, 2 of 5)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Paul", detail: { userId: 3, kind: "admin", reason: "wrong_secret", attempts: 5, lockedNow: true, address: "203.0.113.9", items: [] } }),
    summary: "Paul's login paused for 15 minutes after five wrong passwords",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Darren", detail: { userId: 7, kind: "staff", reason: "locked", address: "203.0.113.9", items: [] } }),
    summary: "Failed sign-in for Darren (login is locked)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: "Sam", detail: { userId: 9, kind: "staff", reason: "inactive", address: "203.0.113.9", items: [] } }),
    summary: "Failed sign-in for Sam (login is deactivated)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: null, detail: { kind: "staff", reason: "unknown_login", address: "203.0.113.9", items: [] } }),
    summary: "Failed sign-in (no such login)",
  },
  {
    row: row("session", "sign_in_failed", { changed_by: null, detail: { kind: "staff", reason: "many", count: 214, items: [] } }),
    summary: "214 more failed sign-ins not listed one by one (no such login, or a login already locked or deactivated)",
  },
  {
    // Someone already signed in mistyped their current password on Change password: not a sign-in at all.
    row: row("session", "sign_in_failed", { changed_by: "Paul", detail: { userId: 3, kind: "admin", reason: "wrong_secret", attempts: 2, during: "password_change", address: "203.0.113.9", items: [] } }),
    summary: "Wrong current password on Change password (2 of 5)",
  },
  {
    // The fifth in one session ends that session.
    row: row("session", "sign_in_failed", { changed_by: "Paul", detail: { userId: 3, kind: "admin", reason: "wrong_secret", attempts: 5, during: "password_change", address: "203.0.113.9", items: [] } }),
    summary: "Signed out after five wrong current passwords on Change password",
  },
  {
    // Written at boot when AUTH_SECRET was replaced on purpose (AUTH_SECRET_REPLACED=yes), not by a person.
    row: row("session", "secret_replaced", { changed_by: "server settings", detail: { items: [] } }),
    summary: "Sign-in secret replaced in the server settings: every login needs a new code or password",
  },
  { row: row("session", "sign_out", { detail: { userId: 3, reason: "manual", items: [] } }), summary: "Signed out" },
  { row: row("session", "sign_out", { detail: { userId: 3, reason: "switch", items: [] } }), summary: "Signed out (switched user)" },
  { row: row("session", "sign_out", { detail: { userId: 3, reason: "idle", items: [] } }), summary: "Signed out (15 minutes idle)" },
  { row: row("session", "sign_out", { detail: { userId: 3, reason: "expired", items: [] } }), summary: "Signed out (sign-in expired)" },
  { row: row("session", "password_changed", { detail: { userId: 3, items: [] } }), summary: "Changed their password" },

  // ---- logins: detail.userId is the admin, subjectUserId the login changed ----
  {
    row: row("user", "create_user", { before: null, after: person(4, "Gwen", "staff"), detail: { userId: 3, subjectUserId: 4, subjectName: "Gwen", items: [] } }),
    summary: "Created login Gwen (Staff)",
  },
  {
    row: row("user", "update_user", {
      before: person(4, "Gwen", "staff"), after: person(4, "Gwen", "staff", { grants: { tags: true }, can: can({ tags: true }) }),
      detail: { userId: 3, subjectUserId: 4, subjectName: "Gwen", items: [] },
    }),
    summary: "Gwen: turned on Tags",
  },
  {
    row: row("user", "update_user", {
      before: person(4, "Gwen", "staff"), after: person(4, "Gwendolyn", "staff"),
      detail: { userId: 3, subjectUserId: 4, subjectName: "Gwendolyn", items: [] },
    }),
    summary: "Gwen: renamed to Gwendolyn",
  },
  {
    row: row("user", "update_user", {
      before: person(4, "Gwen", "staff"),
      after: person(4, "Gwen", "warehouse", { grants: { inventory: false, purchasing: true, tags: true }, can: can({ inventory: false, purchasing: true, tags: true }) }),
      detail: { userId: 3, subjectUserId: 4, subjectName: "Gwen", items: [] },
    }),
    summary: "Gwen: type Staff → Warehouse; turned on Purchasing, Tags; turned off Inventory",
  },
  {
    row: row("user", "update_user", {
      before: person(3, "Paul", "admin", { email: "paul@allied.example" }), after: person(3, "Paul", "admin", { email: "paul.s@allied.example" }),
      detail: { userId: 3, subjectUserId: 3, subjectName: "Paul", items: [] },
    }),
    summary: "Paul: email paul@allied.example → paul.s@allied.example",
  },
  {
    row: row("user", "update_user", {
      before: person(4, "Gwen", "staff"), after: person(4, "Gwen", "staff"),
      detail: { userId: 3, subjectUserId: 4, subjectName: "Gwen", items: [] },
    }),
    summary: "Gwen: saved with no change",
  },
  {
    row: row("user", "reset_secret", { before: person(4, "Gwen", "staff"), after: person(4, "Gwen", "staff"), detail: { userId: 3, subjectUserId: 4, subjectName: "Gwen", items: [] } }),
    summary: "Reset Gwen's code",
  },
  {
    row: row("user", "reset_secret", {
      before: person(5, "Janscie", "admin"), after: person(5, "Janscie", "admin", { mustChangeSecret: true }),
      detail: { userId: 3, subjectUserId: 5, subjectName: "Janscie", items: [] },
    }),
    summary: "Reset Janscie's password",
  },
  {
    row: row("user", "unlock_user", {
      before: person(7, "Darren", "warehouse", { locked: true, failedAttempts: 5 }), after: person(7, "Darren", "warehouse"),
      detail: { userId: 3, subjectUserId: 7, subjectName: "Darren", items: [] },
    }),
    summary: "Unlocked Darren",
  },
  {
    // The same action behind "Clear wrong codes", on a login that is not locked yet.
    row: row("user", "unlock_user", {
      before: person(7, "Darren", "warehouse", { failedAttempts: 2 }), after: person(7, "Darren", "warehouse"),
      detail: { userId: 3, subjectUserId: 7, subjectName: "Darren", items: [] },
    }),
    summary: "Cleared the wrong codes on Darren's login",
  },
  {
    row: row("user", "deactivate_user", {
      before: person(9, "Sam", "staff"), after: person(9, "Sam", "staff", { active: false }),
      detail: { userId: 3, subjectUserId: 9, subjectName: "Sam", items: [] },
    }),
    summary: "Deactivated Sam",
  },
  {
    row: row("user", "reactivate_user", {
      before: person(9, "Sam", "staff", { active: false }), after: person(9, "Sam", "staff"),
      detail: { userId: 3, subjectUserId: 9, subjectName: "Sam", items: [] },
    }),
    summary: "Reactivated Sam",
  },
  {
    // From this fix on a login comes back only with a new code (staff, warehouse) or password (admin), and the row says so.
    row: row("user", "reactivate_user", {
      before: person(9, "Sam", "staff", { active: false, locked: true, failedAttempts: 5 }), after: person(9, "Sam", "staff"),
      detail: { userId: 3, subjectUserId: 9, subjectName: "Sam", secretReset: true, items: [] },
    }),
    summary: "Reactivated Sam with a new code",
  },
  {
    row: row("user", "reactivate_user", {
      before: person(5, "Janscie", "admin", { active: false }), after: person(5, "Janscie", "admin", { mustChangeSecret: true }),
      detail: { userId: 3, subjectUserId: 5, subjectName: "Janscie", secretReset: true, items: [] },
    }),
    summary: "Reactivated Janscie with a new password",
  },
  {
    row: row("user", "bootstrap_admin", {
      before: null, after: person(1, "Esperion support", "admin", { mustChangeSecret: true }),
      detail: { subjectUserId: 1, subjectName: "Esperion support", items: [] }, changed_by: "server settings",
    }),
    summary: "Created admin login Esperion support from server settings",
  },
  {
    row: row("user", "bootstrap_admin", {
      before: person(1, "Esperion support", "admin"), after: person(1, "Esperion support", "admin", { mustChangeSecret: true }),
      detail: { subjectUserId: 1, subjectName: "Esperion support", items: [] }, changed_by: "server settings",
    }),
    summary: "Reset Esperion support's password from server settings",
  },
];

/**
 * Every (entity, action) a writer produces: the callers of logChange under
 * src/ (cart.ts, minStock.ts, queries.ts, kits.ts, ledger.ts, the routes and
 * src/auth), and the rows scripts/supplier-rollback.mjs inserts itself
 * (undo_change, prepare_main_rollback, restore). A writer added later
 * belongs here, with a fixture above.
 */
const KNOWN: Record<string, string[]> = {
  item_supplier: ["set_supplier", "make_preferred", "rule_no_supplier", "lift_no_supplier", "remove_supplier", "apply_suggestions", "undo_change"],
  cart: [
    "edit_line", "remove_line", "select_supplier", "split", "reset_cart", "take_off", "put_back",
    "use_preferred", "keep_pick", "undo_decision", "undo_change", "prepare_main_rollback",
  ],
  supplier_meta: ["set_supplier_meta", "apply_regions"],
  item_lead_time: ["set_lead_time", "clear_lead_time", "apply_lead_time_to_view", "clear_lead_time_in_view"],
  min_stock: ["apply_window", "set_manual", "clear", "apply_window_to_view", "recalculate", "refresh_after_lead_time"],
  restore: ["restore"],
  item_tag: ["add_tag", "remove_tag"],
  kit_form: ["set_kit_form", "clear_kit_form"],
  bom: ["add_bom", "remove_bom", "import_bom"],
  stock_count: ["record_count", "import_counts"],
  stocktake: ["confirm_stocktake"],
  snapshot: ["take_snapshot"],
  sync: ["run_sync"],
  myob_connection: ["set_active", "remove_connection", "disconnect_all", "connect"],
  session: ["sign_in", "sign_in_failed", "sign_out", "password_changed", "secret_replaced"],
  user: ["create_user", "update_user", "reset_secret", "unlock_user", "deactivate_user", "reactivate_user", "bootstrap_admin"],
};
const PAIRS = Object.entries(KNOWN).flatMap(([entity, actions]) => actions.map((action) => [entity, action] as const));

/* ---------- the words ---------- */

test("the acceptance line: Paul, min stock N12S16 500 → 600", () => {
  const made = activityRow(CASES[0].row, LOOKUPS);
  assert.equal(made.summary, "min stock N12S16 500 → 600");
  assert.equal(made.whoLabel, "Paul");
  assert.equal(made.at, "2026-12-15T21:42:10.000Z");
  assert.deepEqual([made.group, made.groupLabel, made.action], ["min_stock", "Minimum stock", "set_manual"]);
  assert.deepEqual(made.item, { uid: N12, number: "N12S16", name: "Nut M12 316" });
  assert.deepEqual(made.lines, []);
  assert.equal(made.noChange, false);
});

test("every kind of row reads as its line, word for word", () => {
  for (const c of CASES) {
    const made = describeChange(c.row, LOOKUPS);
    const what = `${c.row.entity}/${c.row.action}`;
    assert.equal(made.summary, c.summary, what);
    assert.deepEqual(made.lines, c.lines ?? [], what);
  }
});

test("no kind of row is missing a fixture, and none falls back to its raw name", () => {
  const covered = new Set(CASES.map((c) => `${c.row.entity}/${c.row.action}`));
  for (const [entity, action] of PAIRS) assert.ok(covered.has(`${entity}/${action}`), `no fixture for ${entity}/${action}`);
  for (const key of covered) {
    const [entity, action] = key.split("/");
    assert.ok(KNOWN[entity]?.includes(action), `${key} has a fixture but is not in KNOWN`);
  }
  for (const c of CASES) assert.notEqual(describeChange(c.row, LOOKUPS).summary, `${c.row.entity} ${c.row.action}`);
});

test("a uid never shows where a number or a name is known; with neither, the uid is the fallback", () => {
  for (const c of CASES) {
    const made = describeChange(c.row, LOOKUPS);
    assert.doesNotMatch([made.summary, ...made.lines].join("\n"), /uid-/, `${c.row.entity}/${c.row.action}`);
  }
  const bare = describeChange(CASES[0].row, NO_LOOKUPS);
  assert.equal(bare.summary, `min stock ${N12} 500 → 600`);
  const meta0 = CASES.find((c) => c.row.action === "set_supplier_meta")!;
  assert.match(describeChange(meta0.row, NO_LOOKUPS).summary, new RegExp(`^supplier ${HANOVA}: `));
  // An item in the mirror with no number is named by its uid in the line as well. The link
  // beside the line gets no number at all, so the page can word that itself.
  const unnumbered: ActivityLookups = { ...NO_LOOKUPS, items: new Map([[N12, { number: null, name: "Nut" }]]) };
  assert.equal(describeChange(CASES[0].row, unnumbered).summary, `min stock ${N12} 500 → 600`);
  assert.deepEqual(activityRow(CASES[0].row, unnumbered).item, { uid: N12, number: null, name: "Nut" });
  assert.deepEqual(activityRow(CASES[0].row, NO_LOOKUPS).item, { uid: N12, number: null, name: null });
});

test("the lookups a page fetches are exactly the ones its lines use", () => {
  for (const c of CASES) {
    const need = lookupsNeeded([c.row]);
    const only: ActivityLookups = {
      items: new Map(need.items.filter((u) => LOOKUPS.items.has(u)).map((u) => [u, LOOKUPS.items.get(u)!])),
      suppliers: new Map(need.suppliers.filter((u) => LOOKUPS.suppliers.has(u)).map((u) => [u, LOOKUPS.suppliers.get(u)!])),
      users: LOOKUPS.users,
    };
    assert.deepEqual(describeChange(c.row, only), describeChange(c.row, LOOKUPS), `${c.row.entity}/${c.row.action}`);
    assert.deepEqual(activityRow(c.row, only).item, activityRow(c.row, LOOKUPS).item);
    // The cart's own "none" bucket is not a supplier to look up.
    assert.ok(!need.suppliers.includes("none"), `${c.row.entity}/${c.row.action}: the cart's "none" bucket is not looked up as a supplier`);
  }
  // The row's own item is asked for even when the line does not name it.
  assert.deepEqual(lookupsNeeded([row("made_up", "thing", { item_uid: N12 })]), { items: [N12], suppliers: [] });
  assert.deepEqual(lookupsNeeded([row("session", "sign_in")]), { items: [], suppliers: [] });
});

test("a bulk row lists at most 20 lines, says how many it left out, and looks up only those it shows", () => {
  const uids = Array.from({ length: 50 }, (_, i) => `uid-bulk-${String(i).padStart(2, "0")}`);
  const big = row("min_stock", "recalculate", {
    before: uids.map((u) => min(u, 100)),
    after: uids.map((u) => min(u, 200)),
    detail: { unchanged: 0, noFigure: 0, items: uids, ...STAMP },
  });
  const made = describeChange(big, NO_LOOKUPS);
  assert.equal(made.summary, "min stock: 50 items recalculated");
  assert.equal(made.lines.length, MAX_LINES);
  assert.equal(made.lines[0], "uid-bulk-00 100 → 200");
  assert.equal(made.lines[18], "uid-bulk-18 100 → 200");
  assert.equal(made.lines[19], "and 31 more");
  assert.deepEqual(lookupsNeeded([big]).items, uids.slice(0, 19));
  // Exactly 20 fit with no "more" line.
  const twenty = row("min_stock", "recalculate", {
    before: uids.slice(0, 20).map((u) => min(u, 100)), after: uids.slice(0, 20).map((u) => min(u, 200)),
    detail: { items: uids.slice(0, 20), ...STAMP },
  });
  assert.equal(describeChange(twenty, NO_LOOKUPS).lines.length, 20);
  assert.equal(describeChange(twenty, NO_LOOKUPS).lines[19], "uid-bulk-19 100 → 200");
});

test("an entity or action nobody knows is listed by what the log calls it", () => {
  assert.deepEqual(describeChange(row("made_up", "thing"), LOOKUPS), { summary: "made_up thing", lines: [] });
  assert.equal(describeChange(row("min_stock", "made_up"), LOOKUPS).summary, "min_stock made_up");
  assert.equal(describeChange(row("min_stock", "made_up", { item_uid: N12 }), LOOKUPS).summary, "min_stock made_up");
  for (const entity of Object.keys(KNOWN)) {
    assert.equal(describeChange(row(entity, "made_up", { item_uid: N12 }), LOOKUPS).summary, `${entity} made_up`, entity);
    assert.equal(describeChange(row(entity, "made_up"), LOOKUPS).summary, `${entity} made_up`, entity);
  }
  // Names every object has are not entities.
  for (const entity of ["constructor", "toString", "__proto__", "hasOwnProperty"])
    assert.equal(describeChange(row(entity, "x"), LOOKUPS).summary, `${entity} x`);
});

test("odd shapes: any before, after and detail still give a sentence, never a throw", () => {
  const junk: unknown[] = [
    null,
    undefined,
    [],
    {},
    "x",
    7,
    [null, 5, "y", {}, [1]],
    { rows: "x", suppliers: 5, can: 3, ruledNone: 5, takenOff: "yes", items: "all", inserted: {}, parts: [null, 4], businessIds: 9, confirmation: [], counts: "many" },
    { rows: [null, 5, {}], suppliers: [null, {}], acks: [7], takenOff: [null, 3], items: [null, 4, {}], inserted: [null, {}], parts: [{}] },
  ];
  let described = 0;
  for (const [entity, action] of PAIRS)
    for (const before of junk)
      for (const after of junk)
        for (const detail of junk)
          for (const item_uid of [null, N12])
            for (const changed_by of [null, "Paul"]) {
              const made = describeChange(row(entity, action, { before, after, detail, item_uid, changed_by }), LOOKUPS);
              const where = `${entity}/${action} ${JSON.stringify({ before, after, detail, item_uid })}`;
              assert.equal(typeof made.summary, "string", where);
              assert.ok(made.summary.trim().length > 0, where);
              assert.ok(Array.isArray(made.lines) && made.lines.length <= MAX_LINES, where);
              assert.doesNotMatch([made.summary, ...made.lines].join("\n"), /undefined|NaN|\[object|\bnull\b/, where);
              described++;
            }
  assert.equal(described, PAIRS.length * junk.length ** 3 * 4);
});

test("odd shapes that are known to exist read sensibly", () => {
  // Pre-1.0 cart rows: detail is JSON null. The script's restore: before and after SQL NULL.
  assert.equal(describeChange(row("cart", "undo_decision", { item_uid: N12, detail: null }), LOOKUPS).summary, "order list N12S16: supplier choice undone");
  assert.equal(describeChange(row("cart", "put_back", { item_uid: N12, detail: null }), LOOKUPS).summary, "order list N12S16: put back on this order");
  assert.equal(describeChange(row("restore", "restore", { detail: null }), LOOKUPS).summary, "restored saved decisions for every item");
  // A minimum row with nothing recorded on either side.
  assert.equal(describeChange(row("min_stock", "set_manual", { item_uid: N12 }), LOOKUPS).summary, "min stock N12S16 none (unchanged)");
  // A failed sign-in whose row lost its name: the login's name today.
  assert.equal(
    describeChange(row("session", "sign_in_failed", { changed_by: null, detail: { userId: 7, kind: "staff", reason: "wrong_secret", attempts: 1 } }), LOOKUPS).summary,
    "Failed sign-in for Darren (wrong code, 1 of 5)",
  );
  assert.equal(describeChange(row("session", "sign_in_failed", { changed_by: null, detail: [] }), LOOKUPS).summary, "Failed sign-in");
  // A login row with no snapshot: named from the id, else plainly.
  assert.equal(describeChange(row("user", "deactivate_user", { detail: { subjectUserId: 7 } }), LOOKUPS).summary, "Deactivated Darren");
  assert.equal(describeChange(row("user", "deactivate_user", { detail: null }), LOOKUPS).summary, "Deactivated a login");
  assert.equal(describeChange(row("user", "reset_secret", { detail: { subjectName: "Kim" } }), LOOKUPS).summary, "Reset Kim's code or password");
  // Ticks changed but no effective permissions recorded: said, not itemised.
  assert.equal(
    describeChange(row("user", "update_user", { before: { name: "Gwen", grants: {} }, after: { name: "Gwen", grants: { tags: true } } }), LOOKUPS).summary,
    "Gwen: permissions changed",
  );
  // A long reason is cut, not dropped.
  const long = describeChange(row("item_supplier", "rule_no_supplier", {
    item_uid: N12, before: suppliers([]), after: suppliers([], RULING), detail: { reason: "x".repeat(300) },
  }), LOOKUPS).summary;
  assert.ok(long.length < 160 && long.endsWith("…)"), long);
});

/* ---------- lines that must not say more, or less, than happened ---------- */

test("a wrong current password on Change password is never called a failed sign-in", () => {
  const typed = (detail: Record<string, unknown>) =>
    describeChange(row("session", "sign_in_failed", { changed_by: "Paul", detail: { userId: 3, kind: "admin", reason: "wrong_secret", address: "203.0.113.9", items: [], ...detail } }), LOOKUPS).summary;
  // The count is the wrong ones in that session; the person is in the Who column, so the line does not repeat the name.
  for (const n of [1, 2, 3, 4])
    assert.equal(typed({ during: "password_change", attempts: n }), `Wrong current password on Change password (${n} of 5)`);
  // The fifth ends the session, and the line says that instead of a count.
  assert.equal(typed({ during: "password_change", attempts: 5 }), "Signed out after five wrong current passwords on Change password");
  // A row with no count still says where it was typed.
  assert.equal(typed({ during: "password_change" }), "Wrong current password on Change password");
  for (const detail of [{ during: "password_change", attempts: 1 }, { during: "password_change", attempts: 5 }, { during: "password_change" }, { during: "password_change", attempts: 3, lockedNow: true }])
    assert.doesNotMatch(typed(detail), /sign-in|locked|paused|for Paul/i, JSON.stringify(detail));
  // The same wrong password at the sign-in form reads as before.
  assert.equal(typed({ attempts: 2 }), "Failed sign-in for Paul (wrong password, 2 of 5)");
  assert.equal(typed({ attempts: 5, lockedNow: true }), "Paul's login paused for 15 minutes after five wrong passwords");
  assert.equal(typed({ attempts: 2, during: "sign_in" }), "Failed sign-in for Paul (wrong password, 2 of 5)");
});

test("a sign-in says how many wrong codes it took off the count, and only when it took some off", () => {
  const signedIn = (detail: Record<string, unknown>) =>
    describeChange(row("session", "sign_in", { changed_by: "Darren", detail: { userId: 7, kind: "staff", address: "203.0.113.9", items: [], ...detail } }), LOOKUPS).summary;
  assert.equal(signedIn({ forgiven: 1 }), "Signed in (1 wrong code typed just before, on the same computer)");
  assert.equal(signedIn({ forgiven: 4 }), "Signed in (4 wrong codes typed just before, on the same computer)");
  // No such key (every sign-in that forgave nothing, and every row from before this), or a value that is not a count.
  for (const forgiven of [undefined, 0, null, -1, 1.5, "many", true, [], {}])
    assert.equal(signedIn({ forgiven }), "Signed in", JSON.stringify(forgiven));
  // An admin's 30 days and a forgiven code never meet (nothing is forgiven for an admin); if a row held both, both are said.
  assert.equal(
    signedIn({ kind: "admin", remember: true, forgiven: 2 }),
    "Signed in (staying signed in for 30 days; 2 wrong codes typed just before, on the same computer)",
  );
});

test("reactivation says a new code or password was given, on the rows that record it", () => {
  const back = (role: string | null, detail: Record<string, unknown>) =>
    describeChange(row("user", "reactivate_user", {
      before: role ? person(9, "Sam", role, { active: false }) : null, after: role ? person(9, "Sam", role) : null,
      detail: { userId: 3, subjectUserId: 9, subjectName: "Sam", items: [], ...detail },
    }), LOOKUPS).summary;
  assert.equal(back("staff", { secretReset: true }), "Reactivated Sam with a new code");
  assert.equal(back("warehouse", { secretReset: true }), "Reactivated Sam with a new code");
  assert.equal(back("admin", { secretReset: true }), "Reactivated Sam with a new password");
  // The type is read from the login's own snapshot; with none recorded the line does not guess.
  assert.equal(back(null, { secretReset: true }), "Reactivated Sam with a new code or password");
  // A row written before reactivation gave a new one (the old code came back as it was) keeps its wording.
  for (const role of ["staff", "warehouse", "admin"]) assert.equal(back(role, {}), "Reactivated Sam", role);
  for (const secretReset of [false, null, "true", 1]) assert.equal(back("staff", { secretReset }), "Reactivated Sam", JSON.stringify(secretReset));
  // Deactivating is worded as before.
  assert.equal(
    describeChange(row("user", "deactivate_user", { before: person(9, "Sam", "staff"), after: person(9, "Sam", "staff", { active: false }), detail: { subjectName: "Sam", secretReset: true } }), LOOKUPS).summary,
    "Deactivated Sam",
  );
});

test("Sync now reads as requested, whatever the row holds: nothing here knows that a sync started", () => {
  const pressed = (detail: unknown) => describeChange(row("sync", "run_sync", { detail }), LOOKUPS).summary;
  assert.equal(pressed({ mode: "full", items: [] }), "sync: Full sync requested");
  assert.equal(pressed({ mode: "incremental", items: [] }), "sync: Incremental sync requested");
  for (const detail of [null, {}, { mode: "everything" }, []]) assert.equal(pressed(detail), "sync: requested", JSON.stringify(detail));
  for (const detail of [null, {}, { mode: "full" }, { mode: "incremental" }]) assert.doesNotMatch(pressed(detail), /started/);
});

test("the replaced sign-in secret is one line from Server settings, under Sign-ins, in the default view", () => {
  const replaced = row("session", "secret_replaced", { changed_by: "server settings", detail: { items: [], release: "1.20.0", commit: "local" } });
  const made = activityRow(replaced, LOOKUPS);
  assert.equal(made.summary, "Sign-in secret replaced in the server settings: every login needs a new code or password");
  assert.deepEqual([made.who, made.whoLabel, made.group, made.groupLabel, made.action], ["server settings", "Server settings", "sign_in", "Sign-ins", "secret_replaced"]);
  assert.deepEqual([made.lines, made.noChange, made.item], [[], false, null]);
  // Only sign-ins and sign-outs are left out of the default view, so this row is in it.
  assert.doesNotMatch(activityQuery({}, 50, NZ).text, /secret_replaced/);
  // Whatever the row carries, the line is the same fixed sentence.
  for (const detail of [null, [], { sessionsEnded: 14 }])
    assert.equal(describeChange({ ...replaced, detail }, LOOKUPS).summary, made.summary, JSON.stringify(detail));
});

/* ---------- no change ---------- */

test("noChange: before and after equal and both recorded", () => {
  const same = (before: unknown, after: unknown) => noChange(row("cart", "edit_line", { before, after }));
  assert.equal(same(cart([line(HANOVA, 5)]), cart([line(HANOVA, 5)])), true);
  // jsonb does not keep key order.
  assert.equal(same({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 }), true);
  assert.equal(same([], []), true);
  assert.equal(same([1, 2], [2, 1]), false);
  assert.equal(same({ a: 1 }, { a: "1" }), false);
  // Nothing recorded on a side is not "no change": sync and restore rows, and a first write.
  assert.equal(same(null, null), false);
  assert.equal(same(undefined, undefined), false);
  assert.equal(same(null, { a: 1 }), false);
  // A re-ruling and a repeat take-off are the rows this exists for.
  const reruled = CASES.find((c) => c.summary.endsWith("already ruled that nobody supplies it"))!;
  assert.equal(activityRow(reruled.row, LOOKUPS).noChange, true);
  const again = CASES.find((c) => c.summary.endsWith("already off this order"))!;
  assert.equal(activityRow(again.row, LOOKUPS).noChange, true);
  // A re-save moves the stored timestamp, so it is not flagged; its line says "unchanged" instead.
  const resaved = CASES.find((c) => c.summary === "min stock N12S16 600 (unchanged)")!;
  assert.equal(activityRow(resaved.row, LOOKUPS).noChange, false);
});

test("noChange is never claimed where the log cannot show what changed", () => {
  // A reset code is not in the login's public fields, so both sides read the same.
  const reset = CASES.find((c) => c.summary === "Reset Gwen's code")!;
  assert.deepEqual(reset.row.before, reset.row.after);
  assert.equal(activityRow(reset.row, LOOKUPS).noChange, false);
  const files = { businessIds: ["uid-file", "uid-file2"] };
  const snap = { rows: 3101 };
  for (const [entity, action, before] of [
    ["user", "reset_secret", person(3, "Paul", "admin")],
    ["user", "bootstrap_admin", person(1, "Esperion support", "admin")],
    ["myob_connection", "connect", files],
    ["myob_connection", "set_active", files],
    ["snapshot", "take_snapshot", snap],
  ] as const)
    assert.equal(noChange(row(entity, action, { before, after: structuredClone(before) })), false, `${entity}/${action}`);
  // The same pair of equal sides on a row that does log its whole effect is "no change".
  assert.equal(noChange(row("myob_connection", "remove_connection", { before: files, after: structuredClone(files) })), true);
  assert.equal(noChange(row("user", "unlock_user", { before: person(7, "Darren", "staff"), after: person(7, "Darren", "staff") })), true);
});

/* ---------- types ---------- */

test("groups: the ten of the design, every entity in one, anything unknown under Sync & MYOB connection", () => {
  assert.deepEqual(
    ACTIVITY_GROUPS.map((g) => [g.key, g.label]),
    [
      ["sign_in", "Sign-ins"], ["logins", "Logins"], ["suppliers", "Suppliers"], ["order", "Order list"],
      ["min_stock", "Minimum stock"], ["lead_time", "Lead times"], ["tags", "Tags"], ["kits", "Kits & BOM"],
      ["counts", "Stock counts"], ["system", "Sync & MYOB connection"],
    ],
  );
  const expected: Record<string, string> = {
    session: "sign_in", user: "logins", item_supplier: "suppliers", supplier_meta: "suppliers", cart: "order",
    min_stock: "min_stock", item_lead_time: "lead_time", item_tag: "tags", kit_form: "kits", bom: "kits",
    stock_count: "counts", stocktake: "counts", snapshot: "counts", sync: "system", myob_connection: "system", restore: "system",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(KNOWN).sort(), "an entity has no group");
  for (const [entity, key] of Object.entries(expected)) assert.equal(groupOf(entity).key, key, entity);
  assert.deepEqual(groupOf("made_up"), { key: "system", label: "Sync & MYOB connection" });
  assert.deepEqual(groupOf("constructor"), { key: "system", label: "Sync & MYOB connection" });
  const all = ACTIVITY_GROUPS.flatMap((g) => g.entities);
  assert.equal(new Set(all).size, all.length, "an entity is in two groups");
});

/* ---------- who ---------- */

test("people: every login under today's name, then the fixed authors", () => {
  assert.deepEqual(peopleList([{ id: 7, name: "Darren" }, { id: 4, name: "Gwendolyn" }]), [
    { value: "u:7", label: "Darren" },
    { value: "u:4", label: "Gwendolyn" },
    { value: "dashboard", label: "Before sign-ins (shared key)" },
    { value: "supplier-rollback.mjs", label: "Esperion tool" },
    { value: "server settings", label: "Server settings" },
    { value: "(unknown)", label: "Unknown" },
  ]);
});

test("whoLabel: the login's name today, with the old one beside it after a rename; else the author as stored", () => {
  const users = LOOKUPS.users;
  assert.equal(whoLabel({ changed_by: "Paul", detail: { userId: 3 } }, users), "Paul");
  assert.equal(whoLabel({ changed_by: "Gwen", detail: { userId: 4 } }, users), "Gwendolyn (was Gwen)");
  assert.equal(whoLabel({ changed_by: "Gwendolyn", detail: { userId: 4 } }, users), "Gwendolyn");
  assert.equal(whoLabel({ changed_by: null, detail: { userId: 4 } }, users), "Gwendolyn");
  // Historic and tool rows have no login.
  assert.equal(whoLabel({ changed_by: "dashboard", detail: { release: "1.19.0", commit: "e98b230" } }, users), "Before sign-ins (shared key)");
  assert.equal(whoLabel({ changed_by: "dashboard", detail: null }, users), "Before sign-ins (shared key)");
  assert.equal(whoLabel({ changed_by: "supplier-rollback.mjs", detail: { undid: 4 } }, users), "Esperion tool");
  assert.equal(whoLabel({ changed_by: "server settings", detail: { subjectUserId: 1 } }, users), "Server settings");
  assert.equal(whoLabel({ changed_by: null, detail: { reason: "unknown_login" } }, users), "Unknown");
  assert.equal(whoLabel({ changed_by: null, detail: null }, users), "Unknown");
  // A login this copy of the database does not hold, or a detail that is not an object: the stored name.
  assert.equal(whoLabel({ changed_by: "Kim", detail: { userId: 99 } }, users), "Kim");
  assert.equal(whoLabel({ changed_by: "Kim", detail: [3] }, users), "Kim");
  assert.equal(whoLabel({ changed_by: "Kim", detail: "userId" }, users), "Kim");
  assert.equal(whoLabel({ changed_by: "Kim", detail: { userId: "3x" } }, users), "Kim");
});

/* ---------- the query string ---------- */

test("parseActivityQuery: nothing given is the default view; an empty value is no filter", () => {
  assert.deepEqual(parseActivityQuery({}), { filter: {} });
  assert.deepEqual(parseActivityQuery({ person: "", group: "", from: "", to: "", before: "", limit: "" }), { filter: {} });
  assert.deepEqual(
    parseActivityQuery({ person: "u:3", group: "min_stock", from: "2026-12-01", to: "2026-12-15", before: "761", limit: "100" }),
    { filter: { person: "u:3", group: "min_stock", from: "2026-12-01", to: "2026-12-15", before: 761, limit: 100 } },
  );
  for (const p of ["dashboard", "supplier-rollback.mjs", "server settings", "(unknown)"])
    assert.deepEqual(parseActivityQuery({ person: p }), { filter: { person: p } });
  for (const g of ACTIVITY_GROUPS) assert.deepEqual(parseActivityQuery({ group: g.key }), { filter: { group: g.key } });
  // A leap day is a date.
  assert.deepEqual(parseActivityQuery({ from: "2028-02-29" }), { filter: { from: "2028-02-29" } });
});

test("parseActivityQuery: anything that does not fit is refused with a sentence", () => {
  const refused = (q: Record<string, unknown>) => {
    const out = parseActivityQuery(q);
    assert.ok("error" in out, JSON.stringify(q));
    assert.match(out.error, /^[A-Z].*\.$/);
    return out.error;
  };
  for (const person of ["Paul", "u:", "u:0", "u:03", "u:3 OR 1=1", "u:-1", "U:3", ["u:3", "u:4"], { id: 3 }])
    assert.equal(refused({ person }), "That person isn't in the list.");
  for (const group of ["session", "Minimum stock", "toString", ["min_stock"]])
    assert.equal(refused({ group }), "That type isn't in the list.");
  for (const date of ["15/12/2026", "2026-12-15T00:00:00Z", "2026-02-30", "2026-13-01", "2026-00-10", "2026-1-5", ["2026-12-15"]]) {
    assert.equal(refused({ from: date }), "Dates must be written like 2026-12-15.");
    assert.equal(refused({ to: date }), "Dates must be written like 2026-12-15.");
  }
  for (const before of ["0", "-5", "1.5", "abc", "7; DROP TABLE platform_change_log", "9".repeat(16), ["7"]])
    assert.equal(refused({ before }), "That page position isn't valid.");
  for (const limit of ["0", "-1", "ten", "2.5", ["50"]])
    assert.equal(refused({ limit }), "The page size must be a whole number of 1 or more.");
});

/* ---------- the SQL ---------- */

/** The WHERE clause, one condition per entry. */
function conditions(text: string): string[] {
  const where = text.slice(text.indexOf("WHERE ") + 6, text.indexOf("ORDER BY"));
  return where.split(/\n\s+AND /).map((s) => s.trim());
}

test("the default view leaves sign-ins and sign-outs out, and nothing else", () => {
  const q = activityQuery({}, 50, NZ);
  assert.deepEqual(conditions(q.text), ["NOT (l.entity = 'session' AND l.action IN ('sign_in', 'sign_out'))"]);
  assert.deepEqual(q.values, [51]);
  assert.match(q.text, /^SELECT l\.id, l\.entity, l\.action, l\.item_uid, l\.before, l\.after, l\.detail, l\.changed_by, l\.changed_at\n\s+FROM platform_change_log l\n/);
  assert.match(q.text, /ORDER BY l\.id DESC\n\s+LIMIT \$1::int$/);
  // Failed sign-ins and password changes are session rows too, and stay in.
  assert.doesNotMatch(q.text, /sign_in_failed|password_changed/);
});

test("a type chosen lists that type's entities; Sign-ins lists every session row", () => {
  const signIns = activityQuery({ group: "sign_in" }, 50, NZ);
  assert.deepEqual(conditions(signIns.text), ["l.entity = ANY($1::text[])"]);
  assert.deepEqual(signIns.values, [["session"], 51]);
  assert.doesNotMatch(signIns.text, /sign_out/);

  assert.deepEqual(activityQuery({ group: "counts" }, 50, NZ).values, [["stock_count", "stocktake", "snapshot"], 51]);
  assert.deepEqual(activityQuery({ group: "suppliers" }, 50, NZ).values, [["item_supplier", "supplier_meta"], 51]);

  // The last group is everything no other group claims, so an unknown entity is findable.
  const system = activityQuery({ group: "system" }, 50, NZ);
  assert.deepEqual(conditions(system.text), ["NOT (l.entity = ANY($1::text[]))"]);
  const claimed = system.values[0] as string[];
  for (const g of ACTIVITY_GROUPS)
    for (const entity of g.entities) assert.equal(claimed.includes(entity), g.key !== "system", entity);

  // A key that is not a group (parseActivityQuery refuses it first) matches nothing rather than everything.
  assert.deepEqual(activityQuery({ group: "made_up" }, 50, NZ).values, [[], 51]);
});

test("a login is matched on the id in detail, never on its name, so a rename keeps its rows", () => {
  const q = activityQuery({ person: "u:4" }, 50, NZ);
  assert.equal(conditions(q.text)[0], "(jsonb_typeof(l.detail) = 'object' AND l.detail->>'userId' = $1::text)");
  assert.deepEqual(q.values, ["4", 51]);
  assert.doesNotMatch(q.text, /changed_by =|changed_by IS/);

  // The same login, signed "Gwen" before the rename and "Gwendolyn" after: one person, both rows.
  const old = row("item_tag", "add_tag", { item_uid: N12, changed_by: "Gwen", detail: { tag: "a", userId: 4 } });
  const now = row("item_tag", "add_tag", { item_uid: N12, changed_by: "Gwendolyn", detail: { tag: "b", userId: 4 } });
  assert.equal(activityRow(old, LOOKUPS).whoLabel, "Gwendolyn (was Gwen)");
  assert.equal(activityRow(now, LOOKUPS).whoLabel, "Gwendolyn");
  assert.deepEqual([activityRow(old, LOOKUPS).who, activityRow(now, LOOKUPS).who], ["Gwen", "Gwendolyn"]);
  assert.equal(peopleList([{ id: 4, name: "Gwendolyn" }]).filter((p) => p.value === "u:4").length, 1);
});

test("a fixed author is matched on the stored name; Unknown is the rows with none", () => {
  const dash = activityQuery({ person: "dashboard" }, 50, NZ);
  assert.equal(conditions(dash.text)[0], "l.changed_by = $1::text");
  assert.deepEqual(dash.values, ["dashboard", 51]);
  const tool = activityQuery({ person: "supplier-rollback.mjs" }, 50, NZ);
  assert.deepEqual(tool.values, ["supplier-rollback.mjs", 51]);
  const nobody = activityQuery({ person: "(unknown)" }, 50, NZ);
  assert.equal(conditions(nobody.text)[0], "l.changed_by IS NULL");
  assert.deepEqual(nobody.values, [51]);
});

test("From and To are New Zealand calendar days, both inclusive, in the zone passed in", () => {
  const q = activityQuery({ from: "2026-12-01", to: "2026-12-15", group: "order" }, 50, NZ);
  assert.deepEqual(conditions(q.text), [
    "l.entity = ANY($1::text[])",
    "l.changed_at >= ($3::date::timestamp AT TIME ZONE $2::text)",
    "l.changed_at < (($4::date + 1)::timestamp AT TIME ZONE $2::text)",
  ]);
  assert.deepEqual(q.values, [["cart"], NZ, "2026-12-01", "2026-12-15", 51]);
  const fromOnly = activityQuery({ from: "2026-12-01" }, 50, "Australia/Sydney");
  assert.deepEqual(fromOnly.values, ["Australia/Sydney", "2026-12-01", 51]);
  assert.doesNotMatch(fromOnly.text, /changed_at </);
  const toOnly = activityQuery({ to: "2026-12-15" }, 50, NZ);
  assert.deepEqual(toOnly.values, [NZ, "2026-12-15", 51]);
  assert.doesNotMatch(toOnly.text, /changed_at >=/);
});

test("paging: older than the last id shown, and one row more than the page", () => {
  const q = activityQuery({ before: 761 }, 200, NZ);
  assert.equal(conditions(q.text)[0], "l.id < $1::bigint");
  assert.deepEqual(q.values, [761, 201]);
});

test("every value from the request is bound: none of it reaches the SQL text", () => {
  const hostile = "x' OR '1'='1";
  const q = activityQuery({ person: hostile, group: hostile, from: hostile, to: hostile, before: 5, limit: 3 }, 7, hostile);
  assert.doesNotMatch(q.text, /OR '1'/);
  assert.deepEqual(q.values, [5, hostile, [], hostile, hostile, hostile, 8]);
  // One placeholder for each bound value, and nothing else is spliced in.
  const used = [...q.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(used)].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7]);
  // The source builds its SQL from fixed text and placeholders only.
  const src = readFileSync(join(ROOT, "src/insights/activity.ts"), "utf8");
  const builder = src.slice(src.indexOf("export function activityQuery("), src.indexOf("const USERS_SQL"));
  const spliced = [...builder.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1].trim());
  // `values.push(v)` is the number in "$n" itself; `zone` is one such placeholder, reused.
  for (const s of spliced)
    assert.ok(/^bind\(|^zone$|^where\.join\(|^values\.push\(v\)$/.test(s), `activityQuery splices ${s} into SQL`);
  for (const name of ["USERS_SQL", "ITEMS_SQL", "SUPPLIERS_SQL", "RECORD_SQL"]) {
    const at = src.indexOf(`const ${name} = \``);
    assert.ok(at > 0, name);
    assert.doesNotMatch(src.slice(at, src.indexOf("`;", at)), /\$\{/, name);
  }
});

/* ---------- a page, end to end, against a fake database ---------- */

type Call = { text: string; values?: unknown[] };

/** Answers the reader's four queries from arrays; the log is given newest first. */
function fakeDb(data: { log: Record<string, unknown>[]; users?: Record<string, unknown>[] }) {
  const calls: Call[] = [];
  const items = [...LOOKUPS.items].map(([uid, i]) => ({ uid, ...i }));
  const sups = [...LOOKUPS.suppliers].map(([uid, name]) => ({ uid, name }));
  const db = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (/FROM platform_change_log WHERE id = \$1/.test(text)) return { rows: data.log.filter((r) => String(r.id) === String(values?.[0])) };
      if (/FROM platform_change_log l/.test(text)) return { rows: data.log.slice(0, Number(values?.at(-1))) };
      if (/FROM platform_users/.test(text)) return { rows: data.users ?? [] };
      if (/FROM myob_items/.test(text)) return { rows: items.filter((i) => (values?.[0] as string[]).includes(i.uid)) };
      if (/FROM myob_suppliers/.test(text)) return { rows: sups.filter((s) => (values?.[0] as string[]).includes(s.uid)) };
      throw new Error(`unexpected query: ${text}`);
    },
  };
  return { db: db as never, calls };
}

/** A log row as the driver hands it over: bigint id as text, timestamptz as a Date. */
const stored = (r: ChangeRow) => ({ ...r, id: String(r.id), changed_at: new Date(r.changed_at) });

test("listActivity: rows, people, groups and the next page, with only the lookups the page needs", async () => {
  const log = [
    stored({ ...CASES[0].row, id: 812, changed_by: "Paul", detail: { minLevel: 600, ...STAMP } }),
    stored(row("session", "sign_in_failed", { id: 811, changed_by: null, detail: { kind: "staff", reason: "unknown_login", address: "203.0.113.9", items: [] } })),
    stored(row("item_supplier", "make_preferred", {
      id: 810, item_uid: BN, changed_by: "Gwen", before: suppliers([sup(STEEL, true), sup(HANOVA)]), after: suppliers([sup(STEEL), sup(HANOVA, true)]),
      detail: { supplierUid: HANOVA, patch: { isPreferred: true }, release: "1.20.0", commit: "local", userId: 4 },
    })),
    stored(row("cart", "take_off", { id: 809, item_uid: "uid-gone", changed_by: "dashboard", before: cart([]), after: cart([], { takenOff: true }), detail: null })),
  ];
  const users = [{ id: "7", name: "Darren" }, { id: "4", name: "Gwendolyn" }, { id: "3", name: "Paul" }];
  const { db, calls } = fakeDb({ log, users });

  const page = await listActivity({ limit: 3 }, db);

  assert.deepEqual(page.rows, [
    {
      id: 812, at: "2026-12-15T21:42:10.000Z", who: "Paul", whoLabel: "Paul",
      group: "min_stock", groupLabel: "Minimum stock", action: "set_manual",
      summary: "min stock N12S16 500 → 600", lines: [], noChange: false,
      item: { uid: N12, number: "N12S16", name: "Nut M12 316" },
    },
    {
      id: 811, at: "2026-12-15T21:42:10.000Z", who: null, whoLabel: "Unknown",
      group: "sign_in", groupLabel: "Sign-ins", action: "sign_in_failed",
      summary: "Failed sign-in (no such login)", lines: [], noChange: false, item: null,
    },
    {
      id: 810, at: "2026-12-15T21:42:10.000Z", who: "Gwen", whoLabel: "Gwendolyn (was Gwen)",
      group: "suppliers", groupLabel: "Suppliers", action: "make_preferred",
      summary: "preferred supplier BN1665G STEEL & TUBE → HANOVA INTERNATIONAL LTD", lines: [], noChange: false,
      item: { uid: BN, number: "BN1665G", name: "Bolt & nut 16x65 galv" },
    },
  ]);
  // The page was full and a fourth row exists: the next page starts below the last one shown.
  assert.equal(page.nextBefore, 810);
  assert.deepEqual(page.people.slice(0, 3), [{ value: "u:7", label: "Darren" }, { value: "u:4", label: "Gwendolyn" }, { value: "u:3", label: "Paul" }]);
  assert.equal(page.people.length, 3 + 4);
  assert.deepEqual(page.groups, ACTIVITY_GROUPS.map((g) => ({ key: g.key, label: g.label })));
  // The raw snapshots never leave the server in a list.
  for (const r of page.rows) for (const k of ["before", "after", "detail", "entity"]) assert.ok(!(k in r), k);

  const logCall = calls.find((c) => /FROM platform_change_log l/.test(c.text))!;
  assert.deepEqual(logCall.values, [4], "one row more than the page");
  const itemCall = calls.find((c) => /FROM myob_items/.test(c.text))!;
  assert.deepEqual([...(itemCall.values![0] as string[])].sort(), [BN, N12].sort());
  const supplierCall = calls.find((c) => /FROM myob_suppliers/.test(c.text))!;
  assert.deepEqual([...(supplierCall.values![0] as string[])].sort(), [HANOVA, STEEL].sort());
  assert.match(itemCall.text, /WHERE uid = ANY\(\$1::text\[\]\)/);
  assert.match(supplierCall.text, /WHERE uid = ANY\(\$1::text\[\]\)/);
  assert.equal(calls.length, 4);

  // The last page: no row beyond it, an item the mirror does not hold, and a JSON null detail.
  const last = await listActivity({ before: 810, limit: 3 }, fakeDb({ log: log.slice(3), users }).db);
  assert.equal(last.nextBefore, null);
  assert.deepEqual(last.rows.map((r) => [r.id, r.whoLabel, r.summary, r.item]), [
    [809, "Before sign-ins (shared key)", "order list uid-gone: taken off this order", { uid: "uid-gone", number: null, name: null }],
  ]);
});

test("listActivity: 50 a page unless asked, never more than 200, and no lookup query when nothing needs naming", async () => {
  const signIns = Array.from({ length: 5 }, (_, i) => stored(row("session", "sign_in", { id: 500 - i, detail: { userId: 3, kind: "admin", items: [] } })));
  const byDefault = fakeDb({ log: signIns });
  const page = await listActivity({ group: "sign_in" }, byDefault.db);
  assert.equal(byDefault.calls.find((c) => /platform_change_log l/.test(c.text))!.values!.at(-1), DEFAULT_LIMIT + 1);
  assert.equal(page.rows.length, 5);
  assert.equal(page.nextBefore, null);
  // No login in this copy: the stored name stands.
  assert.deepEqual([...new Set(page.rows.map((r) => r.whoLabel))], ["Paul"]);
  assert.equal(byDefault.calls.length, 2, "no item or supplier query for a page that names neither");

  const huge = fakeDb({ log: signIns });
  await listActivity({ limit: 100000 }, huge.db);
  assert.equal(huge.calls.find((c) => /platform_change_log l/.test(c.text))!.values!.at(-1), MAX_LIMIT + 1);

  // Exactly a page's worth with nothing after it is the last page.
  const exact = await listActivity({ limit: 5 }, fakeDb({ log: signIns }).db);
  assert.equal(exact.rows.length, 5);
  assert.equal(exact.nextBefore, null);
  const more = await listActivity({ limit: 4 }, fakeDb({ log: signIns }).db);
  assert.equal(more.rows.length, 4);
  assert.equal(more.nextBefore, 497);
});

test("activityRecord: the row exactly as stored, or null when there is none", async () => {
  const kept = row("min_stock", "set_manual", { id: 812, item_uid: N12, before: [min(N12, 500)], after: [min(N12, 600)], detail: { minLevel: 600, ...STAMP } });
  const bare = row("restore", "restore", { id: 40, changed_by: "supplier-rollback.mjs", detail: null });
  const { db, calls } = fakeDb({ log: [stored(kept), stored(bare)] });

  assert.deepEqual(await activityRecord(812, db), {
    id: 812, at: "2026-12-15T21:42:10.000Z", who: "Paul", entity: "min_stock", action: "set_manual", itemUid: N12,
    before: [min(N12, 500)], after: [min(N12, 600)], detail: { minLevel: 600, ...STAMP },
  });
  assert.deepEqual(calls[0].values, [812]);
  assert.match(calls[0].text, /WHERE id = \$1::bigint$/);
  assert.deepEqual(await activityRecord(40, db), {
    id: 40, at: "2026-12-15T21:42:10.000Z", who: "supplier-rollback.mjs", entity: "restore", action: "restore", itemUid: null,
    before: null, after: null, detail: null,
  });
  assert.equal(await activityRecord(999, db), null);
});

/* ---------- the routes, as written ---------- */

test("both routes are admin only and registered through asyncRoute; a fault's own text never goes out", () => {
  const src = readFileSync(join(ROOT, "src/routes/activity.ts"), "utf8");
  const routes = src.split("\n").filter((l) => /^activityRouter\.\w+\(/.test(l));
  assert.deepEqual(routes, [
    'activityRouter.get("/", can("admin"), asyncRoute(async (req: Request, res: Response) => {',
    'activityRouter.get("/:id", can("admin"), asyncRoute(async (req: Request, res: Response) => {',
  ]);
  assert.match(src, /^import \{ asyncRoute, can \} from "\.\.\/auth\/middleware\.js";$/m);
  assert.match(src, /^export const activityRouter = Router\(\);$/m);
  // index.ts mounts the session and stale-tab checks for all of /api/admin; this router adds none.
  assert.doesNotMatch(src, /activityRouter\.use\(/);
  assert.doesNotMatch(src, /\.message\b|String\(err\)|\$\{err\}/);
  assert.match(src, /res\.status\(500\)\.json\(\{ error: "Something went wrong\. Try again\." \}\)/);
  // The reader itself answers no request and reads no environment of its own.
  const reader = readFileSync(join(ROOT, "src/insights/activity.ts"), "utf8");
  assert.doesNotMatch(reader, /process\.env|express/);
});
