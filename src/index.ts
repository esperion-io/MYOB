import express from "express";
import type { NextFunction, Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAuthSecret, ensureBootstrapAdmin } from "./auth/bootstrap.js";
import {
  authenticate,
  errorAnswer,
  isOpenPath,
  noStore,
  protect,
  strictStaleWrites,
} from "./auth/middleware.js";
import { assertRouteTable } from "./auth/routeTable.js";
import { authSecret, config, hasMyobCredentials, onRender } from "./config.js";
import { ensureSchema, hasDatabaseUrl } from "./db.js";
import { activityRouter } from "./routes/activity.js";
import { adminRouter } from "./routes/admin.js";
import { apiRouter } from "./routes/api.js";
import { authRouter } from "./routes/auth.js";
import { accessKeyLines, legacyKey, toolingKey } from "./routes/guard.js";
import { insightsRouter } from "./routes/insights.js";
import { sessionRouter } from "./routes/session.js";
import { storageBackend } from "./store/connections.js";
import { ensureInsightsSchema } from "./sync/schema.js";
import { isSyncRunning, lastSyncedAt, runSync } from "./sync/engine.js";
import {
  msUntilNextRun,
  scheduleDescription,
  shouldSyncOnBoot,
} from "./sync/schedule.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "../public");

/*
 * Every router, with the path it is mounted on, in the order requests reach
 * them. One list, used twice: to mount them, and to check before the server
 * listens that every route in them says who may use it (assertRouteTable).
 *
 * The session router is the only one ahead of the sign-in check: signing in
 * is what it is for. The rest sit behind it, and order matters among them:
 * /api/admin/activity before /api/admin, and /api/insights before /api, or
 * the shorter path would take the longer one's requests.
 */
const sessionMount = { base: "/api/session", router: sessionRouter };
const signedInMounts = [
  { base: "/api/admin/activity", router: activityRouter },
  { base: "/api/admin", router: adminRouter },
  { base: "/auth", router: authRouter },
  { base: "/api/insights", router: insightsRouter },
  { base: "/api", router: apiRouter },
];

/*
 * Logins and the activity log: two routers on one path, so the checks they
 * share are mounted on the path, once, ahead of both, and neither router
 * mounts `protect` itself. One list, used twice like the one above: to mount
 * them, and to show the boot check that those two routers are behind it.
 */
const adminChecks = { base: "/api/admin", handlers: [strictStaleWrites, protect] };

