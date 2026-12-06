import { businessToday } from "../insights/businessDate.js";
import { Router } from "express";
import { actorName, runOutsideActor } from "../auth/actor.js";
import { can, principalOf, protect, type Principal } from "../auth/middleware.js";
import type { NextFunction, Request, Response } from "express";
import { config, onRender } from "../config.js";
import { getPool, hasDatabaseUrl } from "../db.js";
import { logChange } from "../insights/changeLog.js";
import { MYOB_OFF_HERE } from "../localGuard.js";
import { release, staleWriteError } from "../release.js";
import type { CartState } from "../insights/cart.js";
import {
  cartExport,
  cartSupplierOptions,
  purchaseCart,
  selectSupplierProblem,
  splitPartsProblem,
  undoCartDecision,
  keepCartPick,
  putCartItemBack,
  takeCartItemOff,
  usePreferredSupplier,
  resetCart,
  selectCartSupplier,
  setCartLine,
  splitCartItem,
} from "../insights/cart.js";
import {
  addUserBom,
  autobuildList,
  bomBlindspots,
  bomImport,
  dataStatus,
  invalidateItemsCache,
  itemDetail,
  itemSuppliers,
  listItems,
  matchItems,
  overview,
  productsList,
  relationships,
  removeItemSupplier,
  removeUserBom,
  setItemNoSupplier,
  setItemSupplier,
  setSupplierMeta,
  supplierOptions,
  suppliersList,
  addItemTag,
  facetValues,
  removeItemTag,
  tagProblem,
  applySupplierSuggestions,
  suggestSuppliersFromHistory,
  applySupplierRegions,
  suggestSupplierRegions,
  itemsCsv,
  suppliersCsv,
} from "../insights/queries.js";
import { getSyncStatus, isSyncRunning, runSync } from "../sync/engine.js";
import {
  applyLeadTimeToView,
  applyWindowMinimum,
  applyWindowToView,
  clearItemLeadTime,
  clearMinimum,
  setItemLeadTime,
  isMinStockWindow,
  minStockCsv,
  minStockReview,
  recalculateWindowMinimums,
  setManualMinimum,
  type MinStockFilters,
} from "../insights/minStock.js";
import { kitAvailability, kitDetail } from "../insights/kitPlan.js";
import { locationIndex, locationItems, locationsList } from "../insights/locations.js";
import { clearKitForm, invalidateKitGraph, isKitForm, setKitForm } from "../insights/kits.js";
import {
  anchorCoverage,
  confirmStocktake,
  itemLedger,
  divergenceReport,
  importCounts,
  positionExport,
  ownedPositions,
  recordManualCount,
  snapshotDates,
  snapshotPositions,
  snapshotRows,
  stocktakeCandidates,
} from "../insights/ledger.js";

export const insightsRouter = Router();

/**
 * The two P3 controls, read from the query string.
 *
 * They are deliberately separate: `asAt` is a moment (what was physically on
 * the shelf that day) and `window` is a period (what sold over it). Conflating
 * them produces figures that reconcile to nothing.
 */
function windowParams(req: Request): {
  asAt?: string;
  windowMonths?: number;
  longMonths?: number;
} {
  return {
    asAt:
      typeof req.query.asAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asAt)
        ? req.query.asAt
        : undefined,
    windowMonths: req.query.windowMonths ? Number(req.query.windowMonths) : undefined,
    longMonths: req.query.longMonths ? Number(req.query.longMonths) : undefined,
  };
}

/*
 * A recorded count changes the shelf, so everything computed from the shelf has
 * to be recomputed.
 *
 * The item set is cached for 30 seconds and the kit graph with it. Every
 * supplier, tag and BOM mutation already dropped both; the three routes that
 * write stock counts did not, so for half a minute after entering a count the
 * inventory list, the Overview, the cart and the item page all kept serving the
 * figure the count had just corrected. That is the one feature whose whole
 * point is that Allied's number beats MYOB's, and it looked like it had done
 * nothing.
 */
function invalidatePositionCaches(): void {
  invalidateItemsCache();
  invalidateKitGraph();
}

const CART_STATES = ["suggested", "edited", "removed", "selected", "split"];

function requireDb(res: Response): boolean {
  if (!hasDatabaseUrl()) {
    res.status(503).json({
      error:
        "DATABASE_URL is not configured. The dashboard needs Postgres for synced MYOB data.",
    });
    return false;
  }
  return true;
}

function send500(res: Response, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  res.status(500).json({ error: message });
}

