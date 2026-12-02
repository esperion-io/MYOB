import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { config } from "../config.js";
import { getPool } from "../db.js";

/**
 * The Activity page's reader (1.20): who changed what, and when.
 *
 * platform_change_log has held the state before and after every supplier and
 * cart change since it was added, and every lead time and minimum since 1.1.
 * Until now its only reader was scripts/supplier-rollback.mjs: rows of JSON
 * keyed by uids, signed "dashboard" or by the script. From 1.20 each row names
 * the person who made it, and Allied's admins read the log themselves. What they
 * need from a row is one line, "min stock N12S16 500 → 600", not two
 * snapshots to compare by eye. This file turns the one into the other.
 *
 * The wording is built here, on the server, by a pure function:
 *
 *   - it is tested once, against every kind of row the app and the rollback
 *     script write, instead of being re-derived in the browser;
 *   - a page of the list never carries the raw snapshots. "Start again" logs
 *     the whole cart and a bulk minimum logs every item in the view; the raw
 *     record is fetched one at a time, when someone asks for it;
 *   - a uid never reaches the screen while a number or a name is known. The
 *     lookups a page needs are found by running the same wording code against
 *     a recorder first, so the two cannot disagree about what a line names.
 *
 * The log is older than any of its readers. Rows written before 1.0 hold a
 * JSON null where later ones hold an object, the script's restore rows leave
 * before and after as SQL NULL, and a release that has been rolled back may
 * have left kinds of row this code has never heard of. Every reader below
 * takes "not what I expected" as "nothing recorded", and a row nobody can
 * describe is listed by its entity and action rather than dropped.
 */

type Db = Pick<pg.Pool, "query">;
type Fields = Record<string, unknown>;

/** One platform_change_log row, as stored. */
export interface ChangeRow {
  id: number;
  entity: string;
  action: string;
  item_uid: string | null;
  /** JSON null and SQL NULL both arrive as null: nothing recorded on that side. */
  before: unknown;
  after: unknown;
  detail: unknown;
  changed_by: string | null;
  changed_at: Date | string;
}

/** What a page of rows needs to name things in plain words. */
export interface ActivityLookups {
  /** Item uid → its MYOB number and name. */
  items: Map<string, { number: string | null; name: string | null }>;
  /** Supplier uid → name. */
  suppliers: Map<string, string | null>;
  /** Login id → the name it has today. */
  users: Map<number, string>;
}

export interface Described {
  summary: string;
  /** For a change to many items at once: one plain line each, capped. */
  lines: string[];
}

/* ---------- reading a logged value without trusting its shape ---------- */

const rec = (v: unknown): Fields =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Rows of a logged array by one of their columns; anything else in it is skipped. */
function keyed(v: unknown, column: string): Map<string, Fields> {
  const out = new Map<string, Fields>();
  for (const entry of list(v)) {
    const row = rec(entry);
    const key = text(row[column]);
    if (key) out.set(key, row);
  }
  return out;
}

/* ---------- the words ---------- */

/** A quantity as the rest of the server prints one: plain digits, no separators. */
const plain = (n: number): string => String(Math.round(n * 100) / 100);
const qty = (v: unknown, none = "none"): string => {
  const n = num(v);
  return n == null ? none : plain(n);
};
const count = (n: number, one: string, many: string): string => `${plain(n)} ${n === 1 ? one : many}`;
const days = (v: unknown, none: string): string => {
  const n = num(v);
  return n == null ? none : count(n, "day", "days");
};
const possessive = (name: string): string => `${name}'s`;
const quoted = (s: string): string => `"${s}"`;
const clip = (s: string, max = 80): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Old and new, the way the acceptance line reads: "500 → 600". A save that
 * left the figure where it was says so instead of printing "500 → 500": the
 * stored row still moved (its timestamp did), so such a row is not flagged
 * noChange, and without this it would read as a change.
 */