async function main() {
  if (hasDatabaseUrl()) {
    await ensureSchema();
    await ensureInsightsSchema();
    /*
     * Sign-in (1.20) cannot work without its secret and an admin login, so a
     * boot that lacks either fails here, before anything listens. On Render
     * that fails the deploy and the previous release keeps serving.
     *
     * authSecret() throws on Render when AUTH_SECRET is missing or short.
     * checkAuthSecret() throws on Render when it is not the secret the logins
     * were made with (unless AUTH_SECRET_REPLACED=yes says that is on
     * purpose): every code and password would be wrong. It runs before the
     * next step, which would otherwise take a changed secret for changed
     * settings and give the support login its password again.
     * ensureBootstrapAdmin() creates the support login the server settings
     * ask for, then throws on Render when no admin login exists at all:
     * nobody could sign in to create one.
     *
     * All three need the database (logins live there), and come after the
     * schema: nothing may throw before ensureSchema() has refused a database
     * that is not this machine's (localGuard.ts).
     */
    authSecret();
    await checkAuthSecret();
    await ensureBootstrapAdmin();
  }
  // A route with no can(...) or open(...) on it, or a router whose can(...) routes are not behind protect,
  // stops the boot, whether or not the build ran the tests.
  assertRouteTable([sessionMount, ...signedInMounts], [adminChecks]);

  const app = express();

  app.use(express.json());
  app.use(express.static(publicDir));

  // Nothing these routes answer may be kept by a browser or a proxy: see noStore.
  app.use(["/api", "/auth"], noStore);

  app.use(sessionMount.base, sessionMount.router);

  /*
   * Everything else under /api and /auth needs a sign-in, with exactly two
   * exceptions.
   *
   * `/api/health` stays open so uptime checks do not need a secret, and it
   * returns nothing but `{ok:true}`.
   *
   * `/auth/callback` stays open because it cannot be anything else: MYOB
   * redirects the admin's browser there from its own site, and the session
   * cookie does not travel with that redirect. It is protected instead by the
   * one-time `state` that `/auth/login` mints — and `/auth/login` IS behind
   * an admin sign-in, so a callback cannot be driven by anyone who has not
   * already authenticated here. That matters more than it looks:
   * `upsertConnection` marks the company file it just saved as the active
   * one, so an unauthenticated callback let anybody who completed an OAuth
   * round trip against their own MYOB file take over the dashboard.
   *
   * Signed in is only the first question. Each router then mounts `protect`,
   * and each route carries its own can(...): see auth/middleware.ts.
   */
  for (const mount of ["/api", "/auth"]) {
    app.use(mount, (req, res, next) => {
      if (isOpenPath(req)) {
        next();
        return;
      }
      authenticate(req, res, next);
    });
  }

  /*
   * Logins and the activity log: two routers on one path, so the checks they
   * share are mounted here, once, ahead of both. In this order a refused
   * request is told 401 (above), then 409 for an out of date page, then 403.
   */
  app.use(adminChecks.base, ...adminChecks.handlers);

  for (const { base, router } of signedInMounts) app.use(base, router);

  app.get("/dashboard", (_req, res) => {
    res.sendFile(path.join(publicDir, "dashboard.html"));
  });

  /*
   * Scheduled refresh, pinned to Allied's clock.
   *
   * Each run re-arms from the real NZ wall clock rather than repeating a fixed
   * interval, so the times survive deploys and DST alike. See schedule.ts for
   * why the day-closing run is the one that matters.
   */
  const intervalHours = config.insights.syncIntervalHours;
  if (hasDatabaseUrl() && intervalHours > 0) {
    const fire = (trigger: string): void => {
      if (isSyncRunning()) return;
      runSync("incremental", trigger).catch((err) =>
        console.error(`Sync (${trigger}) failed:`, err),
      );
    };

    const arm = (): void => {
      const wait = msUntilNextRun();
      setTimeout(() => {
        fire("schedule");
        arm();
      }, wait).unref?.();
      console.log(
        `Next sync in ${Math.round(wait / 60000)} min · schedule ${scheduleDescription()}`,
      );
    };
    arm();

    /*
     * A deploy used to leave the data untouched for a full interval, because
     * nothing ran at startup and the timer began from zero. Catch up if the
     * last sync is already older than one interval.
     */
    void (async () => {
      try {
        const last = await lastSyncedAt();
        if (shouldSyncOnBoot(last)) fire("boot-catchup");
      } catch (err) {
        console.error("Boot catch-up check failed:", err);
      }
    })();
  }

  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/auth")) {
      next();
      return;
    }
    res.sendFile(path.join(publicDir, "index.html"));
  });

  /*
   * The last resort, for an error nothing nearer caught: a request body that
   * is not JSON, or a handler that threw. Until 1.20 there was none, and
   * Express answered with a page that could carry a stack trace.
   *
   * Always JSON, like every other refusal under /api. What it says is decided
   * by errorAnswer; the detail of a fault goes to the console only. A client's
   * own mistake (a 4xx) is not logged: the parser's error carries the body
   * that was sent, which on the sign-in route is a code or a password.
   */
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const answer = errorAnswer(err, req.originalUrl);
    if (answer.status >= 500) console.error(`${req.method} ${req.path} failed:`, err);
    res.status(answer.status).json({ error: answer.error });
  });

  app.listen(config.port, () => {
    console.log(`MYOB inventory app listening on ${config.appBaseUrl}`);
    console.log(`Connection store: ${storageBackend()}`);
    if (!onRender) {
      // localGuard.ts: off Render, local database only, no sync, no MYOB.
      const ignored = ["SYNC_INTERVAL_HOURS", "MYOB_API_KEY", "MYOB_API_SECRET"].filter((name) => {
        const value = process.env[name]?.trim();
        return value && value !== "0";
      });
      console.log(
        "Not on Render: MYOB is off on this machine, on purpose, and scheduled sync is off; " +
          "only a database on this machine is accepted. See CLAUDE.md in the folder above this repository." +
          (ignored.length ? ` Ignored here: ${ignored.join(", ")}.` : ""),
      );
    } else {
      console.log(
        hasMyobCredentials()
          ? "MYOB credentials detected — visit /auth/login to connect a company file."
          : "MYOB credentials missing — set MYOB_API_KEY and MYOB_API_SECRET on the Render service, then redeploy.",
      );
      // Neither key stops the boot when it is missing or unusable, so the log says which state each is in. Never the key.
      for (const line of accessKeyLines(toolingKey(), legacyKey())) console.log(line);
    }
  });
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
