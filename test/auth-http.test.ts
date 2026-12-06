/**
 * Who can reach what (1.20): the sign-in check on every request, the rule on
 * every route, and the session and Users APIs built on them. Run with
 * `npm test`.
 *
 * Up to 1.19 one shared key opened every route, so "is this route
 * protected?" had one answer. Now each route carries its own rule, and a
 * mistake does not show on screen: a route with no rule works for everyone
 * signed in, a check mounted in the wrong order lets a stale page write, a
 * key that falls through behind a dead session keeps reading. Each test here
 * is one of those.
 *
 * The real routers are driven directly, with made-up request and response
 * objects: no server listens and nothing connects to anything. Logins and
 * sessions live in the in-memory store in test/support. Requests that get
 * all the way to a dashboard handler stop at its first line, "DATABASE_URL
 * is not configured" (503), because the tests run with no database: that
 * answer is how a test knows the checks let a request through.
 *
 * Nothing is read from the environment: the secret, the keys, the clock and
 * "are we on Render" are passed in. So this file reads the same under
 * `npm test` here and in Render's build, where RENDER, AUTH_SECRET and both
 * keys are really set.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { Router, type RequestHandler } from "express";
import { currentActor } from "../src/auth/actor.js";
import { checkAuthSecret, ensureBootstrapAdmin, noAdminProblem, type BootstrapDeps, type SecretCheckDeps } from "../src/auth/bootstrap.js";
import {
  asyncRoute,
  can,
  createAuthMiddleware,
  errorAnswer,
  isOpenPath,
  noStore,
  open,
  principalOf,
  protect,
  strictStaleWrites,
  type AuthMiddleware,
} from "../src/auth/middleware.js";
import { GRANT_INFO, TEMPLATES } from "../src/auth/permissions.js";
import { assertRouteTable, routeTable, unprotectedMounts } from "../src/auth/routeTable.js";
import { codeProblem, hashSecret, secretFingerprint, verifySecret } from "../src/auth/secrets.js";
import { csrfToken, IDLE_SECONDS, newSessionValue, SESSION_SECONDS, tokenHash } from "../src/auth/sessions.js";
import { attemptSignIn } from "../src/auth/signIn.js";
import type { SessionRow, UserRow } from "../src/auth/store.js";
import { legacyKey, toolingKey } from "../src/config.js";
import { hasDatabaseUrl } from "../src/db.js";
import { release } from "../src/release.js";
import { activityRouter } from "../src/routes/activity.js";
import { adminRouter, createAdminRouter } from "../src/routes/admin.js";
import { apiRouter } from "../src/routes/api.js";
import { authRouter, starterStillAdmin } from "../src/routes/auth.js";
import { accessKeyLines, keyMatches } from "../src/routes/guard.js";
import { insightsRouter } from "../src/routes/insights.js";
import { createSessionRouter, sessionRouter } from "../src/routes/session.js";
import { createMemoryAuthStore, type MemoryAuthStore } from "./support/memoryAuthStore.js";

/** Stands in for AUTH_SECRET, whatever the environment holds. */
const PEPPER = "a-pepper-for-these-tests-only-0123456789";
/** The two keys, as the tests' own "server settings". */
const TOOLING = "tooling-key-for-these-tests-0123456789abcdef";
const LEGACY = "the-key-every-browser-held-up-to-1.19";

const T0 = new Date("2026-12-15T02:00:00.000Z");
const after = (seconds: number, from: Date = T0) => new Date(from.getTime() + seconds * 1000);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

/* ---------- made-up requests ---------- */

interface Call {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  body?: unknown;
}

/** What was answered. `unhandled` when no route took the request. */
interface Sent {
  status: number;
  headers: Record<string, string>;
  // Whatever came back; each test knows what it asked for.
  body: any;
  unhandled?: true;
}

/**
 * Sends one made-up request through a router, the way Express would hand it
 * over, and resolves with what was answered. The body comes back as it would
 * arrive over the wire (through JSON), so a Date or an undefined cannot pass
 * for something a browser would see.
 */
function call(app: RequestHandler, { method = "GET", url, headers = {}, cookies, body }: Call): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const sentHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) sentHeaders[name.toLowerCase()] = value;
    if (cookies) sentHeaders.cookie = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; ");
    sentHeaders.host ??= "dash.test";
    const req = {
      method,
      url,
      originalUrl: url,
      baseUrl: "",
      headers: sentHeaders,
      body,
      query: Object.fromEntries(new URL(url, "http://dash.test").searchParams),
      socket: { remoteAddress: "127.0.0.1" },
      get(name: string) {
        return sentHeaders[name.toLowerCase()];
      },
      // As Express computes it: the path of whatever is left of the URL at this mount.
      get path() {
        return this.url.split("?")[0];
      },
    };
    const answered: Record<string, string> = {};
    const finish = (status: number, payload: unknown) =>
      resolve({ status, headers: answered, body: typeof payload === "string" || payload === undefined ? payload : JSON.parse(JSON.stringify(payload)) });
    const res = {
      statusCode: 200,
      headersSent: false,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: unknown) {
        answered[name.toLowerCase()] = String(value);
        return this;
      },
      getHeader(name: string) {
        return answered[name.toLowerCase()];
      },
      type(value: string) {
        answered["content-type"] = value;
        return this;
      },
      json(payload: unknown) {
        answered["content-type"] ??= "application/json";
        this.headersSent = true;
        finish(this.statusCode, payload);
      },
      send(payload: unknown) {
        this.headersSent = true;
        finish(this.statusCode, payload);
      },
    };
    app(req as never, res as never, (err?: unknown) =>
      err ? reject(err) : resolve({ status: 404, headers: answered, body: undefined, unhandled: true }),
    );
  });
}

/* ---------- a server's worth of state ---------- */

interface World {
  store: MemoryAuthStore;
  /** Move `now` to move the server's clock. */
  clock: { now: Date };
  auth: AuthMiddleware;
  /** Every router, mounted as index.ts mounts them. */
  app: RequestHandler;
}

interface WorldOptions {
  env?: Record<string, string | undefined>;
  appBaseUrl?: string;
  onRender?: boolean;
  hasDatabase?: boolean;
  store?: MemoryAuthStore;
}

/**
 * The routers, mounted in the order index.ts mounts them (a test below holds
 * index.ts to this order). The session and Users routers are built on this
 * world's store; the dashboard's own routers are the real ones.
 */
function mount(auth: AuthMiddleware): RequestHandler {
  // The real dashboard routes are only safe to call because there is no database behind them here.
  assert.equal(hasDatabaseUrl(), false, "these tests call real routes: run them with DATABASE_URL blank (npm test does)");
  const app = Router();
  app.use(["/api", "/auth"], noStore);
  app.use("/api/session", createSessionRouter(auth));
  for (const base of ["/api", "/auth"]) {
    app.use(base, (req, res, next) => {
      if (isOpenPath(req)) next();
      else auth.authenticate(req, res, next);
    });
  }
  app.use("/api/admin", strictStaleWrites, auth.protect);
  app.use("/api/admin/activity", activityRouter);
  app.use("/api/admin", createAdminRouter(auth.deps));
  app.use("/auth", authRouter);
  app.use("/api/insights", insightsRouter);
  app.use("/api", apiRouter);
  return app;
}

function world(options: WorldOptions = {}): World {
  const store = options.store ?? createMemoryAuthStore();
  const clock = { now: T0 };
  const env = options.env ?? { TOOLING_ACCESS_KEY: TOOLING, DASHBOARD_ACCESS_KEY: LEGACY };
  const auth = createAuthMiddleware({
    store,
    now: () => clock.now,
    authSecret: () => PEPPER,
    // Judged as on Render, where the rules for the tooling key are strictest.
    toolingKey: () => toolingKey(env, true),
    legacyKey: () => legacyKey(env),
    hasDatabase: () => options.hasDatabase ?? true,
    appBaseUrl: options.appBaseUrl ?? "http://localhost:3112",
    onRender: options.onRender ?? false,
  });
  return { store, clock, auth, app: mount(auth) };
}

/** One slow hash per distinct code or password, however many tests seed a login with it. */
const hashes = new Map<string, Promise<string>>();
function hashOf(secret: string): Promise<string> {
  let hash = hashes.get(secret);
  if (!hash) hashes.set(secret, (hash = hashSecret(secret, PEPPER)));
  return hash;
}

/** A login that will never sign in with a code or password in its test: its sessions are seeded directly. */
const NO_SECRET = "not-a-hash";

/** A browser that is signed in: its session cookie and the write token that goes with it. */
interface Signed {
  cookie: string;
  csrf: string;
}

/** Stores a session for `user` as if they had signed in at the world's current time. */
async function seedSession(w: World, user: UserRow, over: Partial<SessionRow> = {}): Promise<Signed> {
  const cookie = newSessionValue();
  await w.store.transaction((tx) =>
    tx.insertSession({
      tokenHash: tokenHash(cookie),
      userId: user.id,
      createdAt: w.clock.now,
      lastActiveAt: w.clock.now,
      expiresAt: after(SESSION_SECONDS, w.clock.now),
      idleSeconds: IDLE_SECONDS,
      endedAt: null,
      endedReason: null,
      address: null,
      userAgent: null,
      ...over,
    }),
  );
  return { cookie, csrf: csrfToken(PEPPER, cookie) };
}

const VERSION = { "x-ui-version": release.version };
/** A request from this browser's own page: the cookie, the page's version and the write token. */
const from = (s: Signed, headers: Record<string, string> = {}) => ({
  cookies: { af_session: s.cookie },
  headers: { ...VERSION, "x-csrf-token": s.csrf, ...headers },
});
/** The same browser with no write token: what another site could make it send. */
const cookieOnly = (s: Signed, headers: Record<string, string> = {}) => ({ cookies: { af_session: s.cookie }, headers: { ...VERSION, ...headers } });
const withKey = (key: string, headers: Record<string, string> = {}) => ({ headers: { "x-dashboard-key": key, ...headers } });

/** The checks let it through: the dashboard's own handler ran and stopped at "no database". */
function assertReached(res: Sent, what: string): void {
  assert.equal(res.status, 503, `${what}: expected to reach the handler, got ${res.status} ${JSON.stringify(res.body)}`);
  assert.match(res.body.error, /^DATABASE_URL is not configured\./, what);
}

const SIGN_IN = { error: "Please sign in.", needsSignIn: true };
const FORBIDDEN = { error: "Your login doesn't include this. Ask an admin if you need it.", forbidden: true };
const RELOAD = { error: "Your session has changed. Reload the page.", reload: true };

/** Nothing that must stay on the server is anywhere in `value`: no hash, no wrong-code marks, no stored keys. */
function assertPublicOnly(value: unknown, where: string): void {
  const text = JSON.stringify(value);
  for (const secret of ["secretHash", "secret_hash", "failedLog", "failed_log", "bootstrapMark", "nameKey", "tokenHash", "scrypt$", NO_SECRET, PEPPER]) {
    assert.ok(!text.includes(secret), `${where} carries ${secret}`);
  }
}

/* ---------- the route table ---------- */

const MOUNTS = [
  { base: "/api/session", router: sessionRouter },
  { base: "/api/admin/activity", router: activityRouter },
  { base: "/api/admin", router: adminRouter },
  { base: "/auth", router: authRouter },
  { base: "/api/insights", router: insightsRouter },
  { base: "/api", router: apiRouter },
];

/** What index.ts mounts on a whole path ahead of the routers under it: the checks the two /api/admin routers share. */
const AHEAD = [{ base: "/api/admin", handlers: [strictStaleWrites, protect] }];

/*
 * Every route the server registers and the rule on it, in the order Express
 * tries them. This is design section 3's table. A route added without a rule,
 * or with a different one, or moved ahead of one it would shadow, changes
 * this list and has to be changed here on purpose.
 */
const ROUTES = `
GET /api/session → open
POST /api/session → open
DELETE /api/session → open
POST /api/session/password → open
GET /api/admin/activity → admin
GET /api/admin/activity/:id → admin
GET /api/admin/users → admin
GET /api/admin/users/suggest-code → admin
POST /api/admin/users → admin
PATCH /api/admin/users/:id → admin
POST /api/admin/users/:id/secret → admin
POST /api/admin/users/:id/unlock → admin
POST /api/admin/users/:id/active → admin
GET /auth/status → admin
GET /auth/login → admin
GET /auth/callback → open
POST /auth/active → admin
DELETE /auth/connections/:businessId → admin
POST /auth/logout → admin
POST /api/insights/sync/run → admin
GET /api/insights/sync/status → signed_in
GET /api/insights/overview → overview
GET /api/insights/items → inventory
GET /api/insights/items/match → purchasing
GET /api/insights/items/:uid → inventory|purchasing
GET /api/insights/relationships/:uid → admin
GET /api/insights/products → products
GET /api/insights/data → admin
GET /api/insights/suppliers → suppliers
GET /api/insights/supplier-options → item_edits
GET /api/insights/items/:uid/suppliers → inventory
POST /api/insights/items/:uid/suppliers → item_edits
POST /api/insights/items/:uid/no-supplier → item_edits
DELETE /api/insights/items/:uid/suppliers → item_edits
POST /api/insights/suppliers/meta → suppliers
POST /api/insights/bom → admin
POST /api/insights/bom/import → products
GET /api/insights/bom/blindspots → products
DELETE /api/insights/bom → admin
GET /api/insights/stocktakes → admin
POST /api/insights/stocktakes/:uid/confirm → admin
GET /api/insights/positions → admin
GET /api/insights/ledger/:uid → inventory
GET /api/insights/snapshots → admin
POST /api/insights/snapshots → admin
POST /api/insights/counts → admin
POST /api/insights/counts/import → admin
GET /api/insights/divergence → admin
GET /api/insights/positions.csv → overview
GET /api/insights/locations → inventory
GET /api/insights/locations/items → inventory
GET /api/insights/autobuild → inventory
GET /api/insights/facets → inventory|purchasing
POST /api/insights/items/:uid/tags → tags
DELETE /api/insights/items/:uid/tags → tags
GET /api/insights/supplier-suggestions → admin
POST /api/insights/supplier-suggestions/apply → admin
GET /api/insights/supplier-regions → admin
POST /api/insights/supplier-regions/apply → admin
GET /api/insights/cart → purchasing
POST /api/insights/cart/line → purchasing
POST /api/insights/cart/select → purchasing
POST /api/insights/cart/split → purchasing
POST /api/insights/cart/reset → purchasing
GET /api/insights/cart.csv → purchasing
POST /api/insights/cart/undo → purchasing
POST /api/insights/cart/take-off → purchasing
POST /api/insights/cart/put-back → purchasing
POST /api/insights/cart/use-preferred → purchasing
POST /api/insights/cart/keep-pick → purchasing
GET /api/insights/min-stock → purchasing
POST /api/insights/min-stock/apply → purchasing
POST /api/insights/min-stock/lead-time/apply → purchasing
POST /api/insights/min-stock/:uid/lead-time → purchasing
DELETE /api/insights/min-stock/:uid/lead-time → purchasing
POST /api/insights/min-stock/recalculate → purchasing
GET /api/insights/min-stock.csv → admin
POST /api/insights/min-stock/:uid → purchasing
DELETE /api/insights/min-stock/:uid → purchasing
GET /api/insights/kits/availability → products
GET /api/insights/kits/:uid → inventory
POST /api/insights/kits/:uid/form → item_edits
DELETE /api/insights/kits/:uid/form → item_edits
GET /api/insights/items.csv → admin
GET /api/insights/suppliers.csv → suppliers
GET /api/health → open
GET /api/company → admin
GET /api/companies → admin
GET /api/connection/probe → admin
GET /api/inventory/items → admin
GET /api/inventory/locations → admin
GET /api/dashboard/summary → admin
`.trim().split("\n");

test("the route table: every route the server registers, and the rule on each", () => {
  const table = routeTable(MOUNTS).map((row) => `${row.method} ${row.path} → ${row.rule}`);
  assert.deepEqual(table, ROUTES);
  assert.equal(table.filter((line) => line.includes("/api/insights/")).length, 66, "the dashboard's own routes, all 66");
  // The boot check passes on the routers as they are.
  assertRouteTable(MOUNTS, AHEAD);
});

test("the only routes that need no sign-in are the session routes, the uptime check and MYOB's redirect", () => {
  const openRoutes = routeTable(MOUNTS).filter((row) => row.rule === "open");
  assert.deepEqual(
    openRoutes.filter((row) => !row.path.startsWith("/api/session")).map((row) => `${row.method} ${row.path}`),
    ["GET /auth/callback", "GET /api/health"],
  );
  // The same two, and nothing else, are what the sign-in check on /api and /auth lets past.
  const pathOf = (path: string, base: string) => ({ baseUrl: base, path: path.slice(base.length) }) as never;
  for (const row of routeTable(MOUNTS)) {
    const base = row.path.startsWith("/auth") ? "/auth" : "/api";
    const expected = row.path === "/auth/callback" || row.path === "/api/health";
    assert.equal(isOpenPath(pathOf(row.path, base)), expected, row.path);
  }
  // Exact spellings only: a variant Express would still route is not open, so it needs a sign-in.
  for (const variant of ["/health/", "/Health", "/health/x", "/healthz"]) assert.equal(isOpenPath({ baseUrl: "/api", path: variant } as never), false, variant);
  assert.equal(isOpenPath({ baseUrl: "/API", path: "/health" } as never), false);
});

test("a route with no rule is found wherever it was registered, and stops the boot", () => {
  const ok: RequestHandler = (_req, res) => void res.json({});
  const router = Router();
  router.get("/tagged", can("inventory", "purchasing"), ok);
  router.post("/forgot", ok);
  // Registered through a helper, as the cart's one-item actions are: read off the router, so seen all the same.
  const viaHelper = (path: string) => router.delete(path, ok);
  viaHelper("/helper");
  // can() with nothing listed lets nobody in but the tooling key: nobody meant that.
  router.get("/nobody", can(), ok);
  router.route("/both").get(open("public on purpose"), ok).post(ok);
  router.all("/every", can("admin"), ok);
  // A plain middleware is not a route.
  router.use((_req, _res, next) => next());

  assert.deepEqual(routeTable([{ base: "/t", router }]), [
    { method: "GET", path: "/t/tagged", rule: "inventory|purchasing" },
    { method: "POST", path: "/t/forgot", rule: "UNTAGGED" },
    { method: "DELETE", path: "/t/helper", rule: "UNTAGGED" },
    { method: "GET", path: "/t/nobody", rule: "UNTAGGED" },
    { method: "GET", path: "/t/both", rule: "open" },
    { method: "POST", path: "/t/both", rule: "UNTAGGED" },
    { method: "ALL", path: "/t/every", rule: "admin" },
  ]);
  assert.throws(
    () => assertRouteTable([{ base: "/t", router }]),
    /Every route must say who may use it, with can\(\.\.\.\) or open\(\.\.\.\)\. Missing on: POST \/t\/forgot, DELETE \/t\/helper, GET \/t\/nobody, POST \/t\/both\.$/,
  );

  // A router mounted inside a router is not walked, so it is not vouched for either.
  const outer = Router();
  const inner = Router();
  inner.get("/x", can("admin"), ok);
  outer.use("/inner", inner);
  assert.throws(() => assertRouteTable([{ base: "/o", router: outer }]), /Missing on: USE \/o \(a router mounted inside it\)\./);

  // A route's own "/" adds nothing to where the router is mounted.
  const root = Router();
  root.get("/", open("why"), ok);
  assert.deepEqual(routeTable([{ base: "/api/thing", router: root }]), [{ method: "GET", path: "/api/thing", rule: "open" }]);
});

test("can() and open() carry their rule on the handler, and open() checks nothing", async () => {
  assert.deepEqual([...can("inventory", "purchasing").permissions], ["inventory", "purchasing"]);
  assert.throws(() => (can("admin").permissions as string[]).push("signed_in"), TypeError, "the list on a route cannot be changed afterwards");
  assert.equal(open("uptime check").open, "uptime check");
  const router = Router();
  router.get("/x", open("why"), (_req, res) => void res.json({ through: true }));
  assert.deepEqual((await call(router, { url: "/x" })).body, { through: true });
});