const arrow = (before: string, after: string): string =>
  before === after ? `${after} (unchanged)` : `${before} → ${after}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-15" as "15 Dec 2026". Taken from the text, never through a Date, so no zone can move it. */
function plainDate(v: unknown): string | null {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null;
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

function noteChange(word: string, before: unknown, after: unknown): string | null {
  const b = text(before);
  const a = text(after);
  if (b === a) return null;
  return `${word} ${!b ? "added" : !a ? "removed" : "changed"}`;
}

/** How many extra lines one row may carry. The last says how many were left out. */
export const MAX_LINES = 20;

function capped<T>(entries: T[], line: (entry: T) => string): string[] {
  if (entries.length <= MAX_LINES) return entries.map(line);
  const shown = entries.slice(0, MAX_LINES - 1).map(line);
  return [...shown, `and ${plain(entries.length - shown.length)} more`];
}

/**
 * How a line names an item, a supplier or a login. Two of these exist: one
 * reads the page's lookups, the other only notes what was asked for (see
 * lookupsNeeded), so the lookups fetched are exactly the ones the words use.
 */
interface Names {
  item(uid: unknown): string;
  supplier(uid: unknown): string;
  user(id: unknown): string | null;
}

/** The cart's bucket for an item nobody is known to supply (cart.ts NO_SUPPLIER). */
const NO_SUPPLIER_UID = "none";

function namesFrom(lookups: ActivityLookups): Names {
  return {
    item(uid) {
      const u = text(uid);
      return u ? text(lookups.items.get(u)?.number) ?? u : "(unknown item)";
    },
    supplier(uid) {
      const u = text(uid);
      if (!u) return "(unknown supplier)";
      if (u === NO_SUPPLIER_UID) return "No known supplier";
      return text(lookups.suppliers.get(u)) ?? u;
    },
    user(id) {
      const n = num(id);
      return n == null ? null : lookups.users.get(n) ?? null;
    },
  };
}

/* ---------- minimums and lead times: rows of {item_uid, figure} ---------- */

/** The items a minimum or lead-time row covers: its own, else detail.items, else whatever it logged. */
function itemsTouched(row: ChangeRow, before: Map<string, Fields>, after: Map<string, Fields>): string[] {
  if (row.item_uid) return [row.item_uid];
  const listed = list(rec(row.detail).items).filter((u): u is string => typeof u === "string");
  return listed.length ? listed : [...new Set([...before.keys(), ...after.keys()])];
}

function describeMinStock(row: ChangeRow, names: Names): Described | string | null {
  const before = keyed(row.before, "item_uid");
  const after = keyed(row.after, "item_uid");
  const level = (side: Map<string, Fields>, uid: string) => qty(side.get(uid)?.min_level);
  const uids = itemsTouched(row, before, after);
  const months = num(rec(row.detail).windowMonths) ?? num(after.get(uids[0] ?? "")?.window_months);

  if (row.item_uid) {
    const figure = `min stock ${names.item(row.item_uid)} ${arrow(level(before, row.item_uid), level(after, row.item_uid))}`;
    switch (row.action) {
      case "set_manual":
      case "clear":
        return figure;
      case "apply_window":
      case "apply_window_to_view":
        return months == null ? figure : `${figure} (${plain(months)}-month figure)`;
      case "recalculate":
        return `${figure} (recalculated)`;
      case "refresh_after_lead_time":
        return `${figure} (after a lead time change)`;
      default:
        return null;
    }
  }

  const n = count(uids.length, "item", "items");
  const changed = uids.filter((u) => level(before, u) !== level(after, u));
  let summary: string;
  switch (row.action) {
    case "apply_window_to_view":
      summary = `min stock: ${months == null ? "a window figure" : `${plain(months)}-month figure`} applied to ${n}`;
      if (changed.length < uids.length) summary += `, ${plain(changed.length)} changed`;
      break;
    case "recalculate":
      summary = `min stock: ${n} recalculated`;
      break;
    case "refresh_after_lead_time":
      summary = `min stock: ${n} re-worked after a lead time change`;
      break;
    default:
      return null;
  }
  return { summary, lines: capped(changed, (u) => `${names.item(u)} ${arrow(level(before, u), level(after, u))}`) };
}

function describeItemLeadTime(row: ChangeRow, names: Names): Described | string | null {
  const before = keyed(row.before, "item_uid");
  const after = keyed(row.after, "item_uid");
  // No row for the item means the supplier's lead time applies, not "none".
  const lead = (side: Map<string, Fields>, uid: string) => days(side.get(uid)?.lead_time_days, "supplier's figure");
  const known = ["set_lead_time", "clear_lead_time", "apply_lead_time_to_view", "clear_lead_time_in_view"];
  if (!known.includes(row.action)) return null;

  if (row.item_uid)
    return `lead time ${names.item(row.item_uid)} ${arrow(lead(before, row.item_uid), lead(after, row.item_uid))}`;

  const uids = itemsTouched(row, before, after);
  const n = count(uids.length, "item", "items");
  const figure = days(rec(row.detail).leadTimeDays, "");
  let summary: string;
  switch (row.action) {
    case "apply_lead_time_to_view":
      summary = figure ? `lead time: ${figure} set on ${n}` : `lead time: set on ${n}`;
      break;
    case "clear_lead_time_in_view":
      summary = `lead time: cleared on ${n} (back to each supplier's figure)`;
      break;
    default:
      return null;
  }
  return { summary, lines: capped(uids, (u) => `${names.item(u)} ${arrow(lead(before, u), lead(after, u))}`) };
}

/* ---------- suppliers ---------- */

/** What changed on one platform_supplier_meta row, in words. */
function supplierMetaChanges(before: Fields, after: Fields): string[] {
  const out: string[] = [];
  const lead = (r: Fields) => days(r.lead_time_days, "not set");
  // A supplier with no region of its own shows the one worked out from its address.
  const region = (r: Fields) => text(r.region) ?? "auto";
  if (lead(before) !== lead(after)) out.push(`lead time ${arrow(lead(before), lead(after))}`);
  if (region(before) !== region(after)) out.push(`region ${arrow(region(before), region(after))}`);
  const notes = noteChange("notes", before.notes, after.notes);
  if (notes) out.push(notes);
  return out;
}

function describeSupplierMeta(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  switch (row.action) {
    case "set_supplier_meta": {
      const before = rec(row.before);
      const after = rec(row.after);
      const uid = detail.supplierUid ?? after.supplier_uid ?? before.supplier_uid;
      const changes = supplierMetaChanges(before, after);
      return `supplier ${names.supplier(uid)}: ${changes.length ? changes.join(", ") : "saved with no change"}`;
    }
    case "apply_regions": {
      const before = keyed(row.before, "supplier_uid");
      const after = keyed(row.after, "supplier_uid");
      const uids = [...after.keys()];
      const n = num(detail.suppliers) ?? uids.length;
      return {
        summary: `supplier regions: suggested regions applied to ${count(n, "supplier", "suppliers")}`,
        lines: capped(uids, (u) => {
          const changes = supplierMetaChanges(before.get(u) ?? {}, after.get(u) ?? {});
          return `${names.supplier(u)}: ${changes.length ? changes.join(", ") : "no change"}`;
        }),
      };
    }
    default:
      return null;
  }
}

/** An item's logged supplier state (changeLog.ts SupplierState), read loosely. */
function supplierState(v: unknown) {
  const state = rec(v);
  const rows = list(state.suppliers).map(rec);
  return {
    recorded: v != null,
    ruled: state.ruledNone != null,
    preferred: text(rows.find((r) => r.is_preferred === true)?.supplier_uid),
    row: (uid: string | null): Fields | undefined => (uid ? rows.find((r) => r.supplier_uid === uid) : undefined),
  };
}