/**
 * The sync status cut down to what the page's status chip reads (1.20), for a
 * login without admin.
 *
 * Every open tab polls /sync/status once a minute, so every login must be
 * able to call it. But the whole status is Data & Sync, which is for admins:
 * the row count of each mirrored table, the last ten runs with what each one
 * fetched, and the raw text of any error (a MYOB or database error can quote
 * what it stopped on). The chip uses none of that. It reads whether a sync is
 * running, when each kind of record was last synced, and from the newest run
 * that succeeded the items whose On order reads below MYOB's, or that the
 * check failed (pollSyncChip in public/dashboard.js). That is all this
 * returns, built field by field so nothing else can ride along: a failed
 * check is the one word "failed", never its text.
 */
export function chipStatus(status: Record<string, unknown>): Record<string, unknown> {
  const rows = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object") : [];
  const last = rows(status.recentRuns).find((r) => r.status === "success");
  // A run from before the check existed has neither field: nothing to report, as the chip reads it.
  const stats = rows([last?.stats])[0] ?? {};
  const below = stats.on_order_below_myob;
  return {
    running: Boolean(status.running),
    entities: rows(status.entities).map((e) => ({ entity: e.entity, last_synced_at: e.last_synced_at ?? null })),
    recentRuns: last
      ? [
          {
            id: last.id,
            status: last.status,
            stats: {
              on_order_below_myob: Array.isArray(below) ? below.filter((n) => typeof n === "string") : [],
              on_order_below_myob_error: stats.on_order_below_myob_error == null ? null : "failed",
            },
          },
        ]
      : [],
  };
}

/**
 * The status as this caller may see it. An admin, and Esperion's release
 * tooling, get the whole of it, the very object getSyncStatus() returned, so
 * what they are sent is what was sent before 1.20. Anyone else gets the chip's
 * fields only.
 */
export function statusFor(who: Principal | undefined, status: Record<string, unknown>): Record<string, unknown> {
  const whole = who?.kind === "tooling" || (who?.kind === "user" && who.can.admin === true);
  return whole ? status : chipStatus(status);
}

/*
 * Refuse a write from a tab running different JS than this server (1.0).
 *
 * Runs after the sign-in check (index.ts mounts that on all of /api, ahead
 * of this router), so an unauthenticated caller still gets 401 and learns
 * nothing about versions. Only writes that carry `x-ui-version` are
 * checked; see staleWriteError for why a write without it passes. The reply
 * also carries `release`, so a tab that has not polled yet raises its reload
 * banner from the refusal itself instead of up to a minute later.
 */
insightsRouter.use((req, res, next) => {
  const error = staleWriteError(req.method, req.get("x-ui-version"));
  if (!error) {
    next();
    return;
  }
  res.status(409).json({ error, release });
});

/*
 * The checks that hold for every route here (1.20, auth/middleware.ts): the
 * tooling key only reads, and a signed-in person's write must carry their
 * session's token. After the stale-tab check, so a refused request is told
 * 401, then 409, then 403, in that order. What each route needs beyond being
 * signed in is the can(...) on the route itself.
 */
insightsRouter.use(protect);

// ---- Sync control (read-only toward MYOB; writes only to our Postgres) ----

/**
 * One press of Sync now at a time. Held from the moment a press is let
 * through until the sync it started is over (or the press was refused after
 * all). runSync only marks itself running after its first database round
 * trip, so without this two presses a moment apart both pass
 * isSyncRunning() and start two syncs side by side.
 */
const syncNow = { held: false };

insightsRouter.post("/sync/run", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  // 1.19: Sync now, refused off Render before anything starts (localGuard.ts).
  if (!onRender) {
    res.status(503).json({ error: MYOB_OFF_HERE });
    return;
  }
  const mode = req.body?.mode === "full" ? "full" : "incremental";
  if (isSyncRunning() || syncNow.held) {
    res.status(409).json({ error: "A sync is already running." });
    return;
  }
  // Nothing is waited for between that look and this line, so only one press can take it.
  syncNow.held = true;
  /*
   * Who pressed Sync now (1.20). The row is written here, as the person, and
   * the sync is then started outside them: what a sync writes (the derived
   * BOM, opening balances, the day's snapshot) is the system's own work, and
   * none of it may carry the name of whoever happened to press the button.
   * The trigger name passed to runSync is what /sync/status lists for the
   * run, not a person, and stays as it was.
   */
  try {
    await logChange(getPool(), {
      entity: "sync",
      itemUid: null,
      action: "run_sync",
      before: null,
      after: null,
      detail: { mode, items: [] },
    });
  } catch (err) {
    syncNow.held = false;
    send500(res, err);
    return;
  }
  // Asked again: the scheduled sync can have started while the row was being
  // written. The row stays, as the record that this person asked; "started"
  // is only answered when this press goes on to start one.
  if (isSyncRunning()) {
    syncNow.held = false;
    res.status(409).json({ error: "A sync is already running." });
    return;
  }
  // Fire and forget: sync can take minutes on first run, longer than proxies allow.
  // Let go only when that sync is over, however it ended.
  runOutsideActor(() => runSync(mode, "dashboard"))
    .then(() => invalidateItemsCache())
    .catch((err) => console.error("Sync failed:", err))
    .finally(() => {
      syncNow.held = false;
    });
  res.status(202).json({ started: true, mode });
});

