/**
 * Inventory by location (1.21, plan Part A2): MYOB's location figures.
 *
 * MYOB keeps, on each item, a list of location rows, each with a quantity
 * (the item's `LocationDetails`, stored as `myob_items.location_details`).
 * One item can be in many locations and one location can hold many items, so
 * the dashboard reads that one list in both directions and needs no table of
 * its own: item → its locations (the item page and the Inventory table) and
 * location → its items (the Locations page and location search).
 *
 * THE BOUNDARY (plan A2.8). This is the only module that reads those figures
 * (scripts/check-ledger-boundary.mjs fails the build otherwise). They are
 * labelled "MYOB location figures" wherever they are shown, they are today's
 * (as at the last sync), and they never feed on hand, cover or demand. This
 * module never reads MYOB's item quantities either: it hands its totals to
 * the ledger (ledger.ts locationStandings, itemLocationReconciliation), which
 * owns every comparison with on hand.
 *
 * THE LINKING RULE, one for the item page, the table's search and filter, and
 * the Locations page. The locations linked to an item are:
 *   - every location MYOB lists for the item;
 *   - plus its default sell location (the picking location, "Default");
 *   - plus its default receive location ("Receive default");
 * deduplicated by location. MYOB drops a location from an item's list once it
 * is empty (A2.0, 5 Dec 2026: 1 row at 0 among 1,007, and every item's rows add
 * up to MYOB's on hand), so a default that MYOB doesn't list holds 0, and is
 * shown, as "empty". An item with no list at all is "location data missing",
 * never 0, unless the ledger says MYOB holds none of it anywhere.
 *
 * What it does not keep: a plan of every shelf an item is meant to use. If a
 * second location empties and MYOB drops it, it is no longer linked (plan Q6).
 */
import { getPool } from "../db.js";
import { ensureInsightsSchema } from "../sync/schema.js";
import {
  itemLocationReconciliation,
  locationStanding,
  locationStandings,
  type LocationDataStatus,
  type LocationReconciliation,
  type LocationTotal,
} from "./ledger.js";

/* ------------------------------------------------------------------ pure */

/** A location as MYOB lists it (Inventory/Location), or one an item names that the list lacks. */
export interface LocationInfo {
  uid: string;
  /** MYOB's code (Identifier), e.g. "BC4". */
  code: string;
  /** MYOB's name, when it says more than the code. */
  name: string | null;
  notes: string | null;
  /** Null for an unknown location. */
  active: boolean | null;
  canSell: boolean | null;
  /** False when an item names a location MYOB's location list doesn't hold: shown as "unknown location", never dropped. */
  known: boolean;
  /** The aisle the code reads as, for walking order and printing: "A" for AC3. "Other" for named locations. */
  aisle: string;
}

/** One location linked to an item. */
export interface ItemLocationRow {
  uid: string;
  code: string;
  name: string | null;
  known: boolean;
  active: boolean | null;
  /** MYOB's quantity at this location; 0 for a linked location MYOB doesn't list; null when not known. */
  qty: number | null;
  /** MYOB lists the item at this location (a row of its own). */
  listed: boolean;
  /** The item's default sell location: the picking location. */
  isDefault: boolean;
  isReceiveDefault: boolean;
}

/** An item's linked locations, by the linking rule. */
export interface ItemLocations {
  /** Default first, then the largest quantity, then walking order. */
  rows: ItemLocationRow[];
  /** For the ledger: MYOB's rows summed. */
  total: LocationTotal;
  defaultUid: string | null;
  receiveDefaultUid: string | null;
}