test("a router with a can(...) route must mount protect ahead of it, or the boot stops", () => {
  const w = world();
  const ok: RequestHandler = (_req, res) => void res.json({});
  const at = (router: Router, ahead?: { base: string; handlers: RequestHandler[] }[]) => unprotectedMounts([{ base: "/api/counts", router }], ahead);

  // As a later release might add one: every route says who may use it, and protect was forgotten.
  const forgot = Router();
  forgot.post("/lists", can("inventory"), ok);
  forgot.get("/lists/:uid", can("admin"), ok);
  assert.deepEqual(routeTable([{ base: "/api/counts", router: forgot }]).map((row) => row.rule), ["inventory", "admin"], "nothing is untagged");
  assert.deepEqual(at(forgot), [{ base: "/api/counts", route: "POST /api/counts/lists" }]);
  assert.throws(
    () => assertRouteTable([{ base: "/api/counts", router: forgot }]),
    /Every router with a can\(\.\.\.\) route must mount protect ahead of its first route\. Missing on: \/api\/counts \(POST \/api\/counts\/lists\)\.$/,
  );

  // Mounted first, it passes: this world's protect, or the app's own.
  for (const mine of [w.auth.protect, protect]) {
    const good = Router();
    good.use(mine);
    good.post("/lists", can("inventory"), ok);
    assert.deepEqual(at(good), []);
    assertRouteTable([{ base: "/api/counts", router: good }]);
  }
  // After the first such route, or on part of the router only, it does not cover that route.
  const late = Router();
  late.get("/early", can("inventory"), ok);
  late.use(w.auth.protect);
  late.get("/later", can("inventory"), ok);
  assert.deepEqual(at(late), [{ base: "/api/counts", route: "GET /api/counts/early" }]);
  const partly = Router();
  partly.use("/lists", w.auth.protect);
  partly.get("/lists", can("inventory"), ok);
  assert.deepEqual(at(partly), [{ base: "/api/counts", route: "GET /api/counts/lists" }]);
  // Only the real thing counts: some other middleware, whatever it is called, is not protect.
  const lookalike = Router();
  lookalike.use(function protect(_req, _res, next) {
    next();
  });
  lookalike.get("/lists", can("inventory"), ok);
  assert.equal(at(lookalike).length, 1);

  // Routes that are open on purpose need no protect (the session router has none); one ahead of protect is fine too.
  const openOnly = Router();
  openOnly.get("/", open("why"), ok);
  assert.deepEqual(at(openOnly), []);
  const mixed = Router();
  mixed.get("/health", open("uptime check"), ok);
  mixed.use(w.auth.protect);
  mixed.get("/company", can("admin"), ok);
  assert.deepEqual(at(mixed), []);

  // protect mounted on the path itself, ahead of the router (as index.ts does for /api/admin), covers it and everything under it.
  const checks = [strictStaleWrites, w.auth.protect];
  assert.deepEqual(at(forgot, [{ base: "/api/counts", handlers: checks }]), []);
  assert.deepEqual(at(forgot, [{ base: "/api", handlers: checks }]), []);
  // Not when it is on another path, on a longer one, or is not protect.
  for (const ahead of [{ base: "/api/count", handlers: checks }, { base: "/api/counts/lists", handlers: checks }, { base: "/api/admin", handlers: checks }, { base: "/api/counts", handlers: [strictStaleWrites] }]) {
    assert.equal(at(forgot, [ahead]).length, 1, ahead.base);
  }

  // The app's own routers: each mounts protect itself, except the two under /api/admin, which get it from the path.
  assert.deepEqual(unprotectedMounts(MOUNTS, AHEAD), []);
  assert.deepEqual(unprotectedMounts(MOUNTS), [
    { base: "/api/admin/activity", route: "GET /api/admin/activity" },
    { base: "/api/admin", route: "GET /api/admin/users" },
  ]);
  assert.throws(() => assertRouteTable(MOUNTS), /Missing on: \/api\/admin\/activity \(GET \/api\/admin\/activity\), \/api\/admin \(GET \/api\/admin\/users\)\.$/);
});

test("can() answers nobody on a router that never mounted protect: 500, and the console says which route", async (t) => {
  const w = world();
  const said = t.mock.method(console, "error", () => {});
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  let reached = 0;
  const build = (withProtect: boolean): RequestHandler => {
    const counts = Router();
    if (withProtect) counts.use(w.auth.protect);
    counts.get("/lists", can("inventory"), (_req, res) => void res.json({ read: (reached += 1) > 0 }));
    counts.post("/lists", can("inventory"), (_req, res) => void res.json({ wrote: (reached += 1) > 0 }));
    const app = Router();
    app.use("/api", w.auth.authenticate);
    app.use("/api/insights", counts);
    return app;
  };
  const lists = "/api/insights/lists";
  // What the forgotten protect would have stopped: a write with the tooling key, and one another site made the browser send.
  const toolingWrite = { method: "POST", url: lists, ...withKey(TOOLING, VERSION), body: {} };
  const forgedWrite = { method: "POST", url: lists, ...cookieOnly(gwen, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }), body: {} };

  const forgot = build(false);
  const wrong = { error: "Something went wrong. Try again." };
  const asked: Call[] = [toolingWrite, forgedWrite, { method: "POST", url: lists, ...from(gwen), body: {} }, { url: lists, ...from(gwen) }, { url: lists, ...withKey(TOOLING) }];
  for (const request of asked) {
    const res = await call(forgot, request);
    assert.deepEqual([res.status, res.body], [500, wrong], `${request.method ?? "GET"} without protect`);
  }
  assert.equal(reached, 0, "no handler ran");
  assert.equal(said.mock.callCount(), 5);
  assert.match(String(said.mock.calls[0].arguments[0]), /^POST \/api\/insights\/lists: .*protect/);
  assert.ok(!said.mock.calls.some((c) => c.arguments.join(" ").includes(TOOLING) || c.arguments.join(" ").includes(gwen.cookie)), "the console names the route, never the key or the cookie");

  // With protect mounted the same routes work for the person, and are closed to the two writes above.
  const mounted = build(true);
  assert.deepEqual((await call(mounted, { url: lists, ...from(gwen) })).body, { read: true });
  assert.deepEqual((await call(mounted, { method: "POST", url: lists, ...from(gwen), body: {} })).body, { wrote: true });
  assert.deepEqual((await call(mounted, { url: lists, ...withKey(TOOLING) })).body, { read: true });
  assert.equal((await call(mounted, toolingWrite)).status, 403);
  assert.equal((await call(mounted, forgedWrite)).status, 403);
  assert.equal(reached, 3);
  assert.equal(said.mock.callCount(), 5, "nothing more was said");
});

/* ---------- 401, then 409, then 403 ---------- */

test("a refused write is told 401, then 409, then 403 for the token, then 403 for the permission, in that order", async () => {
  const w = world();
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const pat = await seedSession(w, w.store.addUser({ role: "staff", name: "Pat", secretHash: NO_SECRET, grants: { purchasing: true } }));
  const reset = { method: "POST", url: "/api/insights/cart/reset" };
  const stale = { "x-ui-version": "0.0.1" };

  // Nobody: 401, and nothing about versions even from a page that is out of date.
  const nobody = await call(w.app, { ...reset, headers: stale });
  assert.equal(nobody.status, 401);
  assert.deepEqual(nobody.body, { ...SIGN_IN, reason: "none" });

  // Signed in, from a page that is out of date: 409 with the release, before the token or the permission is looked at.
  const outOfDate = await call(w.app, { ...reset, ...cookieOnly(gwen, stale) });
  assert.equal(outOfDate.status, 409);
  assert.deepEqual(outOfDate.body.release, JSON.parse(JSON.stringify(release)));
  assert.match(outOfDate.body.error, /^The dashboard is now on version /);

  // The page is current but the write token is missing: 403, reload.
  const noToken = await call(w.app, { ...reset, ...cookieOnly(gwen) });
  assert.equal(noToken.status, 403);
  assert.deepEqual(noToken.body, RELOAD);

  // Everything in order except that Gwen's login does not include Purchasing.
  const notHers = await call(w.app, { ...reset, ...from(gwen) });
  assert.equal(notHers.status, 403);
  assert.deepEqual(notHers.body, FORBIDDEN);

  // Pat's does: the handler runs.
  assertReached(await call(w.app, { ...reset, ...from(pat) }), "Pat resets the Order list");
  // And Pat's token is no use with Gwen's cookie.
  assert.deepEqual((await call(w.app, { ...reset, ...from({ cookie: gwen.cookie, csrf: pat.csrf }) })).body, RELOAD);
});

test("each route's own rule decides: a new staff login reads Inventory and item pages and nothing else", async () => {
  const w = world();
  const staff = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const warehouse = await seedSession(w, w.store.addUser({ role: "warehouse", name: "Darren", secretHash: NO_SECRET }));
  const buyer = await seedSession(w, w.store.addUser({ role: "staff", name: "Pat", secretHash: NO_SECRET, grants: { inventory: false, purchasing: true, tags: true } }));
  const admin = await seedSession(w, w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET }));
  const get = (who: Signed, path: string) => call(w.app, { url: `/api/insights${path}`, ...from(who) });
  const post = (who: Signed, path: string) => call(w.app, { method: "POST", url: `/api/insights${path}`, ...from(who), body: {} });
  const reaches = async (res: Promise<Sent>, what: string) => assertReached(await res, what);
  const refused = async (res: Promise<Sent>, what: string) => {
    const sent = await res;
    assert.equal(sent.status, 403, what);
    assert.deepEqual(sent.body, FORBIDDEN, what);
  };

  for (const who of [staff, warehouse]) {
    // The Inventory list, an item page and everything it draws: the item, its suppliers, its kit, its ledger, the filters.
    // From 1.21 MYOB's locations too: the Locations page and one location's items (or an aisle's).
    // From 1.22 the AutoBuild page, its search and its extra kinds: read only, part of Inventory.
    for (const path of ["/items", "/items/uid-1", "/items/uid-1/suppliers", "/kits/uid-1", "/ledger/uid-1", "/facets", "/sync/status", "/locations", "/locations/items?location=loc-1", "/locations/items?aisle=A", "/autobuild", "/autobuild?q=N12S16&include=builds,allied"]) {
      await reaches(get(who, path), `staff GET ${path}`);
    }
    // /items/match is Purchasing's, and is declared ahead of /items/:uid, so it is not read as an item called "match".
    for (const path of ["/items/match", "/overview", "/products", "/suppliers", "/cart", "/min-stock", "/divergence", "/data", "/items.csv", "/supplier-options", "/kits/availability", "/positions.csv"]) {
      await refused(get(who, path), `staff GET ${path}`);
    }
    for (const path of ["/items/uid-1/tags", "/items/uid-1/suppliers", "/kits/uid-1/form", "/cart/take-off", "/min-stock/uid-1", "/sync/run", "/counts", "/snapshots"]) {
      await refused(post(who, path), `staff POST ${path}`);
    }
  }

  // A tick turns a page on, and the template's own page off, one login at a time.
  await reaches(get(buyer, "/cart"), "a login with Purchasing reads the Order list");
  await reaches(get(buyer, "/items/match"), "and its item filter");
  await reaches(get(buyer, "/items/uid-1"), "and an item, which Purchasing links to");
  await reaches(post(buyer, "/cart/take-off"), "and the one-item cart actions registered through a helper");
  await reaches(post(buyer, "/items/uid-1/tags"), "and with the Tags tick, adds a tag");
  await refused(get(buyer, "/items"), "but not the Inventory list its tick turned off");
  await refused(get(buyer, "/locations"), "nor the Locations page, which is part of Inventory");
  await refused(get(buyer, "/locations/items?location=loc-1"), "nor a location's items");
  await refused(get(buyer, "/autobuild"), "nor the AutoBuild page, which is part of Inventory too");
  await refused(get(buyer, "/min-stock.csv"), "nor an export that is for admins");
  await refused(post(buyer, "/items/uid-1/suppliers"), "nor an item edit");

  // An admin reaches all of it.
  for (const path of ["/overview", "/divergence", "/items.csv", "/min-stock.csv", "/data", "/positions", "/supplier-regions"]) {
    await reaches(get(admin, path), `admin GET ${path}`);
  }
  await reaches(post(admin, "/counts"), "admin POST /counts");

  // Outside the dashboard's own routes a staff login reaches nothing: live MYOB, the connection, logins, activity.
  for (const url of ["/api/company", "/api/companies", "/api/connection/probe", "/auth/status", "/auth/login", "/api/admin/users", "/api/admin/activity", "/api/admin/activity/7"]) {
    await refused(call(w.app, { url, ...from(staff) }), `staff GET ${url}`);
  }
  await refused(call(w.app, { method: "POST", url: "/auth/logout", ...from(staff) }), "staff cannot disconnect MYOB");
  await refused(call(w.app, { method: "DELETE", url: "/auth/connections/uid-file", ...from(staff) }), "nor remove a connection");
});

test("the request runs as the signed-in person, and as nobody for a key", async () => {
  const w = world();
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
  const signed = await seedSession(w, gwen);
  const routes = Router();
  routes.use(w.auth.protect);
  routes.get("/who", can("signed_in"), asyncRoute(async (req, res) => {
    await tick();
    // Still the same person after an await: this is what every write's log row reads.
    res.json({ actor: currentActor() ?? null, kind: principalOf(req)?.kind });
  }));
  const app = Router();
  app.use("/api", w.auth.authenticate);
  app.use("/api/insights", routes);

  assert.deepEqual((await call(app, { url: "/api/insights/who", ...from(signed) })).body, { actor: { userId: gwen.id, name: "Gwen" }, kind: "user" });
  assert.deepEqual((await call(app, { url: "/api/insights/who", ...withKey(TOOLING) })).body, { actor: null, kind: "tooling" });
  // A name sent by the browser is nobody's: there is no header or field that sets it.
  const spoof = await call(app, { url: "/api/insights/who?name=Paul", ...from(signed, { "x-user": "Paul", "x-actor": "Paul" }), body: { changedBy: "Paul", setBy: "Paul" } });
  assert.deepEqual(spoof.body.actor, { userId: gwen.id, name: "Gwen" });
});

/* ---------- the two keys ---------- */

/** One read and one write with no can() on either, behind this world's own checks, mounted where `base` says. */
function bareApp(w: World, base = "/api/insights"): RequestHandler {
  const routes = Router();
  routes.use(w.auth.protect);
  routes.get("/thing", (_req, res) => void res.json({ read: true }));
  routes.post("/thing", (_req, res) => void res.json({ wrote: true }));
  const app = Router();
  app.use(["/api", "/auth"], noStore);
  app.use("/api", w.auth.authenticate);
  app.use(base, routes);
  return app;
}

test("the tooling key reads every figure under /api/insights and does nothing else", async () => {
  const w = world();
  // Whatever a route's own permission: these three are admin, overview and purchasing.
  for (const path of ["/divergence", "/overview", "/cart", "/sync/status", "/items/uid-1", "/items.csv"]) {
    assertReached(await call(w.app, { url: `/api/insights${path}`, ...withKey(TOOLING) }), `tooling GET ${path}`);
  }
  assertReached(await call(w.app, { method: "HEAD", url: "/api/insights/items", ...withKey(TOOLING) }), "tooling HEAD");

  // Never a write, with or without the page's version header.
  const noWrite = { error: "This key only reads /api/insights." };
  for (const [method, path] of [["POST", "/cart/reset"], ["POST", "/sync/run"], ["DELETE", "/min-stock/uid-1"], ["POST", "/cart/take-off"]]) {
    const res = await call(w.app, { method, url: `/api/insights${path}`, ...withKey(TOOLING, VERSION), body: {} });
    assert.equal(res.status, 403, `tooling ${method} ${path}`);
    assert.deepEqual(res.body, noWrite);
  }
  // Refused at the router, so a write route that had no can() of its own is covered too.
  const bare = bareApp(w);
  assert.deepEqual((await call(bare, { url: "/api/insights/thing", ...withKey(TOOLING) })).body, { read: true });
  const bareWrite = await call(bare, { method: "POST", url: "/api/insights/thing", ...withKey(TOOLING, VERSION) });
  assert.equal(bareWrite.status, 403);
  assert.deepEqual(bareWrite.body, noWrite);
  // And only there: the same router mounted anywhere else is closed to it, reads included.
  for (const base of ["/api", "/api/admin", "/api/insights-extra"]) {
    const elsewhere = await call(bareApp(w, base), { url: `${base}/thing`, ...withKey(TOOLING) });
    assert.equal(elsewhere.status, 403, base);
  }

  // Never live MYOB, the MYOB connection, logins, activity, or a session.
  for (const url of ["/api/company", "/api/companies", "/api/inventory/items", "/auth/status", "/auth/login", "/api/admin/users", "/api/admin/activity", "/api/admin/activity/7"]) {
    const res = await call(w.app, { url, ...withKey(TOOLING) });
    assert.equal(res.status, 403, `tooling GET ${url}`);
    assert.deepEqual(res.body, noWrite);
  }
  assert.equal((await call(w.app, { method: "POST", url: "/auth/logout", ...withKey(TOOLING, VERSION) })).status, 403);
  const session = await call(w.app, { url: "/api/session", ...withKey(TOOLING) });
  assert.equal(session.status, 401, "a key is not a person: nobody is signed in");
  assert.deepEqual(session.body, { ...SIGN_IN, reason: "none" });
  assert.equal((await call(w.app, { method: "POST", url: "/api/session/password", ...withKey(TOOLING, VERSION), body: {} })).status, 403);
  // The uptime check needs neither key.
  assert.deepEqual((await call(w.app, { url: "/api/health" })).body, { ok: true });
});

test("the old shared key gets no data: only the release, so a 1.19 tab shows its Reload banner", async () => {
  const w = world();
  const updated = "The dashboard has been updated. Reload the page.";
  const wire = JSON.parse(JSON.stringify(release));

  // The tab's once-a-minute poll: the release and nothing else.
  const poll = await call(w.app, { url: "/api/insights/sync/status", ...withKey(LEGACY) });
  assert.equal(poll.status, 200);
  assert.deepEqual(poll.body, { release: wire });

  // Anything else under /api/insights: 409 with the release, which 1.19's page turns into the banner. Reads and writes alike.
  for (const [method, path] of [["GET", "/items"], ["GET", "/overview"], ["GET", "/cart.csv"], ["POST", "/cart/line"], ["POST", "/sync/run"], ["HEAD", "/sync/status"], ["GET", "/no-such-route"]]) {
    const res = await call(w.app, { method, url: `/api/insights${path}`, ...withKey(LEGACY, { "x-ui-version": "1.19.0" }), body: {} });
    assert.equal(res.status, 409, `legacy ${method} ${path}`);
    assert.deepEqual(res.body, { error: updated, release: wire });
  }

  // Everywhere else: 403, and no release.
  for (const [method, url] of [["GET", "/api/company"], ["GET", "/auth/status"], ["POST", "/auth/logout"], ["GET", "/auth/login"], ["GET", "/api/admin/users"], ["POST", "/api/session/password"], ["GET", "/api/insights-extra"]]) {
    const res = await call(w.app, { method, url, ...withKey(LEGACY, VERSION), body: {} });
    assert.equal(res.status, 403, `legacy ${method} ${url}`);
    assert.deepEqual(res.body, { error: updated });
  }
  // It is not a session either.
  assert.equal((await call(w.app, { url: "/api/session", ...withKey(LEGACY) })).status, 401);
});

test("a key that is unset, too short, or the same as the old one opens nothing", async () => {
  const items = { url: "/api/insights/items" };
  // The same value in both settings: there is no tooling key, and the value is only the old key.
  const same = world({ env: { TOOLING_ACCESS_KEY: TOOLING, DASHBOARD_ACCESS_KEY: TOOLING } });
  const asOld = await call(same.app, { ...items, ...withKey(TOOLING) });
  assert.equal(asOld.status, 409, "treated as a 1.19 tab: told to reload, given nothing");
  assert.equal(asOld.body.items, undefined);

  // Shorter than 32 characters on Render: not a tooling key.
  const short = world({ env: { TOOLING_ACCESS_KEY: "short-key", DASHBOARD_ACCESS_KEY: LEGACY } });
  assert.equal((await call(short.app, { ...items, ...withKey("short-key") })).status, 401);

  // Neither set: no key matches, and above all not an empty one. (Up to 1.19 an unset key opened everything.)
  const unset = world({ env: {} });
  for (const key of ["", " ", "undefined", "null", TOOLING, LEGACY]) {
    const res = await call(unset.app, { ...items, ...withKey(key) });
    assert.equal(res.status, 401, `key ${JSON.stringify(key)}`);
    assert.deepEqual(res.body, { ...SIGN_IN, reason: "none" });
  }
  assert.equal((await call(unset.app, items)).status, 401);
  assert.equal((await call(unset.app, { url: "/api/insights/sync/status" })).status, 401);

  // The compare itself: equal strings only, and never when either side is missing.
  assert.equal(keyMatches("abc", "abc"), true);
  for (const [sent, wanted] of [["abc", "abd"], ["abc", "abcd"], ["", ""], [undefined, undefined], ["abc", undefined], [undefined, "abc"], ["", "abc"]] as const) {
    assert.equal(keyMatches(sent, wanted), false, `${sent} / ${wanted}`);
  }
});

test("?key= in the address is no longer read, for either key", async () => {
  const w = world();
  for (const key of [TOOLING, LEGACY]) {
    for (const url of [`/api/insights/items?key=${key}`, `/api/insights/sync/status?key=${key}`, `/api/insights/cart.csv?key=${key}`, `/auth/status?key=${key}`]) {
      const res = await call(w.app, { url });
      assert.equal(res.status, 401, url);
      assert.deepEqual(res.body, { ...SIGN_IN, reason: "none" });
    }
  }
  // Nor is it read anywhere in the server's own code.
  for (const file of ["src/routes/guard.ts", "src/auth/middleware.ts", "src/routes/session.ts", "src/routes/admin.ts", "src/routes/insights.ts", "src/routes/api.ts", "src/routes/auth.ts", "src/index.ts"]) {
    assert.doesNotMatch(read(file), /query\.key\b|dashboardGuard/, file);
  }
});