insightsRouter.get("/sync/status", can("signed_in"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    // `release` rides on the status every open tab already polls, so a deploy
    // or a rollback reaches each tab within a minute. /api/health is unchanged.
    // A login without admin is sent only what its status chip reads (statusFor).
    res.json({ ...statusFor(principalOf(req), await getSyncStatus()), release });
  } catch (err) {
    send500(res, err);
  }
});

// ---- Insights ----

insightsRouter.get("/overview", can("overview"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await overview(windowParams(req)));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/items", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(
      await listItems({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        filter: typeof req.query.filter === "string" ? req.query.filter : undefined,
        region: typeof req.query.region === "string" ? req.query.region : undefined,
        location: typeof req.query.location === "string" ? req.query.location : undefined,
        sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
        dir: typeof req.query.dir === "string" ? req.query.dir : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 50,
        productType: typeof req.query.productType === "string" ? req.query.productType : undefined,
        productFinish: typeof req.query.productFinish === "string" ? req.query.productFinish : undefined,
        tag: typeof req.query.tag === "string" ? req.query.tag : undefined,
        ...windowParams(req),
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

/*
 * Which items an Inventory view holds, uids only (1.15), for Purchasing's
 * By item filter: the same query keys as /items bar the order and the page.
 * Declared before /items/:uid, which would otherwise read "match" as a uid.
 */
insightsRouter.get("/items/match", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  const text = (k: string) => (typeof req.query[k] === "string" ? (req.query[k] as string) : undefined);
  try {
    res.json(
      await matchItems({
        q: text("q"),
        filter: text("filter"),
        region: text("region"),
        location: text("location"),
        productType: text("productType"),
        productFinish: text("productFinish"),
        tag: text("tag"),
        ...windowParams(req),
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/items/:uid", can("inventory", "purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const detail = await itemDetail(req.params.uid, windowParams(req));
    if (!detail) {
      res.status(404).json({ error: "Item not found in synced data." });
      return;
    }
    res.json(detail);
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/relationships/:uid", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await relationships(req.params.uid, windowParams(req)));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/products", can("products"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(
      await productsList({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        page: Number(req.query.page) || 1,
        ...windowParams(req),
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/data", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await dataStatus());
  } catch (err) {
    send500(res, err);
  }
});

// ---- Suppliers (MYOB facts + platform region/lead-time/notes labels) ----

insightsRouter.get("/suppliers", can("suppliers"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(
      await suppliersList({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        ...windowParams(req),
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/supplier-options", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await supplierOptions(typeof req.query.q === "string" ? req.query.q : undefined));
  } catch (err) {
    send500(res, err);
  }
});

// ---- Which suppliers an item can be bought from (platform data) ----

insightsRouter.get("/items/:uid/suppliers", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const data = await itemSuppliers(req.params.uid);
    if (!data) {
      res.status(404).json({ error: "Item not found in synced data." });
      return;
    }
    res.json(data);
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.post("/items/:uid/suppliers", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { supplierUid, isPreferred, supplierItemNumber, notes } = req.body ?? {};
    if (!supplierUid) {
      res.status(400).json({ error: "supplierUid is required." });
      return;
    }
    await setItemSupplier(req.params.uid, String(supplierUid), {
      isPreferred: isPreferred === undefined ? undefined : isPreferred === true,
      supplierItemNumber:
        supplierItemNumber === undefined
          ? undefined
          : supplierItemNumber === null
            ? null
            : String(supplierItemNumber),
      notes: notes === undefined ? undefined : notes === null ? null : String(notes),
    });
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

/**
 * Rule that an item has no supplier at all, or lift that ruling.
 *
 * Deleting the assignment is not enough on its own: the item would fall back
 * to MYOB's primary field and then to whoever last billed it, so the supplier
 * Allied removed would reappear. `{ ruled: false }` puts it back.
 */
insightsRouter.post("/items/:uid/no-supplier", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { ruled, reason } = req.body ?? {};
    await setItemNoSupplier(req.params.uid, ruled !== false, {
      reason: reason === undefined || reason === null ? null : String(reason),
    });
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

insightsRouter.delete("/items/:uid/suppliers", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const supplierUid = String(req.query.supplierUid ?? "");
    if (!supplierUid) {
      res.status(400).json({ error: "supplierUid is required." });
      return;
    }
    await removeItemSupplier(req.params.uid, supplierUid);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.post("/suppliers/meta", can("suppliers"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { supplierUid, region, leadTimeDays, notes } = req.body ?? {};
    if (!supplierUid) {
      res.status(400).json({ error: "supplierUid is required." });
      return;
    }
    await setSupplierMeta(String(supplierUid), {
      region: region === undefined ? undefined : region === null ? "" : String(region),
      leadTimeDays:
        leadTimeDays === undefined ? undefined : leadTimeDays === null ? null : Number(leadTimeDays),
      notes: notes === undefined ? undefined : notes === null ? null : String(notes),
    });
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// ---- User-provided relationships (platform data, never written to MYOB) ----

insightsRouter.post("/bom", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { parentUid, componentUid, qtyPer } = req.body ?? {};
    if (!parentUid || !componentUid) {
      res.status(400).json({ error: "parentUid and componentUid are required." });
      return;
    }
    await addUserBom(String(parentUid), String(componentUid), Number(qtyPer));
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

/**
 * Bulk import of Allied-provided relationships. `commit: false` (the default)
 * validates and returns exactly what a commit would do, row by row, so staff
 * can review before anything is written. Platform data only.
 */
insightsRouter.post("/bom/import", can("products"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const body = req.body ?? {};
    const rows = Array.isArray(body.rows) ? body.rows : null;
    if (!rows) {
      res.status(400).json({ error: "rows[] is required." });
      return;
    }
    const parsed = rows.map((r: Record<string, unknown>) => ({
      parent: String(r?.parent ?? ""),
      component: String(r?.component ?? ""),
      qtyPer: Number(r?.qtyPer),
    }));
    res.json(await bomImport(parsed, body.commit === true));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

insightsRouter.get("/bom/blindspots", can("products"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await bomBlindspots(windowParams(req)));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.delete("/bom", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const parentUid = String(req.query.parentUid ?? "");
    const componentUid = String(req.query.componentUid ?? "");
    if (!parentUid || !componentUid) {
      res.status(400).json({ error: "parentUid and componentUid are required." });
      return;
    }
    await removeUserBom(parentUid, componentUid);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

// ---- P1: stocktake-anchored stock ledger --------------------------------

/** Adjustments that look like physical counts, for Allied to confirm or reject. */
insightsRouter.get("/stocktakes", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json({
      candidates: await stocktakeCandidates(),
      coverage: await anchorCoverage(),
    });
  } catch (err) {
    send500(res, err);
  }
});

/**
 * Record Allied's decision on one candidate. Detection only proposes — memo
 * wording is too inconsistent for a regex to define an anchor on its own.
 */
insightsRouter.post("/stocktakes/:uid/confirm", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const isStocktake = req.body?.isStocktake;
    if (typeof isStocktake !== "boolean") {
      res.status(400).json({ error: "isStocktake (boolean) is required." });
      return;
    }
    const result = await confirmStocktake({
      adjustmentUid: req.params.uid,
      isStocktake,
      note: typeof req.body?.note === "string" ? req.body.note : null,
    });
    invalidatePositionCaches();
    res.json({ ok: true, ...result });
  } catch (err) {
    send500(res, err);
  }
});

/** On-hand for every item as at a date, from the anchored ledger. */
insightsRouter.get("/positions", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const asAt = typeof req.query.asAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asAt)
      ? req.query.asAt
      : businessToday();
    const positions = await ownedPositions(asAt);
    res.json({
      asAt,
      counted: positions.filter((p) => p.basis === "counted").length,
      fromOpeningBalance: positions.filter((p) => p.basis === "reconstructed").length,
      committedDiffersFromMyob: positions.filter(
        (p) => Math.abs(p.committed - (p.myobCommitted ?? 0)) > 0.001,
      ).length,
      onHandDivergesFromMyob: positions.filter(
        (p) => p.divergence != null && Math.abs(p.divergence) > 0.001,
      ).length,
      positions,
    });
  } catch (err) {
    send500(res, err);
  }
});

/** The audit trail behind one item's figure: anchor, then every movement since. */
insightsRouter.get("/ledger/:uid", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const asAt = typeof req.query.asAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asAt)
      ? req.query.asAt
      : undefined;
    res.json(await itemLedger(req.params.uid, asAt));
  } catch (err) {
    send500(res, err);
  }
});

/** Dates for which a stored position snapshot exists — the historical trail. */
insightsRouter.get("/snapshots", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json({ snapshots: await snapshotDates() });
  } catch (err) {
    send500(res, err);
  }
});

/** Force a snapshot for today. Normally the sync does this automatically. */
insightsRouter.post("/snapshots", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const overwrite = req.body?.overwrite === true;
    // Named once, so the rows counted on each side are the day the snapshot writes.
    const date = businessToday();
    const before = { rows: await snapshotRows(date) };
    const result = await snapshotPositions({ asAt: date, overwrite });
    /*
     * Logged here, after the write, and not inside snapshotPositions (1.20):
     * the sync takes the same snapshot at the end of every run, and no person
     * made those.
     */
    await logChange(getPool(), {
      entity: "snapshot",
      itemUid: null,
      action: "take_snapshot",
      before,
      after: { rows: await snapshotRows(date) },
      detail: { date, overwrite, items: [] },
    });
    res.json(result);
  } catch (err) {
    send500(res, err);
  }
});

/** Record a physical count Allied performed — this is what diverges us from MYOB. */
insightsRouter.post("/counts", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { itemUid, countDate, countedQty } = req.body ?? {};
    if (typeof itemUid !== "string" || !itemUid) {
      res.status(400).json({ error: "itemUid is required." });
      return;
    }
    if (typeof countedQty !== "number" || !Number.isFinite(countedQty) || countedQty < 0) {
      res.status(400).json({ error: "countedQty must be a number of zero or more." });
      return;
    }
    if (typeof countDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(countDate)) {
      res.status(400).json({ error: "countDate must be yyyy-mm-dd." });
      return;
    }
    const result = await recordManualCount({
      itemUid,
      countDate,
      countedQty,
      note: typeof req.body?.note === "string" ? req.body.note : null,
    });
    invalidatePositionCaches();
    res.json(result);
  } catch (err) {
    send500(res, err);
  }
});

/** Bulk count entry. Send dryRun to validate a pasted sheet before committing. */
insightsRouter.post("/counts/import", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
    if (!rows) {
      res.status(400).json({ error: "rows[] is required." });
      return;
    }
    const countDate =
      typeof req.body?.countDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.countDate)
        ? req.body.countDate
        : businessToday();
    const result = await importCounts({
      rows,
      countDate,
      dryRun: req.body?.dryRun === true,
    });
    // A dry run writes nothing, so there is nothing to drop.
    if (result.written > 0) invalidatePositionCaches();
    res.json(result);
  } catch (err) {
    send500(res, err);
  }
});

/** Items where our figures disagree with MYOB's, ranked by what it is worth. */
insightsRouter.get("/divergence", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await divergenceReport());
  } catch (err) {
    send500(res, err);
  }
});

