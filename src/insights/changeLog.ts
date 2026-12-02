import type { Pool, PoolClient } from "pg";
import { currentActor } from "../auth/actor.js";
import { release } from "../release.js";

/**
 * The before/after record behind every supplier and cart change.
 *
 * Allied's preferred suppliers and the choices they make in the cart are
 * decisions, not derived data: nothing can rebuild them if they are lost. Each
 * write therefore records the item's whole state on both sides of the change,
 * in the same transaction, so any one change can be put back exactly — see
 * scripts/supplier-rollback.mjs.
 */

type Db = Pool | PoolClient;

export interface SupplierState {
  suppliers: {
    supplier_uid: string;
    is_preferred: boolean;
    supplier_item_number: string | null;
    notes: string | null;
  }[];
  ruledNone: { reason: string | null; set_by: string | null; set_at: string } | null;
}

/** Everything Allied have recorded about who supplies one item. */
export async function supplierStateOf(db: Db, itemUid: string): Promise<SupplierState> {
  // One after another: these often run on a single transaction's client, which
  // takes one query at a time.
  const rows = await db.query(
    `SELECT supplier_uid, is_preferred, supplier_item_number, notes
     FROM platform_item_suppliers WHERE item_uid = $1 ORDER BY supplier_uid`,
    [itemUid],
  );
  const ruling = await db.query(
    `SELECT reason, set_by, set_at FROM platform_item_no_supplier WHERE item_uid = $1`,
    [itemUid],
  );
  return {
    suppliers: rows.rows as SupplierState["suppliers"],
    ruledNone: (ruling.rows[0] as SupplierState["ruledNone"]) ?? null,
  };
}

export interface CartRow {
  item_uid: string;
  supplier_uid: string;
  qty: number | null;
  state: string;
  note: string | null;
  updated_by: string | null;
  updated_at: string;
}

/**
 * One item's saved cart decisions, whole: its rows, Allied's "Keep" on an
 * earlier pick, and whether they took it off this order. Logged together so an
 * undo puts all three back at once.
 */
export interface CartState {
  rows: CartRow[];
  ack: { preferred_supplier_uid: string; acked_at: string } | null;
  takenOff: boolean;
  /** When it was taken off, so an undo puts back the same moment. */
  takenOffAt?: string | null;
}

export async function cartStateOf(db: Db, itemUid: string): Promise<CartState> {
  const rows = await db.query(`SELECT * FROM platform_purchase_cart WHERE item_uid = $1 ORDER BY supplier_uid`, [itemUid]);
  const ack = await db.query(
    `SELECT preferred_supplier_uid, acked_at FROM platform_cart_pick_ack WHERE item_uid = $1`,
    [itemUid],
  );
  const off = await db.query(`SELECT taken_off_at FROM platform_cart_item_off WHERE item_uid = $1`, [itemUid]);
  return {
    rows: rows.rows as CartRow[],
    ack: (ack.rows[0] as CartState["ack"]) ?? null,
    takenOff: off.rows.length > 0,
    takenOffAt: (off.rows[0]?.taken_off_at as string | undefined) ?? null,
  };
}

/** Every item's saved cart decisions, for "Start again". */
export async function cartStateAll(db: Db): Promise<{
  rows: CartRow[];
  acks: { item_uid: string; preferred_supplier_uid: string; acked_at: string }[];
  takenOff: string[];
  takenOffAt: Record<string, string>;
}> {
  const rows = await db.query(`SELECT * FROM platform_purchase_cart ORDER BY item_uid, supplier_uid`);
  const acks = await db.query(`SELECT item_uid, preferred_supplier_uid, acked_at FROM platform_cart_pick_ack ORDER BY item_uid`);
  const off = await db.query(`SELECT item_uid, taken_off_at FROM platform_cart_item_off ORDER BY item_uid`);
  return {
    rows: rows.rows as CartRow[],
    acks: acks.rows as { item_uid: string; preferred_supplier_uid: string; acked_at: string }[],
    takenOff: off.rows.map((r) => r.item_uid as string),
    takenOffAt: Object.fromEntries(off.rows.map((r) => [r.item_uid as string, r.taken_off_at as string])),
  };
}

/*
 * Which release wrote a log row (1.0).
 *
 * "Did this change come from 1.2 or from 1.3?" is the first question when a
 * release is suspected of writing something wrong, and `changed_at` alone only
 * answers it if the deploy time is known to the minute. The version and commit
 * go into `detail`, which is JSONB and which the rollback script reads only for
 * `items`, `inserted`, `scope` and `savedAs`, so adding keys changes nothing it
 * does. A detail that is not a plain object (none today) is left as it is
 * rather than wrapped, so its shape never changes under a reader.
 */
export function stampDetail(detail: unknown): unknown {
  const stamp = { release: release.version, commit: release.commit };
  if (detail == null) return stamp;
  if (typeof detail === "object" && !Array.isArray(detail)) return { ...detail, ...stamp };
  return detail;
}