test("a session cookie is judged alone: it beats the tooling key, and a dead one never falls through to it", async () => {
  const w = world();
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const divergence = { url: "/api/insights/divergence" };

  // Signed in as staff AND holding the tooling key: judged as staff, so the admin-only read is refused.
  const both = await call(w.app, { ...divergence, cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": TOOLING } });
  assert.equal(both.status, 403);
  assert.deepEqual(both.body, FORBIDDEN);
  // A key that is neither of the two changes nothing: still judged as staff.
  assertReached(await call(w.app, { url: "/api/insights/items", cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": "some-other-key" } }), "cookie and a key that is not one");
  // The old key is the one exception (the next test): with it the request is a 1.19 tab, cookie or no cookie.
  assert.equal((await call(w.app, { url: "/api/insights/items", cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": LEGACY } })).status, 409);

  // A cookie the server does not know, with a good key beside it: 401. The key is not tried.
  for (const cookie of ["not-a-session", newSessionValue(), "", "a=b"]) {
    const res = await call(w.app, { ...divergence, cookies: { af_session: cookie }, headers: { "x-dashboard-key": TOOLING } });
    assert.equal(res.status, 401, `cookie ${JSON.stringify(cookie)}`);
    assert.equal(res.body.needsSignIn, true);
    assert.equal(res.body.reason, cookie === "" ? "none" : "ended");
  }
  // The same once a real session has ended.
  await w.store.transaction((tx) => tx.endSession(tokenHash(gwen.cookie), "manual", w.clock.now));
  const ended = await call(w.app, { ...divergence, cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": TOOLING } });
  assert.equal(ended.status, 401);
  assert.deepEqual(ended.body, { ...SIGN_IN, reason: "ended" });
  // Other cookies on the request do not count as a session cookie.
  assertReached(await call(w.app, { ...divergence, cookies: { af_try: "x", other: "y" }, headers: { "x-dashboard-key": TOOLING } }), "no session cookie: the key is read");
});

test("the old key is a 1.19 tab whatever cookie comes with it, and no request with a key header keeps a session alive", async () => {
  const store = createMemoryAuthStore();
  let lookups = 0;
  const counting: MemoryAuthStore = Object.create(store, {
    findSession: { value: (hash: string) => ((lookups += 1), store.findSession(hash)) },
  });
  const w = world({ store: counting });
  const wire = JSON.parse(JSON.stringify(release));
  const updated = "The dashboard has been updated. Reload the page.";
  const phil = await seedSession(w, w.store.addUser({ role: "staff", name: "Phil", secretHash: NO_SECRET }));
  // What a tab still running 1.19 sends once this browser has signed in on 1.20: the old key, and now the cookie too.
  const staleTab = (extra: Partial<Call> = {}) => ({ cookies: { af_session: phil.cookie }, headers: { "x-dashboard-key": LEGACY, "x-ui-version": "1.19.0" }, ...extra });
  const lastActive = () => w.store.sessions[0].lastActiveAt.getTime();

  // Its once-a-minute poll, for twenty minutes after Phil walked away. Each is answered as the old key, never as Phil.
  for (let minute = 1; minute <= 20; minute += 1) {
    w.clock.now = after(60 * minute);
    const poll = await call(w.app, { url: "/api/insights/sync/status", ...staleTab() });
    assert.deepEqual([poll.status, poll.body], [200, { release: wire }], `minute ${minute}`);
    await tick();
  }
  // And a click in it: told to reload, given nothing, writes nothing.
  for (const [method, url, status] of [["GET", "/api/insights/items", 409], ["POST", "/api/insights/cart/reset", 409], ["GET", "/api/admin/users", 403], ["POST", "/api/session/password", 403]] as const) {
    const res = await call(w.app, { method, url, ...staleTab(), body: {} });
    assert.deepEqual([res.status, res.body], [status, status === 409 ? { error: updated, release: wire } : { error: updated }], `${method} ${url}`);
  }
  // It is not a person at the session route either, though the cookie beside it is a live session.
  assert.deepEqual((await call(w.app, { url: "/api/session", ...staleTab() })).body, { ...SIGN_IN, reason: "none" });
  // The cookie was never looked up, so none of that counted as Phil being there...
  assert.equal(lookups, 0);
  assert.equal(lastActive(), T0.getTime());
  assert.equal(w.store.sessions[0].endedAt, null);
  // ...and the server's own idle sign-out has fired for the next person to open the dashboard on that PC.
  assert.deepEqual((await call(w.app, { url: "/api/session", cookies: { af_session: phil.cookie } })).body, { ...SIGN_IN, reason: "idle" });
  assert.equal(w.store.sessions[0].endedReason, "idle");

  // With the session over (or a cookie nobody knows) the 1.19 tab still gets its reload answers, never the 401 it would turn into a key prompt.
  for (const cookie of [phil.cookie, newSessionValue(), "not-a-session"]) {
    const poll = await call(w.app, { url: "/api/insights/sync/status", ...staleTab({ cookies: { af_session: cookie } }) });
    assert.deepEqual([poll.status, poll.body], [200, { release: wire }]);
    assert.equal((await call(w.app, { url: "/api/insights/items", ...staleTab({ cookies: { af_session: cookie } }) })).status, 409);
  }

  // Any key header at all means "not a person at the page": the session is judged as before, but the request is not activity.
  w.clock.now = T0;
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const hers = () => w.store.sessions[1].lastActiveAt.getTime();
  w.clock.now = after(100);
  for (const key of [TOOLING, "some-other-key", ""]) {
    assertReached(await call(w.app, { url: "/api/insights/items", cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": key } }), `cookie with key ${JSON.stringify(key)}`);
    await tick();
    assert.equal(hers(), T0.getTime(), `key ${JSON.stringify(key)}: last-active did not move`);
  }
  assert.deepEqual((await call(w.app, { url: "/api/session", cookies: { af_session: gwen.cookie }, headers: { "x-dashboard-key": TOOLING } })).body.user.name, "Gwen");
  await tick();
  assert.equal(hers(), T0.getTime());
  // The same request with no key header is somebody at the page.
  assertReached(await call(w.app, { url: "/api/insights/items", cookies: { af_session: gwen.cookie } }), "no key header");
  await tick();
  assert.equal(hers(), after(100).getTime());
});

/* ---------- writes from a signed-in person ---------- */

test("a signed-in write needs its session's own token, from the dashboard's own page", async () => {
  const w = world({ appBaseUrl: "https://dash.example" });
  const app = bareApp(w);
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const sam = await seedSession(w, w.store.addUser({ role: "staff", name: "Sam", secretHash: NO_SECRET }));
  const write = (extra: Partial<Call>) => call(app, { method: "POST", url: "/api/insights/thing", ...extra });
  const elsewhere = { error: "That request didn't come from the dashboard. Reload the page and try again." };

  // A read needs no token.
  assert.deepEqual((await call(app, { url: "/api/insights/thing", cookies: { af_session: gwen.cookie } })).body, { read: true });
  // A write with the cookie alone is what another site could make the browser send: refused by protect.
  const tokens: Record<string, string>[] = [{}, { "x-csrf-token": "" }, { "x-csrf-token": "guess" }, { "x-csrf-token": sam.csrf }, { "x-csrf-token": csrfToken(`${PEPPER}x`, gwen.cookie) }];
  for (const headers of tokens) {
    const res = await write({ cookies: { af_session: gwen.cookie }, headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.deepEqual(res.body, RELOAD);
  }
  assert.deepEqual((await write(from(gwen))).body, { wrote: true });
  // DELETE, PUT, PATCH and OPTIONS are writes as well: only GET and HEAD read.
  for (const method of ["DELETE", "PUT", "PATCH", "OPTIONS"]) {
    assert.equal((await call(app, { method, url: "/api/insights/thing", cookies: { af_session: gwen.cookie } })).status, 403, method);
  }

  // Origin, when the browser sends one, must be this dashboard: the Host the request names, or APP_BASE_URL.
  const origin = (value: string, host = "dash.test") => write(from(gwen, { origin: value, host }));
  assert.deepEqual((await origin("http://dash.test")).body, { wrote: true }, "the Host this request names");
  assert.deepEqual((await origin("http://DASH.test")).body, { wrote: true });
  assert.deepEqual((await origin("https://dash.example", "internal-proxy:10000")).body, { wrote: true }, "APP_BASE_URL, behind a proxy that rewrites Host");
  assert.deepEqual((await origin("http://localhost:3112", "localhost:3112")).body, { wrote: true }, "a port is part of the host");
  for (const [value, host] of [["https://evil.example", "dash.test"], ["http://dash.test.evil.example", "dash.test"], ["http://localhost:3999", "localhost:3112"], ["null", "dash.test"], ["dash.test", "dash.test"], ["", "dash.test"]]) {
    const res = await origin(value, host);
    assert.equal(res.status, 403, `Origin ${JSON.stringify(value)}`);
    assert.deepEqual(res.body, elsewhere);
  }
  // Sec-Fetch-Site, when sent, must be same-origin, or none (typed or bookmarked).
  for (const site of ["same-origin", "none"]) assert.deepEqual((await write(from(gwen, { "sec-fetch-site": site }))).body, { wrote: true }, site);
  for (const site of ["cross-site", "same-site", ""]) {
    const res = await write(from(gwen, { "sec-fetch-site": site }));
    assert.equal(res.status, 403, `Sec-Fetch-Site ${JSON.stringify(site)}`);
    assert.deepEqual(res.body, elsewhere);
  }
  // Neither header replaces the token, and neither is asked of a read.
  assert.deepEqual((await write(cookieOnly(gwen, { origin: "http://dash.test", "sec-fetch-site": "same-origin" }))).body, RELOAD);
  assert.deepEqual((await call(app, { url: "/api/insights/thing", ...cookieOnly(gwen, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }) })).body, { read: true });
});

test("an admin whose password was set for them reaches nothing but the session routes until they choose their own", async () => {
  const w = world();
  const janscie = w.store.addUser({
    role: "admin",
    name: "Janscie",
    email: "janscie@allied.example",
    secretHash: await hashOf("a-temporary-password-1"),
    mustChangeSecret: true,
  });
  const signed = await seedSession(w, janscie);
  const gate = { error: "Choose your own password before you carry on.", passwordChangeRequired: true };

  for (const url of ["/api/insights/overview", "/api/insights/sync/status", "/api/admin/users", "/api/admin/activity", "/api/company", "/auth/status"]) {
    const res = await call(w.app, { url, ...from(signed) });
    assert.equal(res.status, 403, url);
    assert.deepEqual(res.body, gate);
  }
  const write = await call(w.app, { method: "POST", url: "/api/admin/users", ...from(signed), body: { name: "Gwen", role: "staff", code: "4821" } });
  assert.deepEqual(write.body, gate);
  assert.equal(w.store.users.length, 1, "nothing was created");
  // The write token is still checked first: another site learns nothing about the login.
  assert.deepEqual((await call(w.app, { method: "POST", url: "/api/insights/cart/reset", ...cookieOnly(signed) })).body, RELOAD);

  // The session routes are not behind the gate: the page can see who it is, change the password, and sign out.
  const session = await call(w.app, { url: "/api/session", ...from(signed) });
  assert.equal(session.status, 200);
  assert.equal(session.body.mustChangePassword, true);
  const changed = await call(w.app, {
    method: "POST",
    url: "/api/session/password",
    ...from(signed),
    body: { current: "a-temporary-password-1", next: "my-own-long-password-2" },
  });
  assert.deepEqual(changed.body, { ok: true });
  assert.equal((await call(w.app, { url: "/api/session", ...from(signed) })).body.mustChangePassword, false);
  assertReached(await call(w.app, { url: "/api/insights/overview", ...from(signed) }), "after choosing a password");
});

/* ---------- when a session stops counting ---------- */

test("a session ends idle after 15 minutes and a minute's grace, once, and says why", async () => {
  const w = world();
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const items = { url: "/api/insights/items", cookies: { af_session: gwen.cookie } };

  // The page's own poll says nobody has touched it: answered, but it does not count as activity.
  w.clock.now = after(100);
  assertReached(await call(w.app, { ...items, headers: { "x-idle": "1" } }), "an idle poll is still answered");
  await tick();
  assert.equal(w.store.sessions[0].lastActiveAt.getTime(), T0.getTime(), "x-idle: 1 does not move last-active");

  // A request somebody made does. The write is not waited for, and is not repeated within 30 seconds.
  assertReached(await call(w.app, items), "a real request");
  await tick();
  assert.equal(w.store.sessions[0].lastActiveAt.getTime(), after(100).getTime());
  w.clock.now = after(129);
  await call(w.app, items);
  await tick();
  assert.equal(w.store.sessions[0].lastActiveAt.getTime(), after(100).getTime(), "under 30 seconds on: not written again");

  // 15 minutes and the grace minute after the last activity it still stands; a second later it does not.
  w.clock.now = after(100 + IDLE_SECONDS + 60);
  assertReached(await call(w.app, { ...items, headers: { "x-idle": "1" } }), "at the limit");
  w.clock.now = after(100 + IDLE_SECONDS + 61);
  const idle = await call(w.app, { ...items, headers: { "x-idle": "1" } });
  assert.equal(idle.status, 401);
  assert.deepEqual(idle.body, { ...SIGN_IN, reason: "idle" });
  assert.equal(w.store.sessions[0].endedReason, "idle");

  // A second tab, and the session route, are told the same thing; the sign-out is logged once.
  assert.deepEqual((await call(w.app, items)).body, { ...SIGN_IN, reason: "idle" });
  assert.deepEqual((await call(w.app, { url: "/api/session", cookies: { af_session: gwen.cookie } })).body, { ...SIGN_IN, reason: "idle" });
  const signOuts = w.store.logged.filter((row) => row.action === "sign_out");
  assert.equal(signOuts.length, 1);
  assert.equal(signOuts[0].changedBy, "Gwen");
  assert.deepEqual((signOuts[0].detail as Record<string, unknown>).reason, "idle");
});

test("a session past its 12 hours, ended by an admin, or of a deactivated login is a 401 that says which", async () => {
  const w = world();
  const user = w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
  const overnight = await seedSession(w, user, { idleSeconds: null });
  const reset = await seedSession(w, user);
  const status = (s: Signed) => call(w.app, { url: "/api/insights/sync/status", cookies: { af_session: s.cookie } });

  // Ended from elsewhere (an admin reset the code): no reason of the person's own.
  await w.store.transaction((tx) => tx.endSession(tokenHash(reset.cookie), "secret_reset", w.clock.now));
  assert.deepEqual((await status(reset)).body, { ...SIGN_IN, reason: "ended" });

  w.clock.now = after(SESSION_SECONDS - 1);
  assertReached(await status(overnight), "a second before its 12 hours are up");
  w.clock.now = after(SESSION_SECONDS);
  const expired = await status(overnight);
  assert.equal(expired.status, 401);
  assert.deepEqual(expired.body, { ...SIGN_IN, reason: "expired" });
  assert.deepEqual(
    w.store.logged.filter((row) => row.action === "sign_out").map((row) => (row.detail as Record<string, unknown>).reason),
    ["expired"],
  );

  // A login that is deactivated is signed out even if a session row was somehow left live.
  w.clock.now = T0;
  const sam = w.store.addUser({ role: "staff", name: "Sam", secretHash: NO_SECRET });
  const left = await seedSession(w, sam);
  assertReached(await status(left), "while active");
  await w.store.transaction((tx) => tx.updateUser(sam.id, { active: false }));
  assert.deepEqual((await status(left)).body, { ...SIGN_IN, reason: "ended" });
});

test("a fault while checking who is signed in is one fixed sentence; the detail goes to the console only", async (t) => {
  const store = createMemoryAuthStore();
  const broken: MemoryAuthStore = Object.create(store, {
    findSession: { value: async () => Promise.reject(new Error("connection terminated: password authentication failed for user allied_admin")) },
  });
  const w = world({ store: broken });
  const said = t.mock.method(console, "error", () => {});
  const res = await call(w.app, { url: "/api/insights/items", cookies: { af_session: newSessionValue() } });
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: "Something went wrong. Try again." });
  assert.equal(said.mock.callCount(), 1);
  assert.match(String(said.mock.calls[0].arguments[1]), /password authentication failed/);
});

test("mounted in the wrong order, the checks let nobody in rather than everybody", async (t) => {
  const w = world();
  const said = t.mock.method(console, "error", () => {});
  // A router reached without the sign-in check having run: protect answers 401.
  const guarded = Router();
  guarded.use(w.auth.protect);
  guarded.get("/x", (_req, res) => void res.json({ through: true }));
  assert.equal((await call(guarded, { url: "/x" })).status, 401);
  // A cookie alone does nothing there: only authenticate turns one into a person.
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  assert.equal((await call(guarded, { url: "/x", ...from(gwen) })).status, 401);
  // A route on one of the two open paths that asks for a permission all the same: protect lets nobody through to it, and can() answers 401.
  const mistagged = Router();
  mistagged.use(w.auth.protect);
  mistagged.get("/health", can("admin"), (_req, res) => void res.json({ through: true }));
  const outer = Router();
  outer.use("/api", mistagged);
  const closed = await call(outer, { url: "/api/health" });
  assert.deepEqual([closed.status, closed.body], [401, { ...SIGN_IN, reason: "none" }]);
  assert.equal(said.mock.callCount(), 0);

  // can() with neither check ahead of it is a fault in the server, and is answered as one (it was a 401 until can() learned to ask for protect).
  const routes = Router();
  routes.get("/tagged", can("signed_in"), (_req, res) => void res.json({ through: true }));
  const unprotected = await call(routes, { url: "/tagged" });
  assert.deepEqual([unprotected.status, unprotected.body], [500, { error: "Something went wrong. Try again." }]);
  assert.equal(said.mock.callCount(), 1);
});

/* ---------- headers on every answer ---------- */

test("nothing under /api or /auth may be cached: a 200, a 401 and a CSV all say no-store", async () => {
  const w = world();
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const sheets = Router();
  sheets.use(w.auth.protect);
  sheets.get("/sheet.csv", can("signed_in"), (_req, res) => {
    res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", 'attachment; filename="sheet.csv"').send("a,b\r\n");
  });
  const app = Router();
  app.use(["/api", "/auth"], noStore);
  app.use("/api", w.auth.authenticate);
  app.use("/api/insights", sheets);

  const answers: [string, Sent, number][] = [
    ["a 200", await call(w.app, { url: "/api/session", ...from(gwen) }), 200],
    ["a 401", await call(w.app, { url: "/api/insights/items" }), 401],
    ["a 401 from the session route", await call(w.app, { url: "/api/session" }), 401],
    ["a 403", await call(w.app, { url: "/api/insights/overview", ...from(gwen) }), 403],
    ["the uptime check", await call(w.app, { url: "/api/health" }), 200],
    ["a 401 under /auth", await call(w.app, { url: "/auth/status" }), 401],
    ["a CSV", await call(app, { url: "/api/insights/sheet.csv", ...from(gwen) }), 200],
  ];
  for (const [what, res, status] of answers) {
    assert.equal(res.status, status, what);
    assert.equal(res.headers["cache-control"], "no-store", what);
    assert.equal(res.headers["x-content-type-options"], "nosniff", what);
  }
  const csv = answers.at(-1)![1];
  assert.equal(csv.body, "a,b\r\n");
  assert.equal(csv.headers["content-type"], "text/csv; charset=utf-8");
});

/* ---------- the stale-tab rule on the new routes ---------- */

test("a write to a new route must name this server's version; a missing header is refused too", async () => {
  const w = world();
  const paul = await seedSession(w, w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET }));
  const create = { method: "POST", url: "/api/admin/users", body: { name: "Gwen", role: "staff", code: "4821" } };
  const wire = JSON.parse(JSON.stringify(release));

  for (const headers of [{}, { "x-ui-version": "" }, { "x-ui-version": "1.19.0" }, { "x-ui-version": `${release.version}.1` }] as Record<string, string>[]) {
    // Signed in: the release, which raises the tab's banner. The token and the permission come after.
    const res = await call(w.app, { ...create, cookies: { af_session: paul.cookie }, headers });
    assert.equal(res.status, 409, JSON.stringify(headers));
    assert.deepEqual(res.body.release, wire);
    assert.match(res.body.error, /^The dashboard is now on version .*Reload the page to continue\.$/);

    // Not signed in (an out of date sign-in form): told to reload, and nothing about versions.
    const signIn = await call(w.app, { method: "POST", url: "/api/session", headers, body: { kind: "staff", name: "Gwen", code: "4821" } });
    assert.equal(signIn.status, 409, JSON.stringify(headers));
    assert.deepEqual(signIn.body, { error: "The dashboard has been updated. Reload the page, then sign in.", reload: true });
    // Even with someone's cookie on the request: the sign-in form is answered as nobody.
    const switching = await call(w.app, { method: "POST", url: "/api/session", cookies: { af_session: paul.cookie }, headers, body: {} });
    assert.equal(switching.body.release, undefined);

    const password = await call(w.app, { method: "POST", url: "/api/session/password", cookies: { af_session: paul.cookie }, headers, body: {} });
    assert.equal(password.status, 409);
    assert.deepEqual(password.body.release, wire);
  }
  assert.equal(w.store.users.length, 1, "nothing was written by a stale page");
  assert.equal(w.store.transactions.started, 1, "and no sign-in was attempted: only the session seeded above touched the store");
  // Reads are never held to it.
  assert.equal((await call(w.app, { url: "/api/admin/users", cookies: { af_session: paul.cookie } })).status, 200);
  // The older rule on /api/insights still lets a write with no header through (tabs older than 1.0).
  assertReached(await call(w.app, { method: "POST", url: "/api/insights/counts", cookies: { af_session: paul.cookie }, headers: { "x-csrf-token": paul.csrf }, body: {} }), "no x-ui-version on an old route");
});

/* ---------- the last-resort error answer ---------- */

test("an error nothing else caught: its own status when a 4xx, never the sender's words on the sign-in and Users routes", () => {
  // What express.json() raises for a body that is not JSON: the message quotes what was sent.
  const typed = "hunter2-hunter2-hunter2";
  const parse = Object.assign(new SyntaxError(`Unexpected token 'h', "${typed}" is not valid JSON`), { status: 400, statusCode: 400, body: typed, type: "entity.parse.failed" });
  const unreadable = "That request couldn't be read. Reload the page and try again.";

  for (const path of ["/api/session", "/api/session/password", "/api/session?reason=manual", "/api/admin/users", "/api/admin/users/4/secret", "/API/Session", "/api/Admin/users"]) {
    assert.deepEqual(errorAnswer(parse, path), { status: 400, error: unreadable }, path);
  }
  // Elsewhere the parser's own message helps whoever sent the body, and it is theirs anyway.
  for (const path of ["/api/insights/cart/line", "/auth/active", "/api/sessions", "/api/administrator"]) {
    assert.deepEqual(errorAnswer(parse, path), { status: 400, error: parse.message }, path);
  }
  const tooLarge = Object.assign(new Error("request entity too large"), { status: 413 });
  assert.deepEqual(errorAnswer(tooLarge, "/api/insights/bom/import"), { status: 413, error: "request entity too large" });
  assert.deepEqual(errorAnswer(tooLarge, "/api/admin/users"), { status: 413, error: unreadable });
  assert.deepEqual(errorAnswer(Object.assign(new Error(""), { status: 400 }), "/api/insights/items"), { status: 400, error: unreadable });

  // Anything else is a 500 in one fixed sentence, wherever it happened: a database error can quote a row.
  const fault = new Error('duplicate key value violates unique constraint "platform_users_name_key": Key (name_key)=(gwen) already exists');
  for (const err of [fault, Object.assign(new Error("upstream"), { status: 503 }), Object.assign(new Error("odd"), { status: 200 }), Object.assign(new Error("odd"), { status: "400" }), "a string", null, undefined]) {
    for (const path of ["/api/insights/items", "/api/session", "/dashboard"]) {
      assert.deepEqual(errorAnswer(err, path), { status: 500, error: "Something went wrong. Try again." });
    }
  }
});

test("asyncRoute hands a rejection to the error handler instead of leaving it unhandled", async () => {
  const router = Router();
  router.get("/late", asyncRoute(async () => {
    await tick();
    throw new Error("after an await");
  }));
  router.get("/fine", asyncRoute(async (_req, res) => {
    await tick();
    res.json({ ok: true });
  }));
  await assert.rejects(call(router, { url: "/late" }), /after an await/);
  assert.deepEqual((await call(router, { url: "/fine" })).body, { ok: true });
});

/* ---------- /api/session ---------- */

const SESSION_KEYS = ["user", "can", "csrf", "idleSeconds", "mustChangePassword", "expiresAt", "wrongCodes"];
const cookieOf = (res: Sent, name: string) => new RegExp(`^${name}=([^;]*)`).exec(res.headers["set-cookie"] ?? "")?.[1];
const signInWith = (w: World, body: unknown, extra: Partial<Call> = {}) => call(w.app, { method: "POST", url: "/api/session", headers: VERSION, body, ...extra });

test("signing in: the cookie, the answer, and the same answer from GET afterwards", async () => {
  const w = world();
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: await hashOf("4821"), grants: { tags: true } });

  // Nobody yet.
  const before = await call(w.app, { url: "/api/session" });
  assert.equal(before.status, 401);
  assert.deepEqual(before.body, { ...SIGN_IN, reason: "none" });

  const res = await signInWith(w, { kind: "staff", name: " gwen ", code: "4821" }, { headers: { ...VERSION, "user-agent": "a browser" } });
  assert.equal(res.status, 200);
  // The sign-in answer alone also says how many wrong codes it has just forgiven; here, none.
  assert.deepEqual(Object.keys(res.body), [...SESSION_KEYS, "forgivenCodes"]);
  assert.equal(res.body.forgivenCodes, 0);
  assert.deepEqual(res.body.user, { id: gwen.id, name: "Gwen", role: "staff", email: null });
  assert.deepEqual(res.body.can, { admin: false, ...TEMPLATES.staff, tags: true });
  assert.equal(res.body.idleSeconds, IDLE_SECONDS);
  assert.equal(res.body.mustChangePassword, false);
  assert.equal(res.body.expiresAt, after(SESSION_SECONDS).toISOString());
  assert.equal(res.body.wrongCodes, 0);
  assertPublicOnly(res.body, "the sign-in answer");

  // A session cookie: gone when the browser closes, unreadable by page script, never sent from another site.
  const setCookie = res.headers["set-cookie"];
  const cookie = cookieOf(res, "af_session")!;
  assert.equal(setCookie, `af_session=${cookie}; Path=/; HttpOnly; SameSite=Strict`);
  assert.match(cookie, /^[A-Za-z0-9_-]{43}$/);
  // Stored only as its hash, with where it was reported from.
  assert.equal(w.store.sessions.length, 1);
  assert.equal(w.store.sessions[0].tokenHash, tokenHash(cookie));
  assert.equal(w.store.sessions[0].userAgent, "a browser");
  assert.equal(w.store.sessions[0].address, "127.0.0.1", "off Render: the socket address");
  assert.ok(!JSON.stringify(w.store.sessions).includes(cookie), "the cookie itself is never stored");
  // The write token is the one derived from this cookie.
  assert.equal(res.body.csrf, csrfToken(PEPPER, cookie));

  const again = await call(w.app, { url: "/api/session", cookies: { af_session: cookie } });
  assert.equal(again.status, 200);
  const { forgivenCodes: _atSignInOnly, ...asAskedLater } = res.body;
  assert.deepEqual(again.body, asAskedLater);
  assert.deepEqual(Object.keys(again.body), SESSION_KEYS, "forgivenCodes is said once, by the sign-in itself");
  assert.equal(again.headers["set-cookie"], undefined, "asking who is signed in sets no cookie");

  const row = w.store.logged.at(-1)!;
  assert.deepEqual([row.entity, row.action, row.changedBy], ["session", "sign_in", "Gwen"]);

  // A wrong code tried on some other browser is still on the count when the person signs in, and the answer says so.
  w.store.addUser({ role: "staff", name: "Sam", secretHash: await hashOf("7306") });
  const guess = await signInWith(w, { kind: "staff", name: "Sam", code: "0000" });
  const fromElsewhere = await signInWith(w, { kind: "staff", name: "Sam", code: "7306" });
  assert.deepEqual([fromElsewhere.body.wrongCodes, fromElsewhere.body.forgivenCodes], [1, 0]);
  assert.equal((await call(w.app, { url: "/api/session", cookies: { af_session: cookieOf(fromElsewhere, "af_session")! } })).body.wrongCodes, 1);
  // From the browser the wrong code came from (it carries that mark), the right code forgives it as a typo, and says so.
  const sameBrowser = await signInWith(w, { kind: "staff", name: "Sam", code: "7306" }, { cookies: { af_try: cookieOf(guess, "af_try")! } });
  assert.deepEqual([sameBrowser.body.wrongCodes, sameBrowser.body.forgivenCodes], [0, 1]);
  const told = await call(w.app, { url: "/api/session", cookies: { af_session: cookieOf(sameBrowser, "af_session")! } });
  assert.equal(told.body.forgivenCodes, undefined);
});

test("the sign-in answer counts the wrong codes it forgave: this browser's, from the last ten minutes, and no others", async () => {
  const w = world();
  w.store.addUser({ role: "staff", name: "Sam", secretHash: await hashOf("7306") });
  const sam = (code: string, cookies?: Record<string, string>) => signInWith(w, { kind: "staff", name: "Sam", code }, { cookies });

  // Three wrong codes on the shared PC at breakfast, then one more there a minute before Sam signs in at lunch.
  const first = await sam("0000");
  const pc = { af_try: cookieOf(first, "af_try")! };
  for (const code of ["0001", "0002"]) assert.equal((await sam(code, pc)).status, 401);
  w.clock.now = after(4 * 60 * 60);
  assert.equal((await sam("0003", pc)).status, 401);
  w.clock.now = after(4 * 60 * 60 + 60);
  const lunch = await sam("7306", pc);
  assert.equal(lunch.status, 200);
  // Only the one typed just before is forgiven. The other three stay on the count, and the answer carries both numbers.
  assert.deepEqual([lunch.body.forgivenCodes, lunch.body.wrongCodes], [1, 3]);
  assert.equal(w.store.users[0].failedAttempts, 3);
  const row = w.store.logged.at(-1)!;
  assert.deepEqual([row.action, (row.detail as { forgiven?: number }).forgiven], ["sign_in", 1]);
  // So the next two wrong codes there lock the login, as five always have.
  assert.equal((await sam("0004", pc)).status, 401);
  assert.equal((await sam("0005", pc)).status, 423);
});

test("a sign-in that is refused: 400 before anything is touched, 401 with a wrong-code mark, 423 once locked", async () => {
  const w = world();
  w.store.addUser({ role: "staff", name: "Gwen", secretHash: await hashOf("4821") });
  const started = w.store.transactions.started;

  // The wrong shape: 400, with no hashing, no store and no log row. Nothing that was sent comes back.
  for (const body of [undefined, null, {}, { kind: "staff", name: "", code: "4821" }, { kind: "staff", name: "x".repeat(41), code: "4821" }, { kind: "staff", name: "Gwen", code: "48211" }, { kind: "admin", email: "", password: "x" }, { kind: "admin", email: "paul@allied.example", password: "p".repeat(201) }, { kind: "owner" }]) {
    const res = await signInWith(w, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(Object.keys(res.body), ["error"]);
    assert.equal(res.headers["set-cookie"], undefined);
  }
  assert.equal(w.store.transactions.started, started, "a body of the wrong shape never reaches the store");
  assert.equal(w.store.logged.length, 0);

  // A wrong code: 401 in the form's own words (never needsSignIn), and the browser is given its wrong-code mark.
  const wrong = await signInWith(w, { kind: "staff", name: "Gwen", code: "0000" });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, { error: "That name and code don't match." });
  const mark = cookieOf(wrong, "af_try")!;
  assert.equal(wrong.headers["set-cookie"], `af_try=${mark}; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=43200`);
  // A name nobody has is answered the same way, mark and all.
  const unknown = await signInWith(w, { kind: "staff", name: "Nobody", code: "0000" });
  assert.deepEqual([unknown.status, unknown.body], [401, wrong.body]);
  assert.match(unknown.headers["set-cookie"], /^af_try=/);
  // A browser that already carries a mark is not given another.
  const marked = await signInWith(w, { kind: "staff", name: "Gwen", code: "0001" }, { cookies: { af_try: mark } });
  assert.equal(marked.status, 401);
  assert.equal(marked.headers["set-cookie"], undefined);

  // The fifth wrong code locks the login, and the right code is then refused too.
  for (const code of ["0002", "0003"]) assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code })).status, 401);
  const fifth = await signInWith(w, { kind: "staff", name: "Gwen", code: "0004" });
  assert.equal(fifth.status, 423);
  assert.deepEqual(fifth.body, { error: "This login is locked after five wrong codes. Ask an admin to unlock it." });
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" })).status, 423);
  assert.equal(w.store.sessions.length, 0);

  // Nothing typed into either box is in the log, and no answer set a session cookie.
  const log = JSON.stringify(w.store.logged);
  for (const typed of ["0000", "0001", "0004", "4821", "Nobody"]) assert.ok(!log.includes(`"${typed}"`), typed);
});

test("an admin's sign-in: 12 hours and idle by default, 30 days only with the tick; Secure wherever the address is https", async () => {
  const password = "correct-horse-battery-7";
  const seed = async (w: World) => w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: await hashOf(password) });

  const w = world();
  await seed(w);
  const plain = await signInWith(w, { kind: "admin", email: "Paul@Allied.example", password });
  assert.equal(plain.status, 200);
  assert.doesNotMatch(plain.headers["set-cookie"], /Max-Age|Secure/);
  assert.equal(plain.body.idleSeconds, IDLE_SECONDS);
  assert.equal(plain.body.expiresAt, after(SESSION_SECONDS).toISOString());
  assert.equal(plain.body.can.admin, true);
  assert.equal(plain.body.user.email, "paul@allied.example");

  const kept = await signInWith(w, { kind: "admin", email: "paul@allied.example", password, remember: true });
  assert.match(kept.headers["set-cookie"], /; Max-Age=2592000$/);
  assert.equal(kept.body.idleSeconds, null);
  assert.equal(kept.body.expiresAt, after(30 * 24 * 60 * 60).toISOString());
  // Anything but a real `true` is not the tick.
  assert.doesNotMatch((await signInWith(w, { kind: "admin", email: "paul@allied.example", password, remember: "true" })).headers["set-cookie"], /Max-Age/);

  const wrong = await signInWith(w, { kind: "admin", email: "paul@allied.example", password: "not-the-password" });
  assert.deepEqual([wrong.status, wrong.body], [401, { error: "That email and password don't match." }]);
  assert.equal(wrong.headers["set-cookie"], undefined, "the wrong-code mark is for the staff form only");
  // The staff form never reaches an admin login, whatever is typed in it.
  assert.equal((await signInWith(w, { kind: "staff", name: "Paul", code: "4821" })).status, 401);
  assert.equal(w.store.users[0].failedAttempts, 1, "only the wrong password counted");

  for (const options of [{ onRender: true }, { appBaseUrl: "https://dash.example" }]) {
    const secure = world(options);
    await seed(secure);
    const res = await signInWith(secure, { kind: "admin", email: "paul@allied.example", password }, { headers: { ...VERSION, "x-forwarded-for": "203.0.113.9, 10.0.0.1" } });
    assert.match(res.headers["set-cookie"], /; HttpOnly; SameSite=Strict; Secure$/, JSON.stringify(options));
    // On Render the reported address is what the proxy passed on; elsewhere that header is not believed.
    assert.equal(secure.store.sessions[0].address, options.onRender ? "203.0.113.9, 10.0.0.1" : "127.0.0.1");
    const refused = await signInWith(secure, { kind: "staff", name: "Nobody", code: "0000" });
    assert.match(refused.headers["set-cookie"], /^af_try=.*; Secure; Max-Age=43200$/);
  }
});

test("signing in on a browser that is already signed in ends the other session as a switch", async () => {
  const w = world();
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: await hashOf("4821") });
  w.store.addUser({ role: "staff", name: "Sam", secretHash: await hashOf("7306") });
  const first = await seedSession(w, gwen);

  const res = await signInWith(w, { kind: "staff", name: "Sam", code: "7306" }, { cookies: { af_session: first.cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.name, "Sam");
  const sam = { cookie: cookieOf(res, "af_session")!, csrf: res.body.csrf as string };

  // Gwen's session is over; a tab still showing her page cannot write as Sam with the token it holds.
  assert.equal(w.store.sessions.find((s) => s.tokenHash === tokenHash(first.cookie))?.endedReason, "switch");
  assert.deepEqual((await call(w.app, { url: "/api/session", cookies: { af_session: first.cookie } })).body, { ...SIGN_IN, reason: "ended" });
  const stale = await call(w.app, { method: "POST", url: "/api/insights/cart/reset", cookies: { af_session: sam.cookie }, headers: { ...VERSION, "x-csrf-token": first.csrf } });
  assert.deepEqual([stale.status, stale.body], [403, RELOAD]);
  assert.deepEqual(
    w.store.logged.map((row) => `${row.action} ${row.changedBy}`),
    ["sign_out Gwen", "sign_in Sam"],
  );
});

test("signing out: needs the write token while the session is live, never the page's version, and clears the cookie", async () => {
  const w = world({ appBaseUrl: "https://dash.example" });
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
  const cleared = "af_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0";
  const signOut = (extra: Partial<Call>, reason = "") => call(w.app, { method: "DELETE", url: `/api/session${reason}`, ...extra });
  const reasons = () => w.store.logged.filter((row) => row.action === "sign_out").map((row) => (row.detail as Record<string, unknown>).reason);

  // Another site cannot sign someone out: with a live session the token is needed, and the cookie stays.
  const one = await seedSession(w, gwen);
  const forged = await signOut({ cookies: { af_session: one.cookie } });
  assert.deepEqual([forged.status, forged.body], [403, RELOAD]);
  assert.equal(forged.headers["set-cookie"], undefined);
  assert.equal((await signOut({ cookies: { af_session: one.cookie }, headers: { "x-csrf-token": one.csrf, origin: "https://evil.example" } })).status, 403);
  assert.equal(w.store.sessions[0].endedAt, null);

  // With the token it goes through from a page of any version, or none: an out of date tab can always sign out.
  const out = await signOut({ cookies: { af_session: one.cookie }, headers: { "x-csrf-token": one.csrf, "x-ui-version": "0.0.1" } });
  assert.deepEqual([out.status, out.body], [200, { ok: true }]);
  assert.equal(out.headers["set-cookie"], cleared);
  assert.equal(w.store.sessions[0].endedReason, "manual");

  // The reason the browser gives is recorded when it is one of its three; anything else is a plain sign-out.
  for (const [query, recorded] of [["?reason=switch", "switch"], ["?reason=idle", "idle"], ["?reason=expired", "manual"], ["?reason=<script>", "manual"]]) {
    const next = await seedSession(w, gwen);
    const res = await signOut({ cookies: { af_session: next.cookie }, headers: { "x-csrf-token": next.csrf } }, query);
    assert.equal(res.status, 200, query);
    assert.equal(reasons().at(-1), recorded, query);
  }
  assert.deepEqual(reasons(), ["manual", "switch", "idle", "manual", "manual"]);

  // No live session (already ended, unknown, or no cookie at all): nothing to protect. Cleared, same answer, no new row.
  for (const cookies of [{ af_session: one.cookie }, { af_session: "not-a-session" }, undefined]) {
    const res = await signOut({ cookies });
    assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    assert.equal(res.headers["set-cookie"], cleared);
  }
  assert.equal(reasons().length, 5);
  // A key is not a session to end.
  assert.equal((await signOut(withKey(TOOLING))).status, 200);
});

test("changing your own password: admins only, the current one first, and every other session of theirs ends", async () => {
  const w = world();
  const current = "correct-horse-battery-7";
  const next = "an-even-better-horse-88";
  const paul = w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: await hashOf(current) });
  const here = await seedSession(w, paul);
  const elsewhere = await seedSession(w, paul);
  const gwen = await seedSession(w, w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET }));
  const change = (who: Partial<Call>, body: unknown) => call(w.app, { method: "POST", url: "/api/session/password", ...who, body });

  // Not signed in: the standard 401. Signed in without the token: 403.
  const nobody = await change({ headers: VERSION }, { current, next });
  assert.deepEqual([nobody.status, nobody.body], [401, { ...SIGN_IN, reason: "none" }]);
  assert.deepEqual((await change(cookieOnly(here), { current, next })).body, RELOAD);
  // Staff have a code, and an admin resets it.
  const staff = await change(from(gwen), { current: "4821", next });
  assert.deepEqual([staff.status, staff.body], [403, { error: "Codes are reset by an admin." }]);

  // A new password that cannot be used is said before the current one is even checked.
  assert.equal((await change(from(here), { current, next: "short" })).status, 400);
  assert.equal((await change(from(here), { current, next: "paul-is-my-password" })).status, 400);
  assert.equal((await change(from(here), {})).status, 400);
  // A wrong current password: 401 in the form's own words (not "please sign in"). It is counted against this
  // session, not against the login, whose own count belongs to the sign-in form.
  const wrong = await change(from(here), { current: "not-my-password-at-all", next });
  assert.deepEqual([wrong.status, wrong.body], [401, { error: "That isn't your current password." }]);
  assert.equal(w.store.users[0].failedAttempts, 0);
  assert.equal(await verifySecret(current, w.store.users[0].secretHash, PEPPER), true, "nothing changed");

  const done = await change(from(here), { current, next });
  assert.deepEqual([done.status, done.body], [200, { ok: true }]);
  assert.equal(await verifySecret(next, w.store.users[0].secretHash, PEPPER), true);
  assert.equal(w.store.users[0].failedAttempts, 0);
  // This browser stays signed in; the other one is signed out.
  assert.equal((await call(w.app, { url: "/api/session", ...from(here) })).status, 200);
  assert.deepEqual((await call(w.app, { url: "/api/session", ...from(elsewhere) })).body, { ...SIGN_IN, reason: "ended" });
  const row = w.store.logged.at(-1)!;
  assert.deepEqual([row.entity, row.action, row.changedBy], ["session", "password_changed", "Paul"]);
  for (const typed of [current, next, "not-my-password-at-all"]) assert.ok(!JSON.stringify(w.store.logged).includes(typed), "no password that was typed reaches the log");
});