/** The as-at stock position as a spreadsheet — the month-end deliverable. */
insightsRouter.get("/positions.csv", can("overview"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const asAt =
      typeof req.query.asAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asAt)
        ? req.query.asAt
        : undefined;
    const out = await positionExport(asAt);
    res
      .type("text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="${out.filename}"`)
      .send(out.csv);
  } catch (err) {
    send500(res, err);
  }
});

/*
 * Inventory by location (1.21, plan A2.4): MYOB's locations in walking order,
 * with how many items each holds, and one location's (or one aisle's) items.
 * Read only, from the mirror; nothing here calls MYOB (GET /api/inventory/
 * locations is the admin console's live call, a different thing). Today's
 * figures, as at the last sync, so no date or window applies.
 */
insightsRouter.get("/locations", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const aisle = typeof req.query.aisle === "string" && req.query.aisle ? req.query.aisle : undefined;
    res.json(locationsList(await locationIndex(), { aisle }));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/locations/items", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const location = typeof req.query.location === "string" && req.query.location ? req.query.location : undefined;
    const aisle = typeof req.query.aisle === "string" && req.query.aisle ? req.query.aisle : undefined;
    if (!location && !aisle) {
      res.status(400).json({ error: "Name a location or an aisle." });
      return;
    }
    const answer = locationItems(await locationIndex(), { location, aisle });
    if (!answer.found) {
      res.status(404).json({ error: location ? "No such location in MYOB's location list." : `No locations in aisle ${aisle}.` });
      return;
    }
    res.json(answer);
  } catch (err) {
    send500(res, err);
  }
});

