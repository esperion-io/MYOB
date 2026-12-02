import { Router } from "express";
import type { Request, Response } from "express";
import { asyncRoute, can } from "../auth/middleware.js";
import { activityRecord, listActivity, parseActivityQuery } from "../insights/activity.js";

/**
 * The Activity page's two reads (1.20), mounted at /api/admin/activity.
 *
 * Admins only, and tagged so at each route: the log names every person, the
 * address each sign-in was reported from, and every decision Allied have
 * made. index.ts mounts the session and stale-tab checks once for the whole
 * of /api/admin, ahead of this router, so they are not repeated here.
 *
 * Both are GETs and change nothing.
 */
export const activityRouter = Router();

/*
 * A fault while reading is logged here and answered with one fixed sentence.
 * A database error can quote the row or the value it stopped on, and these
 * rows hold names and addresses, so none of its text goes to the browser.
 */
function readFailed(res: Response, err: unknown): void {
  console.error("Activity read failed:", err);
  res.status(500).json({ error: "Something went wrong. Try again." });
}

activityRouter.get("/", can("admin"), asyncRoute(async (req: Request, res: Response) => {
  const parsed = parseActivityQuery(req.query);
  if ("error" in parsed) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  try {
    res.json(await listActivity(parsed.filter));
  } catch (err) {
    readFailed(res, err);
  }
}));

/*
 * One row exactly as stored, for the Record button. Anything that cannot be
 * a row's number is answered like a number nobody holds, without a query.
 */
activityRouter.get("/:id", can("admin"), asyncRoute(async (req: Request, res: Response) => {
  const missing = () => res.status(404).json({ error: "That record doesn't exist." });
  if (!/^[1-9]\d{0,14}$/.test(req.params.id)) {
    missing();
    return;
  }
  try {
    const record = await activityRecord(Number(req.params.id));
    if (record) res.json(record);
    else missing();
  } catch (err) {
    readFailed(res, err);
  }
}));