test("changing your own password: the sign-in pause does not stop it, and the fifth wrong current password signs that browser out", async () => {
  const w = world();
  const current = "correct-horse-battery-7";
  const next = "an-even-better-horse-88";
  const paul = w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: await hashOf(current), mustChangeSecret: true });
  const guessing = await seedSession(w, paul);
  const working = await seedSession(w, paul);
  const change = (who: Signed, body: unknown) => call(w.app, { method: "POST", url: "/api/session/password", ...from(who), body });
  const stored = () => w.store.users[0];

  // Someone outside keeps Paul's email paused: five wrong passwords at the sign-in form.
  for (let n = 1; n <= 5; n += 1) await signInWith(w, { kind: "admin", email: "paul@allied.example", password: `not-it-${n}` });
  assert.equal((await signInWith(w, { kind: "admin", email: "paul@allied.example", password: current })).status, 423, "the form is paused");
  const paused = { failedAttempts: stored().failedAttempts, lockedUntil: stored().lockedUntil?.toISOString() };
  assert.deepEqual(paused, { failedAttempts: 5, lockedUntil: after(15 * 60).toISOString() });

  // Four wrong current passwords in one session: each a 401 in the form's own words, never a 423, and the login's count and pause are untouched.
  for (let n = 1; n <= 4; n += 1) {
    const res = await change(guessing, { current: `a-guess-at-it-${n}`, next });
    assert.deepEqual([res.status, res.body], [401, { error: "That isn't your current password." }], `wrong ${n}`);
  }
  assert.deepEqual({ failedAttempts: stored().failedAttempts, lockedUntil: stored().lockedUntil?.toISOString() }, paused);
  // The fifth ends that session and says so in the standard way, so the page puts up the sign-in screen.
  const fifth = await change(guessing, { current: "a-guess-at-it-5", next });
  assert.deepEqual([fifth.status, fifth.body], [401, { ...SIGN_IN, reason: "ended" }]);
  assert.equal(w.store.sessions.find((s) => s.tokenHash === tokenHash(guessing.cookie))?.endedReason, "wrong_password");
  assert.deepEqual((await call(w.app, { url: "/api/session", ...from(guessing) })).body, { ...SIGN_IN, reason: "ended" });
  // Even the right password is no use to that browser now: it has to get past the sign-in form, which has its own count.
  assert.deepEqual((await change(guessing, { current, next })).body, { ...SIGN_IN, reason: "ended" });
  assert.equal(await verifySecret(current, stored().secretHash, PEPPER), true, "nothing changed");
  assert.deepEqual({ failedAttempts: stored().failedAttempts, lockedUntil: stored().lockedUntil?.toISOString() }, paused);
  // Each wrong one is logged as Paul's, as a wrong password on Change password, with its number in that session.
  const rows = w.store.logged.filter((row) => (row.detail as { during?: string }).during === "password_change");
  assert.deepEqual(rows.map((row) => [row.action, row.changedBy, (row.detail as { attempts: number }).attempts]), [1, 2, 3, 4, 5].map((n) => ["sign_in_failed", "Paul", n]));
  assert.ok(!JSON.stringify(w.store.logged).includes("a-guess-at-it"), "a guessed password never reaches the log");

  // Paul's own browser is a different session with its own count: the form outside is still paused, and he changes his password.
  assert.equal((await call(w.app, { url: "/api/insights/overview", ...from(working) })).body.passwordChangeRequired, true);
  const done = await change(working, { current, next });
  assert.deepEqual([done.status, done.body], [200, { ok: true }]);
  assert.equal(await verifySecret(next, stored().secretHash, PEPPER), true);
  assertReached(await call(w.app, { url: "/api/insights/overview", ...from(working) }), "after choosing a password");
});