function describeItemSupplier(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  const before = supplierState(row.before);
  const after = supplierState(row.after);
  const item = names.item(row.item_uid);
  const uid = text(detail.supplierUid);

  switch (row.action) {
    case "set_supplier": {
      const was = before.row(uid);
      const now = after.row(uid);
      const head = `supplier for ${item}: ${names.supplier(uid)}`;
      if (!was && now) return `${head} added`;
      const changes: string[] = [];
      if (was?.is_preferred === true && now?.is_preferred !== true) changes.push("no longer preferred");
      const ref = (r: Fields | undefined) => text(r?.supplier_item_number) ?? "none";
      if (ref(was) !== ref(now)) changes.push(`their item number ${arrow(ref(was), ref(now))}`);
      const notes = noteChange("notes", was?.notes, now?.notes);
      if (notes) changes.push(notes);
      return changes.length ? `${head}, ${changes.join(", ")}` : `${head} saved with no change`;
    }
    case "make_preferred": {
      // Making a supplier preferred also lifts a "nobody supplies it" ruling.
      const old = before.ruled ? "no supplier (ruled)" : before.preferred ? names.supplier(before.preferred) : "none";
      const chosen = after.preferred ?? uid;
      const line = `preferred supplier ${item} ${arrow(old, chosen ? names.supplier(chosen) : "none")}`;
      return !before.row(uid) && after.row(uid) ? `${line} (newly added)` : line;
    }
    case "remove_supplier": {
      const was = before.row(uid);
      if (before.recorded && !was) return `supplier for ${item}: ${names.supplier(uid)} was not on file`;
      return `supplier for ${item}: ${names.supplier(uid)} removed${was?.is_preferred === true ? " (it was the preferred supplier)" : ""}`;
    }
    case "rule_no_supplier": {
      // Ruling an item that is already ruled keeps the first ruling and changes nothing.
      if (before.ruled) return `supplier for ${item}: already ruled that nobody supplies it`;
      const notes: string[] = [];
      if (before.preferred) notes.push(`was ${names.supplier(before.preferred)}`);
      const reason = text(detail.reason) ?? text(rec(rec(row.after).ruledNone).reason);
      if (reason) notes.push(`reason: ${clip(reason.trim())}`);
      return `supplier for ${item}: ruled that nobody supplies it${notes.length ? ` (${notes.join("; ")})` : ""}`;
    }
    case "lift_no_supplier": {
      if (before.recorded && !before.ruled) return `supplier for ${item}: no ruling to lift`;
      const back = text(detail.restoredPreferred);
      return `supplier for ${item}: no-supplier ruling lifted${back ? `, ${names.supplier(back)} preferred again` : ""}`;
    }
    case "apply_suggestions": {
      const inserted = list(detail.inserted).map(rec).filter((r) => text(r.item_uid) && text(r.supplier_uid));
      if (!inserted.length) return "suppliers: suggestions from purchase history applied, nothing new to add";
      const items = new Set(inserted.map((r) => r.item_uid));
      return {
        summary: `suppliers: suggestions from purchase history added ${count(inserted.length, "supplier", "suppliers")} across ${count(items.size, "item", "items")}`,
        lines: capped(
          inserted,
          (r) => `${names.item(r.item_uid)}: ${names.supplier(r.supplier_uid)}${r.is_preferred === true ? " (preferred)" : ""}`,
        ),
      };
    }
    case "undo_change":
      return undone(detail, row.item_uid ? `suppliers for ${item}` : "suppliers");
    default:
      return null;
  }
}

/** The rollback script's undo: `detail.undid` is the number of the change it put back. */
function undone(detail: Fields, what: string): string {
  const id = num(detail.undid);
  return id == null ? `${what} put back by an undo` : `undid change #${plain(id)}: ${what} put back`;
}

/* ---------- the Order list ---------- */

/** One item's logged cart state (changeLog.ts CartState), read loosely. */
function cartState(v: unknown) {
  const state = rec(v);
  const rows = list(state.rows).map(rec);
  return {
    recorded: v != null,
    off: state.takenOff === true,
    struck: rows.filter((r) => r.state === "removed").length,
    row: (uid: string | null): Fields | undefined => (uid ? rows.find((r) => r.supplier_uid === uid) : undefined),
    split: rows.filter((r) => r.state === "split"),
  };
}

function describeCart(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  const before = cartState(row.before);
  const after = cartState(row.after);
  const item = names.item(row.item_uid);
  // A line with no saved quantity shows the suggested one.
  const lineQty = (r: Fields | undefined) => qty(r?.qty, "suggested");
  const withQty = (r: Fields | undefined) => (num(r?.qty) == null ? "" : `, quantity ${qty(r?.qty)}`);

  switch (row.action) {
    case "edit_line": {
      const uid = text(detail.supplierUid);
      const was = before.row(uid);
      const now = after.row(uid);
      const note = noteChange("note", was?.note, now?.note);
      const parts = lineQty(was) !== lineQty(now) || !note ? [`quantity ${arrow(lineQty(was), lineQty(now))}`] : [];
      if (note) parts.push(note);
      return `order list ${item}, ${names.supplier(uid)}: ${parts.join(", ")}`;
    }
    case "remove_line":
      // Striking the last part of a split takes the whole item off instead (cart.ts setCartLine).
      if (after.off && !before.off) return `order list ${item}: taken off this order`;
      return `order list ${item}, ${names.supplier(detail.supplierUid)}: taken off this supplier's order`;
    case "select_supplier": {
      const uid = text(detail.supplierUid);
      return `order list ${item}: ${names.supplier(uid)} chosen as the supplier${withQty(after.row(uid))}`;
    }
    case "split": {
      const asked = list(detail.parts).map(rec).map((p) => ({ uid: p.supplierUid, qty: p.qty }));
      const parts = asked.length ? asked : after.split.map((r) => ({ uid: r.supplier_uid, qty: r.qty }));
      if (!parts.length) return `order list ${item}: split between suppliers`;
      return `order list ${item}: split ${parts.map((p) => `${names.supplier(p.uid)} ${qty(p.qty, "suggested")}`).join(", ")}`;
    }
    case "take_off":
      return `order list ${item}: ${before.off ? "already off this order" : "taken off this order"}`;
    case "put_back": {
      // An older release took an item off by striking each line; putting it back clears those.
      const nothing = before.recorded && after.recorded && !before.off && before.struck <= after.struck;
      return `order list ${item}: ${nothing ? "nothing to put back" : "put back on this order"}`;
    }
    case "use_preferred": {
      const uid = text(detail.preferredSupplierUid);
      return `order list ${item}: moved to the preferred supplier ${names.supplier(uid)}${withQty(after.row(uid))}`;
    }
    case "keep_pick":
      return `order list ${item}: earlier pick kept over the preferred supplier ${names.supplier(detail.preferredSupplierUid)}`;
    case "undo_decision":
      return `order list ${item}: supplier choice undone`;
    case "reset_cart": {
      const was = rec(row.before);
      const items = new Set<string>();
      for (const r of [...list(was.rows), ...list(was.acks)]) {
        const uid = text(rec(r).item_uid);
        if (uid) items.add(uid);
      }
      for (const u of list(was.takenOff)) if (typeof u === "string") items.add(u);
      return `order list: started again, saved choices cleared on ${count(items.size, "item", "items")}`;
    }
    case "undo_change":
      return undone(detail, row.item_uid ? `order list choices for ${item}` : "the whole order list");
    case "prepare_main_rollback":
      return `order list ${item}: struck off line by line, ready for a change back to the previous version`;
    default:
      return null;
  }
}