/*
 * AutoBuild (1.22, plan B1, B3): every item with an MYOB AutoBuild recipe,
 * and on request (include=builds,allied) the kits seen only in builds and the
 * Allied-entered kits. Products & BOM's own figures at the selected date, the
 * item's default location (MYOB location figures, today's), and with q a
 * search by item, or by a component's code through every level. Read only,
 * part of Inventory: no tick of its own, no edits and no import (those stay on
 * Products & BOM).
 */
insightsRouter.get("/autobuild", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(
      await autobuildList({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        include: typeof req.query.include === "string" ? req.query.include : undefined,
        ...windowParams(req),
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

/** Values behind the facet menus — nothing suppressed, counts included. */
insightsRouter.get("/facets", can("inventory", "purchasing"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await facetValues());
  } catch (err) {
    send500(res, err);
  }
});

/** Allied's own tags on an item. Never written to MYOB. */
insightsRouter.post("/items/:uid/tags", can("tags"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const tag = typeof req.body?.tag === "string" ? req.body.tag : "";
    if (!tag.trim()) {
      res.status(400).json({ error: "tag is required." });
      return;
    }
    // What a tag may not be is the sender's mistake: refused before anything is written.
    const problem = tagProblem(tag);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    res.json(await addItemTag({ itemUid: req.params.uid, tag }));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.delete("/items/:uid/tags", can("tags"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const tag = typeof req.query.tag === "string" ? req.query.tag : "";
    if (!tag) {
      res.status(400).json({ error: "tag is required." });
      return;
    }
    await removeItemTag(req.params.uid, tag);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

/**
 * Items Allied have bought from more than one supplier, read from their own
 * purchase history. GET previews; POST writes them into the item supplier list.
 */
insightsRouter.get("/supplier-suggestions", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const suggestions = await suggestSuppliersFromHistory({
      minSharePct: req.query.minSharePct ? Number(req.query.minSharePct) : undefined,
      withinYears: req.query.withinYears ? Number(req.query.withinYears) : undefined,
    });
    res.json({
      items: suggestions.length,
      links: suggestions.reduce((a, s) => a + s.suppliers.length, 0),
      suggestions,
    });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.post("/supplier-suggestions/apply", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(
      await applySupplierSuggestions({
        minSharePct: req.body?.minSharePct ? Number(req.body.minSharePct) : undefined,
        withinYears: req.body?.withinYears ? Number(req.body.withinYears) : undefined,
      }),
    );
  } catch (err) {
    send500(res, err);
  }
});

/**
 * Where each supplier is, inferred from the details on their MYOB card.
 * GET previews with the evidence behind each conclusion; POST stores the
 * confident ones. Conflicting or unevidenced suppliers are always left unset.
 */
insightsRouter.get("/supplier-regions", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    const all = await suggestSupplierRegions();
    res.json({
      confident: all.filter((s) => s.region && !s.conflict).length,
      conflicting: all.filter((s) => s.conflict),
      // Only trading suppliers matter here: a supplier with no bills and no
      // region costs nothing, one with real spend distorts the region split.
      unresolvedTrading: all
        .filter((s) => !s.region && s.bills > 0)
        .sort((a, b) => b.purchaseValue - a.purchaseValue),
      suggestions: all,
    });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.post("/supplier-regions/apply", can("admin"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await applySupplierRegions());
  } catch (err) {
    send500(res, err);
  }
});

// ---- P5 + P6: the purchasing cart ----------------------------------------

/** Items needing an order, each under its preferred supplier (else the fallback). */
insightsRouter.get("/cart", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await purchaseCart(windowParams(req)));
  } catch (err) {
    send500(res, err);
  }
});

/** Edit a quantity, add a note, or strike a line from one supplier. */
insightsRouter.post("/cart/line", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { itemUid, supplierUid, qty, state, note } = req.body ?? {};
    if (typeof itemUid !== "string" || typeof supplierUid !== "string") {
      res.status(400).json({ error: "itemUid and supplierUid are required." });
      return;
    }
    if (qty != null && (typeof qty !== "number" || !Number.isFinite(qty) || qty < 0)) {
      res.status(400).json({ error: "qty must be a number of zero or more." });
      return;
    }
    await setCartLine({
      itemUid,
      supplierUid,
      qty: typeof qty === "number" ? qty : null,
      // Only the states the cart understands; anything else is rejected rather
      // than written through and discovered later as a row nothing renders.
      state: CART_STATES.includes(state) ? (state as CartState) : undefined,
      note: typeof note === "string" ? note : null,
    });
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

/** Choose one supplier; the item leaves every other bucket in the same action. */
insightsRouter.post("/cart/select", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { itemUid, supplierUid } = req.body ?? {};
    if (typeof itemUid !== "string" || typeof supplierUid !== "string") {
      res.status(400).json({ error: "itemUid and supplierUid are required." });
      return;
    }
    // Only a supplier the Order list offers this item (1.8), checked before
    // anything is written.
    const problem = selectSupplierProblem(await cartSupplierOptions(itemUid), supplierUid);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    await selectCartSupplier(itemUid, supplierUid);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

/** Deliberately split one item's quantity across several suppliers. */
insightsRouter.post("/cart/split", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { itemUid, parts } = req.body ?? {};
    if (typeof itemUid !== "string" || !Array.isArray(parts) || parts.length < 2) {
      res.status(400).json({ error: "itemUid and at least two parts are required." });
      return;
    }
    // Distinct suppliers the Order list offers this item, each with a qty of
    // zero or more (1.8), checked before anything is written.
    const problem = splitPartsProblem(await cartSupplierOptions(itemUid), parts);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    await splitCartItem(
      itemUid,
      (parts as { supplierUid: string; qty: number }[]).map((p) => ({ supplierUid: p.supplierUid, qty: p.qty })),
    );
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.post("/cart/reset", can("purchasing"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json({ cleared: await resetCart() });
  } catch (err) {
    send500(res, err);
  }
});

/** Per-supplier order sheet, with unresolved duplicates flagged in the file. */
insightsRouter.get("/cart.csv", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const out = await cartExport(windowParams(req));
    res
      .type("text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="${out.filename}"`)
      .send(out.csv);
  } catch (err) {
    send500(res, err);
  }
});

/** Reverse a supplier choice or split; the item returns to its preferred supplier. */
insightsRouter.post("/cart/undo", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const itemUid = req.body?.itemUid;
    if (typeof itemUid !== "string" || !itemUid) {
      res.status(400).json({ error: "itemUid is required." });
      return;
    }
    await undoCartDecision(itemUid);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

/** One-item cart actions that take only the item uid. */
const itemAction = (path: string, fn: (itemUid: string) => Promise<void>) =>
  insightsRouter.post(path, can("purchasing"), async (req, res) => {
    if (!requireDb(res)) return;
    try {
      const itemUid = req.body?.itemUid;
      if (typeof itemUid !== "string" || !itemUid) {
        res.status(400).json({ error: "itemUid is required." });
        return;
      }
      await fn(itemUid);
      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: message });
    }
  });

/** Take an item off this order, leaving its saved decisions for when it returns. */
itemAction("/cart/take-off", takeCartItemOff);
/** Put an item back on this order exactly as it was. */
itemAction("/cart/put-back", putCartItemBack);
/** Move an earlier pick to the preferred supplier, keeping any typed quantity. */
itemAction("/cart/use-preferred", usePreferredSupplier);

/**
 * Keep an earlier pick that disagrees with the preferred supplier, and stop the
 * warning for it. The warning returns if the preferred supplier changes again.
 */
insightsRouter.post("/cart/keep-pick", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const itemUid = req.body?.itemUid;
    if (typeof itemUid !== "string" || !itemUid) {
      res.status(400).json({ error: "itemUid is required." });
      return;
    }
    await keepCartPick(itemUid);
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// ---- Minimum stock review --------------------------------------------------
//
// Allied's own minimum per item, replacing MYOB's. The GET lists every item
// that moved in the chosen window with the 6, 12 and 18-month figures; the
// writes apply one of those figures, a hand-typed number, or clear it. All of
// it is platform data — MYOB's minimum is never written.

/** The filters the page uses, read the same way for listing, bulk apply and export. */
function minStockFilters(src: Record<string, unknown>): MinStockFilters {
  const str = (k: string) => (typeof src[k] === "string" ? (src[k] as string) : undefined);
  return {
    windowMonths: src.windowMonths != null ? Number(src.windowMonths) : undefined,
    q: str("q"),
    productType: str("productType"),
    productFinish: str("productFinish"),
    region: str("region"),
    tag: str("tag"),
    status: str("status"),
    sort: str("sort"),
    dir: str("dir"),
    page: Number(src.page) || 1,
    pageSize: Number(src.pageSize) || 100,
  };
}

insightsRouter.get("/min-stock", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await minStockReview(minStockFilters(req.query as Record<string, unknown>)));
  } catch (err) {
    send500(res, err);
  }
});

