import type { PoolClient } from "pg";
import { getPool } from "../db.js";
import { BUSINESS_TODAY_SQL } from "../insights/businessDate.js";
import { OPEN_PO_DOC, OUTSTANDING, OUTSTANDING_LINE } from "./openPo.js";

/**
 * Insights schema. Tables prefixed `myob_` are read-only mirrors of MYOB
 * records (source facts). Tables prefixed `platform_` hold data created by
 * this product (interpretations / user input) and are clearly separated so
 * MYOB facts are never mixed with platform conclusions.
 */
const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS sync_runs (
    id BIGSERIAL PRIMARY KEY,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    stats JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS sync_state (
    entity TEXT PRIMARY KEY,
    last_modified_high TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ,
    row_count BIGINT NOT NULL DEFAULT 0,
    last_error TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS myob_items (
    uid TEXT PRIMARY KEY,
    number TEXT,
    name TEXT,
    description TEXT,
    is_active BOOLEAN,
    is_bought BOOLEAN,
    is_sold BOOLEAN,
    is_inventoried BOOLEAN,
    qty_on_hand DOUBLE PRECISION,
    qty_committed DOUBLE PRECISION,
    qty_on_order DOUBLE PRECISION,
    qty_available DOUBLE PRECISION,
    average_cost DOUBLE PRECISION,
    current_value DOUBLE PRECISION,
    base_selling_price DOUBLE PRECISION,
    min_level DOUBLE PRECISION,
    reorder_qty DOUBLE PRECISION,
    primary_supplier_uid TEXT,
    primary_supplier_name TEXT,
    supplier_item_number TEXT,
    last_modified TIMESTAMPTZ,
    raw JSONB,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // MYOB item custom lists, promoted from `raw` to real columns so they can be
  // filtered and sorted. CustomList1/2 are Allied's PRODUCT TYPE and PRODUCT
  // FINISH; CustomList3 is labelled BIN LOCATION but actually holds customer
  // names, so it is stored and deliberately not surfaced yet.
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS product_type TEXT`,
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS product_finish TEXT`,
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS bin_location TEXT`,
  // Per-location stock (LocationDetails[]), available on the item master.
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS location_details JSONB`,
  /*
   * When this row's quantities were last read from MYOB.
   *
   * Critical: MYOB does NOT bump Item.LastModified when a transaction changes a
   * quantity, so a LastModified-filtered incremental sync silently serves stale
   * stock. The items entity is therefore always fully refreshed, and this column
   * is the proof — anything older than the last completed sync is a bug.
   */
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS quantities_as_of TIMESTAMPTZ`,

  // One-time backfill: `raw` already carries these for every synced item, so
  // the new columns are usable before the next sync runs. Guarded so it is a
  // no-op on every boot after the first.
  `UPDATE myob_items SET
     product_type   = NULLIF(raw->'CustomList1'->>'Value', ''),
     product_finish = NULLIF(raw->'CustomList2'->>'Value', ''),
     bin_location   = NULLIF(raw->'CustomList3'->>'Value', ''),
     location_details = CASE WHEN jsonb_typeof(raw->'LocationDetails') = 'array'
                             THEN raw->'LocationDetails' END,
     quantities_as_of = COALESCE(quantities_as_of, synced_at)
   WHERE raw IS NOT NULL AND quantities_as_of IS NULL`,

  /*
   * One-time correction: the sync read `RestockingInformation.PrimarySupplier`,
   * but MYOB's key is `Supplier`. Every item therefore stored a null supplier.
   * `raw` already holds the right value, so repair it in place rather than
   * waiting for the next full sync. Guarded to run only while the column is
   * still empty everywhere.
   */
  `UPDATE myob_items SET
     primary_supplier_uid  = raw->'BuyingDetails'->'RestockingInformation'->'Supplier'->>'UID',
     primary_supplier_name = raw->'BuyingDetails'->'RestockingInformation'->'Supplier'->>'Name',
     reorder_qty = COALESCE(
       NULLIF(raw->'BuyingDetails'->'RestockingInformation'->>'DefaultOrderQuantity','')::double precision,
       reorder_qty)
   WHERE raw IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM myob_items x WHERE x.primary_supplier_uid IS NOT NULL)`,

  `CREATE INDEX IF NOT EXISTS idx_items_product_type ON myob_items (product_type)`,
  `CREATE INDEX IF NOT EXISTS idx_items_product_finish ON myob_items (product_finish)`,

  /*
   * MYOB's own Bill of Materials, from Inventory/Item?$expand=BillOfMaterials.
   * This is a source fact and is kept apart from platform_bom, which holds our
   * build-derived guesses and Allied's manual rows. Unlike derived BOMs it also
   * covers auto-build items, which are never observed as Build transactions.
   */
  `CREATE TABLE IF NOT EXISTS myob_item_bom (
    parent_uid TEXT NOT NULL,
    component_uid TEXT NOT NULL,
    qty_per DOUBLE PRECISION NOT NULL,
    build_qty DOUBLE PRECISION,
    component_number TEXT,
    component_name TEXT,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (parent_uid, component_uid)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_item_bom_component ON myob_item_bom (component_uid)`,

  `CREATE TABLE IF NOT EXISTS myob_locations (
    uid TEXT PRIMARY KEY,
    identifier TEXT,
    name TEXT,
    is_active BOOLEAN,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  /*
   * Inventory by location (1.21, plan A2.9): a location's notes and whether it
   * can sell, from Inventory/Location. Allied write their descriptions there,
   * in MYOB, so they live in one place. Filled by the next sync: the location
   * list carries no high-water mark, so every sync fetches it whole.
   */
  `ALTER TABLE myob_locations ADD COLUMN IF NOT EXISTS can_sell BOOLEAN`,
  `ALTER TABLE myob_locations ADD COLUMN IF NOT EXISTS notes TEXT`,
  /*
   * An item's default sell location (the picking location, M7) and default
   * receive location, from the item record. `raw` already holds both for every
   * synced item, so they are filled here, before the next sync. Touches only
   * rows that disagree with `raw`: none once filled, and after a rollback to
   * 1.20 and forward again (1.20's sync leaves these columns alone) it puts
   * right whatever went stale in between.
   */
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS default_sell_location_uid TEXT`,
  `ALTER TABLE myob_items ADD COLUMN IF NOT EXISTS default_receive_location_uid TEXT`,
  `UPDATE myob_items SET
     default_sell_location_uid = NULLIF(raw->'DefaultSellLocation'->>'UID', ''),
     default_receive_location_uid = NULLIF(raw->'DefaultReceiveLocation'->>'UID', '')
   WHERE raw IS NOT NULL
     AND (default_sell_location_uid IS DISTINCT FROM NULLIF(raw->'DefaultSellLocation'->>'UID', '')
          OR default_receive_location_uid IS DISTINCT FROM NULLIF(raw->'DefaultReceiveLocation'->>'UID', ''))`,

  `CREATE TABLE IF NOT EXISTS myob_suppliers (
    uid TEXT PRIMARY KEY,
    display_id TEXT,
    name TEXT,
    is_active BOOLEAN,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  // Address details added for supplier-region analysis (from Contact/Supplier).
  `ALTER TABLE myob_suppliers ADD COLUMN IF NOT EXISTS city TEXT`,
  `ALTER TABLE myob_suppliers ADD COLUMN IF NOT EXISTS country TEXT`,
  `ALTER TABLE myob_suppliers ADD COLUMN IF NOT EXISTS phone TEXT`,
  `ALTER TABLE myob_suppliers ADD COLUMN IF NOT EXISTS email TEXT`,

  `CREATE TABLE IF NOT EXISTS myob_sale_invoices (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    status TEXT,
    customer_uid TEXT,
    customer_name TEXT,
    total DOUBLE PRECISION,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_sale_invoice_lines (
    invoice_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    unit_price DOUBLE PRECISION,
    total DOUBLE PRECISION,
    description TEXT,
    PRIMARY KEY (invoice_uid, idx)
  )`,

  `CREATE TABLE IF NOT EXISTS myob_sale_orders (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    status TEXT,
    customer_uid TEXT,
    customer_name TEXT,
    promised_date TIMESTAMPTZ,
    total DOUBLE PRECISION,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_sale_order_lines (
    order_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    unit_price DOUBLE PRECISION,
    total DOUBLE PRECISION,
    description TEXT,
    PRIMARY KEY (order_uid, idx)
  )`,

  `CREATE TABLE IF NOT EXISTS myob_purchase_bills (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    status TEXT,
    supplier_uid TEXT,
    supplier_name TEXT,
    total DOUBLE PRECISION,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_purchase_bill_lines (
    bill_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    unit_price DOUBLE PRECISION,
    total DOUBLE PRECISION,
    description TEXT,
    PRIMARY KEY (bill_uid, idx)
  )`,

  `CREATE TABLE IF NOT EXISTS myob_purchase_orders (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    status TEXT,
    supplier_uid TEXT,
    supplier_name TEXT,
    promised_date TIMESTAMPTZ,
    total DOUBLE PRECISION,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_purchase_order_lines (
    order_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    received_qty DOUBLE PRECISION,
    unit_price DOUBLE PRECISION,
    total DOUBLE PRECISION,
    description TEXT,
    PRIMARY KEY (order_uid, idx)
  )`,

  `CREATE TABLE IF NOT EXISTS myob_builds (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    memo TEXT,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_build_lines (
    build_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    unit_cost DOUBLE PRECISION,
    PRIMARY KEY (build_uid, idx)
  )`,

  `CREATE TABLE IF NOT EXISTS myob_adjustments (
    uid TEXT PRIMARY KEY,
    number TEXT,
    date TIMESTAMPTZ,
    memo TEXT,
    last_modified TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS myob_adjustment_lines (
    adjustment_uid TEXT NOT NULL,
    idx INTEGER NOT NULL,
    item_uid TEXT,
    qty DOUBLE PRECISION,
    unit_cost DOUBLE PRECISION,
    memo TEXT,
    PRIMARY KEY (adjustment_uid, idx)
  )`,

  /*
   * Inventory by location (1.21, plan A2.9). All additive.
   *
   * The location MYOB recorded on each transaction line (`Lines[].Location`):
   * which location an invoice was picked from, a bill received into, a build
   * drew on, an adjustment moved. Sale-order lines say where an open order
   * will pick from. The location list is `myob_locations`, joined by uid; a
   * uid it doesn't hold is shown as "unknown location", never dropped. A line
   * stored before this column existed holds null until the sync fetches its
   * document again, and reads "location not recorded".
   *
   * Purchase-order lines are left out: nothing in A2 reads them.
   */
  `ALTER TABLE myob_sale_invoice_lines ADD COLUMN IF NOT EXISTS location_uid TEXT`,
  `ALTER TABLE myob_sale_order_lines ADD COLUMN IF NOT EXISTS location_uid TEXT`,
  `ALTER TABLE myob_purchase_bill_lines ADD COLUMN IF NOT EXISTS location_uid TEXT`,
  `ALTER TABLE myob_build_lines ADD COLUMN IF NOT EXISTS location_uid TEXT`,
  `ALTER TABLE myob_adjustment_lines ADD COLUMN IF NOT EXISTS location_uid TEXT`,
  // The account an adjustment line posts to, and the adjustment as MYOB sent
  // it: how Allied's own "journals to shift stock" look, for Part C.
  `ALTER TABLE myob_adjustment_lines ADD COLUMN IF NOT EXISTS account_uid TEXT`,
  `ALTER TABLE myob_adjustment_lines ADD COLUMN IF NOT EXISTS account_display_id TEXT`,
  `ALTER TABLE myob_adjustments ADD COLUMN IF NOT EXISTS raw JSONB`,
  /*
   * How the history fills. Adjustments, bills and builds carry no
   * LastModified high-water mark (MYOB sends none on them), so every sync
   * fetches them whole and the first one after this release fills their
   * lines; sale orders are fetched whole on every sync (1.16). Sale invoices
   * are fetched incrementally, so an older invoice gets its location at the
   * next full sync (Sync now → Full), as plan A2.9 has it. That is left to an
   * admin on purpose: a full invoice fetch also runs the deleted-records check
   * (1.16), which removes invoices MYOB has stopped sending and so moves
   * demand, and that is announced, not slipped in with a release.
   */

  /*
   * Records the sync removed because MYOB no longer sends them (1.16,
   * sync/reconcile.ts): the header and its lines as they were, kept so a
   * removal can always be read back. Nothing reads it to compute a figure.
   */
  `CREATE TABLE IF NOT EXISTS myob_removed_docs (
    id BIGSERIAL PRIMARY KEY,
    entity TEXT NOT NULL,
    uid TEXT NOT NULL,
    number TEXT,
    doc_date TIMESTAMPTZ,
    header JSONB NOT NULL,
    lines JSONB NOT NULL DEFAULT '[]'::jsonb,
    run_id BIGINT,
    removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // Product relationships. source='derived' rows are regenerated from MYOB
  // Build transactions each sync; source='user' rows are Allied-provided and
  // never touched by the sync.
  `CREATE TABLE IF NOT EXISTS platform_bom (
    parent_uid TEXT NOT NULL,
    component_uid TEXT NOT NULL,
    source TEXT NOT NULL,
    qty_per DOUBLE PRECISION NOT NULL,
    build_count INTEGER NOT NULL DEFAULT 0,
    last_observed TIMESTAMPTZ,
    confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (parent_uid, component_uid, source)
  )`,

  /*
   * Effective BOM: one row per parent+component pair, chosen across three
   * sources in strict precedence.
   *
   *   user    — Allied typed it deliberately, to correct something. A sync must
   *             never silently overwrite a human decision.
   *   myob    — MYOB's own Bill of Materials. Verified against Allied's file on
   *             18 Aug 2026: 489 of 496 pairs that could be cross-checked match
   *             the quantities actually consumed by build transactions exactly,
   *             and it covers 299 extra live parents (kits, bolt packs, spacer
   *             bar kits) that are pre-packed and so never produce a build.
   *   derived — inferred from observed builds. Weakest: a pair seen in a single
   *             build is one noisy observation, which is exactly where the 3
   *             disagreements above came from.
   *
   * From 1.23 (Anthony, 7 Dec 2026, plan B4): for an item MYOB has a recipe
   * for, a line seen in builds that MYOB's recipe doesn't list no longer
   * counts. On the 5 Dec copy 23 MYOB recipes carried 35 such lines, mostly
   * a substitute used in some builds (another washer, another rod length),
   * and because buildable is set by the scarcest line they held kits down:
   * BP24100G read 2 buildable against 131 from MYOB's own recipe. Allied-
   * entered lines still count, and an item with no MYOB recipe keeps every
   * line seen in builds. The lines stay in platform_bom, and the item page
   * shows them, marked as not counted. Rows only: the columns are unchanged,
   * so a 1.22 boot puts the old definition back.
   *
   * Losing rows stay in their own tables so the UI can show what was overridden
   * rather than hiding the disagreement.
   */
  `CREATE OR REPLACE VIEW effective_bom AS
   SELECT DISTINCT ON (parent_uid, component_uid)
          parent_uid, component_uid, source, qty_per, build_count,
          last_observed, confidence, updated_at
   FROM (
     SELECT parent_uid, component_uid, source, qty_per, build_count,
            last_observed, confidence, updated_at
     FROM platform_bom pb
     WHERE pb.source <> 'derived'
        OR NOT EXISTS (SELECT 1 FROM myob_item_bom m WHERE m.parent_uid = pb.parent_uid)
     UNION ALL
     SELECT parent_uid, component_uid, 'myob'::text, qty_per, 0::int,
            synced_at, 1.0::double precision, synced_at
     FROM myob_item_bom
   ) sources
   ORDER BY parent_uid, component_uid,
            CASE source WHEN 'user' THEN 0 WHEN 'myob' THEN 1 ELSE 2 END`,

  // Allied-assigned suppliers per item. A product may have several; exactly
  // one may be marked preferred, which becomes the item's effective supplier.
  // Platform data only — MYOB's own primary-supplier field is never written.
  `CREATE TABLE IF NOT EXISTS platform_item_suppliers (
    item_uid TEXT NOT NULL,
    supplier_uid TEXT NOT NULL,
    is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
    supplier_item_number TEXT,
    notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (item_uid, supplier_uid)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_item_supplier_preferred
     ON platform_item_suppliers (item_uid) WHERE is_preferred`,
  `CREATE INDEX IF NOT EXISTS idx_item_supplier_supplier
     ON platform_item_suppliers (supplier_uid)`,

  /*
   * Allied's ruling that an item has NO supplier.
   *
   * `platform_item_suppliers` can say who supplies an item, but it has no way
   * to say that nobody does: deleting the preferred row just falls through to
   * MYOB's primary field, and then to whoever last billed the item. That
   * fall-through is right for an item nobody has ruled on, and wrong for one
   * Allied have deliberately unassigned — the supplier would quietly come
   * back from purchase history.
   *
   * A row here is that missing third state, and it suppresses both fallbacks.
   * It is mutually exclusive with a preferred row in platform_item_suppliers:
   * assigning a supplier clears the ruling, and making the ruling clears the
   * preference. Platform data only — MYOB's own item master is never written.
   */
  `CREATE TABLE IF NOT EXISTS platform_item_no_supplier (
    item_uid TEXT PRIMARY KEY,
    reason TEXT,
    set_by TEXT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // Allied-managed supplier attributes (region label, lead time, notes).
  // Platform data only — never written to MYOB. A row exists only once a
  // user edits something; region falls back to an auto label derived from
  // the MYOB address country.
  `CREATE TABLE IF NOT EXISTS platform_supplier_meta (
    supplier_uid TEXT PRIMARY KEY,
    region TEXT,
    lead_time_days DOUBLE PRECISION,
    notes TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  /*
   * ---- P1: stocktake-anchored stock ledger -------------------------------
   *
   * Every line that physically moves stock, in one place. This is the ledger's
   * spine and the audit trail behind every on-hand figure.
   *
   * Purchase orders and sale orders are deliberately absent: they are intent,
   * not movement. Counting them would double-count stock that has not arrived
   * or has not shipped.
   *
   * NOTE ON TIME ZONES: MYOB returns transaction dates at midnight with no zone,
   * and they are stored as timestamptz, so they sit at midnight UTC. Casting
   * with a bare ::date would use whatever session timezone happens to be set;
   * pinning it to UTC makes the calendar date match what MYOB actually sent,
   * regardless of who is querying from where.
   *
   * NOTE ON DATES: MYOB returns transaction dates with no time component (0 of
   * 1,314 adjustments carry one), so same-day ordering is unknowable. The ledger
   * therefore treats a physical count as the last word on its date — movements
   * are applied only from the day *after* an anchor.
   */
  `CREATE OR REPLACE VIEW stock_movements AS
     SELECT h.uid AS doc_uid, 'bill'::text AS kind, h.number AS doc_number,
            (h.date AT TIME ZONE 'UTC')::date AS moved_on, l.item_uid, l.qty::double precision AS qty,
            h.supplier_name AS party, NULL::text AS memo
     FROM myob_purchase_bill_lines l
     JOIN myob_purchase_bills h ON h.uid = l.bill_uid
     WHERE l.item_uid IS NOT NULL AND l.qty IS NOT NULL
     UNION ALL
     SELECT h.uid, 'invoice', h.number, (h.date AT TIME ZONE 'UTC')::date, l.item_uid,
            (-l.qty)::double precision, h.customer_name, NULL
     FROM myob_sale_invoice_lines l
     JOIN myob_sale_invoices h ON h.uid = l.invoice_uid
     WHERE l.item_uid IS NOT NULL AND l.qty IS NOT NULL
     UNION ALL
     SELECT h.uid, 'build', h.number, (h.date AT TIME ZONE 'UTC')::date, l.item_uid,
            l.qty::double precision, NULL, h.memo
     FROM myob_build_lines l
     JOIN myob_builds h ON h.uid = l.build_uid
     WHERE l.item_uid IS NOT NULL AND l.qty IS NOT NULL
     UNION ALL
     SELECT h.uid, 'adjustment', h.number, (h.date AT TIME ZONE 'UTC')::date, l.item_uid,
            l.qty::double precision, NULL, COALESCE(NULLIF(l.memo, ''), h.memo)
     FROM myob_adjustment_lines l
     JOIN myob_adjustments h ON h.uid = l.adjustment_uid
     WHERE l.item_uid IS NOT NULL AND l.qty IS NOT NULL`,

  /*
   * Allied's confirmation that a given MYOB adjustment was a physical count.
   * Detection proposes candidates by memo wording; a person decides. Memo
   * wording is inconsistent enough ("Stock Count", "STOCK TAKE", "COUNT QTY" —
   * 51 strict matches vs 159 loose) that a regex must never silently define an
   * anchor.
   */
  `CREATE TABLE IF NOT EXISTS platform_stocktake_confirmation (
    adjustment_uid TEXT PRIMARY KEY,
    is_stocktake BOOLEAN NOT NULL,
    confirmed_by TEXT,
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note TEXT
  )`,

  /*
   * Physical counts — the reference points the whole ledger hangs off.
   *
   * `counted_qty` is the stock level the count asserted. For a count Allied
   * types in, that is the number they counted. For one recovered from a MYOB
   * adjustment it is the running balance immediately after that adjustment,
   * because a MYOB adjustment records a *delta*, never the counted figure
   * (their own memo: "N8S16 COUNT QTY 66 … QTY 919 ADDED").
   *
   * `drift_qty` is what the count corrected — how far MYOB had drifted from
   * physical reality at that moment. It is the single most useful number here
   * and is only knowable at a count.
   */
  `CREATE TABLE IF NOT EXISTS platform_stock_count (
    id BIGSERIAL PRIMARY KEY,
    item_uid TEXT NOT NULL,
    count_date DATE NOT NULL,
    counted_qty DOUBLE PRECISION NOT NULL,
    drift_qty DOUBLE PRECISION,
    source TEXT NOT NULL,
    source_ref TEXT,
    entered_by TEXT,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_count_unique
     ON platform_stock_count (item_uid, count_date, COALESCE(source_ref, ''))`,
  `CREATE INDEX IF NOT EXISTS idx_stock_count_item_date
     ON platform_stock_count (item_uid, count_date DESC)`,

  /*
   * Daily position snapshot — the permanent historical trail.
   *
   * Every figure here is computed by this platform from its own movement
   * ledger and its own open-order arithmetic. `myob_on_hand` is stored only as
   * a comparison column so divergence can be shown and explained; it is never
   * an input to on_hand, committed or free.
   *
   * Rows are immutable once written: this is what "look back at these numbers
   * historically" means, and rewriting history would defeat it.
   */
  `CREATE TABLE IF NOT EXISTS platform_daily_position (
    as_at_date DATE NOT NULL,
    item_uid TEXT NOT NULL,
    on_hand DOUBLE PRECISION,
    committed DOUBLE PRECISION,
    free_stock DOUBLE PRECISION,
    on_order DOUBLE PRECISION,
    average_cost DOUBLE PRECISION,
    stock_value DOUBLE PRECISION,
    basis TEXT NOT NULL,
    anchor_date DATE,
    anchor_source TEXT,
    myob_on_hand DOUBLE PRECISION,
    myob_committed DOUBLE PRECISION,
    divergence DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (as_at_date, item_uid)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_position_item
     ON platform_daily_position (item_uid, as_at_date DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_position_date
     ON platform_daily_position (as_at_date)`,

  /*
   * The platform's position for every item **as at any date** — one definition
   * the whole product reads, at today's date or a historical one.
   *
   * on_hand comes from the anchored ledger, committed from our own open sale
   * orders, on_order from our own unreceived purchase orders. MYOB's raw
   * quantities appear only as myob_* comparison columns; a guard test stops
   * anything outside the sync, schema and ledger reading them.
   *
   * Three cases, distinguished by `basis`:
   *   counted        — rolled forward from a physical count on or before the date
   *   reconstructed  — rolled forward from the conversion balance, or backwards
   *                    through it, which is ordinary reconstruction and valid
   *   precedes_count — the date sits before a physical count, so no number is
   *                    returned. A count absorbs drift no document explains, and
   *                    reading back through one produces nonsense.
   */
  `CREATE OR REPLACE FUNCTION item_position_at(p_as_at date)
   RETURNS TABLE (
     item_uid text, on_hand double precision, committed double precision,
     free_stock double precision, on_order double precision,
     anchor_date date, anchor_source text, anchor_qty double precision,
     movements_since_anchor double precision, has_anchor boolean,
     myob_on_hand double precision, myob_committed double precision,
     divergence double precision, basis text
   )
   LANGUAGE sql STABLE AS $fn$
     WITH anchor AS (
       SELECT DISTINCT ON (sc.item_uid)
              sc.item_uid, sc.count_date, sc.counted_qty, sc.source
       FROM platform_stock_count sc
       WHERE sc.count_date <= p_as_at
       ORDER BY sc.item_uid, sc.count_date DESC,
                (sc.source <> 'opening_balance') DESC, sc.id DESC
     ),
     later_count AS (
       SELECT DISTINCT ON (sc.item_uid) sc.item_uid
       FROM platform_stock_count sc
       WHERE sc.count_date > p_as_at AND sc.source <> 'opening_balance'
       ORDER BY sc.item_uid, sc.count_date ASC
     ),
     opening AS (
       SELECT DISTINCT ON (sc.item_uid) sc.item_uid, sc.count_date, sc.counted_qty
       FROM platform_stock_count sc
       WHERE sc.source = 'opening_balance'
       ORDER BY sc.item_uid, sc.count_date ASC
     ),
     since_anchor AS (
       SELECT m.item_uid, SUM(m.qty)::double precision AS qty
       FROM stock_movements m JOIN anchor a ON a.item_uid = m.item_uid
       WHERE m.moved_on > a.count_date AND m.moved_on <= p_as_at
       GROUP BY m.item_uid
     ),
     back_from_opening AS (
       SELECT m.item_uid, SUM(m.qty)::double precision AS qty
       FROM stock_movements m JOIN opening o ON o.item_uid = m.item_uid
       WHERE m.moved_on > p_as_at AND m.moved_on <= o.count_date
       GROUP BY m.item_uid
     ),
     /*
      * Open orders, as at the date.
      *
      * THE DATE BOUND IS NOT SYMMETRIC, and it has to not be. Whether an order
      * is open is a fact about right now — MYOB keeps no status history — so
      * for today's position every currently-open order counts, whatever date it
      * carries. Bounding today's figure by the order date dropped future-dated
      * orders entirely: 31,600 units across two orders (00064178 dated 1 Dec,
      * 00064685 dated 1 Sep) were reserved in MYOB and read here as free stock,
      * which is the exact failure this product exists to prevent.
      *
      * For a date in the past the bound is the best proxy available for "had
      * this order been raised yet", so it stays. Hence: apply it only while the
      * as-at date is behind today.
      */
     our_committed AS (
       SELECT l.item_uid, SUM(l.qty)::double precision AS qty
       FROM myob_sale_order_lines l
       JOIN myob_sale_orders o ON o.uid = l.order_uid
       WHERE UPPER(COALESCE(o.status, '')) = 'OPEN'
         AND l.item_uid IS NOT NULL
         AND (o.date::date <= p_as_at OR p_as_at >= ${BUSINESS_TODAY_SQL})
       GROUP BY l.item_uid
     ),
     /*
      * Stock on order: the rule in src/sync/openPo.ts (1.2), the same text
      * ownedPositions and every other open-PO reader use. It drops the
      * reversal documents MYOB leaves Open after a billed PO is reversed,
      * which counted 194,147 units nobody was waiting for (WSBT450G read
      * 112,897 on order against MYOB's 0), and lands on MYOB's own figure to
      * 24 units. Only this body changed: the arguments and RETURNS TABLE are
      * as before, so an older release's boot can put its own body back.
      */
     our_on_order AS (
       SELECT l.item_uid, SUM(${OUTSTANDING("l")})::double precision AS qty
       FROM myob_purchase_order_lines l
       JOIN myob_purchase_orders o ON o.uid = l.order_uid
       WHERE ${OPEN_PO_DOC("o")}
         AND ${OUTSTANDING_LINE("l")}
         AND (o.date::date <= p_as_at OR p_as_at >= ${BUSINESS_TODAY_SQL})
       GROUP BY l.item_uid
     ),
     /*
      * What we recorded on the day, for a day that has closed.
      *
      * The two CTEs above are the best reconstruction available from today's
      * data, and for committed and on-order that is not good enough — both are
      * unreconstructable in principle, for two separate reasons:
      *
      *   - An order that has since closed vanishes. 2,391 of 2,412 sale orders
      *     are already ConvertedToInvoice, and MYOB records only that they are
      *     closed now, never when they closed. On the purchase side received_qty
      *     is overwritten in place as goods arrive, so a container that landed
      *     yesterday retroactively empties every on-order figure before it.
      *   - A future-dated order is excluded by the date bound above. MYOB's
      *     order Date is the promised date, not the entry date, so the bound is
      *     a poor proxy for "had this been raised yet" and for a future-dated
      *     order it is guaranteed wrong. Order 00064178 (28,600 units, dated
      *     1 Dec) has existed since before the history starts and is dropped
      *     from every historical date.
      *
      * The daily snapshot recorded both figures while the day was open, which
      * makes it the only correct source for a closed day — so it wins there.
      *
      * The bound is strict. TODAY's row is a snapshot as of the last sync, and
      * the recompute above is live, so for today the recompute is the better
      * answer and this CTE is deliberately empty. Dates before the history
      * starts have no row and fall back to the reconstruction, which is what
      * the hasSnapshot flag warns the reader about.
      *
      * on_hand is NOT taken from here. It reconstructs from the anchored ledger
      * at any date, it should move if a document is entered late, and keeping
      * the two paths independent is what lets a stored row be checked against a
      * fresh calculation. Read the snapshot for what cannot be recomputed;
      * recompute what can, and use the snapshot to audit it.
      */
     snapshot AS (
       SELECT dp.item_uid, dp.committed, dp.on_order
       FROM platform_daily_position dp
       WHERE dp.as_at_date = p_as_at
         AND p_as_at < ${BUSINESS_TODAY_SQL}
     ),
     resolved AS (
       SELECT i.uid AS item_uid,
              CASE
                WHEN a.item_uid IS NOT NULL
                  THEN a.counted_qty + COALESCE(sa.qty, 0)
                WHEN lc.item_uid IS NOT NULL THEN NULL
                WHEN op.item_uid IS NOT NULL
                  THEN op.counted_qty - COALESCE(bo.qty, 0)
                ELSE NULL
              END::double precision AS on_hand,
              COALESCE(sn.committed, oc.qty, 0)::double precision AS committed,
              COALESCE(sn.on_order, oo.qty, 0)::double precision AS on_order,
              COALESCE(a.count_date, op.count_date) AS anchor_date,
              CASE
                WHEN a.item_uid IS NOT NULL THEN a.source
                WHEN lc.item_uid IS NOT NULL THEN NULL
                WHEN op.item_uid IS NOT NULL THEN 'opening_balance_rolled_back'
              END AS anchor_source,
              /*
               * The working, in both directions.
               *
               * Rolling BACK from the conversion balance is still a reference
               * point plus a movement — the movement is just negative, being
               * the documents between this date and the balance, undone. These
               * two columns used to be null and zero in that branch, so the
               * month-end export shipped 3,064 rows whose "reference qty" and
               * "movements since" were blank, and the item page said "no
               * movements since" against a figure that had plainly moved.
               *
               * The invariant now holds whichever way the ledger ran:
               *   anchor_qty + movements_since_anchor = on_hand
               */
              CASE
                WHEN a.item_uid IS NOT NULL THEN a.counted_qty
                WHEN lc.item_uid IS NOT NULL THEN NULL
                WHEN op.item_uid IS NOT NULL THEN op.counted_qty
              END::double precision AS anchor_qty,
              CASE
                WHEN a.item_uid IS NOT NULL THEN COALESCE(sa.qty, 0)
                WHEN lc.item_uid IS NOT NULL THEN NULL
                WHEN op.item_uid IS NOT NULL THEN -COALESCE(bo.qty, 0)
                ELSE 0
              END::double precision AS movements_since_anchor,
              (a.item_uid IS NOT NULL) AS has_anchor,
              i.qty_on_hand::double precision AS myob_on_hand,
              i.qty_committed::double precision AS myob_committed,
              CASE
                WHEN a.item_uid IS NOT NULL AND a.source <> 'opening_balance' THEN 'counted'
                WHEN lc.item_uid IS NOT NULL AND a.item_uid IS NULL THEN 'precedes_count'
                WHEN a.item_uid IS NOT NULL OR op.item_uid IS NOT NULL THEN 'reconstructed'
                ELSE 'no_opening_balance'
              END AS basis
       FROM myob_items i
       LEFT JOIN anchor a ON a.item_uid = i.uid
       LEFT JOIN later_count lc ON lc.item_uid = i.uid
       LEFT JOIN opening op ON op.item_uid = i.uid
       LEFT JOIN since_anchor sa ON sa.item_uid = i.uid
       LEFT JOIN back_from_opening bo ON bo.item_uid = i.uid
       LEFT JOIN our_committed oc ON oc.item_uid = i.uid
       LEFT JOIN our_on_order oo ON oo.item_uid = i.uid
       LEFT JOIN snapshot sn ON sn.item_uid = i.uid
     )
     -- free_stock is never read from the snapshot: it is derived from whichever
     -- on_hand and committed won above, so it can never contradict its own
     -- inputs the way a stored copy of it could.
     SELECT item_uid, on_hand, committed,
            (on_hand - committed)::double precision AS free_stock,
            on_order, anchor_date, anchor_source, anchor_qty,
            movements_since_anchor, has_anchor, myob_on_hand, myob_committed,
            (on_hand - COALESCE(myob_on_hand, 0))::double precision AS divergence,
            basis
     FROM resolved
   $fn$`,

  // Today's position, so existing callers need no change.
  /*
   * Today's position. CURRENT_DATE would be the *database's* today, and the
   * database runs in UTC — 12-13 hours behind New Zealand, so for much of each
   * NZ day it names yesterday. Allied's calendar decides what "today" means.
   */
  `CREATE OR REPLACE VIEW item_position AS
     SELECT * FROM item_position_at(${BUSINESS_TODAY_SQL})`,

  /*
   * ---- P4: Allied's own free-text tags -----------------------------------
   *
   * Many per item, user-created, filterable. This is also how the brief's
   * "never require new item codes" rule is honoured: Allied carry a backlog of
   * dead codes in MYOB that cannot be deleted and will not create new ones, so
   * every classification problem has to be solvable against the existing SKU.
   *
   * Tags are platform data and never written to MYOB. Stored lower-cased for
   * matching with the original casing kept for display, so "Slow Movers" and
   * "slow movers" are one tag rather than two.
   */
  `CREATE TABLE IF NOT EXISTS platform_item_tags (
    item_uid TEXT NOT NULL,
    tag_key TEXT NOT NULL,
    tag TEXT NOT NULL,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (item_uid, tag_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_item_tags_key ON platform_item_tags (tag_key)`,

  /*
   * ---- P5 + P6: the purchasing cart ---------------------------------------
   *
   * The old purchasing view was a stateless recomputation: it bucketed each item
   * under exactly one supplier and kept nothing, so there was nowhere to put an
   * edited quantity, a removal, a supplier choice or a deliberate split. All of
   * P5's and P6's requirements need state, which is what this table is.
   *
   * A row is one (item, supplier) decision. An item below its minimum appears
   * under every supplier tagged against it — that is the P6 fix — and these rows
   * record what Allied decided to do about each appearance.
   *
   * `state`:
   *   suggested — the platform's recommendation, untouched
   *   edited    — Allied changed the quantity; they always want the final call
   *   removed   — struck from this supplier's order
   *   selected  — chosen as THE supplier, which removes the item elsewhere
   *   split     — deliberately ordered from more than one supplier at once
   */
  `CREATE TABLE IF NOT EXISTS platform_purchase_cart (
    item_uid TEXT NOT NULL,
    supplier_uid TEXT NOT NULL,
    qty DOUBLE PRECISION,
    state TEXT NOT NULL DEFAULT 'suggested',
    note TEXT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (item_uid, supplier_uid)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cart_supplier ON platform_purchase_cart (supplier_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_state ON platform_purchase_cart (state)`,

  /*
   * ---- Minimum stock levels -----------------------------------------------
   *
   * Allied's own minimum per item, replacing MYOB's. MYOB's figure was set by
   * hand years ago and never maintained, and because it fed the below-minimum
   * flag, the risk score and every purchase suggestion, a stale number kept
   * putting the wrong items on the order list. It is still mirrored on
   * myob_items for reference but no longer drives anything.
   *
   * The rule is the one Allied asked for: average monthly consumption over a
   * chosen window (6, 12 or 18 months) × the supplier's lead time in months —
   * the stock needed to survive the wait for a replacement. A row is a decision
   * made on the Minimum Stock Review page:
   *
   *   basis = 'window'  computed from the window in window_months; the burn
   *                     rate and lead time used are stored so the figure can
   *                     be explained and re-derived later
   *   basis = 'manual'  typed in by Allied; never touched by a bulk action
   *
   * The number is frozen when applied rather than recomputed nightly: a
   * minimum that drifts silently is one nobody can explain. The review page
   * shows where today's figure has moved away from the applied one, and a
   * recalculate action brings window-based rows up to date on request.
   */
  `CREATE TABLE IF NOT EXISTS platform_min_stock (
    item_uid TEXT PRIMARY KEY,
    min_level DOUBLE PRECISION NOT NULL,
    basis TEXT NOT NULL,
    window_months INTEGER,
    monthly_burn DOUBLE PRECISION,
    lead_time_days DOUBLE PRECISION,
    set_by TEXT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (basis IN ('window', 'manual')),
    CHECK (basis <> 'window' OR window_months IN (6, 12, 18))
  )`,

  /*
   * A lead time Allied set on one item, in days.
   *
   * Lead time is otherwise a property of the supplier — Allied's figure on
   * platform_supplier_meta, else the median measured from their orders — and
   * that is still where it usually belongs. This row is for the item that does
   * not fit its supplier's pattern, and for the item whose supplier has no
   * measurable history at all, so it can still be given a minimum. It wins
   * over both supplier figures wherever lead time is read: the order quantity,
   * the cover-below-lead-time warning, the cart and the minimum stock rule.
   */
  `CREATE TABLE IF NOT EXISTS platform_item_lead_time (
    item_uid TEXT PRIMARY KEY,
    lead_time_days DOUBLE PRECISION NOT NULL CHECK (lead_time_days > 0 AND lead_time_days <= 365),
    set_by TEXT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  /*
   * Measured supplier lead time: purchase order raised to goods billed.
   *
   * Promised dates exist on only 30 orders, but 1,153 of 1,265 converted orders
   * match their bill by number and supplier, which gives what actually happened
   * rather than what was promised.
   *
   * SAME-DAY PAIRS ARE EXCLUDED, and this is the whole accuracy of the figure.
   * 31% of matched pairs are billed on the day the order was raised — 359 of
   * 1,158. A container cannot cross from China in zero days, so those rows are
   * not a wait at all: the paperwork was entered after the goods turned up.
   *
   * Leaving them in does not merely add noise, it dominates the answer, because
   * for several suppliers they are most of the sample. HOBSON has 13 pairs, 7 of
   * them same-day, so the plain median was 0 days. HANOVA read 40 days against a
   * real 83, TONG MING 18 against 42. Planning a reorder against 40 days when
   * the goods take 83 is how a stockout happens.
   *
   * The trade-off is deliberate: excluding same-day slightly overstates local
   * suppliers Allied genuinely buy from over the counter (Specialised Washers
   * moves from 2 days to 4). Overstating a two-day local wait is harmless;
   * understating a three-month import is not.
   *
   * `orders_measured` counts only the pairs actually used, and
   * `same_day_excluded` is reported so a thin or heavily-filtered measurement is
   * visible rather than implied.
   */
  // Columns changed shape, and CREATE OR REPLACE cannot rename or reorder them.
  `DROP VIEW IF EXISTS supplier_lead_time`,
  `CREATE VIEW supplier_lead_time AS
   WITH pairs AS (
     SELECT o.supplier_uid, (b.date::date - o.date::date) AS days
     FROM myob_purchase_orders o
     JOIN myob_purchase_bills b
       ON b.number = o.number AND b.supplier_uid = o.supplier_uid
     WHERE b.date >= o.date AND o.supplier_uid IS NOT NULL
   )
   SELECT supplier_uid,
          COUNT(*) FILTER (WHERE days > 0)::int AS orders_measured,
          COUNT(*) FILTER (WHERE days = 0)::int AS same_day_excluded,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY days)
            FILTER (WHERE days > 0)::int AS median_lead_days,
          MAX(days) FILTER (WHERE days > 0)::int AS slowest_lead_days
   FROM pairs
   GROUP BY supplier_uid
   HAVING COUNT(*) FILTER (WHERE days > 0) > 0`,

  /*
   * ---- P7: kits and components --------------------------------------------
   *
   * The same physical thing exists in two forms. A bolt pack is either bought
   * complete from a specialist supplier, or made here from a bolt, a nut and
   * two washers. Allied do both, and the file proves it: BP1675G was billed in
   * container loads of 6,000-10,000 every few months and built in-house in
   * batches of 50-1,450 in between.
   *
   * Treating those two forms as unrelated item codes is what produced the three
   * failures in the brief: stock counted twice, components ordered that are
   * already in the building, and an afternoon of spreadsheet reconciliation
   * each month.
   *
   * THE COUNTING RULE, stated once and enforced everywhere below: a unit is
   * counted in the form it is physically held in. Four loose bolts are four
   * bolts; the same four inside a sealed pack are one pack. Embedded quantities
   * are therefore a VIEW of stock already valued under the kit, never an
   * addition to it, and kitReconciliation() proves the total is unchanged.
   */

  /*
   * Allied's override, for the rare item where the bills mislead.
   *
   * Two values only, and the default is derived rather than stored:
   *   made_here   — its shortfall is a build sheet, not a purchase order
   *   buy_allowed — buying it complete is a real option
   *
   * An earlier version carried four states plus a graded-evidence model plus a
   * confirmation queue, all of it built to serve one rule that turned out to
   * move a single item. It was removed. What survives is the part that pays:
   * a default read straight from purchase bills, and a way to disagree with it.
   */
  `CREATE TABLE IF NOT EXISTS platform_kit_policy (
    item_uid TEXT PRIMARY KEY,
    form TEXT NOT NULL,
    note TEXT,
    decided_by TEXT,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  /*
   * How each recipe parent is sourced, decided by one question: has Allied ever
   * actually bought it complete?
   *
   * Purchase bills answer that and nothing else is consulted. In particular
   * MYOB's "I buy this item" checkbox is ignored: 51 recipe parents carry it
   * with no purchase behind it, and acting on it once withheld 1,539 stainless
   * nuts from an order Allied genuinely needed. A checkbox is not a purchase.
   *
   * On the live file this splits 500 made-here against 13 bought-complete.
   * "Hybrid" needs no state of its own — an item bought before simply has
   * buying allowed, and the build comparison sits alongside it either way.
   */
  // Both views changed shape, and CREATE OR REPLACE cannot drop or reorder
  // columns. kit_form depended on kit_candidate, so it goes first.
  `DROP VIEW IF EXISTS kit_form`,
  `DROP VIEW IF EXISTS kit_candidate`,
  `DROP VIEW IF EXISTS kit_embedded_stock`,
  // Dropped on 26 Aug 2026 — see the note further down. It read today's
  // position, so it must not be left behind for someone to reach for again.
  `DROP VIEW IF EXISTS kit_build_option`,
  `CREATE VIEW kit_form AS
   WITH billed AS (
     /*
      * What Allied have ACTUALLY paid, weighted across every bill.
      *
      * Not MYOB's average_cost, which for a built item is the cost of building
      * it: BP1675S16 carries an average_cost of $12.86 and has never once been
      * purchased. Presenting that as a purchase price invented a buying option
      * that does not exist. A buy price exists only where a bill exists.
      */
     SELECT l.item_uid, SUM(l.qty)::double precision AS qty,
            COUNT(DISTINCT l.bill_uid)::int AS bills, MAX(h.date) AS last_bought,
            (SUM(l.total) / NULLIF(SUM(l.qty), 0))::double precision AS buy_price,
            (ARRAY_AGG(h.supplier_name ORDER BY h.date DESC))[1] AS last_supplier
     FROM myob_purchase_bill_lines l
     JOIN myob_purchase_bills h ON h.uid = l.bill_uid
     WHERE l.item_uid IS NOT NULL AND l.qty > 0
     GROUP BY l.item_uid
   ),
   built AS (
     SELECT bl.item_uid, SUM(bl.qty)::double precision AS qty,
            COUNT(*)::int AS build_lines, MAX(b.date) AS last_built
     FROM myob_build_lines bl
     JOIN myob_builds b ON b.uid = bl.build_uid
     WHERE bl.qty > 0 AND bl.item_uid IS NOT NULL
     GROUP BY bl.item_uid
   ),
   recipe AS (
     SELECT parent_uid, COUNT(*)::int AS component_count FROM effective_bom GROUP BY parent_uid
   )
   SELECT r.parent_uid AS item_uid,
          COALESCE(p.form,
                   CASE WHEN bi.item_uid IS NOT NULL THEN 'buy_allowed' ELSE 'made_here' END) AS form,
          bi.buy_price,
          bi.last_supplier,
          (CASE WHEN bi.item_uid IS NOT NULL THEN 'buy_allowed' ELSE 'made_here' END) AS derived_form,
          (p.item_uid IS NOT NULL) AS overridden,
          r.component_count,
          COALESCE(bi.qty, 0) AS bought_qty,
          COALESCE(bi.bills, 0) AS bought_bills,
          bi.last_bought,
          COALESCE(bu.qty, 0) AS built_qty,
          COALESCE(bu.build_lines, 0) AS built_lines,
          bu.last_built,
          p.note, p.decided_by, p.decided_at
   FROM recipe r
   LEFT JOIN billed bi ON bi.item_uid = r.parent_uid
   LEFT JOIN built bu ON bu.item_uid = r.parent_uid
   LEFT JOIN platform_kit_policy p ON p.item_uid = r.parent_uid`,

  /*
   * kit_embedded_stock was removed on 26 Aug 2026.
   *
   * It exploded kit stock back into component units — 8,123 packs shown as
   * 32,492 bolts — and a rule then reduced component orders by that figure.
   * Both were wrong about how Allied operate: a pack bought from a supplier is
   * never broken open, so the bolts inside it cannot fill a loose bolt order,
   * and showing them as if they could invited exactly the double-count the
   * feature exists to prevent.
   *
   * The counting rule stands and is now true by construction: a kit is counted
   * as a kit, a component as a component, and nothing is added across the two.
   * What replaced the view is the question Allied actually asked — how many
   * kits can we field, on hand plus buildable.
   */
  /*
   * kit_build_option was removed on 26 Aug 2026.
   *
   * It computed the build route — parts cost, buildable now, components out of
   * stock — against `item_position`, which is always TODAY. Its output was then
   * attached to items computed at whatever date the reader had selected, so on
   * a historical view "total available" added July's kits on the shelf to
   * today's buildable-from-parts, and Products & BOM (which does bound by the
   * date) disagreed with the item page about the same kit.
   *
   * It now lives in applyKitRules, derived from the item set the caller is
   * already holding. There is only one position in play, so the two halves of
   * the total can no longer describe different moments.
   */

  `CREATE INDEX IF NOT EXISTS idx_inv_lines_item ON myob_sale_invoice_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_so_lines_item ON myob_sale_order_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_bill_lines_item ON myob_purchase_bill_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_po_lines_item ON myob_purchase_order_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_build_lines_item ON myob_build_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_adj_lines_item ON myob_adjustment_lines (item_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_date ON myob_sale_invoices (date)`,
  `CREATE INDEX IF NOT EXISTS idx_bills_date ON myob_purchase_bills (date)`,
  `CREATE INDEX IF NOT EXISTS idx_builds_date ON myob_builds (date)`,
  `CREATE INDEX IF NOT EXISTS idx_adjustments_date ON myob_adjustments (date)`,
  `CREATE INDEX IF NOT EXISTS idx_bom_component ON platform_bom (component_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_items_number ON myob_items (number)`,

  /*
   * ---- Rollback safety for the preferred-supplier Order list fix ----------
   *
   * Allied's preferred suppliers and the choices they have made in the cart are
   * decisions nothing can rebuild, so they are backed up before the release
   * that changes how the Order list reads them. A backup is a set of plain
   * copies — platform_backup_<name>_<table> — registered here with the row
   * count of each copy, so a copy that was later altered or re-taken is
   * detected rather than trusted.
   *
   * The pre-fix backup is taken once, on the first boot of that release on the
   * production server (see takeBootBackup below), never by a local run.
   * scripts/supplier-rollback.mjs takes further snapshots on demand and
   * restores from any of them. Additive only — no existing table is altered,
   * so the previous release still runs against the same database.
   */
  `CREATE TABLE IF NOT EXISTS platform_backups (
    name TEXT PRIMARY KEY,
    taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note TEXT,
    detail JSONB
  )`,
  `ALTER TABLE platform_backups ADD COLUMN IF NOT EXISTS detail JSONB`,

  /*
   * Allied took an item off this order with ×. One row per item rather than a
   * strike against each supplier: the item stays off whatever suppliers are on
   * file later, and putting it back restores its saved decisions untouched.
   */
  `CREATE TABLE IF NOT EXISTS platform_cart_item_off (
    item_uid TEXT PRIMARY KEY,
    taken_off_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by TEXT
  )`,

  /*
   * Every change to an item's suppliers or its cart decisions, with the state
   * before and after. The backup above covers "put it back as it was before
   * the fix"; this covers "undo that one change", for every change made since.
   * Up to 1.19 there was no user identity behind the shared dashboard key, so
   * changed_by on those rows reads "dashboard" (or the rollback script's own
   * name). From 1.20 it is the name of the person signed in, and their id is
   * in detail.userId (insights/changeLog.ts logChange).
   */
  `CREATE TABLE IF NOT EXISTS platform_change_log (
    id BIGSERIAL PRIMARY KEY,
    entity TEXT NOT NULL,
    item_uid TEXT,
    action TEXT NOT NULL,
    before JSONB,
    after JSONB,
    detail JSONB,
    changed_by TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_change_log_item ON platform_change_log (item_uid, changed_at DESC)`,

  /*
   * Allied's "keep my earlier pick" on an item whose cart choice disagrees with
   * its preferred supplier. Keyed by the preferred supplier at the time, so the
   * warning returns by itself if the preferred supplier changes again. Cleared
   * whenever the item's cart decision changes.
   */
  `CREATE TABLE IF NOT EXISTS platform_cart_pick_ack (
    item_uid TEXT PRIMARY KEY,
    preferred_supplier_uid TEXT NOT NULL,
    acked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  /*
   * ---- People and sign-ins (1.20) -----------------------------------------
   *
   * Until 1.20 one shared key opened everything and no change could be put to
   * a person. Each person now has a login:
   *
   *   role      'admin' | 'staff' | 'warehouse'
   *   name      shown everywhere, and what staff type to sign in
   *   name_key  the name normalised (auth/signIn.ts nameKey); unique across
   *             ALL logins, so a deactivated login keeps its name and no
   *             second person can sign in, or be logged, under it
   *   email     admins only, lower-cased; unique when set
   *   secret_hash  of the 4-digit code (staff, warehouse) or the password
   *             (admin); the code or password itself is never stored
   *   grants    this person's own ticks over their role's template
   *             (auth/permissions.ts)
   *   failed_attempts, failed_log, locked_at
   *             staff and warehouse: the wrong codes on the count, as
   *             [{at, mark, address}], and the lock the fifth one sets, which
   *             stays until an admin unlocks it
   *   locked_until  admin: a 15-minute pause after five wrong passwords
   *   bootstrap_mark  which server-setting password was last applied to the
   *             support login, so a restart does not re-apply it
   *
   * Sign-in state lives here, not in memory, because the process does not
   * last: every deploy, rollback and restart starts a new one, and two run
   * side by side during a deploy.
   *
   * Additive only, and nothing in 1.19 reads either table, so a rollback
   * runs against the same database. Neither is added to BACKUP_TABLES: that
   * would mark every existing backup as missing a copy.
   */
  `CREATE TABLE IF NOT EXISTS platform_users (
    id BIGSERIAL PRIMARY KEY,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    email TEXT,
    secret_hash TEXT NOT NULL,
    must_change_secret BOOLEAN NOT NULL DEFAULT FALSE,
    grants JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    failed_log JSONB NOT NULL DEFAULT '[]'::jsonb,
    locked_at TIMESTAMPTZ,
    locked_until TIMESTAMPTZ,
    last_sign_in_at TIMESTAMPTZ,
    bootstrap_mark TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS platform_users_name_key ON platform_users (name_key)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS platform_users_email ON platform_users (email) WHERE email IS NOT NULL`,

  /*
   * One row per sign-in. The browser holds a random cookie value; only its
   * SHA-256 is kept here, so a copy of this table cannot be replayed as
   * anyone's session.
   *
   * expires_at is the absolute end; idle_seconds (NULL for none) ends it
   * sooner when nothing has used it. address is the reported address at
   * sign-in, cleaned and cut to 100 characters; user_agent is cut to 200.
   *
   * The column is called token_hash on purpose: the local database refresh
   * refuses to download production while any table but `connections` has a
   * column with "token" in its name, so a refresh script that has not been
   * taught about this table stops instead of copying live sessions to a
   * development machine.
   */
  `CREATE TABLE IF NOT EXISTS platform_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    idle_seconds INTEGER,
    ended_at TIMESTAMPTZ,
    ended_reason TEXT,
    address TEXT,
    user_agent TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS platform_sessions_user ON platform_sessions (user_id)`,

  /*
   * Facts about the sign-in set-up itself, one row per key. The first is
   * `secret_check`: a fingerprint of AUTH_SECRET (never the secret), written
   * at the first boot and compared at every one after, so a server started
   * with a different secret says so instead of coming up clean and finding
   * every code and password wrong (auth/bootstrap.ts).
   *
   * Additive, read by nothing in 1.19, and not a backed-up table, like the
   * two above.
   */
  `CREATE TABLE IF NOT EXISTS platform_auth_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  /*
   * Activity lists the change log newest first, across every item. The only
   * index until now led with item_uid, which serves one item's history and
   * nothing else.
   */
  `CREATE INDEX IF NOT EXISTS idx_change_log_changed_at ON platform_change_log (changed_at DESC, id DESC)`,
];

let ready: Promise<void> | null = null;

export async function ensureInsightsSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const client = await getPool().connect();
      try {
        for (const statement of DDL) {
          await client.query(statement);
        }
        await takeBootBackup(client);
      } finally {
        client.release();
      }
    })();
  }
  await ready;
}

/** The decision tables a backup copies, by the suffix their copies carry. */
export const BACKUP_TABLES: Record<string, string> = {
  item_suppliers: "platform_item_suppliers",
  item_no_supplier: "platform_item_no_supplier",
  purchase_cart: "platform_purchase_cart",
  cart_pick_ack: "platform_cart_pick_ack",
  cart_item_off: "platform_cart_item_off",
};

/**
 * Freeze Allied's decisions before the preferred-supplier release first runs.
 *
 * Production only: Render sets RENDER=true, so a local run — even one pointed
 * at the live database — never takes it and cannot make it stale. Taken once:
 * the registry row is the guard, so if a copy is later dropped it is reported,
 * not silently re-taken from data that has moved on. All copies come from one
 * REPEATABLE READ snapshot, so they agree with each other even while the old
 * release is still serving during the deploy. Each copy is registered with its
 * row count and a checksum of its rows.
 *
 * No backup, no release: if it cannot be taken, boot fails, so the deploy
 * fails and the previous release keeps serving. The usual cause is copies
 * left behind without a registry row; resolve those deliberately first.
 */
async function takeBootBackup(client: PoolClient): Promise<void> {
  if (process.env.RENDER !== "true" && process.env.TAKE_BOOT_BACKUP !== "1") return;
  const name = "pre_preferred_fix";
  const exists = await client.query(`SELECT 1 FROM platform_backups WHERE name = $1`, [name]);
  if (exists.rows.length) {
    const missing: string[] = [];
    for (const suffix of Object.keys(BACKUP_TABLES)) {
      const t = await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`platform_backup_${name}_${suffix}`]);
      if (!t.rows[0].ok) missing.push(suffix);
    }
    if (missing.length)
      console.warn(`Backup ${name} is registered but its copies of ${missing.join(", ")} are missing; not re-taking it.`);
    return;
  }
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    const again = await client.query(`SELECT 1 FROM platform_backups WHERE name = $1 FOR UPDATE`, [name]);
    if (again.rows.length) {
      await client.query("ROLLBACK");
      return;
    }
    const counts: Record<string, number> = {};
    const checksums: Record<string, string | null> = {};
    for (const [suffix, table] of Object.entries(BACKUP_TABLES)) {
      const copy = `platform_backup_${name}_${suffix}`;
      await client.query(`CREATE TABLE ${copy} AS SELECT * FROM ${table}`);
      const c = await client.query(
        `SELECT COUNT(*)::int AS n, md5(string_agg(t::text, '|' ORDER BY t::text)) AS sum FROM ${copy} t`,
      );
      counts[suffix] = c.rows[0].n;
      checksums[suffix] = c.rows[0].sum;
    }
    await client.query(
      `INSERT INTO platform_backups (name, note, detail) VALUES ($1, $2, $3)`,
      [
        name,
        "Supplier assignments, no-supplier rulings and cart decisions as they stood before the Order list followed the preferred supplier",
        JSON.stringify({
          counts,
          checksums,
          takenBy: "boot",
          commit: process.env.RENDER_GIT_COMMIT ?? null,
          instance: process.env.RENDER_INSTANCE_ID ?? null,
        }),
      ],
    );
    await client.query("COMMIT");
    console.log(`Backup ${name} taken: ${JSON.stringify(counts)}`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    // A second instance booting at the same moment loses the race harmlessly:
    // the other one registered the backup. Anything else stops the release.
    const taken = await client.query(`SELECT 1 FROM platform_backups WHERE name = $1`, [name]);
    if (!taken.rows.length)
      throw new Error(
        `Refusing to start: the ${name} backup could not be taken (${err instanceof Error ? err.message : String(err)}). ` +
          `Check for platform_backup_${name}_* tables left without a platform_backups row.`,
      );
  }
}