/** The rollback script's restore from a backup: no before or after, only what it covered. */
function describeRestore(row: ChangeRow, names: Names): Described | string | null {
  if (row.action !== "restore") return null;
  const detail = rec(row.detail);
  const scope =
    detail.scope === "suppliers" ? "suppliers"
    : detail.scope === "cart" ? "the order list"
    : detail.scope === "all" ? "suppliers and the order list"
    : "saved decisions";
  const from = text(detail.from);
  // `items: null` is the script's "every item"; a list is the --items it was given.
  const items = Array.isArray(detail.items) ? detail.items.filter((u): u is string => typeof u === "string") : null;
  return {
    summary: `restored ${scope}${from ? ` from backup ${from}` : ""} for ${items ? count(items.length, "item", "items") : "every item"}`,
    lines: capped(items ?? [], (u) => names.item(u)),
  };
}

/* ---------- tags, kits and BOM ---------- */

function describeItemTag(row: ChangeRow, names: Names): Described | string | null {
  if (row.action !== "add_tag" && row.action !== "remove_tag") return null;
  const adding = row.action === "add_tag";
  const item = names.item(row.item_uid);
  const tags = (v: unknown) => list(v).filter((t): t is string => typeof t === "string");
  const had = tags(row.before);
  const has = tags(row.after);
  const tag =
    text(rec(row.detail).tag) ??
    (adding ? has.find((t) => !had.includes(t)) : had.find((t) => !has.includes(t)));
  if (!tag) return `tags changed on ${item}`;
  return adding ? `tag ${quoted(tag)} added to ${item}` : `tag ${quoted(tag)} removed from ${item}`;
}

/** The two forms, in the words the item page uses. */
const kitFormLabel = (v: unknown): string | null =>
  v === "made_here" ? "Made here" : v === "buy_allowed" ? "Bought complete" : text(v);

function describeKitForm(row: ChangeRow, names: Names): Described | string | null {
  const item = names.item(row.item_uid);
  const was = kitFormLabel(rec(row.before).form);
  const now = kitFormLabel(rec(row.after).form) ?? kitFormLabel(rec(row.detail).form);
  switch (row.action) {
    case "set_kit_form":
      if (!now) return `kit ${item}: form set by hand`;
      // No row before means the form was the one read from Allied's purchase bills.
      return was ? `kit ${item}: set by hand, ${arrow(was, now)}` : `kit ${item}: set by hand to ${now}`;
    case "clear_kit_form":
      return `kit ${item}: back to what the purchase bills say${was ? ` (was ${was})` : ""}`;
    default:
      return null;
  }
}

function describeBom(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  switch (row.action) {
    case "add_bom":
    case "remove_bom": {
      const before = rec(row.before);
      const after = rec(row.after);
      const head = `BOM ${names.item(row.item_uid)}: ${names.item(detail.componentUid ?? after.component_uid ?? before.component_uid)}`;
      if (row.action === "remove_bom") return row.before == null ? `${head} was not in it` : `${head} removed`;
      if (row.before != null) return `${head} ${arrow(qty(before.qty_per), qty(after.qty_per))} per unit`;
      return num(after.qty_per) == null ? `${head} added` : `${head} added, ${qty(after.qty_per)} per unit`;
    }
    case "import_bom": {
      const pair = (r: Fields) => `${text(r.parent_uid) ?? ""}\n${text(r.component_uid) ?? ""}`;
      const before = new Map(list(row.before).map(rec).map((r) => [pair(r), r]));
      const after = list(row.after).map(rec).filter((r) => text(r.parent_uid) && text(r.component_uid));
      const changed = after.filter((r) => qty(before.get(pair(r))?.qty_per) !== qty(r.qty_per));
      const rows = num(detail.rows) ?? after.length;
      const parents = list(detail.items).length || new Set(after.map((r) => r.parent_uid)).size;
      return {
        summary: `BOM import: ${count(rows, "row", "rows")} across ${count(parents, "product", "products")}`,
        lines: capped(changed, (r) => {
          const was = before.get(pair(r));
          const figure = was ? arrow(qty(was.qty_per), qty(r.qty_per)) : qty(r.qty_per);
          return `${names.item(r.parent_uid)}: ${names.item(r.component_uid)} ${figure} per unit`;
        }),
      };
    }
    default:
      return null;
  }
}

/* ---------- stock counts ---------- */

function describeStockCount(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  // The date as it was typed. A logged row's own date has been through a Date and may have shifted a day.
  const date = plainDate(detail.countDate);
  const dated = date ? ` for ${date}` : "";
  switch (row.action) {
    case "record_count": {
      const item = names.item(row.item_uid);
      const counted = qty(rec(row.after).counted_qty);
      if (row.before == null) return `stock count ${item}: ${counted} counted${dated}`;
      return `stock count ${item}: ${arrow(qty(rec(row.before).counted_qty), counted)}${dated}`;
    }
    case "import_counts": {
      const before = keyed(row.before, "item_uid");
      const after = keyed(row.after, "item_uid");
      const uids = [...after.keys()];
      const written = num(detail.written) ?? uids.length;
      return {
        summary: `stock counts: import${dated} recorded ${count(written, "item", "items")}`,
        lines: capped(uids, (u) => {
          const counted = qty(after.get(u)?.counted_qty);
          return `${names.item(u)} ${before.has(u) ? arrow(qty(before.get(u)?.counted_qty), counted) : counted}`;
        }),
      };
    }
    default:
      return null;
  }
}

function describeStocktake(row: ChangeRow): Described | string | null {
  if (row.action !== "confirm_stocktake") return null;
  const flag = rec(row.detail).isStocktake;
  const ruled = typeof flag === "boolean" ? flag : rec(rec(row.after).confirmation).is_stocktake;
  // One decision can add or remove the count rows of every item on that adjustment.
  const was = num(rec(row.before).counts);
  const now = num(rec(row.after).counts);
  const moved = was == null || now == null ? 0 : now - was;
  if (ruled === true)
    return `stocktake: a MYOB adjustment confirmed as a physical count${moved > 0 ? ` (${count(moved, "item count", "item counts")} added)` : ""}`;
  if (ruled === false)
    return `stocktake: a MYOB adjustment ruled not a physical count${moved < 0 ? ` (${count(-moved, "item count", "item counts")} removed)` : ""}`;
  return "stocktake: a decision recorded on a MYOB adjustment";
}

function describeSnapshot(row: ChangeRow): Described | string | null {
  if (row.action !== "take_snapshot") return null;
  const detail = rec(row.detail);
  const date = plainDate(detail.date);
  const rows = num(rec(row.after).rows);
  const replaced = detail.overwrite === true && (num(rec(row.before).rows) ?? 0) > 0;
  return `snapshot: stock positions saved${date ? ` for ${date}` : ""}${rows == null ? "" : `, ${count(rows, "item", "items")}`}${replaced ? " (replaced the earlier snapshot)" : ""}`;
}