/** Apply the chosen window to every item the filters select. Manual figures are left alone. */
insightsRouter.post("/min-stock/apply", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const f = minStockFilters(req.body ?? {});
    if (!isMinStockWindow(f.windowMonths)) {
      res.status(400).json({ error: "windowMonths must be 6, 12 or 18." });
      return;
    }
    res.json(await applyWindowToView(f, actorName()));
  } catch (err) {
    send500(res, err);
  }
});

/**
 * Lead time on every item the filters select. `leadTimeDays: null` clears the
 * item-level figures instead, so they fall back to their suppliers. Either way
 * any window-based minimum on those items is re-derived in the same call.
 */
insightsRouter.post("/min-stock/lead-time/apply", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const body = req.body ?? {};
    const days = body.leadTimeDays === null ? null : Number(body.leadTimeDays);
    if (days !== null && !(Number.isFinite(days) && days > 0 && days <= 365)) {
      res.status(400).json({ error: "leadTimeDays must be between 1 and 365, or null to clear." });
      return;
    }
    res.json(await applyLeadTimeToView(minStockFilters(body), days, actorName()));
  } catch (err) {
    send500(res, err);
  }
});

/** Lead time on one item. */
insightsRouter.post("/min-stock/:uid/lead-time", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const days = Number(req.body?.leadTimeDays);
    if (!(Number.isFinite(days) && days > 0 && days <= 365)) {
      res.status(400).json({ error: "leadTimeDays must be between 1 and 365." });
      return;
    }
    res.json({ ok: true, ...(await setItemLeadTime({ itemUid: req.params.uid, leadTimeDays: days, setBy: actorName() })) });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.delete("/min-stock/:uid/lead-time", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json({ ok: true, ...(await clearItemLeadTime(req.params.uid, actorName())) });
  } catch (err) {
    send500(res, err);
  }
});