test("with no database there are no logins: the session routes say so, and everything else is a 401", async () => {
  const w = world({ hasDatabase: false });
  const noDatabase = { error: "DATABASE_URL is not configured. The dashboard needs Postgres before anyone can sign in." };
  for (const request of [
    { url: "/api/session" },
    { method: "POST", url: "/api/session", headers: VERSION, body: { kind: "staff", name: "Gwen", code: "4821" } },
    { method: "DELETE", url: "/api/session" },
    { method: "POST", url: "/api/session/password", headers: VERSION, body: {} },
  ]) {
    const res = await call(w.app, request);
    assert.equal(res.status, 503, `${request.method ?? "GET"} ${request.url}`);
    assert.deepEqual(res.body, noDatabase);
  }
  // A cookie cannot be looked up, so it signs nobody in; the store is never asked.
  for (const url of ["/api/insights/items", "/api/admin/users", "/auth/status", "/api/company"]) {
    const res = await call(w.app, { url, cookies: { af_session: newSessionValue() } });
    assert.equal(res.status, 401, url);
    assert.deepEqual(res.body, { ...SIGN_IN, reason: "none" });
  }
  assert.equal(w.store.transactions.started, 0);
  assert.deepEqual((await call(w.app, { url: "/api/health" })).body, { ok: true });
});

/* ---------- /api/admin: the Users page ---------- */

/** A world with an admin signed in, and three other logins in the states the Users page shows. */
async function office() {
  const w = world();
  const paul = w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: await hashOf("4821") });
  const darren = w.store.addUser({
    role: "warehouse",
    name: "Darren",
    secretHash: await hashOf("7306"),
    failedAttempts: 5,
    failedLog: [1, 2, 3, 4, 5].map((n) => ({ at: after(-60 * n).toISOString(), mark: `mark-${n}`, address: "203.0.113.9" })),
    lockedAt: after(-60),
  });
  const sam = w.store.addUser({ role: "staff", name: "Sam", secretHash: NO_SECRET, active: false });
  const me = await seedSession(w, paul);
  const send = (method: string, path: string, body?: unknown, who: Signed = me) => call(w.app, { method, url: `/api/admin${path}`, ...from(who), body });
  return { w, paul, gwen, darren, sam, me, send };
}

const USER_KEYS = ["id", "name", "role", "email", "active", "locked", "lockedUntil", "failedAttempts", "lastFailedAt", "lastFailedAddress", "mustChangeSecret", "grants", "can", "lastSignInAt", "createdAt", "createdBy", "isYou"];

test("the Users API is for admins: not staff, not a key, not a page that is out of date", async () => {
  const { w, gwen, send } = await office();
  const staff = await seedSession(w, gwen);
  const writes: [string, string, unknown][] = [
    ["POST", "/users", { name: "New", role: "staff", code: "4821" }],
    ["PATCH", "/users/1", { grants: { purchasing: true } }],
    ["POST", "/users/2/secret", { code: "4821" }],
    ["POST", "/users/3/unlock", undefined],
    ["POST", "/users/1/active", { active: false }],
  ];
  const before = JSON.stringify(w.store.users);
  for (const [method, path, body] of [["GET", "/users", undefined], ["GET", "/users/suggest-code", undefined], ...writes] as [string, string, unknown][]) {
    const asStaff = await send(method, path, body, staff);
    assert.deepEqual([asStaff.status, asStaff.body], [403, FORBIDDEN], `staff ${method} ${path}`);
    const nobody = await call(w.app, { method, url: `/api/admin${path}`, headers: VERSION, body });
    assert.deepEqual([nobody.status, nobody.body], [401, { ...SIGN_IN, reason: "none" }], `nobody ${method} ${path}`);
    assert.equal((await call(w.app, { method, url: `/api/admin${path}`, ...withKey(TOOLING, VERSION), body })).status, 403, `tooling ${method} ${path}`);
  }
  for (const [method, path, body] of writes) {
    // Out of date: 409 first. Current, but without the write token: 403.
    assert.equal((await call(w.app, { method, url: `/api/admin${path}`, ...from(staff, { "x-ui-version": "1.19.0" }), body })).status, 409, `${method} ${path}`);
    assert.deepEqual((await call(w.app, { method, url: `/api/admin${path}`, ...cookieOnly(staff), body })).body, RELOAD, `${method} ${path}`);
  }
  assert.equal(JSON.stringify(w.store.users), before, "nothing changed");
  assert.equal(w.store.logged.length, 0);
});

test("GET /users: every login as the page shows it, active first then by name, with the ticks and a code to offer", async () => {
  const { paul, send } = await office();
  const res = await send("GET", "/users");
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ["users", "templates", "grantInfo", "suggestedCode"]);
  assert.deepEqual(res.body.users.map((u: { name: string }) => u.name), ["Darren", "Gwen", "Paul", "Sam"]);
  for (const user of res.body.users) assert.deepEqual(Object.keys(user), USER_KEYS);
  assert.deepEqual(res.body.users.map((u: { isYou: boolean }) => u.isYou), [false, false, true, false]);
  const [darren, gwen, , sam] = res.body.users;
  assert.deepEqual(
    { locked: darren.locked, failedAttempts: darren.failedAttempts, lastFailedAt: darren.lastFailedAt, lastFailedAddress: darren.lastFailedAddress },
    { locked: true, failedAttempts: 5, lastFailedAt: after(-300).toISOString(), lastFailedAddress: "203.0.113.9" },
  );
  assert.deepEqual(gwen.can, { admin: false, ...TEMPLATES.staff });
  assert.equal(sam.active, false);
  assert.equal(res.body.users[2].id, paul.id);
  assert.deepEqual(res.body.templates, TEMPLATES);
  assert.deepEqual(res.body.grantInfo, JSON.parse(JSON.stringify(GRANT_INFO)));
  assert.equal(codeProblem(res.body.suggestedCode), null, "a code that could be used as it stands");
  // No hash, no wrong-code marks: only what the page shows.
  assertPublicOnly(res.body, "GET /users");
  assert.ok(!JSON.stringify(res.body).includes("mark-1"), "no browser mark is sent to the page");

  const suggested = await send("GET", "/users/suggest-code");
  assert.deepEqual(Object.keys(suggested.body), ["code"]);
  assert.equal(codeProblem(suggested.body.code), null);
});

test("adding a person: the login works at once, and the log says who added whom, with no code in it", async () => {
  const { w, paul, send } = await office();

  const res = await send("POST", "/users", { name: "  Aroha   Ngata ", role: "warehouse", code: "5937", grants: { purchasing: true, admin: true, nonsense: 1 } });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body), ["user"]);
  assert.deepEqual(Object.keys(res.body.user), USER_KEYS);
  const created = res.body.user;
  assert.deepEqual(
    { name: created.name, role: created.role, email: created.email, active: created.active, mustChangeSecret: created.mustChangeSecret, grants: created.grants, createdBy: created.createdBy, isYou: created.isYou },
    { name: "Aroha Ngata", role: "warehouse", email: null, active: true, mustChangeSecret: false, grants: { purchasing: true }, createdBy: "Paul", isYou: false },
  );
  assert.equal(created.can.purchasing, true);
  assert.equal(created.can.admin, false, "no tick makes a login an admin");
  assertPublicOnly(res.body, "the answer");

  // Logged in the same transaction: who, whom, before and after, public fields only.
  assert.equal(w.store.logged.length, 1);
  const row = w.store.logged[0];
  assert.deepEqual([row.entity, row.action, row.itemUid, row.changedBy, row.before], ["user", "create_user", null, "Paul", null]);
  assert.deepEqual(row.detail, { subjectUserId: created.id, subjectName: "Aroha Ngata", items: [], release: release.version, commit: release.commit, userId: paul.id });
  const { isYou: _isYou, ...asLogged } = created;
  assert.deepEqual(row.after, asLogged, "the login as the page shows it, without whose page it is");
  assertPublicOnly(row, "the log row");
  assert.ok(!JSON.stringify(row).includes('"5937"'), "the code is not in the log row");

  // The code signs in; the hash is what was stored.
  const signedIn = await signInWith(w, { kind: "staff", name: "aroha ngata", code: "5937" });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.body.can.purchasing, true);

  // An admin: an email and a temporary password, which must be replaced at first sign-in. Ticks are not kept.
  const admin = await send("POST", "/users", { name: "Janscie", role: "admin", email: " Janscie@Allied.example ", password: "a-temporary-password-1", grants: { inventory: false } });
  assert.equal(admin.status, 201);
  assert.deepEqual(
    { role: admin.body.user.role, email: admin.body.user.email, mustChangeSecret: admin.body.user.mustChangeSecret, grants: admin.body.user.grants },
    { role: "admin", email: "janscie@allied.example", mustChangeSecret: true, grants: {} },
  );
  const first = await signInWith(w, { kind: "admin", email: "janscie@allied.example", password: "a-temporary-password-1" });
  assert.equal(first.body.mustChangePassword, true);
  assert.ok(!JSON.stringify(w.store.logged).includes("a-temporary-password-1"), "the temporary password is not in the log");
});

test("adding a person: what is refused, in plain words, with nothing written", async () => {
  const { w, send } = await office();
  const count = w.store.users.length;
  const refused: [unknown, RegExp][] = [
    [{ name: "Aroha", role: "owner", code: "5937" }, /^Choose Staff, Warehouse or Admin\.$/],
    [{ name: "Aroha", code: "5937" }, /^Choose Staff, Warehouse or Admin\.$/],
    [{ name: "", role: "staff", code: "5937" }, /^Enter a name\.$/],
    [{ name: "x".repeat(41), role: "staff", code: "5937" }, /at most 40 characters/],
    [{ name: "<b>Aroha</b>", role: "staff", code: "5937" }, /letters, digits, spaces/],
    [{ name: "Dashboard", role: "staff", code: "5937" }, /reserved/],
    [{ name: "Server  Settings", role: "staff", code: "5937" }, /reserved/],
    [{ name: "Aroha", role: "staff", code: "1234" }, /^That code is too easy to guess\./],
    [{ name: "Aroha", role: "staff", code: "59370" }, /^A code is exactly 4 digits\.$/],
    [{ name: "Aroha", role: "staff" }, /^A code is exactly 4 digits\.$/],
    [{ name: "Aroha", role: "staff", password: "a-temporary-password-1" }, /^A code is exactly 4 digits\.$/],
    // A name is one login's, whatever its type and whether or not it is active.
    [{ name: "gwen", role: "warehouse", code: "5937" }, /^There is already a login called Gwen\. Choose a different name\.$/],
    [{ name: " PAUL ", role: "staff", code: "5937" }, /^There is already a login called Paul\./],
    [{ name: "Sam", role: "staff", code: "5937" }, /^There is already a login called Sam \(deactivated\)\. Rename that one first, or reactivate it if it is the same person\.$/],
    [{ name: "Aroha", role: "admin", password: "a-temporary-password-1" }, /^Enter an email address\.$/],
    [{ name: "Aroha", role: "admin", email: "not an address", password: "a-temporary-password-1" }, /doesn't look like an email address/],
    [{ name: "Aroha", role: "admin", email: "aroha@allied.example", password: "too-short" }, /at least 12 characters/],
    [{ name: "Aroha", role: "admin", email: "aroha@allied.example", code: "5937" }, /at least 12 characters/],
    [{ name: "Aroha", role: "admin", email: "aroha@allied.example", password: "it-is-aroha-again-1" }, /can't contain your name or email address/],
    [{ name: "Aroha", role: "admin", email: "PAUL@allied.example", password: "a-temporary-password-1" }, /^Another login already uses that email address\.$/],
    ["not an object", /^Choose Staff, Warehouse or Admin\.$/],
  ];
  for (const [body, error] of refused) {
    const res = await send("POST", "/users", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(Object.keys(res.body), ["error"]);
    assert.match(res.body.error, error);
  }
  assert.equal(w.store.users.length, count);
  assert.equal(w.store.logged.length, 0);
});

test("editing a login: ticks replace the set, the type moves only between Staff and Warehouse, a name stays one login's", async () => {
  const { w, paul, gwen, darren, sam, send } = await office();

  const ticked = await send("PATCH", `/users/${gwen.id}`, { grants: { tags: true, purchasing: true, admin: true } });
  assert.equal(ticked.status, 200);
  assert.deepEqual(ticked.body.user.grants, { tags: true, purchasing: true });
  // The set is replaced, not added to: leaving a tick out puts it back to the template.
  const replaced = await send("PATCH", `/users/${gwen.id}`, { grants: { inventory: false } });
  assert.deepEqual(replaced.body.user.grants, { inventory: false });
  assert.deepEqual(replaced.body.user.can, { admin: false, ...TEMPLATES.staff, inventory: false });
  const row = w.store.logged.at(-1)!;
  assert.deepEqual([row.entity, row.action, row.changedBy], ["user", "update_user", "Paul"]);
  assert.deepEqual((row.before as { grants: unknown }).grants, { tags: true, purchasing: true });
  assert.deepEqual((row.after as { grants: unknown }).grants, { inventory: false });
  assert.deepEqual(row.detail, { subjectUserId: gwen.id, subjectName: "Gwen", items: [], release: release.version, commit: release.commit, userId: paul.id });
  assertPublicOnly(row, "the log row");

  // Staff to Warehouse and back; never to or from Admin.
  assert.equal((await send("PATCH", `/users/${gwen.id}`, { role: "warehouse" })).body.user.role, "warehouse");
  assert.equal((await send("PATCH", `/users/${gwen.id}`, { role: "staff" })).body.user.role, "staff");
  for (const [id, role] of [[gwen.id, "admin"], [paul.id, "staff"], [gwen.id, "owner"]]) {
    const res = await send("PATCH", `/users/${id}`, { role });
    assert.deepEqual([res.status, res.body], [400, { error: "A login's type can only change between Staff and Warehouse." }]);
  }
  assert.equal((await send("PATCH", `/users/${paul.id}`, { role: "admin" })).status, 200, "naming the type it already has changes nothing");

  // Renaming: the new name is logged as the subject; another login's name is refused, in any spelling.
  const renamed = await send("PATCH", `/users/${gwen.id}`, { name: " Gwendolyn " });
  assert.equal(renamed.body.user.name, "Gwendolyn");
  assert.equal((w.store.logged.at(-1)!.detail as { subjectName: string }).subjectName, "Gwendolyn");
  assert.equal((await signInWith(w, { kind: "staff", name: "gwendolyn", code: "4821" })).status, 200, "the new name signs in");
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" })).status, 401);
  assert.equal((await send("PATCH", `/users/${gwen.id}`, { name: "GWENDOLYN" })).body.user.name, "GWENDOLYN", "its own name in another spelling is fine");
  for (const [name, error] of [["darren", /already a login called Darren\./], ["SAM", /already a login called Sam \(deactivated\)/], ["system", /reserved/], ["", /^Enter a name\.$/], [7, /^Enter a name\.$/]] as [unknown, RegExp][]) {
    const res = await send("PATCH", `/users/${gwen.id}`, { name });
    assert.equal(res.status, 400, String(name));
    assert.match(res.body.error, error);
  }

  // An admin's ticks cannot be changed (they open everything); an email belongs to admins only.
  assert.deepEqual((await send("PATCH", `/users/${paul.id}`, { grants: { inventory: false } })).body.user.grants, {});
  assert.equal((await send("PATCH", `/users/${paul.id}`, { email: " Paul.S@Allied.example " })).body.user.email, "paul.s@allied.example");
  assert.equal((await send("PATCH", `/users/${paul.id}`, { email: "nope" })).status, 400);
  assert.equal((await send("PATCH", `/users/${darren.id}`, { email: "darren@allied.example" })).body.user.email, null);
  const second = (await send("POST", "/users", { name: "Janscie", role: "admin", email: "janscie@allied.example", password: "a-temporary-password-1" })).body.user;
  assert.deepEqual((await send("PATCH", `/users/${second.id}`, { email: "paul.s@allied.example" })).body, { error: "Another login already uses that email address." });

  // A login that does not exist, by any spelling of "no such id".
  for (const id of ["999", "0", "-1", "1.5", "abc", "1e3", String(sam.id).padStart(20, "0")]) {
    const res = await send("PATCH", `/users/${id}`, { name: "Whoever" });
    assert.deepEqual([res.status, res.body], [404, { error: "That login doesn't exist." }], id);
  }
});

test("resetting a code: the old one stops, the lock and the count go, and the person is signed out everywhere", async () => {
  const { w, paul, gwen, darren, me, send } = await office();
  const theirs = await seedSession(w, darren);

  for (const [body, error] of [[{ code: "1111" }, /too easy to guess/], [{ code: "73" }, /exactly 4 digits/], [{ password: "a-temporary-password-1" }, /exactly 4 digits/], [{}, /exactly 4 digits/]] as [unknown, RegExp][]) {
    const res = await send("POST", `/users/${darren.id}/secret`, body);
    assert.equal(res.status, 400);
    assert.match(res.body.error, error);
  }
  assert.equal(w.store.logged.length, 0);

  const res = await send("POST", `/users/${darren.id}/secret`, { code: "6158" });
  assert.equal(res.status, 200);
  assert.deepEqual(
    { locked: res.body.user.locked, failedAttempts: res.body.user.failedAttempts, lastFailedAt: res.body.user.lastFailedAt, mustChangeSecret: res.body.user.mustChangeSecret },
    { locked: false, failedAttempts: 0, lastFailedAt: null, mustChangeSecret: false },
  );
  assertPublicOnly(res.body, "the answer");
  // Signed out at once, wherever they were.
  assert.deepEqual((await call(w.app, { url: "/api/insights/items", ...from(theirs) })).body, { ...SIGN_IN, reason: "ended" });
  assert.equal((await signInWith(w, { kind: "staff", name: "Darren", code: "7306" })).status, 401, "the old code");
  assert.equal((await signInWith(w, { kind: "staff", name: "Darren", code: "6158" })).status, 200, "the new one");
  const row = w.store.logged.find((r) => r.action === "reset_secret")!;
  assert.deepEqual([row.entity, row.changedBy], ["user", "Paul"]);
  assert.deepEqual([(row.before as { locked: boolean }).locked, (row.after as { locked: boolean }).locked], [true, false]);
  assert.deepEqual(row.detail, { subjectUserId: darren.id, subjectName: "Darren", items: [], release: release.version, commit: release.commit, userId: paul.id });
  assertPublicOnly(row, "the log row");
  assert.ok(!JSON.stringify(w.store.logged).includes('"6158"'), "the new code is not in the log");

  // An admin's password, reset by another admin, is temporary: they choose their own at next sign-in.
  const janscie = (await send("POST", "/users", { name: "Janscie", role: "admin", email: "janscie@allied.example", password: "a-temporary-password-1" })).body.user;
  await w.store.transaction((tx) => tx.updateUser(janscie.id, { mustChangeSecret: false }));
  assert.match((await send("POST", `/users/${janscie.id}/secret`, { code: "6158" })).body.error, /at least 12 characters/);
  assert.match((await send("POST", `/users/${janscie.id}/secret`, { password: "janscie-is-the-best-1" })).body.error, /can't contain your name or email address/);
  const reset = await send("POST", `/users/${janscie.id}/secret`, { password: "another-temporary-one-2" });
  assert.equal(reset.body.user.mustChangeSecret, true);
  assert.equal((await signInWith(w, { kind: "admin", email: "janscie@allied.example", password: "another-temporary-one-2" })).body.mustChangePassword, true);

  // Not your own: that asks for the current password, on the session route.
  const own = await send("POST", `/users/${paul.id}/secret`, { password: "something-long-enough-3" });
  assert.deepEqual([own.status, own.body], [400, { error: "To change your own password, use Change password in the sidebar." }]);
  assert.equal((await call(w.app, { url: "/api/session", ...from(me) })).status, 200, "and Paul is still signed in");
  assert.equal((await send("POST", "/users/999/secret", { code: "6158" })).status, 404);
  assert.equal((await send("POST", `/users/${gwen.id}x/secret`, { code: "6158" })).status, 404);
});

test("unlocking clears the lock and every wrong code on the count, and leaves the code alone", async () => {
  const { w, paul, gwen, darren, send } = await office();
  assert.equal((await signInWith(w, { kind: "staff", name: "Darren", code: "7306" })).status, 423, "locked: even the right code is refused");

  const res = await send("POST", `/users/${darren.id}/unlock`);
  assert.equal(res.status, 200);
  assert.deepEqual(
    { locked: res.body.user.locked, failedAttempts: res.body.user.failedAttempts, lastFailedAt: res.body.user.lastFailedAt, lastFailedAddress: res.body.user.lastFailedAddress },
    { locked: false, failedAttempts: 0, lastFailedAt: null, lastFailedAddress: null },
  );
  const stored = w.store.users.find((u) => u.id === darren.id)!;
  assert.deepEqual([stored.failedLog, stored.lockedAt, stored.lockedUntil, stored.updatedBy], [[], null, null, "Paul"]);
  const row = w.store.logged.find((r) => r.action === "unlock_user")!;
  assert.deepEqual([(row.before as { failedAttempts: number }).failedAttempts, (row.after as { failedAttempts: number }).failedAttempts], [5, 0]);
  assert.deepEqual(row.detail, { subjectUserId: darren.id, subjectName: "Darren", items: [], release: release.version, commit: release.commit, userId: paul.id });
  assert.ok(!JSON.stringify(row).includes("mark-1"), "the browser marks never reach the log");
  assert.equal((await signInWith(w, { kind: "staff", name: "Darren", code: "7306" })).status, 200, "the same code works again");

  // "Clear wrong codes" is the same call on a login that is not locked yet.
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "0000" })).status, 401);
  assert.equal(w.store.users.find((u) => u.id === gwen.id)!.failedAttempts, 1);
  assert.equal((await send("POST", `/users/${gwen.id}/unlock`)).body.user.failedAttempts, 0);
  assert.equal((await send("POST", "/users/999/unlock")).status, 404);
});