/* ---------- sync and the MYOB connection ---------- */

function describeSync(row: ChangeRow): Described | string | null {
  if (row.action !== "run_sync") return null;
  // The two buttons on Data & Sync. "requested", not "started": the row is
  // written when the button is pressed, and the sync it asks for can still be
  // refused (one already running, no company file connected).
  const mode = rec(row.detail).mode;
  return mode === "full" ? "sync: Full sync requested" : mode === "incremental" ? "sync: Incremental sync requested" : "sync: requested";
}

function describeMyobConnection(row: ChangeRow): Described | string | null {
  // A company file is known here only by MYOB's id for it, which means nothing on screen.
  switch (row.action) {
    case "connect":
      return "MYOB: company file connected";
    case "set_active":
      return "MYOB: active company file changed";
    case "remove_connection":
      return "MYOB: a company file connection removed";
    case "disconnect_all": {
      const n = list(rec(row.before).businessIds).length;
      return `MYOB: disconnected${n ? ` (${count(n, "company file", "company files")})` : ""}`;
    }
    default:
      return null;
  }
}

/* ---------- sign-ins and logins ---------- */

/** Wrong codes or passwords before a login locks: MAX_WRONG in auth/signIn.ts, which the lines also spell out as "five". */
const ATTEMPT_LIMIT = 5;

function failedSignIn(detail: Fields, name: string | null): string {
  /*
   * Not a sign-in at all: someone already signed in mistyped their current
   * password on Change password. It is logged as a failed sign-in row with
   * `during`, and must not read as somebody trying to get into the login.
   * `attempts` here counts the wrong ones in that session; the fifth ends it.
   * The person is in the Who column.
   */
  if (detail.during === "password_change") {
    const attempts = num(detail.attempts);
    if (attempts != null && attempts >= ATTEMPT_LIMIT) return "Signed out after five wrong current passwords on Change password";
    return `Wrong current password on Change password${attempts == null ? "" : ` (${plain(attempts)} of ${ATTEMPT_LIMIT})`}`;
  }
  const secret = detail.kind === "admin" ? "password" : "code";
  const who = name ? ` for ${name}` : "";
  switch (detail.reason) {
    case "wrong_secret": {
      if (detail.lockedNow === true) {
        const login = name ? `${possessive(name)} login` : "A login";
        return secret === "code"
          ? `${login} locked after five wrong codes`
          : `${login} paused for 15 minutes after five wrong passwords`;
      }
      const attempts = num(detail.attempts);
      return `Failed sign-in${who} (wrong ${secret}${attempts == null ? "" : `, ${plain(attempts)} of ${ATTEMPT_LIMIT}`})`;
    }
    case "locked":
      return `Failed sign-in${who} (login is locked)`;
    case "inactive":
      return `Failed sign-in${who} (login is deactivated)`;
    case "unknown_login":
      return "Failed sign-in (no such login)";
    case "many": {
      // One row standing for the failures past the flood limit, which are counted but not logged.
      const n = num(detail.count);
      const many = n == null ? "More failed sign-ins" : count(n, "more failed sign-in", "more failed sign-ins");
      return `${many} not listed one by one (no such login, or a login already locked or deactivated)`;
    }
    default:
      return `Failed sign-in${who}`;
  }
}

function describeSession(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  switch (row.action) {
    case "sign_in": {
      const notes: string[] = [];
      if (detail.remember === true) notes.push("staying signed in for 30 days");
      // Wrong codes this sign-in took off the login's count (the person's own typos, by the
      // rule in auth/signIn.ts). They are no longer on the count, so this line is where they show.
      const forgiven = num(detail.forgiven);
      if (forgiven != null && Number.isInteger(forgiven) && forgiven > 0)
        notes.push(`${count(forgiven, "wrong code", "wrong codes")} typed just before, on the same computer`);
      return notes.length ? `Signed in (${notes.join("; ")})` : "Signed in";
    }
    case "secret_replaced":
      // Written at boot when AUTH_SECRET was replaced on purpose, not by a person.
      return "Sign-in secret replaced in the server settings: every login needs a new code or password";
    case "sign_out":
      return detail.reason === "idle" ? "Signed out (15 minutes idle)"
        : detail.reason === "switch" ? "Signed out (switched user)"
        : detail.reason === "expired" ? "Signed out (sign-in expired)"
        : "Signed out";
    case "password_changed":
      return "Changed their password";
    case "sign_in_failed":
      // The name as it was when the code was tried; a renamed login shows both under Who.
      return failedSignIn(detail, text(row.changed_by) ?? names.user(detail.userId));
    default:
      return null;
  }
}

const roleLabel = (v: unknown): string | null =>
  v === "admin" ? "Admin" : v === "staff" ? "Staff" : v === "warehouse" ? "Warehouse" : null;

/** What each permission is called in a line. Short on purpose: "Gwen: turned on Tags". */
const PERMISSION_WORDS: [key: string, label: string][] = [
  ["inventory", "Inventory"],
  ["overview", "Overview"],
  ["products", "Products & BOM"],
  ["suppliers", "Suppliers"],
  ["purchasing", "Purchasing"],
  ["item_edits", "Item edits"],
  ["tags", "Tags"],
  ["approve_counts", "Approves stock counts"],
  ["approve_moves", "Approves stock moves"],
];

/**
 * Which permissions an edit turned on and off, from the effective `can` on
 * each side. Null when a side has none recorded: the stored ticks alone do not
 * say what a login could open, because an unticked box falls back to its
 * type's defaults.
 */
function permissionChanges(before: Fields, after: Fields): string[] | null {
  if (before.can == null || after.can == null) return null;
  const was = rec(before.can);
  const now = rec(after.can);
  const words = new Map(PERMISSION_WORDS);
  // "admin" follows the login's type, which an edit cannot change to or from Admin.
  const keys = [...new Set([...words.keys(), ...Object.keys(was), ...Object.keys(now)])].filter((k) => k !== "admin");
  const label = (k: string) => words.get(k) ?? k.replaceAll("_", " ");
  const on = keys.filter((k) => was[k] !== true && now[k] === true).map(label);
  const off = keys.filter((k) => was[k] === true && now[k] !== true).map(label);
  return [...(on.length ? [`turned on ${on.join(", ")}`] : []), ...(off.length ? [`turned off ${off.join(", ")}`] : [])];
}