/** Refresh every window-based minimum with today's figures, each on its own window. */
insightsRouter.post("/min-stock/recalculate", can("purchasing"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await recalculateWindowMinimums(actorName()));
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/min-stock.csv", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const out = await minStockCsv(minStockFilters(req.query as Record<string, unknown>));
    res
      .type("text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="${out.filename}"`)
      .send(out.csv);
  } catch (err) {
    send500(res, err);
  }
});

/** One item: `windowMonths` applies that window's figure, `minLevel` sets it by hand. */
insightsRouter.post("/min-stock/:uid", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { windowMonths, minLevel } = req.body ?? {};
    if (windowMonths !== undefined) {
      if (!isMinStockWindow(windowMonths)) {
        res.status(400).json({ error: "windowMonths must be 6, 12 or 18." });
        return;
      }
      const out = await applyWindowMinimum({
        itemUid: req.params.uid,
        windowMonths: Number(windowMonths) as 6 | 12 | 18,
        setBy: actorName(),
      });
      res.json({ ok: true, ...out });
      return;
    }
    if (typeof minLevel !== "number" || !Number.isFinite(minLevel) || minLevel < 0) {
      res.status(400).json({ error: "Send windowMonths (6, 12 or 18) or minLevel (a number of zero or more)." });
      return;
    }
    await setManualMinimum({ itemUid: req.params.uid, minLevel, setBy: actorName() });
    res.json({ ok: true, minLevel });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

insightsRouter.delete("/min-stock/:uid", can("purchasing"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    await clearMinimum(req.params.uid);
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

/** The inventory list as a spreadsheet, honouring the filters in the URL. */
/*
 * ---- P7: kits and components ---------------------------------------------
 *
 * Two endpoints. The register and its confirmation queue were removed: the
 * register listed the same 513 items as /products, so its two useful columns
 * moved there instead.
 */

/** Kits on hand, kits buildable, and the two together. */
insightsRouter.get("/kits/availability", can("products"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    res.json(await kitAvailability(windowParams(req)));
  } catch (err) {
    send500(res, err);
  }
});

/** Build versus buy for one item, with what it is made of. */
insightsRouter.get("/kits/:uid", can("inventory"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const detail = await kitDetail(req.params.uid, windowParams(req));
    if (!detail) {
      res.status(404).json({ error: "Item not found." });
      return;
    }
    res.json(detail);
  } catch (err) {
    send500(res, err);
  }
});

/*
 * Allied overriding what the purchase bills imply — 'made_here' or
 * 'buy_allowed'. This is also the conversion mechanism the brief asks for:
 * every figure downstream recomputes from it, hence the cache invalidation.
 */
insightsRouter.post("/kits/:uid/form", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const form = req.body?.form;
    if (!isKitForm(form)) {
      res.status(400).json({ error: "form must be made_here or buy_allowed." });
      return;
    }
    await setKitForm({
      itemUid: req.params.uid,
      form,
      note: typeof req.body?.note === "string" ? req.body.note : null,
    });
    invalidateItemsCache();
    res.json({ ok: true, form });
  } catch (err) {
    send500(res, err);
  }
});