test("deactivating: signed out at once and unable to sign in; never yourself", async () => {
  const { w, paul, gwen, me, send } = await office();
  const theirs = await seedSession(w, gwen);

  const res = await send("POST", `/users/${gwen.id}/active`, { active: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.active, false);
  // The session itself is ended, not merely refused while the login is off: reactivating must not bring it back.
  assert.equal(w.store.sessions.find((s) => s.tokenHash === tokenHash(theirs.cookie))?.endedReason, "deactivated");
  assert.deepEqual((await call(w.app, { url: "/api/insights/items", ...from(theirs) })).body, { ...SIGN_IN, reason: "ended" });
  // The same answer as a wrong code: a deactivated login cannot be told from one.
  const tried = await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" });
  assert.deepEqual([tried.status, tried.body], [401, { error: "That name and code don't match." }]);
  const row = w.store.logged.find((r) => r.action === "deactivate_user")!;
  assert.deepEqual([row.entity, row.changedBy, (row.before as { active: boolean }).active, (row.after as { active: boolean }).active], ["user", "Paul", true, false]);
  assert.deepEqual(row.detail, { subjectUserId: gwen.id, subjectName: "Gwen", items: [], release: release.version, commit: release.commit, userId: paul.id });

  // Asking for the state it is already in changes nothing and logs nothing.
  const logged = w.store.logged.length;
  assert.equal((await send("POST", `/users/${gwen.id}/active`, { active: false })).status, 200);
  assert.equal((await send("POST", `/users/${paul.id}/active`, { active: true })).status, 200);
  assert.equal(w.store.logged.length, logged);


  // Never yourself; and `active` must be a real true or false.
  const self = await send("POST", `/users/${paul.id}/active`, { active: false });
  assert.deepEqual([self.status, self.body], [400, { error: "You can't deactivate your own login." }]);
  assert.equal((await call(w.app, { url: "/api/session", ...from(me) })).status, 200);
  for (const body of [{}, { active: "false" }, { active: 0 }, undefined, []]) {
    const bad = await send("POST", `/users/${gwen.id}/active`, body);
    assert.deepEqual([bad.status, bad.body], [400, { error: "Say whether the login should be active." }]);
  }
  assert.equal((await send("POST", "/users/999/active", { active: false })).status, 404);
});

test("reactivating a login takes a new code in the same step: the old one never comes back", async () => {
  const { w, paul, gwen, darren, sam, send } = await office();
  const stored = (id: number) => w.store.users.find((u) => u.id === id)!;
  // Gwen leaves with a wrong code on her count. Months later a login called Gwen is wanted again.
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "0000" })).status, 401);
  assert.equal((await send("POST", `/users/${gwen.id}/active`, { active: false })).status, 200);
  const before = JSON.stringify(w.store.users);
  const rows = w.store.logged.length;

  // Without a new code it is refused, by name. A password is not what this login takes.
  for (const body of [{ active: true }, { active: true, code: "" }, { active: true, code: null }, { active: true, password: "a-temporary-password-1" }]) {
    const res = await send("POST", `/users/${gwen.id}/active`, body);
    assert.deepEqual([res.status, res.body], [400, { error: "Give Gwen a new code to reactivate the login." }], JSON.stringify(body));
  }
  // A code that could not be given to a new login cannot be given here: the same sentences as Add a person.
  for (const [code, error] of [["1234", /^That code is too easy to guess\./], ["59370", /^A code is exactly 4 digits\.$/], [5937, /^A code is exactly 4 digits\.$/]] as [unknown, RegExp][]) {
    const res = await send("POST", `/users/${gwen.id}/active`, { active: true, code });
    assert.equal(res.status, 400, String(code));
    assert.deepEqual(Object.keys(res.body), ["error"]);
    assert.match(res.body.error, error);
  }
  assert.equal(JSON.stringify(w.store.users), before, "nothing changed");
  assert.equal(w.store.logged.length, rows);

  // With one: active again, with that code and no other, and nothing left on the count.
  const back = await send("POST", `/users/${gwen.id}/active`, { active: true, code: "6158" });
  assert.equal(back.status, 200);
  assert.deepEqual(Object.keys(back.body), ["user"]);
  assert.deepEqual(Object.keys(back.body.user), USER_KEYS);
  assert.deepEqual(
    { active: back.body.user.active, failedAttempts: back.body.user.failedAttempts, lastFailedAt: back.body.user.lastFailedAt, mustChangeSecret: back.body.user.mustChangeSecret },
    { active: true, failedAttempts: 0, lastFailedAt: null, mustChangeSecret: false },
  );
  assertPublicOnly(back.body, "the answer");
  assert.equal(stored(gwen.id).updatedBy, "Paul");
  assert.equal(await verifySecret("4821", stored(gwen.id).secretHash, PEPPER), false, "the code from before she left is gone");
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" })).status, 401);
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "6158" })).status, 200);
  // Logged as a reactivation that also set a new code, without the code.
  const row = w.store.logged.find((r) => r.action === "reactivate_user")!;
  assert.deepEqual([row.entity, row.changedBy, (row.before as { active: boolean }).active, (row.after as { active: boolean }).active], ["user", "Paul", false, true]);
  assert.deepEqual([(row.before as { failedAttempts: number }).failedAttempts, (row.after as { failedAttempts: number }).failedAttempts], [1, 0]);
  assert.deepEqual(row.detail, { subjectUserId: gwen.id, subjectName: "Gwen", secretReset: true, items: [], release: release.version, commit: release.commit, userId: paul.id });
  assertPublicOnly(row, "the log row");
  assert.ok(!JSON.stringify(w.store.logged).includes('"6158"'), "the new code is not in the log");

  // A login that is already active is left exactly as it is, whatever else is sent: no new code, no row.
  // Asked only to be active (or sent the box a code login doesn't have), it is answered as it is.
  const asItWas = JSON.stringify(w.store.users);
  const logged = w.store.logged.length;
  for (const body of [{ active: true }, { active: true, code: "" }, { active: true, code: null }, { active: true, password: "x" }]) {
    const res = await send("POST", `/users/${gwen.id}/active`, body);
    assert.deepEqual([res.status, res.body.user.active], [200, true], JSON.stringify(body));
  }
  // Sent a code as well, the page would show "Gwen's code is 7412" on a 200 though no code was set
  // (its list was stale: someone else reactivated her first). So that is a 409 that says so, with the login as it stands.
  for (const body of [{ active: true, code: "7412" }, { active: true, code: "1111" }]) {
    const res = await send("POST", `/users/${gwen.id}/active`, body);
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(res.body.error, "Gwen's login is already active. The code you typed was not set: use Reset code to change it.");
    assert.equal(res.body.user.active, true);
    assertPublicOnly(res.body, "the refusal");
  }
  // An admin's login says password, and is judged by the password box.
  assert.equal((await send("POST", `/users/${paul.id}/active`, { active: true, code: "7412" })).status, 200);
  const adminRefused = await send("POST", `/users/${paul.id}/active`, { active: true, password: "a-temporary-password-1" });
  assert.deepEqual(
    [adminRefused.status, adminRefused.body.error],
    [409, "Paul's login is already active. The password you typed was not set: use Reset password to change it."],
  );
  assert.equal(JSON.stringify(w.store.users), asItWas);
  assert.equal(w.store.logged.length, logged);

  // A login that was locked when it was deactivated comes back unlocked, like any login given a new code.
  assert.equal((await send("POST", `/users/${darren.id}/active`, { active: false })).status, 200);
  const unlockedAgain = await send("POST", `/users/${darren.id}/active`, { active: true, code: "5937" });
  assert.deepEqual([unlockedAgain.body.user.locked, unlockedAgain.body.user.failedAttempts], [false, 0]);
  assert.deepEqual([stored(darren.id).failedLog, stored(darren.id).lockedAt], [[], null]);
  assert.equal((await signInWith(w, { kind: "staff", name: "Darren", code: "5937" })).status, 200);

  // Should a session of a deactivated login somehow have been left live, the new code does not bring it back.
  const left = await seedSession(w, sam);
  assert.equal((await send("POST", `/users/${sam.id}/active`, { active: true, code: "7412" })).status, 200);
  assert.deepEqual((await call(w.app, { url: "/api/insights/items", ...from(left) })).body, { ...SIGN_IN, reason: "ended" });
  assert.equal((await send("POST", "/users/999/active", { active: true, code: "7412" })).status, 404);
});

test("reactivating with the code the login had before is refused: nothing is written, and that code still opens nothing", async () => {
  const { w, gwen, darren, sam, send } = await office();
  const stored = (id: number) => w.store.users.find((u) => u.id === id)!;
  const reactivations = () => w.store.logged.filter((row) => row.action === "reactivate_user").length;
  const reactivate = (id: number, body: Record<string, unknown>) => send("POST", `/users/${id}/active`, { active: true, ...body });
  // Gwen (code 4821) leaves and her login is deactivated. Months later a login called Gwen is wanted again,
  // and the admin types the code from his note of the time over the one the form suggests.
  assert.equal((await send("POST", `/users/${gwen.id}/active`, { active: false })).status, 200);
  const before = JSON.stringify(w.store.users);
  const rows = w.store.logged.length;

  for (const attempt of [1, 2]) {
    const same = await reactivate(gwen.id, { code: "4821" });
    assert.deepEqual([same.status, same.body], [400, { error: "That is the code Gwen had before. Give them a different one." }], `attempt ${attempt}`);
  }
  assert.equal(JSON.stringify(w.store.users), before, "nothing changed: the login is still deactivated, with the hash it had");
  assert.equal(stored(gwen.id).active, false);
  assert.equal(w.store.logged.length, rows, "and nothing was logged");
  const tried = await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" });
  assert.deepEqual([tried.status, tried.body], [401, { error: "That name and code don't match." }], "the code she left with still signs nobody in");

  // A different code works as it always did: that one signs in, and the one from before is gone.
  const back = await reactivate(gwen.id, { code: "6158" });
  assert.deepEqual([back.status, back.body.user.active], [200, true]);
  assert.equal(reactivations(), 1);
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "4821" })).status, 401);
  assert.equal((await signInWith(w, { kind: "staff", name: "Gwen", code: "6158" })).status, 200);
  // Now that it is active, its own code sent again is the "already active" answer and nothing about the code:
  // a login that is in use is never compared with what was typed.
  const active = await reactivate(gwen.id, { code: "6158" });
  assert.deepEqual([active.status, active.body.error], [409, "Gwen's login is already active. The code you typed was not set: use Reset code to change it."]);

  // A warehouse login is a code login as well, locked or not when it was deactivated.
  assert.equal((await send("POST", `/users/${darren.id}/active`, { active: false })).status, 200);
  const warehouse = await reactivate(darren.id, { code: "7306" });
  assert.deepEqual([warehouse.status, warehouse.body], [400, { error: "That is the code Darren had before. Give them a different one." }]);
  assert.deepEqual([stored(darren.id).active, stored(darren.id).lockedAt === null], [false, false], "still deactivated, and still locked");
  assert.equal((await reactivate(darren.id, { code: "5937" })).status, 200);

  // The rules for any new code are said first: one that could not be given to a new login is told so, whatever the login had.
  const easy = w.store.addUser({ role: "staff", name: "Noel", secretHash: await hashOf("1234"), active: false });
  assert.deepEqual((await reactivate(easy.id, { code: "1234" })).body, { error: "That code is too easy to guess. Use the suggested one or pick another." });
  assert.equal(stored(easy.id).active, false);

  // A stored hash that cannot be read matches nothing, so any allowed code is taken, as before.
  assert.equal(stored(sam.id).secretHash, NO_SECRET);
  assert.equal((await reactivate(sam.id, { code: "7412" })).status, 200);

  // An admin login is never told "the same as before": that answer would tell whoever asked that a guess at a
  // password the person chose was right. It comes back with what was typed, as a temporary password to replace.
  const old = "the-password-she-chose-9";
  const janscie = w.store.addUser({ role: "admin", name: "Janscie", email: "janscie@allied.example", secretHash: await hashOf(old), active: false });
  const admin = await reactivate(janscie.id, { password: old });
  assert.deepEqual([admin.status, admin.body.user.active, admin.body.user.mustChangeSecret], [200, true, true]);
  assert.equal(reactivations(), 4, "Gwen, Darren, Sam and Janscie: one row each, none for a refusal");
});

test("reactivating an admin login takes a temporary password, which they replace at their next sign-in", async () => {
  const { w, send } = await office();
  const old = "the-password-she-chose-9";
  const janscie = w.store.addUser({ role: "admin", name: "Janscie", email: "janscie@allied.example", secretHash: await hashOf(old), active: false });
  const reactivate = (body: Record<string, unknown>) => send("POST", `/users/${janscie.id}/active`, { active: true, ...body });

  for (const body of [{}, { password: "" }, { code: "6158" }]) {
    const res = await reactivate(body);
    assert.deepEqual([res.status, res.body], [400, { error: "Give Janscie a temporary password to reactivate the login." }], JSON.stringify(body));
  }
  // The same rules, in the same words, as for a new admin.
  assert.match((await reactivate({ password: "too-short" })).body.error, /at least 12 characters/);
  assert.match((await reactivate({ password: "p".repeat(201) })).body.error, /at most 200 characters/);
  assert.match((await reactivate({ password: "janscie-is-the-best-1" })).body.error, /can't contain your name or email address/);
  assert.equal(w.store.users.find((u) => u.id === janscie.id)!.active, false);
  assert.equal(w.store.logged.length, 0);

  const back = await reactivate({ password: "a-temporary-password-1" });
  assert.equal(back.status, 200);
  assert.deepEqual([back.body.user.active, back.body.user.mustChangeSecret], [true, true]);
  const signInAs = (password: string) => signInWith(w, { kind: "admin", email: "janscie@allied.example", password });
  assert.equal((await signInAs(old)).status, 401, "the password from before is gone");
  const first = await signInAs("a-temporary-password-1");
  assert.deepEqual([first.status, first.body.mustChangePassword], [200, true]);
  const row = w.store.logged.find((r) => r.action === "reactivate_user")!;
  assert.equal((row.detail as { secretReset?: boolean }).secretReset, true);
  assertPublicOnly(row, "the log row");
  for (const typed of [old, "a-temporary-password-1", "janscie-is-the-best-1"]) assert.ok(!JSON.stringify(w.store.logged).includes(typed), "no password, old, new or refused, reaches the log");
});

test("two admins reactivating one login at the same moment: one new code is set, once, and logged once", async () => {
  const { w, sam, send } = await office();
  const hers = await seedSession(w, w.store.addUser({ role: "admin", name: "Janscie", email: "janscie@allied.example", secretHash: NO_SECRET }));

  const [one, two] = await Promise.all([
    send("POST", `/users/${sam.id}/active`, { active: true, code: "6158" }),
    send("POST", `/users/${sam.id}/active`, { active: true, code: "7412" }, hers),
  ]);
  // Whoever came second found it already active: nothing more written, and they are told their code was not set.
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  assert.deepEqual([one.body.user.active, two.body.user.active], [true, true]);
  const second = one.status === 409 ? one : two;
  assert.equal(second.body.error, "Sam's login is already active. The code you typed was not set: use Reset code to change it.");
  assert.equal(w.store.logged.filter((row) => row.action === "reactivate_user").length, 1);
  const hash = w.store.users.find((u) => u.id === sam.id)!.secretHash;
  const works = [await verifySecret("6158", hash, PEPPER), await verifySecret("7412", hash, PEPPER)];
  assert.deepEqual([...works].sort(), [false, true], "exactly one of the two codes is the login's code");
  // And it is the code of the admin the log names.
  const by = w.store.logged.find((row) => row.action === "reactivate_user")!.changedBy;
  assert.equal(by, works[0] ? "Paul" : "Janscie");
});

test("ticks must be sent as on or off for each one: anything else is refused, never read as 'no ticks'", async () => {
  const { w, paul, gwen, send } = await office();
  const ticks = { inventory: false, purchasing: true, tags: true };
  assert.equal((await send("PATCH", `/users/${gwen.id}`, { grants: ticks })).status, 200);
  const before = JSON.stringify(w.store.users);
  const rows = w.store.logged.length;
  const refused = { error: "Send the ticks as on or off for each one." };

  const notTicks = [null, "purchasing", 7, true, [], ["purchasing"]];
  // One level down, the same. A tick that is anything but true or false would be dropped, and a dropped tick is the
  // template's: Gwen's Inventory, unticked above, would come back on.
  const badTick = [{ inventory: "false" }, { inventory: 0 }, { inventory: null }, { inventory: [false] }, { purchasing: "yes" }, { inventory: false, tags: "on" }, { ...ticks, approve_moves: 1 }];
  for (const grants of [...notTicks, ...badTick]) {
    const what = JSON.stringify(grants);
    const patched = await send("PATCH", `/users/${gwen.id}`, { name: "Gwendolyn", grants });
    assert.deepEqual([patched.status, patched.body], [400, refused], `PATCH ${what}`);
    const created = await send("POST", "/users", { name: "Aroha", role: "staff", code: "5937", grants });
    assert.deepEqual([created.status, created.body], [400, refused], `POST ${what}`);
    // The same for an admin, whose ticks are not kept anyway: a body like that is a mistake, whoever it is about.
    assert.deepEqual((await send("PATCH", `/users/${paul.id}`, { grants })).body, refused, `PATCH an admin ${what}`);
    assert.deepEqual((await send("POST", "/users", { name: "Aroha", role: "admin", email: "aroha@allied.example", password: "a-temporary-password-1", grants })).body, refused, `POST an admin ${what}`);
  }
  assert.equal(JSON.stringify(w.store.users), before, "Gwen keeps her ticks, and nobody was added");
  assert.equal(w.store.logged.length, rows);
  assert.equal(w.store.users.find((u) => u.id === gwen.id)!.grants.inventory, false, "her Inventory is still unticked");

  // Left out, the ticks stay as they are; sent as an object they replace the set, as before.
  assert.deepEqual((await send("PATCH", `/users/${gwen.id}`, { name: "Gwendolyn" })).body.user.grants, ticks);
  assert.deepEqual((await send("PATCH", `/users/${gwen.id}`, { grants: undefined, role: "warehouse" })).body.user.grants, ticks);
  // A key that is not a tick is still not looked at, whatever it holds: it is no mistake about a tick, and it grants nothing.
  const stray = await send("PATCH", `/users/${gwen.id}`, { grants: { ...ticks, nonsense: 1, admin: true } });
  assert.deepEqual([stray.status, stray.body.user.grants, stray.body.user.can.admin], [200, ticks, false]);
  assert.deepEqual((await send("PATCH", `/users/${gwen.id}`, { grants: {} })).body.user.grants, {});
  const created = await send("POST", "/users", { name: "Aroha", role: "staff", code: "5937" });
  assert.deepEqual([created.status, created.body.user.grants], [201, {}]);
  const strayNew = await send("POST", "/users", { name: "Mere", role: "warehouse", code: "5937", grants: { nonsense: 1, admin: true } });
  assert.deepEqual([strayNew.status, strayNew.body.user.grants, strayNew.body.user.can.admin], [201, {}, false]);
});

test("two admins deactivating each other at the same moment leave one admin, not none", async () => {
  const { w, paul, me, send } = await office();
  const janscie = w.store.addUser({ role: "admin", name: "Janscie", email: "janscie@allied.example", secretHash: NO_SECRET });
  const hers = await seedSession(w, janscie);

  const [one, two] = await Promise.all([
    send("POST", `/users/${janscie.id}/active`, { active: false }),
    send("POST", `/users/${paul.id}/active`, { active: false }, hers),
  ]);
  assert.deepEqual([one.status, two.status].sort(), [200, 400]);
  const refused = one.status === 400 ? one : two;
  assert.deepEqual(refused.body, { error: "This is the only active admin login. Add another admin before deactivating it." });
  assert.equal(w.store.users.filter((u) => u.role === "admin" && u.active).length, 1);
  assert.equal(w.store.logged.filter((row) => row.action === "deactivate_user").length, 1);
  // Whoever is left can still open the Users page.
  const left = one.status === 200 ? me : hers;
  assert.equal((await call(w.app, { url: "/api/admin/users", ...from(left) })).status, 200);
});

/* ---------- the first admin ---------- */

const SETTINGS = { email: "Support@Esperion.example", password: "a-first-temporary-password", name: "Esperion support" };
const boot = (store: MemoryAuthStore, over: Partial<BootstrapDeps> = {}): BootstrapDeps => ({ store, pepper: PEPPER, settings: SETTINGS, onRender: true, now: T0, ...over });

/** Silences the console for one test and returns everything that was said. */
function quiet(t: TestContext): () => string {
  const spies = (["log", "warn", "error"] as const).map((name) => t.mock.method(console, name, () => {}));
  return () => spies.flatMap((spy) => spy.mock.calls.map((c) => c.arguments.map(String).join(" "))).join("\n");
}

test("noAdminProblem: on Render a boot with no active admin fails; anywhere else it only warns", () => {
  assert.equal(
    noAdminProblem(true, 0),
    "No admin login exists: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD on the Render service, then redeploy.",
  );
  assert.equal(noAdminProblem(true, 1), null);
  assert.equal(noAdminProblem(true, 3), null);
  assert.equal(noAdminProblem(false, 0), null);
  assert.equal(noAdminProblem(false, 2), null);
});

test("the first boot creates the support login from the server settings, once, and never prints the password", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  assert.equal(await ensureBootstrapAdmin(boot(store)), "created");

  assert.equal(store.users.length, 1);
  const user = store.users[0];
  assert.deepEqual(
    { role: user.role, name: user.name, email: user.email, mustChangeSecret: user.mustChangeSecret, active: user.active, createdBy: user.createdBy, grants: user.grants },
    { role: "admin", name: "Esperion support", email: "support@esperion.example", mustChangeSecret: true, active: true, createdBy: "server settings", grants: {} },
  );
  assert.match(user.bootstrapMark ?? "", /^[0-9a-f]{64}$/);
  assert.equal(await verifySecret(SETTINGS.password, user.secretHash, PEPPER), true);

  // One row, by "server settings" and nobody's id, with the public fields only.
  assert.equal(store.logged.length, 1);
  const row = store.logged[0];
  assert.deepEqual([row.entity, row.action, row.changedBy, row.before], ["user", "bootstrap_admin", "server settings", null]);
  assert.deepEqual(row.detail, { subjectUserId: user.id, subjectName: "Esperion support", items: [], release: release.version, commit: release.commit });
  assert.equal((row.after as { mustChangeSecret: boolean }).mustChangeSecret, true);
  assertPublicOnly(row, "the log row");

  // Every boot after that: nothing. A password the person has since chosen survives a restart.
  const chosen = await hashOf("the-password-they-chose-9");
  await store.transaction((tx) => tx.updateUser(user.id, { secretHash: chosen, mustChangeSecret: false }));
  assert.equal(await ensureBootstrapAdmin(boot(store, { now: after(3600) })), "unchanged");
  assert.equal(store.users[0].secretHash, chosen);
  assert.equal(store.users[0].mustChangeSecret, false);
  assert.equal(store.logged.length, 1);

  assert.ok(!said().includes(SETTINGS.password), "the password is never printed");
  assert.ok(!JSON.stringify(store.logged).includes(SETTINGS.password), "nor does it reach the log");
});