function describeUser(row: ChangeRow, names: Names): Described | string | null {
  const detail = rec(row.detail);
  const before = rec(row.before);
  const after = rec(row.after);
  // The name as it stood when this was done, so a rename and what came before it read in order.
  const name =
    text(before.name) ?? text(detail.subjectName) ?? text(after.name) ?? names.user(detail.subjectUserId) ?? "a login";
  const role = after.role ?? before.role;
  const secret = role === "admin" ? "password" : role === "staff" || role === "warehouse" ? "code" : "code or password";

  switch (row.action) {
    case "create_user": {
      const made = text(after.name) ?? name;
      return `Created login ${made}${roleLabel(role) ? ` (${roleLabel(role)})` : ""}`;
    }
    case "update_user": {
      const changes: string[] = [];
      if (text(before.name) && text(after.name) && before.name !== after.name) changes.push(`renamed to ${after.name}`);
      if (roleLabel(before.role) && roleLabel(after.role) && before.role !== after.role)
        changes.push(`type ${roleLabel(before.role)} → ${roleLabel(after.role)}`);
      if (row.before != null && row.after != null && text(before.email) !== text(after.email))
        changes.push(`email ${arrow(text(before.email) ?? "none", text(after.email) ?? "none")}`);
      const permissions = permissionChanges(before, after);
      if (permissions) changes.push(...permissions);
      else if (row.before != null && row.after != null && !isDeepStrictEqual(before.grants, after.grants))
        changes.push("permissions changed");
      return `${name}: ${changes.length ? changes.join("; ") : "saved with no change"}`;
    }
    case "reset_secret":
      return `Reset ${possessive(name)} ${secret}`;
    case "unlock_user":
      // The same button reads "Clear wrong codes" on a login that has some but is not locked yet.
      if (before.locked === false)
        return `Cleared the wrong ${secret === "password" ? "passwords" : "codes"} on ${possessive(name)} login`;
      return `Unlocked ${name}`;
    case "deactivate_user":
      return `Deactivated ${name}`;
    case "reactivate_user":
      // A login comes back with a new code or password (the old one stays dead). Rows
      // from before that rule have no `secretReset`: there the old one came back as it was.
      return detail.secretReset === true ? `Reactivated ${name} with a new ${secret}` : `Reactivated ${name}`;
    case "bootstrap_admin":
      // Written at boot from the service's settings, not by a person.
      return row.before == null
        ? `Created admin login ${name} from server settings`
        : `Reset ${possessive(name)} password from server settings`;
    default:
      return null;
  }
}

/* ---------- one row, described ---------- */

/** A Map, not an object: an entity read from the table must never find `constructor`. */
const DESCRIBERS = new Map<string, (row: ChangeRow, names: Names) => Described | string | null>([
  ["min_stock", describeMinStock],
  ["item_lead_time", describeItemLeadTime],
  ["supplier_meta", describeSupplierMeta],
  ["item_supplier", describeItemSupplier],
  ["cart", describeCart],
  ["restore", describeRestore],
  ["item_tag", describeItemTag],
  ["kit_form", describeKitForm],
  ["bom", describeBom],
  ["stock_count", describeStockCount],
  ["stocktake", describeStocktake],
  ["snapshot", describeSnapshot],
  ["sync", describeSync],
  ["myob_connection", describeMyobConnection],
  ["session", describeSession],
  ["user", describeUser],
]);

function describe(row: ChangeRow, names: Names): Described {
  const out = DESCRIBERS.get(row.entity)?.(row, names) ?? null;
  // A kind of row this release does not know: still listed, by what the log calls it.
  if (out == null) return { summary: `${row.entity} ${row.action}`, lines: [] };
  return typeof out === "string" ? { summary: out, lines: [] } : out;
}

/** One log row as a line an owner can read, plus up to MAX_LINES more for a bulk change. */
export function describeChange(row: ChangeRow, lookups: ActivityLookups): Described {
  return describe(row, namesFrom(lookups));
}

/**
 * The item and supplier uids a page of rows will name, found by describing
 * each row once with a Names that only takes notes. A bulk row lists at most
 * MAX_LINES of its items, so a 2,000-item minimum asks for 19 numbers, not
 * 2,000.
 */
export function lookupsNeeded(rows: ChangeRow[]): { items: string[]; suppliers: string[] } {
  const items = new Set<string>();
  const suppliers = new Set<string>();
  const recorder: Names = {
    item(uid) {
      const u = text(uid);
      if (u) items.add(u);
      return "";
    },
    supplier(uid) {
      const u = text(uid);
      if (u && u !== NO_SUPPLIER_UID) suppliers.add(u);
      return "";
    },
    user: () => null,
  };
  for (const row of rows) {
    // The row's own item is shown beside the line whether or not the line names it.
    if (row.item_uid) items.add(row.item_uid);
    describe(row, recorder);
  }
  return { items: [...items], suppliers: [...suppliers] };
}

/**
 * Actions whose effect is not in what they log on either side: a new code or
 * password is never written to the log, the list of company files does not
 * say which one is active or how fresh its sign-in is, and a snapshot is
 * logged as a count of rows, not their figures. Equal sides prove nothing
 * for these, and "Reset Gwen's code (no change)" would tell an admin the old
 * code still works.
 */
const EFFECT_NOT_LOGGED = new Set([
  "user/reset_secret",
  "user/bootstrap_admin",
  "myob_connection/connect",
  "myob_connection/set_active",
  "snapshot/take_snapshot",
]);

/**
 * Before and after hold the same thing, and both were recorded: a repeat
 * click, a remove of something that was not there, a ruling on an item
 * already ruled. Still listed, so the log and the page agree, but marked.
 */
export function noChange(row: Pick<ChangeRow, "entity" | "action" | "before" | "after">): boolean {
  if (EFFECT_NOT_LOGGED.has(`${row.entity}/${row.action}`)) return false;
  return row.before != null && row.after != null && isDeepStrictEqual(row.before, row.after);
}

/* ---------- types of change ---------- */

/**
 * The Type filter. Each entity the log holds belongs to one group; the last
 * group also takes any entity not named here, so a row is never unlisted.
 */