/*
 * Lead times and minimums (1.1).
 *
 * These are Allied's decisions too, and the next round of questions invites
 * them to change lead times: Hanova's 120 days against a measured 83 moves
 * BN1665G's minimum from 2,771 to about 1,916. Until 1.1 nothing recorded the
 * old figure, so an answer applied by mistake could not be put back. Each edit
 * now logs the rows it touched as they were and as they are, in the same
 * transaction as the write.
 *
 * Log only, by design: supplier-rollback.mjs `log` lists these rows, and its
 * `undo` refuses them (it knows how to write back only supplier and cart
 * state). Putting a lead time or a minimum back is one edit in the dashboard,
 * using the "before" the log shows. They are not backed up either: adding
 * tables to BACKUP_TABLES would mark every existing backup as broken, so the
 * bak_<date>_* copies in RELEASING.md cover them instead.
 */
export type ChangeEntity =
  | "item_supplier"
  | "cart"
  | "supplier_meta"
  | "item_lead_time"
  | "min_stock"
  // 1.20: sign-ins, logins, and the writes that left no record until now.
  | "session"
  | "user"
  | "item_tag"
  | "kit_form"
  | "bom"
  | "stock_count"
  | "stocktake"
  | "snapshot"
  | "sync"
  | "myob_connection";

/** One supplier's lead time, region and notes, as stored; null when nothing is set. */
export async function supplierMetaOf(db: Db, supplierUid: string): Promise<Record<string, unknown> | null> {
  const r = await db.query(
    `SELECT supplier_uid, region, lead_time_days, notes, updated_at
     FROM platform_supplier_meta WHERE supplier_uid = $1`,
    [supplierUid],
  );
  return (r.rows[0] as Record<string, unknown>) ?? null;
}

/** Item-level lead times for these items, as stored. Items with none are absent. */
export async function itemLeadTimesOf(db: Db, itemUids: string[]): Promise<Record<string, unknown>[]> {
  const r = await db.query(
    `SELECT item_uid, lead_time_days, set_by, set_at
     FROM platform_item_lead_time WHERE item_uid = ANY($1) ORDER BY item_uid`,
    [itemUids],
  );
  return r.rows as Record<string, unknown>[];
}

/** Applied minimums for these items, as stored. Items with none are absent. */
export async function minStockOf(db: Db, itemUids: string[]): Promise<Record<string, unknown>[]> {
  const r = await db.query(
    `SELECT item_uid, min_level, basis, window_months, monthly_burn, lead_time_days, set_by, set_at
     FROM platform_min_stock WHERE item_uid = ANY($1) ORDER BY item_uid`,
    [itemUids],
  );
  return r.rows as Record<string, unknown>[];
}

/*
 * Who made a change (1.20).
 *
 * Until 1.20 there was one shared key and no person behind a request, so
 * `changed_by` was whatever the caller passed, in practice "dashboard". Now
 * every request runs as the person signed in (auth/actor.ts), and the name is
 * taken from there, here, in the one function every logged write goes through.
 * A writer cannot forget to pass it, and nothing the browser sends can set it.
 *
 * The person's id goes into `detail.userId`: a name can be changed later, and
 * the id is what Activity filters on. It goes in `detail`, never in `before`
 * or `after`: the rollback script compares the supplier state as text, and one
 * added key there would make every undo report "changed again since".
 *
 * With no actor (the sync, boot, the tests) a row is written exactly as before
 * 1.20: the caller's `changedBy`, else "dashboard", and no `userId`.
 */

/**
 * Pass as `changedBy` for a row that has no person behind it at all, such as
 * a failed sign-in that named no login. `changed_by` is then stored as SQL
 * NULL (Activity lists it as "Unknown") and no `userId` is added, whoever the
 * request was running as. Plain null or undefined still mean "dashboard".
 */
export const NO_ACTOR: unique symbol = Symbol("no actor");

export async function logChange(
  db: Db,
  entry: {
    entity: ChangeEntity;
    itemUid: string | null;
    action: string;
    before: unknown;
    after: unknown;
    detail?: unknown;
    changedBy?: string | null | typeof NO_ACTOR;
  },
): Promise<void> {
  const actor = entry.changedBy === NO_ACTOR ? undefined : currentActor();
  const changedBy = entry.changedBy === NO_ACTOR ? null : (actor?.name ?? entry.changedBy ?? "dashboard");
  let detail = stampDetail(entry.detail);
  // An actor with no id ("server settings") is a name only: there is no user to point at.
  if (actor && actor.userId !== null && detail !== null && typeof detail === "object" && !Array.isArray(detail)) {
    detail = { ...detail, userId: actor.userId };
  }
  await db.query(
    `INSERT INTO platform_change_log (entity, item_uid, action, before, after, detail, changed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.entity,
      entry.itemUid,
      entry.action,
      JSON.stringify(entry.before ?? null),
      JSON.stringify(entry.after ?? null),
      JSON.stringify(detail),
      changedBy,
    ],
  );
}

/** Run `fn` in a transaction on its own client, committing only if it returns. */
export async function inTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