/** MYOB's own row as stored: { Location: { UID, Identifier, Name, URI }, QuantityOnHand }. */
interface MyobRow {
  uid: string;
  code: string | null;
  name: string | null;
  qty: number | null;
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * Walking order, until Allied confirm theirs (plan Q6): by aisle, then a
 * natural sort of the code (AA1, AA2 … AA8, AB1 …; H01 … H23 before HA1),
 * with named locations (CONTAINER, Q FLOOR, …) after the aisles.
 */
export function walkingCompare(a: Pick<LocationInfo, "code" | "aisle">, b: Pick<LocationInfo, "code" | "aisle">): number {
  const other = Number(a.aisle === OTHER) - Number(b.aisle === OTHER);
  if (other !== 0) return other;
  return COLLATOR.compare(a.aisle, b.aisle) || COLLATOR.compare(a.code, b.code) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

export const OTHER = "Other";

/**
 * The aisle a code reads as: its first letter, for codes shaped like Allied's
 * shelf codes, a letter or two then digits (AC3, BH5, H01, QA1). Anything else
 * (K, Q for Quarantine, CONTAINER, Q FLOOR, location) is "Other", as the A2.0
 * results set it. Allied haven't yet said what the letters mean (Q6).
 */
export function aisleOf(code: string): string {
  const m = /^([A-Za-z])[A-Za-z]?\d{1,3}$/.exec(code.trim());
  return m ? m[1].toUpperCase() : OTHER;
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function quantity(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" && typeof v !== "string") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * MYOB's location rows for an item, from the stored list. `hasData` is false
 * when MYOB sent no list (null), which is not the same as an empty one.
 * Rows naming the same location twice are added together.
 */
export function parseLocationRows(
  stored: unknown,
  /** The item's uid, so a row without a location keeps a key no other item's row shares. */
  itemUid = "",
): { hasData: boolean; rows: MyobRow[]; complete: boolean } {
  if (!Array.isArray(stored)) return { hasData: false, rows: [], complete: true };
  const byUid = new Map<string, MyobRow>();
  let complete = true;
  stored.forEach((entry, i) => {
    const e = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const loc = e.Location !== null && typeof e.Location === "object" ? (e.Location as Record<string, unknown>) : {};
    // A row with no location at all keeps a key of its own, so it is still counted and shown.
    const uid = text(loc.UID) ?? `?${itemUid}#${i}`;
    const qty = quantity(e.QuantityOnHand);
    if (qty == null) complete = false;
    const seen = byUid.get(uid);
    if (seen) {
      seen.qty = seen.qty == null || qty == null ? null : seen.qty + qty;
    } else {
      byUid.set(uid, { uid, code: text(loc.Identifier), name: text(loc.Name), qty });
    }
  });
  return { hasData: true, rows: [...byUid.values()], complete };
}

/** A location the list doesn't hold, from what the item's row says about it. */
function unknownLocation(uid: string, code: string | null, name: string | null): LocationInfo {
  const shown = code ?? "unknown location";
  return { uid, code: shown, name, notes: null, active: null, canSell: null, known: false, aisle: code ? aisleOf(code) : OTHER };
}

/**
 * The linking rule for one item. `heldNowhere` comes from the ledger: MYOB
 * sent no location list and holds none of the item anywhere, so its linked
 * locations are empty (0) rather than unknown (null).
 */
export function linkItemLocations(
  input: { stored: unknown; defaultSell: string | null; defaultReceive: string | null; asOf?: string | null; itemUid?: string },
  locations: Map<string, LocationInfo>,
  opts: { heldNowhere?: boolean } = {},
): ItemLocations {
  const parsed = parseLocationRows(input.stored, input.itemUid);
  const info = (uid: string, code: string | null = null, name: string | null = null): LocationInfo =>
    locations.get(uid) ?? unknownLocation(uid, code, name);

  const rows = new Map<string, ItemLocationRow>();
  for (const r of parsed.rows) {
    const loc = info(r.uid, r.code, r.name);
    rows.set(r.uid, {
      uid: r.uid, code: loc.code, name: loc.known ? loc.name : r.name, known: loc.known, active: loc.active,
      qty: r.qty, listed: true, isDefault: false, isReceiveDefault: false,
    });
  }
  // A linked location MYOB doesn't list holds 0 when MYOB lists the item somewhere (it lists every
  // location holding stock) or holds none of it anywhere; otherwise it is not known. An empty list is
  // no evidence either way: with stock in MYOB it is as good as no list.
  const unlistedQty = parsed.rows.length > 0 || opts.heldNowhere ? 0 : null;
  const link = (uid: string | null, flag: "isDefault" | "isReceiveDefault") => {
    if (!uid) return;
    let row = rows.get(uid);
    if (!row) {
      const loc = info(uid);
      row = {
        uid, code: loc.code, name: loc.name, known: loc.known, active: loc.active,
        qty: unlistedQty, listed: false, isDefault: false, isReceiveDefault: false,
      };
      rows.set(uid, row);
    }
    row[flag] = true;
  };
  link(input.defaultSell, "isDefault");
  link(input.defaultReceive, "isReceiveDefault");

  const ordered = [...rows.values()].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const qa = a.qty ?? -Infinity;
    const qb = b.qty ?? -Infinity;
    if (qa !== qb) return qb - qa;
    return walkingCompare(info(a.uid, a.code), info(b.uid, b.code));
  });

  const total = parsed.hasData && parsed.complete
    ? parsed.rows.reduce((s, r) => s + (r.qty ?? 0), 0)
    : null;
  return {
    rows: ordered,
    total: {
      hasData: parsed.hasData,
      rows: parsed.rows.length,
      total,
      complete: parsed.complete,
      asOf: input.asOf ?? null,
    },
    defaultUid: input.defaultSell,
    receiveDefaultUid: input.defaultReceive,
  };
}

/** The three location checks (plan A2.5). Each item is counted once, by these rules, on the server. */
export interface LocationChecks {
  /** The default (picking) location holds nothing (or is below zero) while another location holds stock: bring it down (M19). */
  default_empty: boolean;
  /** MYOB holds stock of the item but it has no default location (M7: "there should always be the default location"). */
  no_default: boolean;
  /** MYOB has the item below zero at a location. */
  negative_location: boolean;
}

/** The location check keys, as the Inventory filter takes them. */
export const LOCATION_CHECK_KEYS = ["default_empty", "no_default", "negative_location"] as const;
export type LocationCheckKey = (typeof LOCATION_CHECK_KEYS)[number];

/**
 * An item's checks. `holdsStock` is the ledger's (MYOB's on hand not 0), the
 * rule the A2.0 profile counts stocked items by, so the counts match it:
 * default_empty is A2.0 query 6 (empty plus below zero), no_default is query
 * 5's stocked_without_default_sell, negative_location is query 3's
 * items_with_a_negative_location.
 */
export function locationChecks(linked: ItemLocations, holdsStock: boolean): LocationChecks {
  const listed = linked.rows.filter((r) => r.listed);
  const atDefault = linked.rows.find((r) => r.isDefault);
  const stockElsewhere = listed.some((r) => !r.isDefault && (r.qty ?? 0) > 0);
  return {
    default_empty:
      linked.total.hasData && atDefault != null && atDefault.qty != null && atDefault.qty <= 0 && stockElsewhere,
    no_default: linked.defaultUid == null && holdsStock,
    negative_location: listed.some((r) => r.qty != null && r.qty < 0),
  };
}

/**
 * How one item stands at one location, for the Locations page and the
 * Inventory table. "default_empty": the item's default (picking) location,
 * holding nothing; "receive_empty": linked only as its default receive
 * location, holding nothing (never called its default).
 */
export type AtLocationState = "stocked" | "empty" | "negative" | "default_empty" | "receive_empty" | "not_known";

export function atLocationState(row: Pick<ItemLocationRow, "qty" | "listed" | "isDefault">): AtLocationState {
  if (row.qty == null) return "not_known";
  if (row.qty < 0) return "negative";
  if (row.qty > 0) return "stocked";
  if (row.listed) return "empty";
  return row.isDefault ? "default_empty" : "receive_empty";
}

/* ----------------------------------------------------------- database */

interface ItemRecord {
  uid: string;
  number: string | null;
  name: string | null;
  description: string | null;
  isActive: boolean | null;
  stored: unknown;
  defaultSell: string | null;
  defaultReceive: string | null;
  asOf: string | null;
}

async function readLocations(): Promise<Map<string, LocationInfo>> {
  const r = await getPool().query(
    // Ordered, so a search that two locations answer (one's name is the other's
    // code, or two share a name) always resolves to the same one.
    `SELECT uid, identifier, name, notes, is_active, can_sell FROM myob_locations ORDER BY identifier, uid`,
  );
  const map = new Map<string, LocationInfo>();
  for (const row of r.rows) {
    const code = text(row.identifier) ?? text(row.name) ?? String(row.uid);
    const name = text(row.name);
    map.set(String(row.uid), {
      uid: String(row.uid),
      code,
      // A name that only repeats the code says nothing more.
      name: name && name !== code ? name : null,
      notes: text(row.notes),
      active: row.is_active == null ? null : Boolean(row.is_active),
      canSell: row.can_sell == null ? null : Boolean(row.can_sell),
      known: true,
      aisle: aisleOf(code),
    });
  }
  return map;
}

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());

function itemRecord(row: Record<string, unknown>): ItemRecord {
  return {
    uid: String(row.uid),
    number: (row.number as string | null) ?? null,
    name: (row.name as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    isActive: row.is_active == null ? null : Boolean(row.is_active),
    stored: row.location_details,
    defaultSell: (row.default_sell_location_uid as string | null) ?? null,
    defaultReceive: (row.default_receive_location_uid as string | null) ?? null,
    asOf: iso(row.quantities_as_of),
  };
}

const ITEM_COLUMNS = `uid, number, name, description, is_active, location_details,
  default_sell_location_uid, default_receive_location_uid, quantities_as_of`;

/** One item's locations, read now (the item page): with the ledger's comparison beside them. */
export async function itemLocations(itemUid: string): Promise<{ record: ItemRecord; locations: Map<string, LocationInfo> } | null> {
  await ensureInsightsSchema();
  const [items, locations] = await Promise.all([
    getPool().query(`SELECT ${ITEM_COLUMNS} FROM myob_items WHERE uid = $1`, [itemUid]),
    readLocations(),
  ]);
  const row = items.rows[0];
  return row ? { record: itemRecord(row), locations } : null;
}

/** The item page's Locations panel (plan A2.1, A2.6, A2.7). */
export interface ItemLocationsBlock {
  /** When MYOB's item record, its locations included, was read: as at the last sync. */
  asOf: string | null;
  status: LocationDataStatus;
  rows: ItemLocationRow[];
  /** MYOB's location rows added up (null without a list, or when a row has no quantity). */
  total: number | null;
  /** How many locations MYOB lists the item at. */
  listed: number;
  defaultUid: string | null;
  receiveDefaultUid: string | null;
  checks: LocationChecks;
  /** The ledger's comparison with MYOB's on hand and the dashboard's (plan A2.6). */
  reconcile: LocationReconciliation;
}

/**
 * One item's locations, read now, with the ledger's comparison: the
 * dashboard's own on hand (and how it was reached) comes from the item page.
 */
export async function itemLocationsBlock(
  itemUid: string,
  dashboard: { onHand: number | null; anchorDate: string | null; anchorSource: string | null; computedAt?: string | null },
  asAt: string,
): Promise<ItemLocationsBlock | null> {
  const found = await itemLocations(itemUid);
  if (!found) return null;
  const { record, locations } = found;
  const input = { stored: record.stored, defaultSell: record.defaultSell, defaultReceive: record.defaultReceive, asOf: record.asOf, itemUid };
  const reconcile = await itemLocationReconciliation({
    itemUid,
    loc: linkItemLocations(input, locations).total,
    dashboardOnHand: dashboard.onHand,
    dashboardAsOf: dashboard.computedAt ?? null,
    anchorDate: dashboard.anchorDate,
    anchorSource: dashboard.anchorSource,
    asAt,
  });
  const linked = linkItemLocations(input, locations, { heldNowhere: reconcile.status === "held_nowhere" });
  const { holdsStock } = locationStanding(linked.total, reconcile.myobOnHand);
  return {
    asOf: record.asOf,
    status: reconcile.status,
    rows: linked.rows,
    total: linked.total.complete ? linked.total.total : null,
    listed: linked.total.rows,
    defaultUid: linked.defaultUid,
    receiveDefaultUid: linked.receiveDefaultUid,
    checks: locationChecks(linked, holdsStock),
    reconcile,
  };
}

/** Every item's linked locations, and every location's linked items. */
export interface LocationIndex {
  /** When the items (and their locations) were last read from MYOB: the items sync. */
  asOf: string | null;
  /** When MYOB's location list was last read. */
  locationsAsOf: string | null;
  locations: Map<string, LocationInfo>;
  items: Map<string, IndexedItem>;
  /** location uid → the items linked to it, with their row there. */
  byLocation: Map<string, { itemUid: string; row: ItemLocationRow }[]>;
  /** How many items each location check finds (plan A2.5). */
  checkCounts: Record<LocationCheckKey, number>;
}

export interface IndexedItem {
  uid: string;
  number: string | null;
  name: string | null;
  description: string | null;
  isActive: boolean | null;
  linked: ItemLocations;
  status: LocationDataStatus;
  checks: LocationChecks;
}

/**
 * Builds the index from what was read. Pure, given the ledger's standing per
 * item, so a test can hold it to fixtures.
 */
export function buildLocationIndex(
  records: ItemRecord[],
  locations: Map<string, LocationInfo>,
  standing: Map<string, { status: LocationDataStatus; holdsStock: boolean }>,
  asOf: { items: string | null; locations: string | null } = { items: null, locations: null },
): LocationIndex {
  const items = new Map<string, IndexedItem>();
  const byLocation = new Map<string, { itemUid: string; row: ItemLocationRow }[]>();
  const allLocations = new Map(locations);
  const checkCounts: Record<LocationCheckKey, number> = { default_empty: 0, no_default: 0, negative_location: 0 };

  for (const rec of records) {
    const stand = standing.get(rec.uid) ?? { status: "missing" as const, holdsStock: false };
    const linked = linkItemLocations(
      { stored: rec.stored, defaultSell: rec.defaultSell, defaultReceive: rec.defaultReceive, asOf: rec.asOf, itemUid: rec.uid },
      locations,
      { heldNowhere: stand.status === "held_nowhere" },
    );
    const checks = locationChecks(linked, stand.holdsStock);
    for (const key of LOCATION_CHECK_KEYS) if (checks[key]) checkCounts[key] += 1;
    items.set(rec.uid, {
      uid: rec.uid, number: rec.number, name: rec.name, description: rec.description, isActive: rec.isActive,
      linked, status: stand.status, checks,
    });
    for (const row of linked.rows) {
      // A location an item names that MYOB's list lacks is listed too, as an unknown location.
      if (!allLocations.has(row.uid)) {
        allLocations.set(row.uid, unknownLocation(row.uid, row.code === "unknown location" ? null : row.code, row.name));
      }
      const list = byLocation.get(row.uid) ?? [];
      list.push({ itemUid: rec.uid, row });
      byLocation.set(row.uid, list);
    }
  }
  return { asOf: asOf.items, locationsAsOf: asOf.locations, locations: allLocations, items, byLocation, checkCounts };
}

let cache: { at: number; index: LocationIndex } | null = null;
let building: Promise<LocationIndex> | null = null;

/**
 * The index, read from the database and shared for 30 seconds, as the item
 * set is (queries.ts computedItems): a scheduled sync shows within a minute.
 * Concurrent callers share one read.
 */
export async function locationIndex(): Promise<LocationIndex> {
  if (cache && Date.now() - cache.at < 30_000) return cache.index;
  if (building) return building;
  const promise = (async () => {
    await ensureInsightsSchema();
    const pool = getPool();
    const [items, locations, state] = await Promise.all([
      pool.query(`SELECT ${ITEM_COLUMNS} FROM myob_items`),
      readLocations(),
      pool.query(`SELECT entity, last_synced_at FROM sync_state WHERE entity IN ('items', 'locations')`),
    ]);
    const records = items.rows.map(itemRecord);
    const totals = new Map(
      records.map((rec) => {
        const parsed = parseLocationRows(rec.stored, rec.uid);
        return [rec.uid, { hasData: parsed.hasData, rows: parsed.rows.length }] as const;
      }),
    );
    const standing = await locationStandings(totals);
    const synced = (entity: string) => iso(state.rows.find((r) => r.entity === entity)?.last_synced_at);
    const index = buildLocationIndex(records, locations, standing, { items: synced("items"), locations: synced("locations") });
    cache = { at: Date.now(), index };
    return index;
  })();
  building = promise;
  try {
    return await promise;
  } finally {
    if (building === promise) building = null;
  }
}

/** Drops the shared index (tests; nothing in the app writes location figures). */
export function invalidateLocationIndex(): void {
  cache = null;
  building = null;
}

/* ------------------------------------------------------------ answers */

/** A location as the Locations page lists it. */
export interface LocationSummary extends LocationInfo {
  /** Items linked to it by the linking rule. */
  items: number;
  /** Items MYOB holds a non-zero quantity of here. */
  stocked: number;
  /** MYOB's quantities here added up (units; can include a negative). */
  units: number;
  /** Items whose default (picking) location this is. */
  defaults: number;
  /** Of those, how many hold nothing here. */
  emptyDefaults: number;
  /** Items below zero here. */
  negative: number;
}

function summarise(loc: LocationInfo, linked: { itemUid: string; row: ItemLocationRow }[]): LocationSummary {
  let stocked = 0, units = 0, defaults = 0, emptyDefaults = 0, negative = 0;
  for (const { row } of linked) {
    if (row.listed && row.qty != null && row.qty !== 0) stocked += 1;
    if (row.listed && row.qty != null) units += row.qty;
    if (row.isDefault) {
      defaults += 1;
      if (row.qty != null && row.qty <= 0) emptyDefaults += 1;
    }
    if (row.qty != null && row.qty < 0) negative += 1;
  }
  return { ...loc, items: linked.length, stocked, units, defaults, emptyDefaults, negative };
}

/**
 * The Locations page (plan A2.4): every active MYOB location in walking order,
 * plus any inactive or unknown one that holds stock or is someone's default.
 */
export function locationsList(index: LocationIndex, opts: { aisle?: string } = {}) {
  const rows: LocationSummary[] = [];
  for (const loc of index.locations.values()) {
    const s = summarise(loc, index.byLocation.get(loc.uid) ?? []);
    const keep = loc.active === true || s.stocked > 0 || s.defaults > 0 || s.negative > 0 ||
      (index.byLocation.get(loc.uid) ?? []).some((l) => l.row.isReceiveDefault);
    if (!keep) continue;
    if (opts.aisle && loc.aisle !== opts.aisle) continue;
    rows.push(s);
  }
  rows.sort(walkingCompare);
  const aisles: { aisle: string; locations: number }[] = [];
  for (const r of rows) {
    const last = aisles.at(-1);
    if (last && last.aisle === r.aisle) last.locations += 1;
    else aisles.push({ aisle: r.aisle, locations: 1 });
  }
  return {
    asOf: index.asOf,
    locationsAsOf: index.locationsAsOf,
    total: rows.length,
    aisles,
    locations: rows,
  };
}

/** One item as a location's list shows it. */
export interface LocationItem {
  uid: string;
  number: string | null;
  name: string | null;
  description: string | null;
  isActive: boolean | null;
  /** MYOB's quantity here: 0 when "default here, empty"; null when not known. */
  qty: number | null;
  state: AtLocationState;
  listed: boolean;
  isDefault: boolean;
  isReceiveDefault: boolean;
  /**
   * The item's other linked locations, default first, each with MYOB's name
   * when it has one (code "location" is "Primary Location"), so the page can
   * say "Default Primary Location: empty" rather than a bare code.
   */
  elsewhere: { uid: string; code: string; name: string | null; qty: number | null; isDefault: boolean; isReceiveDefault: boolean }[];
  /** The item has no location list in MYOB and MYOB's on hand isn't 0. */
  locationDataMissing: boolean;
}

/**
 * Every item linked to one location (opening AC3 shows all three items on that
 * pallet space), or to every location in an aisle (for printing aisle A).
 */
export function locationItems(index: LocationIndex, opts: { location?: string; aisle?: string }) {
  let chosen: LocationInfo[] = [];
  if (opts.location) {
    const loc = index.locations.get(opts.location);
    if (loc) chosen = [loc];
  } else if (opts.aisle) {
    chosen = locationsList(index, { aisle: opts.aisle }).locations;
  }
  const groups = chosen.map((loc) => {
    const linked = index.byLocation.get(loc.uid) ?? [];
    const items: LocationItem[] = linked.map(({ itemUid, row }) => {
      const it = index.items.get(itemUid);
      return {
        uid: itemUid,
        number: it?.number ?? null,
        name: it?.name ?? null,
        description: it?.description ?? null,
        isActive: it?.isActive ?? null,
        qty: row.qty,
        state: atLocationState(row),
        listed: row.listed,
        isDefault: row.isDefault,
        isReceiveDefault: row.isReceiveDefault,
        elsewhere: (it?.linked.rows ?? [])
          .filter((r) => r.uid !== loc.uid)
          .map((r) => ({ uid: r.uid, code: r.code, name: r.name, qty: r.qty, isDefault: r.isDefault, isReceiveDefault: r.isReceiveDefault })),
        locationDataMissing: it?.status === "missing",
      };
    });
    items.sort((a, b) => COLLATOR.compare(a.number ?? "", b.number ?? ""));
    return { location: summarise(loc, linked), items };
  });
  return {
    asOf: index.asOf,
    locationsAsOf: index.locationsAsOf,
    found: groups.length > 0,
    groups,
  };
}

/**
 * What an Inventory row shows (plan A2.3): the default location plus "+N
 * more", and, when the table is filtered to a location (or searched by its
 * code), the item's quantity there.
 */
export interface LocationSummaryForItem {
  defaultUid: string | null;
  defaultCode: string | null;
  /** MYOB's name for the default location, when it says more than the code ("Primary Location"). */
  defaultName: string | null;
  defaultQty: number | null;
  /** Linked locations other than the default. */
  more: number;
  /** Every linked location, default first: code, MYOB's name when it has one, and MYOB quantity. */
  linked: { uid: string; code: string; name: string | null; qty: number | null; isDefault: boolean; isReceiveDefault: boolean }[];
  status: LocationDataStatus;
  at?: { uid: string; code: string; name: string | null; qty: number | null; state: AtLocationState | "not_linked"; isDefault: boolean };
}

export function summaryForItem(index: LocationIndex, itemUid: string, atUid?: string | null): LocationSummaryForItem | null {
  const it = index.items.get(itemUid);
  if (!it) return null;
  const rows = it.linked.rows;
  const def = rows.find((r) => r.isDefault) ?? null;
  const summary: LocationSummaryForItem = {
    defaultUid: def?.uid ?? null,
    defaultCode: def?.code ?? null,
    defaultName: def?.name ?? null,
    defaultQty: def?.qty ?? null,
    more: rows.filter((r) => !r.isDefault).length,
    linked: rows.map((r) => ({ uid: r.uid, code: r.code, name: r.name, qty: r.qty, isDefault: r.isDefault, isReceiveDefault: r.isReceiveDefault })),
    status: it.status,
  };
  if (atUid) {
    const here = rows.find((r) => r.uid === atUid);
    const loc = index.locations.get(atUid);
    summary.at = here
      ? { uid: atUid, code: here.code, name: here.name, qty: here.qty, state: atLocationState(here), isDefault: here.isDefault }
      : { uid: atUid, code: loc?.code ?? "unknown location", name: loc?.name ?? null, qty: null, state: "not_linked", isDefault: false };
  }
  return summary;
}

/** Is this item linked to this location (the table's location filter)? */
export function linkedTo(index: LocationIndex, itemUid: string, locationUid: string): boolean {
  return index.items.get(itemUid)?.linked.rows.some((r) => r.uid === locationUid) ?? false;
}

/**
 * The one location a search names exactly (case aside), if any: "BC4"
 * searches BC4, and a location's MYOB name searches it too, since the
 * dashboard shows the name for the few locations that have one ("Primary
 * Location" is code "location"). In that order: a code MYOB's list holds,
 * then a name it holds, then the code of a location an item names that the
 * list lacks. The search lists what is linked to this one location
 * (queries.ts selectItems, with linkedTo), so the list, its "At" column and
 * the note above it always describe the same place.
 */
export function locationByCode(index: LocationIndex, q: string | undefined): LocationInfo | null {
  const wanted = q?.trim().toLowerCase();
  if (!wanted) return null;
  let byName: LocationInfo | null = null;
  let unknown: LocationInfo | null = null;
  for (const loc of index.locations.values()) {
    if (!loc.known) {
      // An unknown location's placeholder code ("unknown location") is no code to search by.
      if (!unknown && loc.code !== "unknown location" && loc.code.toLowerCase() === wanted) unknown = loc;
      continue;
    }
    if (loc.code.toLowerCase() === wanted) return loc;
    if (!byName && loc.name?.toLowerCase() === wanted) byName = loc;
  }
  return byName ?? unknown;
}

/** Does the item meet this location check? */
export function meetsCheck(index: LocationIndex, itemUid: string, key: LocationCheckKey): boolean {
  return index.items.get(itemUid)?.checks[key] ?? false;
}