export const ACTIVITY_GROUPS: readonly { key: string; label: string; entities: readonly string[] }[] = [
  { key: "sign_in", label: "Sign-ins", entities: ["session"] },
  { key: "logins", label: "Logins", entities: ["user"] },
  { key: "suppliers", label: "Suppliers", entities: ["item_supplier", "supplier_meta"] },
  { key: "order", label: "Order list", entities: ["cart"] },
  { key: "min_stock", label: "Minimum stock", entities: ["min_stock"] },
  { key: "lead_time", label: "Lead times", entities: ["item_lead_time"] },
  { key: "tags", label: "Tags", entities: ["item_tag"] },
  { key: "kits", label: "Kits & BOM", entities: ["kit_form", "bom"] },
  { key: "counts", label: "Stock counts", entities: ["stock_count", "stocktake", "snapshot"] },
  { key: "system", label: "Sync & MYOB connection", entities: ["sync", "myob_connection", "restore"] },
];

const CATCH_ALL_GROUP = "system";

export function groupOf(entity: string): { key: string; label: string } {
  const group =
    ACTIVITY_GROUPS.find((g) => g.entities.includes(entity)) ??
    ACTIVITY_GROUPS.find((g) => g.key === CATCH_ALL_GROUP)!;
  return { key: group.key, label: group.label };
}

/* ---------- who ---------- */

/** `person` for rows with no author at all (an unknown name typed at sign-in). */
const NOBODY = "(unknown)";

/**
 * Authors that are not a login. "dashboard" signed every row before 1.20,
 * when one shared key stood for everyone.
 */
const FIXED_PEOPLE: readonly { value: string; label: string }[] = [
  { value: "dashboard", label: "Before sign-ins (shared key)" },
  { value: "supplier-rollback.mjs", label: "Esperion tool" },
  { value: "server settings", label: "Server settings" },
  { value: NOBODY, label: "Unknown" },
];

/** The Person filter: every login under the name it has today, then the fixed authors. */
export function peopleList(users: { id: number; name: string }[]): { value: string; label: string }[] {
  return [...users.map((u) => ({ value: `u:${u.id}`, label: u.name })), ...FIXED_PEOPLE];
}

/** The login a row was written by: `detail.userId`, wherever detail is an object that has one. */
function userIdOf(detail: unknown): number | null {
  const id = num(rec(detail).userId);
  return id != null && Number.isInteger(id) ? id : null;
}

/**
 * The Who column. A row is tied to its login by id, so a rename moves every
 * earlier row to the new name; the name the row was written under is kept
 * beside it, because that is the name people knew at the time.
 */
export function whoLabel(row: Pick<ChangeRow, "changed_by" | "detail">, users: Map<number, string>): string {
  const id = userIdOf(row.detail);
  const current = id == null ? undefined : users.get(id);
  if (current !== undefined)
    return row.changed_by && row.changed_by !== current ? `${current} (was ${row.changed_by})` : current;
  const value = row.changed_by ?? NOBODY;
  return FIXED_PEOPLE.find((p) => p.value === value)?.label ?? value;
}

/* ---------- the list ---------- */

export interface ActivityFilter {
  /** "u:<login id>" or one of the fixed authors. */
  person?: string;
  /** A key of ACTIVITY_GROUPS. */
  group?: string;
  /** New Zealand calendar dates, yyyy-mm-dd, both inclusive. */
  from?: string;
  to?: string;
  /** Only rows older than this id: the previous page's `nextBefore`. */
  before?: number;
  limit?: number;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

/** A real calendar date written yyyy-mm-dd. 2026-02-31 is refused here, not by the database. */
function isCalendarDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/**
 * The list's query string, checked. An empty value is "no filter" (a select
 * left on its first option sends one); anything else that does not fit is
 * refused with a sentence rather than quietly ignored, so a filter that did
 * nothing can never look like one that found nothing.
 */
export function parseActivityQuery(query: Record<string, unknown>): { filter: ActivityFilter } | { error: string } {
  const filter: ActivityFilter = {};
  const given = (key: string): unknown => (query[key] === undefined || query[key] === "" ? undefined : query[key]);
  const wholeNumber = (v: unknown): number | null =>
    typeof v === "string" && /^[1-9]\d{0,14}$/.test(v) ? Number(v) : null;

  const person = given("person");
  if (person !== undefined) {
    const ok =
      typeof person === "string" && (/^u:[1-9]\d{0,14}$/.test(person) || FIXED_PEOPLE.some((p) => p.value === person));
    if (!ok) return { error: "That person isn't in the list." };
    filter.person = person as string;
  }
  const group = given("group");
  if (group !== undefined) {
    if (!ACTIVITY_GROUPS.some((g) => g.key === group)) return { error: "That type isn't in the list." };
    filter.group = group as string;
  }
  for (const key of ["from", "to"] as const) {
    const date = given(key);
    if (date === undefined) continue;
    if (typeof date !== "string" || !isCalendarDate(date))
      return { error: "Dates must be written like 2026-12-15." };
    filter[key] = date;
  }
  const before = given("before");
  if (before !== undefined) {
    const id = wholeNumber(before);
    if (id == null) return { error: "That page position isn't valid." };
    filter.before = id;
  }
  const limit = given("limit");
  if (limit !== undefined) {
    // Checked for shape only: listActivity holds any size to MAX_LIMIT.
    const n = wholeNumber(limit);
    if (n == null) return { error: "The page size must be a whole number of 1 or more." };
    filter.limit = n;
  }
  return { filter };
}

/**
 * The page query. Every value from the request is a bound parameter; the
 * only text put together here is the list of conditions and their `$n`.
 *
 *   - Keyset on `id DESC`: ids are handed out in the order rows are written,
 *     so "older than the last row shown" is one comparison on the primary
 *     key and a page never shifts when new rows arrive above it.
 *   - A login is matched on `detail.userId`, never on the name in
 *     `changed_by`, so a renamed login is still one person. jsonb_typeof
 *     keeps the rows whose detail is JSON null or a list out of the way.
 *   - With no type chosen, sign-ins and sign-outs are left out: at a few a
 *     day per person they would bury the changes. Failed sign-ins and
 *     password changes stay in.
 *   - From and To are New Zealand calendar days. Each bound is that day's
 *     midnight in the business time zone, worked out by the database, so a
 *     change made at 9am on the 15th in Auckland (the 14th in UTC) is found
 *     under the 15th, in daylight time and out of it.
 *   - One row more than the page is asked for: that is how the caller knows
 *     whether there is an older page without counting the table.
 */
export function activityQuery(
  filter: ActivityFilter,
  limit: number,
  timeZone: string = config.insights.businessTimeZone,
): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const bind = (v: unknown): string => `$${values.push(v)}`;
  const where: string[] = [];

  if (filter.before != null) where.push(`l.id < ${bind(filter.before)}::bigint`);