test("changing the password in the server settings is the way back in: applied once, unlocked, reactivated, signed out", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  await ensureBootstrapAdmin(boot(store));
  const { id } = store.users[0];
  // Since then: the person chose a password, was paused after wrong tries, and was deactivated. And is signed in somewhere.
  await store.transaction(async (tx) => {
    await tx.updateUser(id, { secretHash: await hashOf("the-password-they-chose-9"), mustChangeSecret: false, failedAttempts: 5, lockedUntil: after(600), active: false });
    await tx.insertSession({ tokenHash: "session-of-theirs", userId: id, createdAt: T0, lastActiveAt: T0, expiresAt: after(SESSION_SECONDS), idleSeconds: null, endedAt: null, endedReason: null, address: null, userAgent: null });
  });

  const changed = { ...SETTINGS, password: "a-second-temporary-password" };
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: changed, now: after(60) })), "reapplied");
  const user = store.users[0];
  assert.equal(await verifySecret(changed.password, user.secretHash, PEPPER), true);
  assert.deepEqual(
    { mustChangeSecret: user.mustChangeSecret, active: user.active, failedAttempts: user.failedAttempts, lockedUntil: user.lockedUntil, updatedBy: user.updatedBy },
    { mustChangeSecret: true, active: true, failedAttempts: 0, lockedUntil: null, updatedBy: "server settings" },
  );
  assert.equal(store.sessions[0].endedReason, "bootstrap");
  const row = store.logged.at(-1)!;
  assert.deepEqual([row.action, row.changedBy], ["bootstrap_admin", "server settings"]);
  assert.deepEqual([(row.before as { active: boolean }).active, (row.after as { active: boolean }).active], [false, true]);
  assert.equal(store.logged.length, 2);

  // Applied once: the next boot with the same settings leaves it alone.
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: changed, now: after(120) })), "unchanged");
  assert.equal(store.logged.length, 2);
  for (const password of [SETTINGS.password, changed.password]) assert.ok(!said().includes(password), "neither password is printed");
});

test("two instances booting together create the support login once and log it once", async (t) => {
  quiet(t);
  const store = createMemoryAuthStore();
  const outcomes = await Promise.all([ensureBootstrapAdmin(boot(store)), ensureBootstrapAdmin(boot(store))]);
  assert.deepEqual([...outcomes].sort(), ["created", "unchanged"]);
  assert.equal(store.users.length, 1);
  assert.equal(store.logged.length, 1);
});

test("server settings that cannot be used are skipped and said on the console; with no admin at all, Render's boot then fails", async (t) => {
  const said = quiet(t);
  const noAdmin = /^Error: No admin login exists: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD on the Render service, then redeploy\.$/;
  const cases: [string, Partial<typeof SETTINGS>, RegExp][] = [
    ["not an email", { email: "support-at-esperion" }, /BOOTSTRAP_ADMIN_EMAIL doesn't look like an email address\./],
    ["a short password", { password: "eleven-char" }, /BOOTSTRAP_ADMIN_PASSWORD needs at least 12 characters\./],
    ["a password too long to type", { password: "p".repeat(201) }, /BOOTSTRAP_ADMIN_PASSWORD can be at most 200 characters\./],
    // The sign-in form refuses a password with a control character in it, so a login given one could never sign in.
    ["a password with a tab pasted into it", { password: "a-first-temporary\tpassword" }, /BOOTSTRAP_ADMIN_PASSWORD can't contain tabs, line breaks or other hidden characters\./],
    ["a reserved name", { name: "Server settings" }, /BOOTSTRAP_ADMIN_NAME can't be used as a name\./],
    ["a name that is another login's", { name: "gwen" }, /Another login already has the name in BOOTSTRAP_ADMIN_NAME\./],
  ];
  for (const [what, over, message] of cases) {
    const store = createMemoryAuthStore();
    store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
    // On Render nobody could sign in as an admin: the boot fails, and the deploy with it.
    await assert.rejects(ensureBootstrapAdmin(boot(store, { settings: { ...SETTINGS, ...over } })), (err) => noAdmin.test(String(err)), what);
    assert.match(said(), message, what);
    assert.equal(store.users.length, 1, `${what}: nothing was created`);
    assert.equal(store.logged.length, 0, what);
    // Off Render the same settings only warn, and the copy starts.
    assert.equal(await ensureBootstrapAdmin(boot(store, { settings: { ...SETTINGS, ...over }, onRender: false })), "skipped", what);
  }
  assert.match(said(), /No admin login exists on this copy/);
  assert.ok(!said().includes("eleven-char") && !said().includes("ppppp") && !said().includes("a-first-temporary"), "a refused password is not printed either");

  // With an admin already there, an unusable setting does not stop the boot, on Render or off.
  const store = createMemoryAuthStore();
  store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: { ...SETTINGS, password: "short" } })), "skipped");
  // No settings at all: nothing is asked for. Fine with an admin; on Render, fatal without one.
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: null })), "not_asked");
  await assert.rejects(ensureBootstrapAdmin(boot(createMemoryAuthStore(), { settings: null })), (err) => noAdmin.test(String(err)));
  assert.equal(await ensureBootstrapAdmin(boot(createMemoryAuthStore(), { settings: null, onRender: false })), "not_asked");
  // A deactivated admin is not one who can sign in.
  const gone = createMemoryAuthStore();
  gone.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET, active: false });
  await assert.rejects(ensureBootstrapAdmin(boot(gone, { settings: null })), (err) => noAdmin.test(String(err)));

  // The email in the settings naming a login that is not an admin is not made one.
  const mixed = createMemoryAuthStore();
  mixed.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  mixed.addUser({ role: "staff", name: "Odd", email: "support@esperion.example", secretHash: NO_SECRET });
  assert.equal(await ensureBootstrapAdmin(boot(mixed)), "skipped");
  assert.equal(mixed.users.find((u) => u.name === "Odd")!.role, "staff");
});

test("the support login is still found after its email was edited: by its name and the mark only the settings leave", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  assert.equal(await ensureBootstrapAdmin(boot(store)), "created");
  const { id } = store.users[0];
  store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  // Since then: they chose a password, and an admin tidied the email on the Users page, paused it and deactivated it. It is signed in somewhere.
  const chosen = await hashOf("the-password-they-chose-9");
  await store.transaction(async (tx) => {
    await tx.updateUser(id, { secretHash: chosen, mustChangeSecret: false, email: "it@allied.example", failedAttempts: 5, lockedUntil: after(600), active: false });
    await tx.insertSession({ tokenHash: "session-of-theirs", userId: id, createdAt: T0, lastActiveAt: T0, expiresAt: after(SESSION_SECONDS), idleSeconds: null, endedAt: null, endedReason: null, address: null, userAgent: null });
  });

  // The same settings as were last applied: the login is left alone, edited email and all.
  const asEdited = JSON.stringify(store.users);
  assert.equal(await ensureBootstrapAdmin(boot(store, { now: after(60) })), "unchanged");
  assert.equal(JSON.stringify(store.users), asEdited);
  assert.equal(store.logged.length, 1);

  // A new password in the settings is still the way back in: applied to that login, with the settings' email put back.
  const changed = { ...SETTINGS, password: "a-second-temporary-password" };
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: changed, now: after(120) })), "reapplied");
  assert.equal(store.users.length, 2, "the same login, not a second one");
  const user = store.users[0];
  assert.deepEqual(
    { id: user.id, name: user.name, email: user.email, mustChangeSecret: user.mustChangeSecret, active: user.active, failedAttempts: user.failedAttempts, lockedUntil: user.lockedUntil, updatedBy: user.updatedBy },
    { id, name: "Esperion support", email: "support@esperion.example", mustChangeSecret: true, active: true, failedAttempts: 0, lockedUntil: null, updatedBy: "server settings" },
  );
  assert.equal(await verifySecret(changed.password, user.secretHash, PEPPER), true);
  assert.equal(store.sessions[0].endedReason, "bootstrap");
  const row = store.logged.at(-1)!;
  assert.deepEqual([row.entity, row.action, row.changedBy], ["user", "bootstrap_admin", "server settings"]);
  assert.deepEqual([(row.before as { email: string }).email, (row.after as { email: string }).email], ["it@allied.example", "support@esperion.example"]);
  assert.deepEqual(row.detail, { subjectUserId: id, subjectName: "Esperion support", items: [], release: release.version, commit: release.commit });
  assertPublicOnly(row, "the log row");
  assert.match(said(), /Support login given the password in the server settings again\./);
  // It signs in with the email and password in the settings, and must choose its own.
  const signedIn = await attemptSignIn(
    { store, pepper: PEPPER },
    { kind: "admin", email: "support@esperion.example", password: changed.password, remember: false },
    { now: after(180), address: null, userAgent: null, tryCookie: null, sessionCookie: null },
  );
  assert.equal(signedIn.ok && signedIn.user.mustChangeSecret, true);
  // Applied once: the next boot with those settings leaves it alone.
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: changed, now: after(240) })), "unchanged");
  assert.equal(store.logged.filter((r) => r.action === "bootstrap_admin").length, 2);

  // A new email in the settings moves that login to it, rather than failing on its own name.
  const moved = { ...changed, email: "help@esperion.example" };
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: moved, now: after(300) })), "reapplied");
  assert.deepEqual([store.users.length, store.users[0].email], [2, "help@esperion.example"]);

  // Only a login the settings made is taken for it. An admin of that name added on the Users page is somebody else's:
  // skipped as before, and said.
  const other = createMemoryAuthStore();
  other.addUser({ role: "admin", name: "esperion SUPPORT", email: "someone@allied.example", secretHash: NO_SECRET });
  assert.equal(await ensureBootstrapAdmin(boot(other)), "skipped");
  assert.equal(other.users[0].email, "someone@allied.example");
  assert.equal(other.logged.length, 0);
  assert.match(said(), /Another login already has the name in BOOTSTRAP_ADMIN_NAME\. Set a different name\./);
  // Nor is a login that is not an admin, whatever it carries.
  other.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  await other.transaction((tx) => tx.updateUser(other.users[0].id, { role: "staff", email: null, bootstrapMark: "a-mark-from-somewhere" }));
  assert.equal(await ensureBootstrapAdmin(boot(other)), "skipped");
  assert.deepEqual([other.users[0].role, other.users[0].email, other.logged.length], ["staff", null, 0]);
  assert.doesNotMatch(said(), /BOOTSTRAP_ADMIN_EMAIL belongs to a login/, "it is the name that is taken; the email is nobody's");
  // The login is looked for, then locked and read again. Should an admin rename it and change its email in between,
  // it is no longer the settings' login by either sign, and is left as that admin made it.
  const raced = createMemoryAuthStore();
  await ensureBootstrapAdmin(boot(raced));
  raced.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  const editedMeanwhile: MemoryAuthStore = Object.create(raced, {
    transaction: {
      value: <T>(fn: Parameters<MemoryAuthStore["transaction"]>[0]) =>
        raced.transaction((tx) =>
          fn(
            Object.create(tx, {
              userById: {
                value: async (userId: number) => {
                  await tx.updateUser(userId, { name: "Old support", nameKey: "old support", email: "old@allied.example" });
                  return tx.userById(userId);
                },
              },
            }),
          ),
        ) as Promise<T>,
    },
  });
  assert.equal(await ensureBootstrapAdmin(boot(editedMeanwhile, { settings: changed, now: after(60) })), "unchanged");
  assert.equal(await verifySecret(SETTINGS.password, raced.users[0].secretHash, PEPPER), true, "still the password it had");
  assert.deepEqual([raced.users[0].name, raced.users[0].email, raced.logged.length], ["Old support", "old@allied.example", 1]);

  // Renamed as well as given another email, it no longer answers to the settings at all: they create a new one.
  await store.transaction((tx) => tx.updateUser(id, { name: "Old support", nameKey: "old support", email: "old@allied.example" }));
  assert.equal(await ensureBootstrapAdmin(boot(store, { settings: moved, now: after(360) })), "created");
  assert.deepEqual(store.users.map((u) => [u.name, u.email]), [["Old support", "old@allied.example"], ["Paul", "paul@allied.example"], ["Esperion support", "help@esperion.example"]]);
  for (const password of [SETTINGS.password, changed.password]) assert.ok(!said().includes(password), "neither password is printed");
});

/* ---------- the secret the logins were made with ---------- */

/** An AUTH_SECRET that is long enough and wrong: one character out, or rotated. */
const OTHER_PEPPER = "a-pepper-for-these-tests-only-0123456780";
const secretCheck = (store: MemoryAuthStore, over: Partial<SecretCheckDeps> = {}): SecretCheckDeps => ({ store, pepper: PEPPER, replaced: false, onRender: true, now: T0, ...over });
const NOT_THE_SECRET =
  "AUTH_SECRET is not the one the logins were made with. Put the earlier value back (it is recorded in production.env); nothing was changed. " +
  "To replace it on purpose, also set AUTH_SECRET_REPLACED=yes for one boot: every code and password must then be reset.";
/** A session row as stored, live unless `over` says otherwise. */
const sessionRow = (userId: number, key: string, over: Partial<SessionRow> = {}): SessionRow => ({
  tokenHash: key, userId, createdAt: T0, lastActiveAt: T0, expiresAt: after(SESSION_SECONDS), idleSeconds: null, endedAt: null, endedReason: null, address: null, userAgent: null, ...over,
});

test("the first boot records which AUTH_SECRET the logins are made with, and a boot with the same one does nothing", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  assert.deepEqual(store.meta, {});
  assert.equal(await checkAuthSecret(secretCheck(store)), "recorded");
  assert.deepEqual(store.meta, { secret_check: secretFingerprint(PEPPER) });
  // What is kept says nothing about the secret itself.
  assert.match(store.meta.secret_check, /^[0-9a-f]{64}$/);
  assert.ok(!store.meta.secret_check.includes(PEPPER), "the secret is not in what is kept");

  const gwen = store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
  await store.transaction((tx) => tx.insertSession(sessionRow(gwen.id, "gwen-at-work")));
  for (const over of [{}, { now: after(86_400) }, { onRender: false }]) assert.equal(await checkAuthSecret(secretCheck(store, over)), "same");
  assert.deepEqual(store.meta, { secret_check: secretFingerprint(PEPPER) });
  assert.equal(store.sessions[0].endedAt, null);
  assert.equal(store.logged.length, 0);
  assert.equal(said(), "", "nothing to say");
  // Two instances starting together on the first boot record it once between them.
  const fresh = createMemoryAuthStore();
  assert.deepEqual((await Promise.all([checkAuthSecret(secretCheck(fresh)), checkAuthSecret(secretCheck(fresh))])).sort(), ["recorded", "same"]);
});

test("a different AUTH_SECRET stops the boot on Render with nothing changed; off Render it only warns", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  await checkAuthSecret(secretCheck(store));
  assert.equal(await ensureBootstrapAdmin(boot(store)), "created");
  const darren = store.addUser({ role: "warehouse", name: "Darren", secretHash: await hashOf("7306") });
  await store.transaction((tx) => tx.insertSession(sessionRow(darren.id, "darren-at-work")));
  const before = JSON.stringify([store.users, store.sessions, store.meta, store.logged]);
  const untouched = () => assert.equal(JSON.stringify([store.users, store.sessions, store.meta, store.logged]), before);
  const lines = said().length;

  // On Render, a secret that is long enough but not the same one (mistyped on a rollback, or rotated): the boot fails,
  // so the deploy does, and the instance with the right secret keeps serving. The support login is not touched either:
  // index.ts runs this check before that step.
  await assert.rejects(checkAuthSecret(secretCheck(store, { pepper: OTHER_PEPPER, now: after(60) })), (err) => err instanceof Error && err.message === NOT_THE_SECRET);
  untouched();
  assert.equal(said().length, lines, "the reason is the error itself, which index.ts prints");
  // The earlier value put back: it boots, and every code still works.
  assert.equal(await checkAuthSecret(secretCheck(store, { now: after(120) })), "same");
  assert.equal(await verifySecret("7306", store.users[1].secretHash, PEPPER), true);

  // Anything but exactly "yes" in AUTH_SECRET_REPLACED is no (config.ts): `replaced` false still fails.
  await assert.rejects(checkAuthSecret(secretCheck(store, { pepper: OTHER_PEPPER, replaced: false })), /AUTH_SECRET is not the one the logins were made with/);

  // Off Render the copy still starts: one warning, and nothing is changed there either.
  assert.equal(await checkAuthSecret(secretCheck(store, { pepper: OTHER_PEPPER, onRender: false })), "differs");
  untouched();
  const warned = said().slice(lines).trim().split("\n");
  assert.equal(warned.length, 1);
  assert.match(warned[0], /AUTH_SECRET.*different.*will not match/);
  for (const secret of [PEPPER, OTHER_PEPPER, secretFingerprint(PEPPER), secretFingerprint(OTHER_PEPPER)]) assert.ok(!said().includes(secret), "no secret, and no fingerprint of one, is printed");
});