/** Undo the override, so the item falls back to what its bills say. */
insightsRouter.delete("/kits/:uid/form", can("item_edits"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    await clearKitForm(req.params.uid);
    invalidateItemsCache();
    res.json({ ok: true });
  } catch (err) {
    send500(res, err);
  }
});

insightsRouter.get("/items.csv", can("admin"), async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const win = windowParams(req);
    const csv = await itemsCsv({
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      filter: typeof req.query.filter === "string" ? req.query.filter : undefined,
      region: typeof req.query.region === "string" ? req.query.region : undefined,
      location: typeof req.query.location === "string" ? req.query.location : undefined,
      sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
      dir: typeof req.query.dir === "string" ? req.query.dir : undefined,
      productType: typeof req.query.productType === "string" ? req.query.productType : undefined,
      productFinish: typeof req.query.productFinish === "string" ? req.query.productFinish : undefined,
      tag: typeof req.query.tag === "string" ? req.query.tag : undefined,
      ...windowParams(req),
    });
    res
      .type("text/csv; charset=utf-8")
      // Named for the date the figures describe, not the day of the download —
      // two exports of different as-at dates otherwise share a filename.
      .setHeader(
        "Content-Disposition",
        `attachment; filename="allied-inventory-${win.asAt ?? businessToday()}.csv"`,
      )
      .send(csv);
  } catch (err) {
    send500(res, err);
  }
});

/** The supplier list as a spreadsheet, with measured lead times. */
insightsRouter.get("/suppliers.csv", can("suppliers"), async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    res
      .type("text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="allied-suppliers-${businessToday()}.csv"`)
      .send(await suppliersCsv());
  } catch (err) {
    send500(res, err);
  }
});