  if (filter.person !== undefined) {
    const login = /^u:(\d+)$/.exec(filter.person);
    if (login) where.push(`(jsonb_typeof(l.detail) = 'object' AND l.detail->>'userId' = ${bind(login[1])}::text)`);
    else if (filter.person === NOBODY) where.push(`l.changed_by IS NULL`);
    else where.push(`l.changed_by = ${bind(filter.person)}::text`);
  }

  if (filter.group === undefined) {
    where.push(`NOT (l.entity = 'session' AND l.action IN ('sign_in', 'sign_out'))`);
  } else if (filter.group === CATCH_ALL_GROUP) {
    // Everything no other group claims, so an entity this release has never seen is still findable.
    const claimed = ACTIVITY_GROUPS.filter((g) => g.key !== CATCH_ALL_GROUP).flatMap((g) => g.entities);
    where.push(`NOT (l.entity = ANY(${bind(claimed)}::text[]))`);
  } else {
    const entities = ACTIVITY_GROUPS.find((g) => g.key === filter.group)?.entities ?? [];
    where.push(`l.entity = ANY(${bind([...entities])}::text[])`);
  }

  if (filter.from !== undefined || filter.to !== undefined) {
    const zone = `${bind(timeZone)}::text`;
    if (filter.from !== undefined)
      where.push(`l.changed_at >= (${bind(filter.from)}::date::timestamp AT TIME ZONE ${zone})`);
    if (filter.to !== undefined)
      where.push(`l.changed_at < ((${bind(filter.to)}::date + 1)::timestamp AT TIME ZONE ${zone})`);
  }

  const text = `SELECT l.id, l.entity, l.action, l.item_uid, l.before, l.after, l.detail, l.changed_by, l.changed_at
     FROM platform_change_log l
     WHERE ${where.join("\n       AND ")}
     ORDER BY l.id DESC
     LIMIT ${bind(limit + 1)}::int`;
  return { text, values };
}

const USERS_SQL = `SELECT id, name FROM platform_users ORDER BY name_key, id`;
const ITEMS_SQL = `SELECT uid, number, name FROM myob_items WHERE uid = ANY($1::text[])`;
const SUPPLIERS_SQL = `SELECT uid, name FROM myob_suppliers WHERE uid = ANY($1::text[])`;
const RECORD_SQL = `SELECT id, entity, action, item_uid, before, after, detail, changed_by, changed_at
     FROM platform_change_log WHERE id = $1::bigint`;

export interface ActivityRow {
  id: number;
  at: string;
  /** The author as stored: a name, a fixed author, or null. */
  who: string | null;
  whoLabel: string;
  group: string;
  groupLabel: string;
  action: string;
  summary: string;
  lines: string[];
  noChange: boolean;
  /** The row's own item, for a link to its page; number and name are null for one the mirror does not hold. */
  item: { uid: string; number: string | null; name: string | null } | null;
}

export interface ActivityPage {
  rows: ActivityRow[];
  people: { value: string; label: string }[];
  groups: { key: string; label: string }[];
  /** Pass as `before` for the next older page; null when this is the last. */
  nextBefore: number | null;
}

/** A row as the driver returns it (bigint ids arrive as text) into the shape the rest reads. */
function changeRow(r: Fields): ChangeRow {
  return {
    id: Number(r.id),
    entity: String(r.entity),
    action: String(r.action),
    item_uid: text(r.item_uid),
    before: r.before ?? null,
    after: r.after ?? null,
    detail: r.detail ?? null,
    changed_by: typeof r.changed_by === "string" ? r.changed_by : null,
    changed_at: r.changed_at as Date | string,
  };
}

export function activityRow(row: ChangeRow, lookups: ActivityLookups): ActivityRow {
  const group = groupOf(row.entity);
  const item = row.item_uid ? lookups.items.get(row.item_uid) : undefined;
  return {
    id: row.id,
    at: new Date(row.changed_at).toISOString(),
    who: row.changed_by,
    whoLabel: whoLabel(row, lookups.users),
    group: group.key,
    groupLabel: group.label,
    action: row.action,
    ...describeChange(row, lookups),
    noChange: noChange(row),
    item: row.item_uid ? { uid: row.item_uid, number: text(item?.number), name: text(item?.name) } : null,
  };
}

/** One page of the log, newest first, with the Person and Type lists the filters offer. */
export async function listActivity(filter: ActivityFilter, db: Db = getPool()): Promise<ActivityPage> {
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const query = activityQuery(filter, limit);
  const [page, logins] = await Promise.all([db.query(query.text, query.values), db.query(USERS_SQL)]);
  const rows = (page.rows as Fields[]).slice(0, limit).map(changeRow);
  const users = (logins.rows as Fields[]).map((u) => ({ id: Number(u.id), name: String(u.name) }));

  const need = lookupsNeeded(rows);
  const none = { rows: [] as Fields[] };
  const [items, suppliers] = await Promise.all([
    need.items.length ? db.query(ITEMS_SQL, [need.items]) : none,
    need.suppliers.length ? db.query(SUPPLIERS_SQL, [need.suppliers]) : none,
  ]);
  const lookups: ActivityLookups = {
    items: new Map(
      (items.rows as Fields[]).map((i) => [String(i.uid), { number: text(i.number), name: text(i.name) }]),
    ),
    suppliers: new Map((suppliers.rows as Fields[]).map((s) => [String(s.uid), text(s.name)])),
    users: new Map(users.map((u) => [u.id, u.name])),
  };

  return {
    rows: rows.map((row) => activityRow(row, lookups)),
    people: peopleList(users),
    groups: ACTIVITY_GROUPS.map((g) => ({ key: g.key, label: g.label })),
    nextBefore: page.rows.length > limit && rows.length ? rows[rows.length - 1].id : null,
  };
}

export interface ActivityRecord {
  id: number;
  at: string;
  who: string | null;
  entity: string;
  action: string;
  itemUid: string | null;
  before: unknown;
  after: unknown;
  detail: unknown;
}

/** One log row exactly as stored, for the Record button; null when there is no such row. */
export async function activityRecord(id: number, db: Db = getPool()): Promise<ActivityRecord | null> {
  const found = await db.query(RECORD_SQL, [id]);
  if (!found.rows.length) return null;
  const row = changeRow(found.rows[0] as Fields);
  return {
    id: row.id,
    at: new Date(row.changed_at).toISOString(),
    who: row.changed_by,
    entity: row.entity,
    action: row.action,
    itemUid: row.item_uid,
    before: row.before,
    after: row.after,
    detail: row.detail,
  };
}