test("AUTH_SECRET_REPLACED=yes takes a new secret once: every session ends, it is logged, and the support login is given its password again", async (t) => {
  const said = quiet(t);
  const store = createMemoryAuthStore();
  await checkAuthSecret(secretCheck(store));
  await ensureBootstrapAdmin(boot(store));
  const support = store.users[0];
  const darren = store.addUser({ role: "warehouse", name: "Darren", secretHash: await hashOf("7306") });
  await store.transaction(async (tx) => {
    await tx.insertSession(sessionRow(support.id, "support-at-work"));
    await tx.insertSession(sessionRow(darren.id, "darren-at-work"));
    await tx.insertSession(sessionRow(darren.id, "darren-yesterday", { endedAt: after(-3600), endedReason: "idle" }));
  });
  const rows = () => store.logged.filter((row) => row.action === "secret_replaced");

  const replaced = secretCheck(store, { pepper: OTHER_PEPPER, replaced: true, now: after(60) });
  assert.equal(await checkAuthSecret(replaced), "replaced");
  assert.deepEqual(store.meta, { secret_check: secretFingerprint(OTHER_PEPPER) });
  // Every open session is over (its write token was made with the old secret); one that had already ended keeps its own ending.
  assert.deepEqual(
    store.sessions.map((s) => [s.tokenHash, s.endedReason, s.endedAt?.toISOString()]),
    [
      ["support-at-work", "secret_replaced", after(60).toISOString()],
      ["darren-at-work", "secret_replaced", after(60).toISOString()],
      ["darren-yesterday", "idle", after(-3600).toISOString()],
    ],
  );
  // One row, from the server settings and nobody's id, in no item's history.
  assert.equal(rows().length, 1);
  const row = rows()[0];
  assert.deepEqual([row.entity, row.itemUid, row.changedBy, row.before, row.after], ["session", null, "server settings", null, null]);
  assert.deepEqual(row.detail, { items: [], release: release.version, commit: release.commit });
  assert.match(said(), /^AUTH_SECRET was replaced on purpose: every code and password must be reset by an admin\.$/m);

  // Then the support-login step runs as usual. Under the new secret its mark is a different one, so it is given the
  // settings' password again, hashed with the new secret: the way in to reset everybody else.
  assert.equal(await ensureBootstrapAdmin(boot(store, { pepper: OTHER_PEPPER, now: after(60) })), "reapplied");
  assert.equal(await verifySecret(SETTINGS.password, store.users[0].secretHash, OTHER_PEPPER), true);
  assert.equal(await verifySecret("7306", store.users[1].secretHash, OTHER_PEPPER), false, "Darren's code is wrong until an admin resets it");

  // Later boots, with the setting left on or taken off: nothing more happens and nothing more is logged.
  assert.equal(await checkAuthSecret({ ...replaced, now: after(120) }), "same");
  assert.equal(await checkAuthSecret(secretCheck(store, { pepper: OTHER_PEPPER, now: after(180) })), "same");
  assert.equal(rows().length, 1);
  // The setting left on is said each time, because while it is on the next change of secret is accepted too.
  assert.match(said(), /AUTH_SECRET_REPLACED is still set/);
  // With it on and the old secret back, that is one more replacement: logged again, by two instances starting together only once.
  const back = secretCheck(store, { replaced: true, now: after(240) });
  assert.deepEqual((await Promise.all([checkAuthSecret(back), checkAuthSecret(back)])).sort(), ["replaced", "same"]);
  assert.equal(rows().length, 2);
  for (const secret of [PEPPER, OTHER_PEPPER, secretFingerprint(PEPPER), secretFingerprint(OTHER_PEPPER), SETTINGS.password]) assert.ok(!said().includes(secret), "no secret, fingerprint or password is printed");
  assert.ok(!JSON.stringify(store.logged).includes(secretFingerprint(OTHER_PEPPER)), "the fingerprint is not in the log");
});

/* ---------- Connect MYOB: the admin who started it must still be one ---------- */

test("a Connect MYOB round trip is only finished for an admin who is still signed in with the session that started it", async () => {
  const w = world();
  const paul = w.store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: NO_SECRET });
  const key = async (over: Partial<SessionRow> = {}, user: UserRow = paul) => tokenHash((await seedSession(w, user, over)).cookie);
  const still = (sessionKey: string) => starterStillAdmin(w.store, sessionKey, w.clock.now);

  // The ordinary case: pressed Connect a few minutes ago, still signed in.
  const live = await key();
  w.clock.now = after(9 * 60);
  assert.equal(await still(live), true);
  // A 30-day session with no idle limit is as good.
  assert.equal(await still(await key({ idleSeconds: null, expiresAt: after(30 * 24 * 60 * 60) })), true);

  // Signed out or switched since (any ending), idle past the limit, or past its end: no.
  const switched = await key();
  await w.store.transaction((tx) => tx.endSession(switched, "switch", w.clock.now));
  assert.equal(await still(switched), false);
  const reset = await key();
  await w.store.transaction((tx) => tx.endUserSessions(paul.id, "secret_reset", w.clock.now, live));
  assert.equal(await still(reset), false);
  assert.equal(await still(await key({ lastActiveAt: after(-IDLE_SECONDS - 61, w.clock.now) })), false, "idle");
  assert.equal(await still(await key({ expiresAt: w.clock.now })), false, "expired");
  // A session nobody has, or the cookie itself where its stored key belongs: no.
  assert.equal(await still(tokenHash(newSessionValue())), false);
  assert.equal(await still(""), false);

  // No longer an admin who can sign in: deactivated (even with a session row somehow left live), or not an admin at all.
  const gwen = w.store.addUser({ role: "staff", name: "Gwen", secretHash: NO_SECRET });
  assert.equal(await still(await key({}, gwen)), false);
  await w.store.transaction((tx) => tx.updateUser(paul.id, { active: false }));
  assert.equal(await still(live), false);
});

test("the old key and the tooling key: what the boot log says about each on Render, and never the key", () => {
  const on = "Release tooling key: on";
  const off = "Release tooling key: off (TOOLING_ACCESS_KEY is not set, is under 32 characters, or is the same as DASHBOARD_ACCESS_KEY)";
  const noOldKey = "DASHBOARD_ACCESS_KEY is not set: a rollback to 1.19 would be open to anyone.";
  // As index.ts asks: the two keys as config.ts reads them on Render.
  const lines = (env: Record<string, string | undefined>) => accessKeyLines(toolingKey(env, true), legacyKey(env));

  assert.deepEqual(lines({ TOOLING_ACCESS_KEY: TOOLING, DASHBOARD_ACCESS_KEY: LEGACY }), [on]);
  for (const [what, tooling] of [["not set", undefined], ["empty", "  "], ["31 characters", "k".repeat(31)], ["the same as the old key", LEGACY]] as const) {
    assert.deepEqual(lines({ TOOLING_ACCESS_KEY: tooling, DASHBOARD_ACCESS_KEY: LEGACY }), [off], what);
  }
  assert.deepEqual(lines({ TOOLING_ACCESS_KEY: TOOLING }), [on, noOldKey]);
  assert.deepEqual(lines({ TOOLING_ACCESS_KEY: TOOLING, DASHBOARD_ACCESS_KEY: " " }), [on, noOldKey]);
  assert.deepEqual(lines({}), [off, noOldKey]);
  for (const env of [{ TOOLING_ACCESS_KEY: TOOLING, DASHBOARD_ACCESS_KEY: LEGACY }, { TOOLING_ACCESS_KEY: "k".repeat(31), DASHBOARD_ACCESS_KEY: LEGACY }]) {
    const text = lines(env).join("\n");
    assert.ok(!text.includes(TOOLING) && !text.includes(LEGACY) && !text.includes("kkkk"), "no key is printed");
  }
});

/* ---------- the wiring, as written ---------- */

test("index.ts mounts the checks in the order these tests assume, and checks every route before it listens", () => {
  const index = read("src/index.ts");
  const inOrder = (parts: string[]) => {
    let at = -1;
    for (const part of parts) {
      const next = index.indexOf(part, at + 1);
      assert.ok(next > at, `index.ts: expected ${JSON.stringify(part)} after the step before it`);
      at = next;
    }
  };
  // Request order: no-store, the session routes, the sign-in check (two open paths skipped), then every router.
  inOrder([
    "app.use(express.json());",
    "app.use(express.static(publicDir));",
    'app.use(["/api", "/auth"], noStore);',
    "app.use(sessionMount.base, sessionMount.router);",
    'for (const mount of ["/api", "/auth"]) {',
    "if (isOpenPath(req)) {",
    "authenticate(req, res, next);",
    "app.use(adminChecks.base, ...adminChecks.handlers);",
    "for (const { base, router } of signedInMounts) app.use(base, router);",
    'app.get("/dashboard"',
    'app.get("*"',
    "app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {",
    "app.listen(config.port",
  ]);
  // The routers, and where: the longer path ahead of the shorter one that would take its requests.
  assert.deepEqual(
    [...index.matchAll(/\{ base: "([^"]+)", router: (\w+) \}/g)].map((m) => `${m[1]} ${m[2]}`),
    ["/api/session sessionRouter", "/api/admin/activity activityRouter", "/api/admin adminRouter", "/auth authRouter", "/api/insights insightsRouter", "/api apiRouter"],
  );
  assert.deepEqual(MOUNTS.map((m) => m.base), ["/api/session", "/api/admin/activity", "/api/admin", "/auth", "/api/insights", "/api"]);
  // The checks the two /api/admin routers share: one list, which is both what is mounted there and what the boot check is shown.
  assert.match(index, /^const adminChecks = \{ base: "\/api\/admin", handlers: \[strictStaleWrites, protect\] \};$/m);
  assert.deepEqual(AHEAD.map((a) => [a.base, a.handlers]), [["/api/admin", [strictStaleWrites, protect]]]);
  // Boot order: the schema first (nothing may throw before it), then the secret, that it is the one the logins were
  // made with (before the support login could be re-applied under a wrong one), the first admin, the route check.
  inOrder([
    "async function main() {",
    "await ensureSchema();",
    "await ensureInsightsSchema();",
    "authSecret();",
    "await checkAuthSecret();",
    "await ensureBootstrapAdmin();",
    "assertRouteTable([sessionMount, ...signedInMounts], [adminChecks]);",
    "const app = express();",
    "app.listen(config.port",
    'console.error("Failed to start server:", err);',
    "process.exit(1);",
  ]);
  // index.ts calls both boot checks with nothing, so what they do in production is whatever their default lines say,
  // and every test above passes its own values in their place. The Render branches (a wrong secret stops the boot,
  // no admin stops the boot) cannot run here or on the local copy, so those lines are held as written: the real
  // store, the real secret, "replaced on purpose" and "on Render" as config.ts reads them.
  const bootstrap = read("src/auth/bootstrap.ts").split("\n");
  const written = (line: string) => bootstrap.filter((l) => l === line).length;
  for (const line of [
    'import { authSecret, authSecretReplaced, bootstrapAdmin, onRender } from "../config.js";',
    "  const using = deps ?? { store: authStore, pepper: authSecret(), replaced: authSecretReplaced(), onRender, now: new Date() };",
    "  const using = deps ?? { store: authStore, pepper: authSecret(), settings: bootstrapAdmin(), onRender, now: new Date() };",
  ]) {
    assert.equal(written(line), 1, `src/auth/bootstrap.ts: expected this line, once, exactly as written: ${line}`);
  }
  // The same for the sign-in check itself. The rules for the two keys are tested through createAuthMiddleware with
  // these tests' own keys; what production runs is this block, where swapping two names would let the old shared key
  // read every figure. Each key to its own setting, the real secret and store, and "on Render" from config.ts.
  const appAuthBlock = [
    "export const appAuth: AuthMiddleware = createAuthMiddleware({",
    "  store: authStore,",
    "  now: () => new Date(),",
    "  authSecret: () => authSecret(),",
    "  toolingKey: () => toolingKey(),",
    "  legacyKey: () => legacyKey(),",
    "  hasDatabase: hasDatabaseUrl,",
    "  appBaseUrl: config.appBaseUrl,",
    "  onRender,",
    "});",
  ].join("\n");
  const middleware = read("src/auth/middleware.ts");
  assert.equal(middleware.split(appAuthBlock).length - 1, 1, `src/auth/middleware.ts: expected the app's own wiring exactly as written:\n${appAuthBlock}`);
  // And those names are config.ts's own, imported under their own names (the two key readers by way of routes/guard.ts):
  // an import of one `as` the other would swap the keys with the block above unchanged.
  const imported = (text: string, from: string) => new RegExp(`^import \\{ ([^}]+) \\} from "${from}";$`, "m").exec(text)?.[1].split(", ") ?? [];
  const missing = (names: string[], from: string) => names.filter((name) => !imported(middleware, from).includes(name));
  assert.deepEqual(missing(["authSecret", "config", "onRender"], "\\.\\./config\\.js"), [], "src/auth/middleware.ts imports these from ../config.js as themselves");
  assert.deepEqual(missing(["legacyKey", "toolingKey"], "\\.\\./routes/guard\\.js"), [], "src/auth/middleware.ts imports these from ../routes/guard.js as themselves");
  assert.match(read("src/routes/guard.ts"), /^export \{ legacyKey, toolingKey \} from "\.\.\/config\.js";$/m);
  // Nothing is mounted any other way: these are every app.use and app.get in the file.
  assert.equal(index.match(/\bapp\.(use|get|post|all)\(/g)?.length, 10);
  // A 4xx is the sender's own mistake and is not logged: the parser's error carries the body that was sent.
  assert.match(index, /if \(answer\.status >= 500\) console\.error\(/);
  assert.equal(index.match(/console\.error\(/g)?.length, 4);
  // On Render the boot log says what state each key is in (the lines are tested above), after the MYOB line.
  const onRenderLog = index.slice(index.indexOf("app.listen(config.port"));
  assert.match(onRenderLog, /\} else \{\n[\s\S]*MYOB credentials detected[\s\S]*for \(const line of accessKeyLines\(toolingKey\(\), legacyKey\(\)\)\) console\.log\(line\);\n    \}\n  \}\);/);
});

test("the routers, as written: every route line carries its rule, and the new ones go through asyncRoute", () => {
  const lines = (file: string, pattern: RegExp) => read(file).split("\n").filter((line) => pattern.test(line));
  const route = /^\s*(?:\w+R|r)outer\.(get|post|put|patch|delete|all)\(/;

  const insights = lines("src/routes/insights.ts", route);
  assert.equal(insights.length, 64, "63 written out (1.21 added GET /locations and /locations/items, 1.22 GET /autobuild), and the one inside itemAction that registers three");
  for (const line of insights) assert.match(line, /^\s*insightsRouter\.\w+\((?:"[^"]+"|path), can\("/, line);
  const src = read("src/routes/insights.ts");
  // protect comes straight after the stale-tab check and before the first route: 401, 409, 403.
  const staleTab = src.indexOf("const error = staleWriteError(req.method");
  const protectAt = src.indexOf("insightsRouter.use(protect);");
  assert.ok(staleTab > 0 && protectAt > staleTab && protectAt < src.indexOf("insightsRouter.post("), "insights.ts: the stale-tab check, then protect, then the first route");
  assert.equal(src.match(/insightsRouter\.use\(/g)?.length, 2);

  for (const file of ["src/routes/session.ts", "src/routes/admin.ts"]) {
    const routes = lines(file, route);
    assert.equal(routes.length, file.endsWith("session.ts") ? 4 : 7, file);
    for (const line of routes) {
      assert.match(line, /asyncRoute\(/, line);
      assert.match(line, file.endsWith("session.ts") ? /^\s*router\.\w+\("[^"]+", open\("session"\), / : /^\s*router\.\w+\("[^"]+", can\("admin"\), /, line);
    }
    // An error's own text is never sent from these two.
    assert.doesNotMatch(read(file), /String\(err\)|\$\{err\}/, file);
  }
  assert.doesNotMatch(read("src/routes/session.ts"), /\.message\b/);

  // The MYOB connection and live MYOB routes: protect first, then a rule on each.
  for (const [file, name, routes] of [["src/routes/auth.ts", "authRouter", 6], ["src/routes/api.ts", "apiRouter", 7]] as const) {
    const text = read(file);
    assert.ok(text.indexOf(`${name}.use(protect);`) > 0 && text.indexOf(`${name}.use(protect);`) < text.indexOf(`${name}.get(`), file);
    const registered = lines(file, route);
    assert.equal(registered.length, routes, file);
    for (const line of registered) assert.match(line, /, (?:can\("admin"\)|open\("[^"]+"\)), /, line);
  }
  // Every handler that had no try/catch of its own now goes through asyncRoute; so does every one this release edits.
  assert.equal(lines("src/routes/auth.ts", route).filter((line) => line.includes("asyncRoute(")).length, 6);
  assert.match(read("src/routes/api.ts"), /^apiRouter\.get\("\/companies", can\("admin"\), asyncRoute\(/m);
});

test("the MYOB connection is logged against the admin who started it, and no token goes near the log", () => {
  const src = read("src/routes/auth.ts");
  // The admin who pressed Connect rides with the one-time state to the callback, which has no session of its own.
  assert.match(src, /const startedBy = currentActor\(\);/);
  // With them goes the session they pressed Connect in (its stored key, never the cookie).
  assert.match(src, /const starter = principalOf\(req\);\n  if \(!startedBy \|\| starter\?\.kind !== "user"\) \{/);
  assert.match(src, /res\.redirect\(buildAuthorizeUrl\(mintState\(startedBy, starter\.sessionKey\)\)\);/);
  // The callback uses the state up, then goes ahead only if that session is still an admin's live one (tested above):
  // otherwise the same "expired" page as for a state it does not know, before any code is exchanged with MYOB.
  assert.match(src, /const pending = consumeState\(state\);\n  const startedBy = pending && \(await starterStillAdmin\(authStore, pending\.sessionKey, new Date\(\)\)\) \? pending\.startedBy : null;\n  if \(!startedBy\) \{/);
  assert.ok(src.indexOf("const pending = consumeState(state);") < src.indexOf("await exchangeCodeForTokens(code)"), "the state is used up before any code is exchanged with MYOB");
  assert.equal(src.match(/This sign-in link has expired/g)?.length, 1);
  /*
   * The one-time state itself: all that stands in front of the open callback. Its two helpers are private to the
   * file, and off Render /auth/login never makes a state (MYOB is off), so neither can be run from here or on the
   * local copy. They are held as written, comment lines aside: a state lasts ten minutes, keeps the session it was
   * asked for in beside the admin, is thrown away the first time it comes back whether or not it was still good,
   * and counts only before its time is up.
   */
  const written = (opening: string) => {
    const from = src.indexOf(`\n${opening}`) + 1;
    assert.notEqual(from, 0, `src/routes/auth.ts: expected a line starting ${opening}`);
    return src.slice(from, src.indexOf("\n}\n", from) + 2).split("\n").filter((line) => !/^\s*\/\//.test(line));
  };
  assert.match(src, /^const STATE_TTL_MS = 10 \* 60 \* 1000;$/m);
  assert.deepEqual(written("function pruneStates("), [
    "function pruneStates(): void {",
    "  const now = Date.now();",
    "  for (const [state, pending] of pendingStates) {",
    "    if (pending.expires <= now) pendingStates.delete(state);",
    "  }",
    "}",
  ]);
  assert.deepEqual(written("function mintState("), [
    "function mintState(startedBy: Actor, sessionKey: string): string {",
    "  pruneStates();",
    "  const state = randomUUID();",
    "  pendingStates.set(state, { expires: Date.now() + STATE_TTL_MS, startedBy, sessionKey });",
    "  return state;",
    "}",
  ]);
  assert.deepEqual(written("function consumeState("), [
    "function consumeState(state: string | undefined): Pending | null {",
    "  pruneStates();",
    "  if (!state) return null;",
    "  const pending = pendingStates.get(state);",
    "  pendingStates.delete(state);",
    "  return pending && pending.expires > Date.now() ? pending : null;",
    "}",
  ]);
  // A state is made in that one place, from a random id, and nowhere else.
  assert.equal(src.match(/pendingStates\.set\(/g)?.length, 1);
  assert.match(src, /^import \{ randomUUID \} from "node:crypto";$/m);
  const connect = src.slice(src.indexOf("await runAsActor(startedBy, async () => {"));
  const saved = connect.indexOf("await upsertConnection(businessId, tokens, displayName);");
  assert.ok(saved >= 0 && saved < connect.indexOf('await logConnections("connect", before, businessId);'), "the connection is saved, then logged");
  // Each of the four changes is read before, made, then logged.
  for (const action of ["connect", "set_active", "remove_connection", "disconnect_all"]) assert.match(src, new RegExp(`await logConnections\\("${action}", before`), action);
  assert.equal(src.match(/const before = await connectionsBefore\(\);/g)?.length, 4);
  // A row holds company file ids and nothing else from the connection.
  const log = src.slice(src.indexOf("async function connectedBusinessIds"), src.indexOf('authRouter.get("/status"'));
  assert.match(log, /SELECT business_id FROM connections/);
  assert.doesNotMatch(log, /token|loadStore\(\)/i);
  assert.match(log, /before: \{ businessIds: before \},\n    after: \{ businessIds: await connectedBusinessIds\(\) \},/);
  assert.match(log, /items: \[\]/);
});
