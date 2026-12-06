/**
 * Signing in, from the browser's side (1.20). Run with `npm test`.
 *
 * The server is the lock: it checks every request against the signed-in
 * person. What the pages do with its answers still decides what people see,
 * and the ways that goes wrong are quiet ones. These pin:
 *   - which page each permission opens, where a bare address lands, and which
 *     sidebar links show (session.js);
 *   - the idle clock: a warning in the last minute, signed out at the limit,
 *     and no clock at all for an admin who chose to stay signed in;
 *   - what a 401 means. "Please sign in" shows the sign-in screen. A 401 from
 *     a server older than 1.20 (a rollback) must not, or people would type
 *     codes into a screen that can never accept them;
 *   - fetchJson, run from its own source against a fake server: what each
 *     write carries, and which refusal leads where. A wrong code is a 401 too,
 *     and must stay with the form that sent it;
 *   - nothing is drawn or fetched before the session is known, and a page the
 *     login doesn't include is refused before its data is asked for;
 *   - the shared key is gone from both pages: no key header, no key in an
 *     address, and no name sent as "who did this" (the server knows who);
 *   - the sign-in screen itself: the code box is one a shared PC's browser
 *     won't offer to save, and "stay signed in for 30 days" starts unticked;
 *   - what happens on a shared PC when a session ends, with dashboard.js's own
 *     session code run against a pretend page and a pretend server: the last
 *     person's page is off the screen before the server is asked anything
 *     (and stays off if it never answers), nothing of theirs is left in the
 *     page or the address for the next person, and nothing the sign-in screen
 *     sends keeps their session alive. The same for the Connection console.
 * No DOM and no network: session.js is pure, and dashboard.js, app.js and the
 * two HTML files are read from source, or run from it against plain objects.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore — plain browser module, no types
import * as ses from "../public/session.js";

const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const dashboard = read("public/dashboard.js");
const app = read("public/app.js");
const dashboardHtml = read("public/dashboard.html");
const indexHtml = read("public/index.html");
const css = read("public/dashboard.css");

type Can = Record<string, boolean>;
const GRANTS = ["inventory", "overview", "products", "suppliers", "purchasing", "item_edits", "tags", "approve_counts", "approve_moves"];
/** A staff or warehouse login with exactly these permissions on. */
const can = (...on: string[]): Can => Object.fromEntries([...GRANTS, "admin"].map((k) => [k, on.includes(k)]));
const ADMIN: Can = Object.fromEntries([...GRANTS, "admin"].map((k) => [k, true]));
const STAFF = can("inventory");

/** A top-level function of a page script, from its first line up to the next top-level statement. */
function fnSource(src: string, name: string): string {
  const start = src.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `no top-level function ${name}`);
  const rest = src.slice(start);
  const end = rest.slice(1).search(/^(?:async function |function |const |let |\/\*|\/\/|[a-zA-Z]+[.?(])/m);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

/* ---------- pages and permissions ---------- */

test("each page needs one permission, and Stock counts, Data & Sync, Users and Activity are admin only", () => {
  assert.deepEqual(ses.VIEW_PERMISSION, {
    overview: "overview",
    inventory: "inventory",
    item: "inventory",
    // MYOB's locations (1.21): part of Inventory, with no tick of its own.
    locations: "inventory",
    // MYOB's AutoBuilds (1.22): part of Inventory too, read only.
    autobuild: "inventory",
    products: "products",
    suppliers: "suppliers",
    purchasing: "purchasing",
    counts: "admin",
    data: "admin",
    users: "admin",
    activity: "admin",
  });
  assert.ok(Object.isFrozen(ses.VIEW_PERMISSION), "VIEW_PERMISSION can be changed at run time");
  for (const view of Object.keys(ses.VIEW_PERMISSION)) assert.equal(ses.viewAllowed(view, ADMIN), true, view);
  // A new Staff or Warehouse login: Inventory, item pages, (1.21) Locations and (1.22) AutoBuild, nothing else.
  const open = Object.keys(ses.VIEW_PERMISSION).filter((v) => ses.viewAllowed(v, STAFF));
  assert.deepEqual(open, ["inventory", "item", "locations", "autobuild"]);
  // Ticking every page still opens none of the admin four.
  const everyTick = can(...GRANTS);
  for (const view of ["counts", "data", "users", "activity"]) assert.equal(ses.viewAllowed(view, everyTick), false, view);
  // An item page is Inventory's: Purchasing alone does not open it. Nor Locations.
  assert.equal(ses.viewAllowed("item", can("purchasing")), false);
  assert.equal(ses.viewAllowed("locations", can("purchasing")), false);
  assert.equal(ses.viewAllowed("autobuild", can("purchasing")), false);
  // Products & BOM's tick alone does not open AutoBuild: it is Inventory's.
  assert.equal(ses.viewAllowed("autobuild", can("products")), false);
});

test("an unknown page, a missing session or a half-true permission is a no", () => {
  assert.equal(ses.viewAllowed("nowhere", ADMIN), false);
  assert.equal(ses.viewAllowed("", ADMIN), false);
  // Names every object carries must not read as pages.
  for (const view of ["constructor", "toString", "__proto__", "hasOwnProperty"]) assert.equal(ses.viewAllowed(view, ADMIN), false, view);
  for (const none of [null, undefined, {}]) assert.equal(ses.viewAllowed("inventory", none), false);
  // Only a real true counts.
  for (const v of ["true", 1, "yes", {}]) assert.equal(ses.viewAllowed("inventory", { inventory: v }), false, String(v));
});

test("a bare address lands on Overview for an admin, else on the first page the login has", () => {
  assert.equal(ses.landingRoute(ADMIN), "overview");
  assert.equal(ses.landingRoute(STAFF), "inventory");
  // The order: inventory, purchasing, overview, products, suppliers.
  assert.equal(ses.landingRoute(can("suppliers", "products", "overview", "purchasing", "inventory")), "inventory");
  assert.equal(ses.landingRoute(can("suppliers", "products", "overview", "purchasing")), "purchasing");
  assert.equal(ses.landingRoute(can("suppliers", "products", "overview")), "overview");
  assert.equal(ses.landingRoute(can("suppliers", "products")), "products");
  assert.equal(ses.landingRoute(can("suppliers")), "suppliers");
  // Extras open no page by themselves.
  assert.equal(ses.landingRoute(can("item_edits", "tags", "approve_counts", "approve_moves")), "none");
  assert.equal(ses.landingRoute(can()), "none");
  assert.equal(ses.landingRoute(null), "none");
  assert.equal(ses.landingRoute(undefined), "none");
  // Wherever it lands, the person may open it.
  for (const c of [ADMIN, STAFF, can("purchasing"), can("overview", "suppliers")]) assert.equal(ses.viewAllowed(ses.landingRoute(c), c), true);
});

test("the sidebar shows exactly the pages the login can open", () => {
  const links = ["overview", "inventory", "locations", "autobuild", "products", "suppliers", "purchasing", "counts", "data", "users", "activity"];
  assert.deepEqual(links.filter((r) => ses.navVisible(r, ADMIN)), links);
  assert.deepEqual(links.filter((r) => ses.navVisible(r, STAFF)), ["inventory", "locations", "autobuild"]);
  assert.deepEqual(links.filter((r) => ses.navVisible(r, can("inventory", "purchasing", "tags"))), ["inventory", "locations", "autobuild", "purchasing"]);
  assert.deepEqual(links.filter((r) => ses.navVisible(r, null)), []);
  // dashboard.html has one link per page, and no link the helper doesn't know.
  const routes = [...dashboardHtml.matchAll(/<a href="#\/([a-z]+)" data-route="([a-z]+)">/g)];
  assert.deepEqual(routes.map((m) => m[2]), links);
  for (const [, href, route] of routes) assert.equal(href, route);
});

/* ---------- the idle clock ---------- */

test("idle: a warning in the last minute, signed out at the limit", () => {
  const T0 = 1_800_000_000_000;
  const at = (seconds: number) => ses.idleState(T0 + seconds * 1000, T0, 900);
  assert.deepEqual(at(0), { warn: false, signOut: false, secondsLeft: 900 });
  assert.deepEqual(at(839), { warn: false, signOut: false, secondsLeft: 61 });
  assert.deepEqual(at(840), { warn: true, signOut: false, secondsLeft: 60 });
  assert.deepEqual(at(899), { warn: true, signOut: false, secondsLeft: 1 });
  // Part of a second left is still time left.
  assert.deepEqual(ses.idleState(T0 + 899_500, T0, 900), { warn: true, signOut: false, secondsLeft: 1 });
  // At the limit the warning gives way to the sign-out.
  assert.deepEqual(at(900), { warn: false, signOut: true, secondsLeft: 0 });
  assert.deepEqual(at(5000), { warn: false, signOut: true, secondsLeft: 0 });
  // Moving the mouse during the warning puts the whole limit back.
  assert.deepEqual(ses.idleState(T0 + 870_000, T0 + 869_000, 900), { warn: false, signOut: false, secondsLeft: 899 });
  // A clock set back never signs anyone out early.
  assert.deepEqual(ses.idleState(T0 - 60_000, T0, 900), { warn: false, signOut: false, secondsLeft: 900 });
  assert.equal(ses.IDLE_WARNING_SECONDS, 60);
});

test("idle: no limit means no warning and no sign-out, however long", () => {
  const year = 365 * 24 * 3600 * 1000;
  for (const none of [null, undefined, 0, -5, Number.NaN, "soon"])
    assert.deepEqual(ses.idleState(year, 0, none), { warn: false, signOut: false, secondsLeft: null }, String(none));
});

/* ---------- the sign-in form ---------- */

test("the sign-in form says what is missing, and which box to go to", () => {
  const ok = { name: "Gwen", code: "4821", email: "paul@example.com", password: "correct horse battery" };
  assert.equal(ses.signInProblem("staff", ok), null);
  assert.equal(ses.signInProblem("admin", ok), null);
  assert.deepEqual(ses.signInProblem("staff", { ...ok, name: "   " }), { field: "name", message: "Type your name." });
  assert.deepEqual(ses.signInProblem("staff", { code: "4821" }), { field: "name", message: "Type your name." });
  for (const code of ["", "482", "48210", "48a1", " 4821", "４８２１", null, undefined])
    assert.deepEqual(ses.signInProblem("staff", { ...ok, code }), { field: "code", message: "Your code is 4 digits." }, String(code));
  assert.equal(ses.signInProblem("staff", { name: "Gwen", code: "0000" }), null, "whether a code is a good one is the server's to say");
  assert.deepEqual(ses.signInProblem("admin", { ...ok, email: " " }), { field: "email", message: "Type your email address." });
  assert.deepEqual(ses.signInProblem("admin", { ...ok, password: "" }), { field: "password", message: "Type your password." });
  // A password is taken as typed: spaces may be part of it.
  assert.equal(ses.signInProblem("admin", { email: "paul@example.com", password: "   " }), null);
  // Each form checks only its own two boxes.
  assert.equal(ses.signInProblem("admin", { email: "paul@example.com", password: "x", name: "", code: "" }), null);
  assert.equal(ses.signInProblem("staff", { name: "Gwen", code: "4821", email: "", password: "" }), null);
  assert.deepEqual(ses.signInProblem("staff", undefined), { field: "name", message: "Type your name." });
});

/* ---------- what a 401 means ---------- */

test("a 401 with needsSignIn is a sign-in, wherever it came from", () => {
  const body = { error: "Please sign in.", needsSignIn: true, reason: "idle" };
  for (const url of ["/api/session", "/api/insights/items?q=bolt", "/api/admin/users", "/api/connection/probe", "/auth/status"])
    assert.equal(ses.unauthorisedKind(401, body, url), "sign_in", url);
});

test("a 401 without it from the session or the data routes is an older server, never a sign-in", () => {
  // What 1.19 answers once the key is no longer sent.
  const old = { error: "Dashboard access key required." };
  for (const url of [
    "/api/session",
    "/api/session?reason=idle",
    "/api/session/password",
    "/api/insights/sync/status",
    "/api/insights/items/abc-123?asAt=2026-12-15&windowMonths=6",
    "/api/insights/cart/line",
    // The Users and Activity pages: 1.19 guarded all of /api, so it answers these the same way.
    "/api/admin/users",
    "/api/admin/users/4/secret",
    "/api/admin/activity?person=u%3A3",
  ])
    assert.equal(ses.unauthorisedKind(401, old, url), "old_server", url);
  for (const body of [{}, null, undefined, { needsSignIn: false }, { needsSignIn: "true" }])
    assert.equal(ses.unauthorisedKind(401, body, "/api/insights/overview"), "old_server");
  // The live MYOB routes answer 401 for "no company file connected": neither.
  for (const url of ["/api/connection/probe", "/auth/status", "/api/admin", "/api/administrator", "/api/sessions", "/api/insightsX", "", undefined])
    assert.equal(ses.unauthorisedKind(401, { error: "Not connected to MYOB." }, url), null, String(url));
});

test("only a 401 is either", () => {
  for (const status of [200, 400, 403, 409, 423, 429, 500, 503]) {
    assert.equal(ses.unauthorisedKind(status, { needsSignIn: true }, "/api/session"), null, String(status));
    assert.equal(ses.unauthorisedKind(status, {}, "/api/insights/items"), null, String(status));
  }
});

/* ---------- fetchJson, run from source against a fake server ---------- */

type Sent = { url: string; method: string; headers: Record<string, string> };
type Answer = { status: number; body?: unknown };

/** dashboard.js's own fetchJson, with everything it reaches for replaced by a recorder. */
function harness(answer: Answer, over: { banner?: { refusal: string } | null; csrf?: string } = {}) {
  const sent: Sent[] = [];
  const calls: [string, ...unknown[]][] = [];
  const releaseState = { banner: over.banner ?? null };
  const fakeFetch = async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
    sent.push({ url, method: init.method ?? "GET", headers: init.headers ?? {} });
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => {
        if (answer.body === undefined) throw new SyntaxError("not JSON");
        return answer.body;
      },
    };
  };
  const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  const typed = /^const TYPED_SECRET_POSTS = .*$/m.exec(dashboard);
  assert.ok(typed, "TYPED_SECRET_POSTS not found");
  const fetchJson = new Function(
    "fetch", "releaseState", "UI_VERSION", "unauthorisedKind", "csrfToken", "session", "hooks",
    `${typed[0]}
     const { showSignIn, showGateMessage, showPasswordForm } = hooks;
     // The real ones raise the banner; a refusal's text is then read from it.
     const olderServerAnswered = () => { hooks.olderServerAnswered(); releaseState.banner = { refusal: "changed back" }; };
     const checkRelease = (release) => { hooks.checkRelease(release); releaseState.banner = { refusal: "updated" }; };
     ${fnSource(dashboard, "fetchJson")}
     return fetchJson;`,
  )(fakeFetch, releaseState, "1.20.0", ses.unauthorisedKind, over.csrf ?? "csrf-of-this-session", { user: { email: "paul@example.com" } }, {
    showSignIn: record("showSignIn"),
    showGateMessage: record("showGateMessage"),
    showPasswordForm: record("showPasswordForm"),
    olderServerAnswered: record("olderServerAnswered"),
    checkRelease: record("checkRelease"),
  }) as (url: string, options?: Record<string, unknown>) => Promise<unknown>;
  return { fetchJson, sent, calls };
}

/** The Error a refused fetchJson throws. */
async function refused(run: Promise<unknown>): Promise<Error & { status?: number; body?: unknown; kind?: string | null }> {
  try {
    await run;
  } catch (err) {
    return err as Error;
  }
  assert.fail("expected fetchJson to throw");
}

test("fetchJson: a read carries nothing extra; a write carries the page version and the session's token", async () => {
  const get = harness({ status: 200, body: { items: [] } });
  assert.deepEqual(await get.fetchJson("/api/insights/items"), { items: [] });
  assert.deepEqual(get.sent, [{ url: "/api/insights/items", method: "GET", headers: {} }]);

  for (const method of ["POST", "DELETE", "post"]) {
    const h = harness({ status: 200, body: { ok: true } });
    await h.fetchJson("/api/insights/cart/reset", { method });
    assert.deepEqual(h.sent[0].headers, { "x-ui-version": "1.20.0", "x-csrf-token": "csrf-of-this-session" }, method);
  }
  const withBody = harness({ status: 200, body: {} });
  await withBody.fetchJson("/api/insights/cart/undo", { method: "POST", body: "{}" });
  assert.equal(withBody.sent[0].headers["Content-Type"], "application/json");
  // The poll's own header rides along untouched.
  const idle = harness({ status: 200, body: {} });
  await idle.fetchJson("/api/insights/sync/status", { headers: { "x-idle": "1" } });
  assert.deepEqual(idle.sent[0].headers, { "x-idle": "1" });
  // Before anyone is signed in there is no token to send: the sign-in itself.
  const signIn = harness({ status: 200, body: {} }, { csrf: "" });
  await signIn.fetchJson("/api/session", { method: "POST", body: "{}" });
  assert.deepEqual(signIn.sent[0].headers, { "Content-Type": "application/json", "x-ui-version": "1.20.0" });
  // No request, read or write, carries the old key.
  for (const s of [...get.sent, ...withBody.sent, ...signIn.sent]) assert.ok(!("x-dashboard-key" in s.headers), `${s.method} ${s.url} carried the old key`);
});

test("fetchJson: while the reload banner is up a write is not sent at all; a read still is", async () => {
  const h = harness({ status: 200, body: {} }, { banner: { refusal: "Reload first." } });
  const err = await refused(h.fetchJson("/api/insights/min-stock/abc", { method: "POST", body: "{}" }));
  assert.equal(err.message, "Reload first.");
  assert.deepEqual(h.sent, []);
  await h.fetchJson("/api/insights/items");
  assert.equal(h.sent.length, 1);
});

test("fetchJson: 'please sign in' shows the sign-in screen with the server's reason, and throws", async () => {
  const body = { error: "Please sign in.", needsSignIn: true, reason: "idle" };
  const h = harness({ status: 401, body });
  const err = await refused(h.fetchJson("/api/insights/overview"));
  assert.deepEqual(h.calls, [["showSignIn", "idle"]]);
  assert.equal(err.message, "Please sign in.");
  assert.equal(err.status, 401);
  assert.deepEqual(err.body, body);
  assert.equal(err.kind, "sign_in");
});

test("fetchJson: a 401 from an older server raises the changed-back banner, not the sign-in screen", async () => {
  for (const [url, options] of [
    ["/api/session", {}],
    ["/api/insights/sync/status", { headers: { "x-idle": "1" } }],
    ["/api/insights/cart/reset", { method: "POST" }],
    ["/api/session?reason=switch", { method: "DELETE" }],
  ] as [string, Record<string, unknown>][]) {
    const h = harness({ status: 401, body: { error: "Dashboard access key required." } });
    const err = await refused(h.fetchJson(url, options));
    assert.deepEqual(h.calls, [["olderServerAnswered"]], url);
    assert.equal(err.kind, "old_server");
    // The banner's own words, never the old server's "access key required".
    assert.equal(err.message, "changed back");
  }
});

test("fetchJson: a wrong code or password is a 401 that stays with its form", async () => {
  for (const url of ["/api/session", "/api/session/password"]) {
    const body = { error: "That name and code don't match." };
    const h = harness({ status: 401, body });
    const err = await refused(h.fetchJson(url, { method: "POST", body: "{}" }));
    assert.deepEqual(h.calls, [], `${url}: no screen changes`);
    assert.equal(err.message, "That name and code don't match.");
    assert.equal(err.status, 401);
    assert.equal(err.kind, null);
  }
  // A locked login and a busy server read the same way, with what the form needs.
  const locked = harness({ status: 423, body: { error: "Too many wrong passwords. Try again in 15 minutes.", retryAfterSeconds: 900 } });
  const err = await refused(locked.fetchJson("/api/session", { method: "POST", body: "{}" }));
  assert.equal((err.body as { retryAfterSeconds: number }).retryAfterSeconds, 900);
  assert.deepEqual(locked.calls, []);
  // Asking who is signed in is not typing a secret: there the same 401 is an older server.
  const probe = harness({ status: 401, body: { error: "Dashboard access key required." } });
  assert.equal((await refused(probe.fetchJson("/api/session"))).kind, "old_server");
});

test("fetchJson: the other refusals, each to its own place", async () => {
  // A newer server: the reload banner, and the banner's words.
  const stale = harness({ status: 409, body: { error: "The dashboard is now on version 1.21.", release: { version: "1.21.0" } } });
  assert.equal((await refused(stale.fetchJson("/api/insights/cart/reset", { method: "POST" }))).message, "updated");
  assert.deepEqual(stale.calls, [["checkRelease", { version: "1.21.0" }]]);

  // Someone else signed in on this browser: the page comes down, with Reload.
  const changed = harness({ status: 403, body: { error: "Your session has changed. Reload the page.", reload: true } });
  const reload = await refused(changed.fetchJson("/api/insights/cart/reset", { method: "POST" }));
  assert.deepEqual(changed.calls, [["showGateMessage", "Your session has changed. Reload the page."]]);
  assert.equal(reload.kind, "reload");

  // An admin who must choose a password first.
  const must = harness({ status: 403, body: { error: "Choose your password first.", passwordChangeRequired: true } });
  assert.equal((await refused(must.fetchJson("/api/insights/overview"))).kind, "password");
  assert.deepEqual(must.calls, [["showPasswordForm", true, { email: "paul@example.com" }]]);

  // Not in this login: the server's sentence, for the caller to show. No screen changes.
  const sentence = "Your login doesn't include this. Ask an admin if you need it.";
  const forbidden = harness({ status: 403, body: { error: sentence, forbidden: true } });
  const no = await refused(forbidden.fetchJson("/api/insights/items/abc/tags", { method: "POST", body: "{}" }));
  assert.equal(no.message, sentence);
  assert.equal(no.status, 403);
  assert.deepEqual(forbidden.calls, []);

  // A MYOB-side 401 elsewhere is just its message.
  const myob = harness({ status: 401, body: { error: "Not connected to MYOB." } });
  assert.equal((await refused(myob.fetchJson("/api/connection/probe"))).message, "Not connected to MYOB.");
  assert.deepEqual(myob.calls, []);

  // An answer that is not JSON never reaches the person as markup or a parse error.
  const html = harness({ status: 502 });
  assert.equal((await refused(html.fetchJson("/api/insights/items"))).message, "Request failed (502)");
});

/* ---------- nothing before the session is known ---------- */

test("dashboard.js: nothing is drawn or fetched until the session is known", () => {
  const boot = dashboard.search(/^route\(\);$/m);
  assert.ok(boot > 0, "dashboard.js has no top-level route() call");
  // route() and the poll are still called at boot, and both stand down first thing.
  assert.match(dashboard.slice(boot), /^route\(\);\npollSyncChip\(\);\nsetInterval\(everyMinute, 60_000\);\nstartSession\(\);$/m);
  assert.match(fnSource(dashboard, "route"), /^function route\(\) \{\n(?:  \/\/.*\n)*  if \(!session\) return;\n/);
  assert.match(fnSource(dashboard, "pollSyncChip"), /^async function pollSyncChip\(\) \{\n  if \(!session\) return;\n/);
  // Both run while the module is still loading, so what they read must exist by then.
  for (const name of ["session", "csrfToken", "gateShows", "signInKind", "activity"]) {
    const at = dashboard.search(new RegExp(`^(?:let|const) ${name}\\b`, "m"));
    assert.ok(at >= 0 && at < boot, `${name} must be declared before the first route() call`);
  }
  assert.match(dashboard, /^let session = null;$/m);
  // The session is set in one place, and cleared in one.
  assert.deepEqual([...dashboard.matchAll(/^\s*session = (.+);$/gm)].map((m) => m[1]).sort(), ["body", "null"]);
  assert.match(fnSource(dashboard, "openPage"), /session = body;/);
  assert.match(fnSource(dashboard, "lockPage"), /session = null;/);
  // startSession asks who is signed in; only its answer opens the page.
  const start = fnSource(dashboard, "startSession");
  assert.match(start, /await fetchJson\("\/api\/session"[,)]/);
  assert.equal((dashboard.match(/\bopenPage\(/g) ?? []).length, 2, "openPage is defined once and called once, by startSession");
  assert.match(start, /openPage\(body\);/);
  // An admin who must choose a password gets that form, not the page.
  assert.ok(start.indexOf("body.mustChangePassword") < start.indexOf("openPage(body)"), "the page opens before the must-choose-a-password check");
});

test("dashboard.js: a page the login doesn't include is refused before anything is asked for", () => {
  const route = fnSource(dashboard, "route");
  const refusedAt = route.indexOf("if (!viewAllowed(view, session.can) || !views[view]) {");
  assert.ok(refusedAt > 0, "route() checks the page against the login");
  // Before the view's state is read from the address and before it renders.
  assert.ok(refusedAt < route.indexOf('if (view === "inventory") applyInventoryQuery(query);'), "the address is read into Inventory before the page is checked against the login");
  assert.ok(refusedAt < route.indexOf("views[view]()"), "the page is drawn before it is checked against the login");
  assert.match(route.slice(refusedAt), /^.*\n    if \(bar\) bar\.hidden = true;\n    main\.innerHTML = noPageHtml\(\);\n    return;\n  \}/);
  // No Overview fallback any more: an unknown address gets the notice too.
  assert.doesNotMatch(route, /\|\| renderOverview/);
  // A bare address opens the login's own landing page.
  assert.match(route, /\|\| landingRoute\(session\.can\);/);
  const notice = fnSource(dashboard, "noPageHtml");
  assert.match(notice, /Your login doesn't include this page\./);
  assert.match(notice, /No pages are turned on for your login yet\. Ask an admin\./);
  assert.doesNotMatch(notice, /fetchJson/);
  // Only an admin is pointed at Data & Sync when a page fails to load.
  assert.match(route, /userCan\("admin"\)\s*\? `\s*<p class="muted">If no data has been synced yet, open <a href="#\/data">/);
  // Users and Activity are drawn by their own modules, with what the design gives them.
  assert.match(route, /users: async \(\) => renderUsersPage\(main, adminPageDeps\(\)\),/);
  assert.match(route, /activity: async \(\) => renderActivityPage\(main, adminPageDeps\(\)\),/);
  assert.match(fnSource(dashboard, "adminPageDeps"), /return \{ fetchJson, esc, session, toast: showToast, openModal, closeModal \};/);
  assert.match(dashboard, /^import \{ renderUsersPage \} from "\.\/users\.js";$/m);
  assert.match(dashboard, /^import \{ renderActivityPage \} from "\.\/activity\.js";$/m);
});

test("dashboard.js: edit controls and admin exports are drawn only for a login that has them", () => {
  // Item page: tags, suppliers, kit form.
  assert.match(fnSource(dashboard, "renderItemTags"), /const mayEdit = userCan\("tags"\);/);
  assert.match(fnSource(dashboard, "renderItemTags"), /draw\(\[\.\.\.tags\]\);\n  if \(!mayEdit \|\| !input \|\| !add\) return;/);
  assert.match(fnSource(dashboard, "renderItem"), /userCan\("tags"\)\s*\? `<div class="form-row">\s*<input type="text" id="item-tag-new"/);
  assert.match(fnSource(dashboard, "drawItemKit"), /userCan\("item_edits"\)\s*\? `<div class="kit-forms">/);
  // The two links into Purchasing, only for a login with Purchasing.
  const item = fnSource(dashboard, "renderItem");
  assert.equal((item.match(/#\/purchasing\/minimums/g) ?? []).length, 2);
  assert.equal((item.match(/userCan\("purchasing"\)\s*\? [`']<a href="#\/purchasing\/minimums/g) ?? []).length, 2);
  // Order list: the way to the item page's supplier list.
  const cell = fnSource(dashboard, "byItemSupplierHtml");
  assert.match(cell, /const offerAdd = s\.single && userCan\("inventory"\) && userCan\("item_edits"\);/);
  assert.equal((cell.match(/Add a supplier on the item page →/g) ?? []).length, 2);
  assert.equal((cell.match(/offerAdd\s*\? [`']/g) ?? []).length, 2);
  // The two admin-only exports, and the first sync.
  assert.match(fnSource(dashboard, "renderInventory"), /if \(head && userCan\("admin"\)\) \{/);
  assert.match(fnSource(dashboard, "renderMinStockReview"), /userCan\("admin"\)\s*\? `<div class="head-actions">\s*<a class="btn" id="min-export"/);
  assert.match(fnSource(dashboard, "renderOverview"), /const maySync = userCan\("admin"\);/);
  // With nobody signed in, nobody can do anything.
  const userCan = new Function("session", `${fnSource(dashboard, "userCan")}; return userCan;`);
  assert.equal(userCan(null)("inventory"), false);
  assert.equal(userCan({ can: STAFF })("inventory"), true);
  assert.equal(userCan({ can: STAFF })("tags"), false);
  assert.equal(userCan({ can: { tags: "yes" } })("tags"), false);
});

/** The item page's Suppliers panel as dashboard.js draws it, for a login with or without item edits. */
async function suppliersPanel(mayEdit: boolean, item: Record<string, unknown> = {}) {
  const panel = { dataset: {} as Record<string, string>, innerHTML: "" };
  const wired: unknown[][] = [];
  const asked: string[] = [];
  const esc = (v: unknown) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const data = {
    item: { ruled_no_supplier: false, primary_supplier_name: "HANOVA", ...item },
    assigned: [
      { supplier_uid: "S1", supplier_name: "HANOVA", is_preferred: true, supplier_item_number: "HX-16" },
      { supplier_uid: "S2", supplier_name: "TONG MING", is_preferred: false, supplier_item_number: null },
    ],
    history: [{ supplier_uid: "S3", supplier_name: "ANZOR", bills: 2, qty: 400, last_unit_price: 1.5, last_date: "2026-10-12", already_assigned: false }],
  };
  const load = new Function(
    "document", "fetchJson", "userCan", "wireItemSupplierPanel", "esc", "dateFmt", "regionChip", "qty", "price",
    `${fnSource(dashboard, "loadItemSuppliers")}; return loadItemSuppliers;`,
  )(
    { getElementById: () => panel },
    async (url: string) => (asked.push(url), data),
    (permission: string) => mayEdit && permission === "item_edits",
    (...args: unknown[]) => void wired.push(args),
    esc, String, () => "", String, String,
  ) as (uid: string) => Promise<void>;
  await load("item-1");
  return { html: panel.innerHTML, wired, asked };
}

test("the item page's Suppliers panel: the same list for everyone, something to press only with item edits", async () => {
  const CONTROLS = ["<button", "<input", "isup-ref", "isup-prefer", "isup-remove", "isup-rule-none", "isup-search", "isup-list", "isup-quick", "isup-unrule"];
  const viewer = await suppliersPanel(false);
  for (const control of CONTROLS) assert.ok(!viewer.html.includes(control), `a login without item edits is shown ${control}`);
  // Nothing is wired, so the supplier picker never asks for /supplier-options.
  assert.deepEqual(viewer.wired, []);
  assert.deepEqual(viewer.asked, ["/api/insights/items/item-1/suppliers"]);
  assert.equal((dashboard.match(/\/api\/insights\/supplier-options/g) ?? []).length, 1);
  assert.match(fnSource(dashboard, "wireSupplierPicker"), /\/api\/insights\/supplier-options/);
  // What it is for stays: who supplies it, which is preferred, their reference, who has billed it.
  for (const shown of ["HANOVA", "TONG MING", '<span class="badge ok">Preferred</span>', "HX-16", "ANZOR", "Suppliers who have actually billed this item"])
    assert.ok(viewer.html.includes(shown), shown);
  assert.ok(!viewer.html.includes("Add with one click"), "a login without item edits is offered Add with one click");
  assert.ok(!viewer.html.includes("Add a supplier"), "a login without item edits is offered Add a supplier");
  // The two tables lose their button column, heading and cells alike.
  const cells = (html: string, row: RegExp) => (row.exec(html)?.[0].match(/<t[hd]\b/g) ?? []).length;
  assert.equal(cells(viewer.html, /<thead><tr><th>Supplier<\/th><th>Region<\/th><th>Their item no[\s\S]*?<\/tr>/), 4);
  assert.equal(cells(viewer.html, /<tr data-supplier="S2">[\s\S]*?<\/tr>/), 4);
  assert.equal(cells(viewer.html, /<thead><tr><th>Supplier<\/th><th>Region<\/th><th class="num">Bills[\s\S]*?<\/tr>/), 6);

  const editor = await suppliersPanel(true);
  for (const control of CONTROLS.filter((c) => c !== "isup-unrule")) assert.ok(editor.html.includes(control), `${control} is missing for a login with item edits`);
  assert.equal(editor.wired.length, 1);
  assert.equal(cells(editor.html, /<tr data-supplier="S2">[\s\S]*?<\/tr>/), 5);
  assert.equal(cells(editor.html, /<thead><tr><th>Supplier<\/th><th>Region<\/th><th class="num">Bills[\s\S]*?<\/tr>/), 7);

  // A ruling: everyone reads it; only an editor can undo it, and nobody is offered a second one.
  const ruling = { ruled_no_supplier: true, no_supplier_set_at: "2026-11-02", prior_preferred_name: "HANOVA" };
  const ruledViewer = await suppliersPanel(false, ruling);
  assert.ok(ruledViewer.html.includes("Allied have marked this item as having no supplier"), "the ruling is not shown to a login without item edits");
  for (const control of CONTROLS) assert.ok(!ruledViewer.html.includes(control), control);
  assert.ok(!ruledViewer.html.includes("Undo"), "a login without item edits is offered Undo");
  const ruledEditor = await suppliersPanel(true, ruling);
  assert.ok(ruledEditor.html.includes('id="isup-unrule"'), "a login with item edits has no Undo button");
  assert.ok(ruledEditor.html.includes("Undo makes <strong>HANOVA</strong> preferred again."), "the Undo line does not name the supplier it brings back");
  assert.ok(!ruledEditor.html.includes("isup-rule-none"), "a second ruling is offered on an item already ruled");
});

/* ---------- the shared key is gone ---------- */

test("neither page sends, stores or reads the shared key, or puts a key in an address", () => {
  for (const [name, src] of [["dashboard.js", dashboard], ["app.js", app]] as const) {
    assert.doesNotMatch(src, /x-dashboard-key/i, name);
    assert.doesNotMatch(src, /key=/, `${name} builds a key= address`);
    assert.doesNotMatch(src, /\b(accessKey|saveKey|withKey|promptForKey|memoryKey)\b/, name);
    assert.doesNotMatch(src, /window\.prompt|\bprompt\(/, name);
    // 1.19's key stays in the browser untouched: a rollback to 1.19 needs it.
    assert.doesNotMatch(src, /(getItem|setItem|removeItem)\(\s*["'`]afDashboardKey/, name);
    assert.doesNotMatch(src, /localStorage\.clear\(/, name);
    // An old bookmark's ?key is taken out of the address and never read.
    assert.match(src, /pageAddress\.searchParams\.delete\("key"\);/, name);
    assert.doesNotMatch(src, /searchParams\.get\("key"\)|\.get\("key"\)/, name);
  }
  assert.doesNotMatch(dashboardHtml, /key-overlay|key-form|key-input|access key/i);
  assert.doesNotMatch(indexHtml, /access key/i);
  // The five exports are plain links: the session cookie goes with them.
  for (const name of ["exportPositionUrl", "inventoryCsvUrl", "suppliersCsvUrl", "cartExportUrl", "minStockCsvUrl"]) {
    const body = fnSource(dashboard, name);
    assert.match(body, /\/api\/insights\/[a-z-]+\.csv/, name);
    assert.doesNotMatch(body, /\bkey\b/, name);
  }
});

test("no write names who made it: the server knows from the session", () => {
  for (const [name, src] of [["dashboard.js", dashboard], ["app.js", app]] as const)
    assert.doesNotMatch(src, /\b(setBy|decidedBy|enteredBy|confirmedBy)\s*:/, name);
  // The five writes that used to carry one still send the rest of their body.
  assert.match(dashboard, /body: JSON\.stringify\(\{ ruled \}\),/);
  assert.match(dashboard, /\.\.\.\(form \? \{ body: JSON\.stringify\(\{ form \}\) \} : \{\}\),/);
  assert.match(dashboard, /body: JSON\.stringify\(\{ isStocktake \}\),/);
  assert.match(fnSource(dashboard, "wireCountForm"), /note: document\.getElementById\("count-note"\)\.value \|\| null,\n        \}\),/);
  assert.match(fnSource(dashboard, "wireBulkCounts"), /countDate: document\.getElementById\("count-bulk-date"\)\.value,\n        dryRun,/);
  // What the kit panel shows back is the server's record, still read.
  assert.match(dashboard, /d\.form\.decidedBy \? ` \(\$\{esc\(d\.form\.decidedBy\)\}\)` : ""/);
  // Stock counts says it writes straight to the figure, and no longer asks who counted.
  const counts = fnSource(dashboard, "renderCounts");
  assert.match(counts, /Direct entry: a count recorded here changes the stock figure at once, with no review\./);
  assert.doesNotMatch(counts, /Counted by/);
});

/* ---------- signing out, idle and the other tabs ---------- */

test("dashboard.js: the poll tells the server when nobody is at the desk", () => {
  const poll = fnSource(dashboard, "pollSyncChip");
  // "Nobody" means nobody in this tab, nor in another tab or the Connection console (afLastInput), since the last poll that got through.
  assert.match(poll, /const elsewhere = Math\.max\(activity\.lastSharedAt, Number\(readStored\("afLastInput"\)\) \|\| 0\);\n/);
  assert.match(poll, /const lastInput = Math\.max\(activity\.lastInputAt, elsewhere <= sentAt \? elsewhere : 0\);\n\s*const quiet = lastInput <= activity\.lastPollAt;\n/);
  assert.match(poll, /fetchJson\("\/api\/insights\/sync\/status", quiet \? \{ headers: \{ "x-idle": "1" \} \} : \{\}\)/);
  // Only three requests send it, and none of them is a click: the poll, the
  // "is the server older" check behind a refused sign-in, and the look at who
  // is signed in after this browser signed someone out for idleness.
  assert.equal((dashboard.match(/"x-idle"/g) ?? []).length, 3);
  assert.match(fnSource(dashboard, "serverIsOlder"), /await fetchJson\("\/api\/session", \{ headers: \{ "x-idle": "1" \} \}\);/);
  assert.match(fnSource(dashboard, "startSession"), /"x-idle": "1"/);
});

test("dashboard.js: a change of person reloads every tab and leaves nothing of the last one", () => {
  // Sign-in and every sign-out end in sessionChanged: the cross-tab signal, then a full reload.
  assert.match(fnSource(dashboard, "sessionChanged"), /writeStored\("afSessionChange", Date\.now\(\)\);\n  location\.reload\(\);/);
  for (const name of ["signedIn", "switchUser", "idleSignOut"]) assert.match(fnSource(dashboard, name), /sessionChanged\(\);/, name);
  assert.match(dashboard, /if \(e\.key === "afSessionChange"\) \{\n    lockPage\(\);\n    showGate\("wait"\);\n    location\.reload\(\);\n    return;\n  \}/, "the storage listener reloads without taking the page down first");
  // A page the browser brings back as it was left (Back) starts again too.
  assert.match(dashboard, /window\.addEventListener\("pageshow", \(e\) => \{\n  if \(!e\.persisted\) return;\n(?:  \/\/.*\n)*  lockPage\(\);\n  showGate\("wait"\);\n  location\.reload\(\);\n\}\);/);
  // A different person: the last one's view settings go; the same person keeps them.
  const signedIn = fnSource(dashboard, "signedIn");
  assert.match(
    signedIn,
    /if \(last !== null && id !== last\) \{\n    for \(const key of \["afWindowMonths", "afCoverUnit", "afMinWindow"\]\) forgetStored\(key\);\n  \}\n  writeStored\("afLastUser", id\);/,
  );
  // The address is not the sign-in's to drop: after the reload keepOwnAddress decides, by whose page the tab last showed.
  assert.doesNotMatch(signedIn, /history\.|replaceState|location\./, "signedIn rewrites the address");
  assert.match(fnSource(dashboard, "keepOwnAddress"), /if \(last !== null && last !== id\) history\.replaceState\(\{\}, "", location\.pathname\);/);
  const open = fnSource(dashboard, "openPage");
  const settled = open.indexOf("keepOwnAddress(String(body.user.id));");
  assert.ok(settled > 0 && settled < open.indexOf("route();"), "the page is drawn before the address is settled");
  // The as-at date never outlives a sign-out, whoever ended the session.
  for (const name of ["switchUser", "idleSignOut", "showSignIn"]) assert.match(fnSource(dashboard, name), /forgetStored\("afAsAt"\);/, name);
  // Sign-out goes straight to the server: the reload banner must not hold it back.
  const end = fnSource(dashboard, "endSession");
  assert.match(end, /await fetch\(`\/api\/session\?reason=\$\{reason\}`, \{\n      method: "DELETE",/);
  assert.match(end, /"x-csrf-token": csrfToken/);
  assert.doesNotMatch(end, /fetchJson|releaseState/);
  assert.match(fnSource(dashboard, "switchUser"), /endSession\("switch"\)/);
  assert.match(fnSource(dashboard, "idleSignOut"), /endSession\("idle"\)/);
  // The page comes off the screen with everything that sat above it.
  const lock = fnSource(dashboard, "lockPage");
  for (const step of ['main.innerHTML = "";', "closeDrawer();", "closeModal();", 'document.querySelector(".toast")?.remove();', 'document.body.classList.add("signed-out");'])
    assert.ok(lock.includes(step), step);
  // The sign-in screen is shown once: a second 401 must not take the cursor.
  assert.match(fnSource(dashboard, "showSignIn"), /^function showSignIn\(reason\) \{\n  if \(gateShows === "signin"\) return;\n/);
  // An older server never gets the sign-in screen; the banner is the designed one.
  assert.match(fnSource(dashboard, "olderServerAnswered"), /releaseState\.banner = releaseBanner\(null, \{ seenRelease: true \}\);/);
  assert.match(fnSource(dashboard, "everyMinute"), /if \(releaseState\.olderServer\) await startSession\(\);\n  pollSyncChip\(\);/);
});

/* ---------- the sign-in screen ---------- */

/** The opening tag of the element with this id. */
function tag(html: string, id: string): string {
  const m = new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`).exec(html);
  assert.ok(m, `no element #${id}`);
  return m[0].replace(/\s+/g, " ");
}

test("dashboard.html: the sign-in screen is up from the first paint, and the page is not", () => {
  assert.match(dashboardHtml, /<body class="signed-out">/);
  assert.doesNotMatch(tag(dashboardHtml, "gate"), /hidden/);
  for (const id of ["signin-form", "password-form", "gate-message", "signin-admin", "side-user", "console-link", "idle-banner", "session-note"])
    assert.match(tag(dashboardHtml, id), / hidden\b/, id);
  // Opaque, and above the drawers and modals (60) and the toast (70).
  assert.match(css, /^body\.signed-out \.app \{ display: none; \}$/m);
  const gate = /^\.gate \{\n([^}]*)\}/m.exec(css)?.[1] ?? "";
  assert.match(gate, /position: fixed;\n\s*inset: 0;/);
  assert.match(gate, /background: var\(--paper\);/);
  assert.ok(Number(/z-index: (\d+);/.exec(gate)?.[1]) > 70, "the gate is not above the toast (70)");
  for (const z of [...css.matchAll(/z-index: (\d+)/g)].map((m) => Number(m[1]))) assert.ok(z <= 80, "nothing sits above the gate");
  assert.match(dashboardHtml, /<link rel="stylesheet" href="\/admin\.css" \/>/);
});

test("dashboard.html: the code box is not one a browser saves, and 30 days starts unticked", () => {
  const code = tag(dashboardHtml, "signin-code");
  for (const attr of ['type="text"', 'inputmode="numeric"', 'maxlength="4"', 'autocomplete="off"']) assert.ok(code.includes(attr), attr);
  assert.match(css, /\.gate-code \{[^}]*-webkit-text-security: disc;/);
  const name = tag(dashboardHtml, "signin-name");
  for (const attr of ['type="text"', 'maxlength="40"', 'autocomplete="off"']) assert.ok(name.includes(attr), attr);
  const password = tag(dashboardHtml, "signin-password");
  for (const attr of ['type="password"', 'autocomplete="current-password"', 'maxlength="200"']) assert.ok(password.includes(attr), attr);
  assert.ok(tag(dashboardHtml, "signin-email").includes('maxlength="200"'), "the email box has no maxlength of 200");
  assert.doesNotMatch(tag(dashboardHtml, "signin-remember"), /checked/);
  // The words people are told.
  for (const text of [
    "Your name",
    "4-digit code",
    "Five wrong codes lock a login until an admin unlocks it.",
    "No login yet? Ask an admin.",
    "Admin sign-in",
    "Keep me signed in on this computer for 30 days",
    "Only tick this on your own computer.",
    "Choose your password",
    "You'll be signed out in a minute. Move the mouse to stay signed in.",
  ])
    assert.ok(dashboardHtml.includes(text), text);
  assert.ok(dashboard.includes('idle: "Signed out after 15 minutes without activity.",'), "the idle sign-out sentence changed");
  assert.ok(
    dashboard.includes("been tried on your login from another computer, or on this one more than ten minutes ago. If that wasn't you, tell an admin."),
    "the wrong-codes sentence changed",
  );
  // Enter submits: both forms are forms, each with a submit button.
  assert.match(tag(dashboardHtml, "signin-form"), /^<form /);
  assert.match(tag(dashboardHtml, "signin-submit"), /type="submit"/);
  assert.match(tag(dashboardHtml, "password-form"), /^<form /);
  assert.match(tag(dashboardHtml, "password-submit"), /type="submit"/);
});

/* ---------- the Connection console ---------- */

test("Connection console: nothing to press until an admin's session has answered", () => {
  assert.match(indexHtml, /<div class="hero-actions" id="actions"><\/div>/);
  assert.doesNotMatch(indexHtml, /\/auth\/login/);
  const start = fnSource(app, "start");
  assert.match(start, /await fetch\("\/api\/session"\)/);
  // Not signed in, not an admin, or a password still to choose: off to the dashboard.
  assert.match(start, /if \(res\.status === 401 \|\| \(res\.ok && \(session\.can\?\.admin !== true \|\| session\.mustChangePassword\)\)\) \{\n    location\.replace\("\/dashboard"\);\n    return;\n  \}/);
  // Anything else is said, not redirected; only then is the connection asked about.
  assert.ok(start.indexOf("if (!res.ok) {") > start.indexOf('location.replace("/dashboard")'), "another refusal is handled before the send to the dashboard");
  assert.ok(start.indexOf("await loadStatus();") > start.indexOf("if (!res.ok) {"), "the connection is asked about before the session has answered");
  assert.equal((app.match(/\bloadStatus\(\)/g) ?? []).length, 2, "loadStatus is defined once and called once, by start()");
  // The buttons are drawn by renderActions, which only loadStatus calls.
  assert.equal((app.match(/\brenderActions\(/g) ?? []).length, 3);
  for (const call of app.matchAll(/^.*\brenderActions\((?:false|connections\.length > 0)\);$/gm))
    assert.ok(fnSource(app, "loadStatus").includes(call[0]), `renderActions is called outside loadStatus: ${call[0].trim()}`);
  assert.match(app, /connect\.href = "\/auth\/login";/);
});

test("Connection console: Disconnect asks first and carries the session's token", () => {
  const actions = fnSource(app, "renderActions");
  const ask = actions.indexOf("!confirm(");
  const send = actions.indexOf('await fetchJson("/auth/logout", { method: "POST" });');
  assert.ok(ask > 0 && send > ask, "confirm() comes before the POST");
  const fetchJson = fnSource(app, "fetchJson");
  assert.match(fetchJson, /if \(isWrite && csrfToken\) headers\["x-csrf-token"\] = csrfToken;/);
  assert.match(fnSource(app, "start"), /csrfToken = session\.csrf \?\? "";/);
  // A session that ended goes to the dashboard to sign in; "MYOB not connected" (a 401 too) is just its message.
  assert.match(fetchJson, /if \(res\.status === 401 && data\.needsSignIn\) \{\n\s*\/\/.*\n\s*location\.replace\("\/dashboard"\);/);
  assert.match(fetchJson, /throw new Error\(data\.error \|\| `Request failed \(\$\{res\.status\}\)`\);/);
});

/* ---------- the session code, run from source against a pretend page ---------- */

/*
 * Everything in dashboard.js from fetchJson to startSession, exactly as the
 * file has it, run against a page made of plain objects: the elements
 * dashboard.html ships (hidden or not, as it ships them), a storage that is
 * two Maps, a clock and timers the test moves by hand, and a server that
 * answers what the test says, or never answers at all.
 *
 * What these pin is order and outcome, which reading the source cannot: that
 * the last person's page is off the screen before the server is asked
 * anything, that a request which never answers changes nothing about that,
 * and what the next person finds in the page afterwards.
 */

type Reply = { status: number; body?: unknown } | "hang" | "fail";
type Listener = (event: Record<string, unknown>) => unknown;

class FakeEl {
  hidden: boolean;
  textContent = "";
  innerHTML = "";
  value = "";
  checked = false;
  disabled = false;
  title = "";
  href = "";
  type = "";
  className = "";
  dataset: Record<string, string> = {};
  children: FakeEl[] = [];
  listeners: Record<string, Listener[]> = {};
  private classes = new Set<string>();
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => void (on ?? !this.classes.has(c) ? this.classes.add(c) : this.classes.delete(c)),
  };
  constructor(readonly id: string, hidden: boolean, private readonly page: { focused: string; fields: Record<string, string[]>; el: (id: string) => FakeEl | null; links: FakeEl[] }) {
    this.hidden = hidden;
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  /** Run this element's listeners, as the browser would for a real event. */
  async fire(type: string, event: Record<string, unknown> = {}) {
    for (const fn of this.listeners[type] ?? []) await fn({ preventDefault() {}, currentTarget: this, target: this, ...event });
  }
  focus() {
    this.page.focused = this.id;
  }
  /** A form's reset: every box in it back to how the page shipped it (empty, unticked). */
  reset() {
    for (const id of this.page.fields[this.id] ?? []) {
      const box = this.page.el(id)!;
      box.value = "";
      box.checked = false;
    }
  }
  querySelectorAll() {
    return this.id === "nav" ? this.page.links : [];
  }
  appendChild(child: FakeEl) {
    this.children.push(child);
    return child;
  }
  remove() {}
  /** How many times the page asked for this to be brought into view. */
  scrolledTo = 0;
  scrollIntoView() {
    this.scrolledTo++;
  }
}

/** The elements of one of the two pages, by id, as its HTML ships them. */
function fakeElements(html: string) {
  const shipped = new Map<string, boolean>();
  for (const m of html.matchAll(/<[a-z0-9]+\b[^>]*\bid="([^"]+)"[^>]*>/g)) shipped.set(m[1], / hidden\b/.test(m[0]));
  // Which boxes belong to which form, so reset() empties the right ones.
  const fields: Record<string, string[]> = {};
  for (const form of html.matchAll(/<form\b[^>]*\bid="([^"]+)"[\s\S]*?<\/form>/g))
    fields[form[1]] = [...form[0].matchAll(/<input\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  const made = new Map<string, FakeEl>();
  const page = {
    focused: "",
    fields,
    links: [] as FakeEl[],
    /** Null for an id the HTML doesn't have, as the browser answers. */
    el(id: string): FakeEl | null {
      if (!shipped.has(id)) return null;
      if (!made.has(id)) made.set(id, new FakeEl(id, shipped.get(id)!, page));
      return made.get(id)!;
    },
  };
  page.links = [...html.matchAll(/<a href="#\/[a-z]+" data-route="([a-z]+)">/g)].map((m) => {
    const a = new FakeEl(`nav-${m[1]}`, false, page);
    a.dataset.route = m[1];
    return a;
  });
  return page;
}

/** localStorage or sessionStorage, as a Map the test can read. */
function fakeStorage(start: Record<string, string> = {}) {
  const kept = new Map(Object.entries(start));
  return {
    kept,
    getItem: (k: string) => (kept.has(k) ? kept.get(k)! : null),
    setItem: (k: string, v: unknown) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
  };
}

/** What outlives a reload: the two storages and the address. One of these is one browser tab. */
function fakeTab(over: { local?: Record<string, string>; tab?: Record<string, string>; hash?: string } = {}) {
  return {
    local: fakeStorage(over.local),
    session: fakeStorage(over.tab),
    address: { pathname: "/dashboard", search: "", hash: over.hash ?? "" },
    clock: { now: 1_800_000_000_000 },
  };
}

/** What GET /api/session answers for someone signed in. No idle limit (null) is an admin who ticked 30 days. */
type SessionBody = {
  user: { id: number; name: string; role: string; email: string | null };
  can: Can;
  csrf: string;
  idleSeconds: number | null;
  mustChangePassword: boolean;
  expiresAt: string;
  wrongCodes: number;
};
const GWEN: SessionBody = { user: { id: 3, name: "Gwen", role: "staff", email: null }, can: STAFF, csrf: "gwens-token", idleSeconds: 900, mustChangePassword: false, expiresAt: "2026-12-16T00:00:00.000Z", wrongCodes: 0 };
const NOEL: SessionBody = { ...GWEN, user: { id: 7, name: "Noel", role: "warehouse", email: null }, csrf: "noels-token" };
const PAUL: SessionBody = { ...GWEN, user: { id: 1, name: "Paul", role: "admin", email: "paul@allied.example" }, can: ADMIN, csrf: "pauls-token" };
const PLEASE_SIGN_IN = (reason = "none"): Reply => ({ status: 401, body: { error: "Please sign in.", needsSignIn: true, reason } });

const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `dashboard.js no longer has "${from}" followed by "${to}"`);
  return src.slice(a, b);
};

/**
 * One load of the dashboard in a tab: dashboard.js's session code, evaluated
 * fresh, as a page load does. `answer` is the server. A second load of the
 * same `tab` is that tab after a reload.
 */
function loadPage(tab: ReturnType<typeof fakeTab>, answer: (method: string, url: string, headers: Record<string, string>) => Reply) {
  const page = fakeElements(dashboardHtml);
  const sent: Sent[] = [];
  const log: string[] = [];
  const timers: { id: number; fn: () => void; ms: number; every: boolean }[] = [];
  let nextTimer = 1;
  // A browser's own alert stops everything in the page until someone presses OK: no timer runs behind it.
  let dialogUp = false;
  const body = new FakeEl("body", false, page);
  body.classList.add("signed-out");
  const windowListeners: Record<string, Listener[]> = {};
  const documentListeners: Record<string, Listener[]> = {};
  const releaseState: { banner: { text: string; refusal: string } | null; olderServer: boolean } = { banner: null, olderServer: false };

  const env = {
    document: {
      body,
      visibilityState: "visible",
      getElementById: (id: string) => page.el(id),
      querySelector: () => null,
      addEventListener: (type: string, fn: Listener) => void (documentListeners[type] ??= []).push(fn),
    },
    window: {
      addEventListener: (type: string, fn: Listener) => void (windowListeners[type] ??= []).push(fn),
      removeEventListener: (type: string, fn: Listener) => void (windowListeners[type] = (windowListeners[type] ?? []).filter((f) => f !== fn)),
    },
    location: {
      get pathname() { return tab.address.pathname; },
      get hash() { return tab.address.hash; },
      get search() { return tab.address.search; },
      // What was on the screen at the moment the tab asked to start again.
      reload: () => void log.push(`reload (${body.classList.contains("signed-out") ? "page off the screen" : "PAGE STILL SHOWING"})`),
    },
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        const [path, hash = ""] = url.split("#");
        const [pathname, search = ""] = path.split("?");
        Object.assign(tab.address, { pathname, search: search && `?${search}`, hash: hash && `#${hash}` });
        log.push(`address -> ${url}`);
      },
    },
    localStorage: tab.local,
    sessionStorage: tab.session,
    fetch: (url: string, init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      sent.push({ url, method, headers: init.headers ?? {} });
      log.push(`${method} ${url} (${body.classList.contains("signed-out") ? "page off the screen" : "PAGE STILL SHOWING"})`);
      const reply = answer(method, url, init.headers ?? {});
      if (reply === "fail") return Promise.reject(new TypeError("Failed to fetch"));
      // Sent, and nothing ever comes back. Only giving up on it ends the wait.
      if (reply === "hang")
        return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("The request was given up on.", "AbortError"))));
      return Promise.resolve({ ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body ?? {} });
    },
    setInterval: (fn: () => void, ms: number) => (timers.push({ id: nextTimer, fn, ms, every: true }), nextTimer++),
    setTimeout: (fn: () => void, ms: number) => (timers.push({ id: nextTimer, fn, ms, every: false }), nextTimer++),
    clearInterval: (id: number) => void timers.splice(0, timers.length, ...timers.filter((t) => t.id !== id)),
    clearTimeout: (id: number) => void timers.splice(0, timers.length, ...timers.filter((t) => t.id !== id)),
    alert: (text: string) => {
      log.push(`alert: ${text}`);
      dialogUp = true;
    },
    Date: { now: () => tab.clock.now },
    AbortController,
    UI_VERSION: "1.20.0",
    releaseState,
    ses,
    hooks: {
      route: () => void log.push(`route ${tab.address.hash || "(bare address)"}`),
      pollSyncChip: () => void log.push("poll"),
      showToast: (text: string) => void log.push(`toast: ${text}`),
      olderServerAnswered: () => {
        releaseState.olderServer = true;
        releaseState.banner = { text: "The dashboard was changed back to an earlier version. Reload.", refusal: "changed back" };
      },
      olderServerGone: () => {
        releaseState.olderServer = false;
        releaseState.banner = null;
      },
      checkRelease: () => {},
    },
  };

  const shell = new Function(
    "env",
    `const { document, window, location, history, localStorage, sessionStorage, fetch, setInterval, setTimeout, clearInterval, clearTimeout, alert, Date, AbortController, UI_VERSION, releaseState } = env;
     const { idleState, landingRoute, navVisible, signInProblem, unauthorisedKind, viewAllowed } = env.ses;
     const { route, pollSyncChip, showToast, olderServerAnswered, olderServerGone, checkRelease } = env.hooks;
     let session = null;
     let csrfToken = "";
     let gateShows = "wait";
     let signInKind = "staff";
     const activity = { lastInputAt: 0, lastSharedAt: 0, lastStoredAt: 0, lastPollAt: 0, timer: null, changeSeen: null };
     const main = document.getElementById("main");
     const nav = document.getElementById("nav");
     const gate = document.getElementById("gate");
     const signInForm = document.getElementById("signin-form");
     const passwordForm = document.getElementById("password-form");
     const helpDrawer = document.getElementById("help-drawer");
     ${fnSource(dashboard, "userCan")}
     ${fnSource(dashboard, "closeDrawer")}
     ${fnSource(dashboard, "closeModal")}
     ${between(dashboard, "/* ---------- data access ---------- */", "/* ---------- help drawer ---------- */")}
     return {
       get session() { return session; },
       get csrfToken() { return csrfToken; },
       get gateShows() { return gateShows; },
       get signInKind() { return signInKind; },
       activity, startSession, checkIdle, fetchJson,
     };`,
  )(env) as {
    session: SessionBody | null;
    csrfToken: string;
    gateShows: string;
    signInKind: string;
    activity: { lastInputAt: number; lastSharedAt: number; lastStoredAt: number; lastPollAt: number; changeSeen: string | null };
    startSession: () => Promise<void>;
    checkIdle: () => void;
    fetchJson: (url: string, options?: Record<string, unknown>) => Promise<unknown>;
  };

  const el = (id: string) => {
    const found = page.el(id);
    assert.ok(found, `dashboard.html has no #${id}`);
    return found;
  };
  return {
    shell,
    sent,
    log,
    el,
    body,
    document: env.document,
    get focused() { return page.focused; },
    /** True while nothing of the page can be seen: `signed-out` hides it, and the gate is up. */
    pageOff: () => body.classList.contains("signed-out") && !el("gate").hidden,
    signInScreenUp: () => !el("gate").hidden && !el("signin-form").hidden,
    /** Let everything already answered run its course. */
    settle: () => new Promise<void>((resolve) => setImmediate(resolve)),
    /** Run the timers set for exactly this long (a setTimeout once, then it is gone). */
    runTimers: (ms: number) => {
      if (dialogUp) return;
      for (const t of timers.filter((x) => x.ms === ms)) {
        if (!t.every) timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    },
    timers,
    fireWindow: async (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of windowListeners[type] ?? []) await fn(event);
    },
    fireDocument: async (type: string) => {
      for (const fn of documentListeners[type] ?? []) await fn({});
    },
    /** Type into the sign-in form and press Sign in. */
    signIn: async (fields: Record<string, string | boolean>) => {
      for (const [id, v] of Object.entries(fields)) {
        if (typeof v === "boolean") el(`signin-${id}`).checked = v;
        else el(`signin-${id}`).value = v;
      }
      await el("signin-form").fire("submit");
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

/** A tab with Gwen signed in and her page drawn, and something of hers in every corner of it. */
async function gwensPage(answer: (method: string, url: string, headers: Record<string, string>) => Reply, tab = fakeTab({ hash: "#/inventory?q=acme-secret" })) {
  const p = loadPage(tab, (method, url, headers) => (method === "GET" && url === "/api/session" ? { status: 200, body: GWEN } : answer(method, url, headers)));
  await p.shell.startSession();
  assert.equal(p.shell.session?.user.name, "Gwen");
  assert.equal(p.pageOff(), false, "the page is open");
  p.el("main").innerHTML = "<table><tr><td>Gwen's list, filtered to acme-secret</td></tr></table>";
  return { p, tab };
}

/* ----- frontend-1: idle sign-out never waits for the network to hide the page ----- */

test("idle sign-out: the page is off the screen before the server is asked, even if it never answers", async () => {
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  // Fourteen minutes: the warning, and the page still there.
  tab.clock.now += 850_000;
  p.shell.checkIdle();
  assert.equal(p.el("idle-banner").hidden, false);
  assert.equal(p.pageOff(), false);

  // The limit passes. The sign-out request leaves and nothing comes back.
  tab.clock.now += 51_000;
  p.shell.checkIdle();
  // No await between that tick and these: this is the same instant.
  assert.equal(p.pageOff(), true, "the last person's page is still on screen at the idle limit");
  assert.equal(p.el("main").innerHTML, "");
  assert.equal(p.el("side-user-name").textContent, "");
  assert.equal(p.el("idle-banner").hidden, true);
  assert.equal(p.shell.session, null);
  assert.deepEqual(p.log.filter((l) => l.startsWith("DELETE")), ["DELETE /api/session?reason=idle (page off the screen)"]);
  // It still carries the token, or the server would not take it for Gwen's own sign-out.
  assert.equal(p.sent.at(-1)!.headers["x-csrf-token"], "gwens-token");
  // Remembered at once, so a reload during the wait knows this was an idle sign-out.
  assert.equal(tab.local.getItem("afSignOutNote"), "idle");

  // However long nothing answers, the page stays off. A minute of ticks:
  for (let i = 0; i < 60; i++) {
    tab.clock.now += 1000;
    p.shell.checkIdle();
    await p.settle();
    assert.equal(p.pageOff(), true);
  }
  assert.equal(p.signInScreenUp(), false, "still waiting on the request");

  // The request is given up on after 8 seconds, and the sign-in screen says why it is there.
  assert.deepEqual(p.timers.filter((t) => !t.every).map((t) => t.ms), [8000]);
  p.runTimers(8000);
  await p.settle();
  assert.equal(p.signInScreenUp(), true);
  assert.equal(p.el("signin-note").textContent, "Signed out after 15 minutes without activity.");
  assert.equal(p.pageOff(), true);
  // Nothing reloaded: the server may still hold the session, and startSession deals with that (below).
  assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), []);
});

test("idle sign-out: when the server answers, every tab starts again from the sign-in screen", async () => {
  for (const status of [200, 401, 403]) {
    const { p, tab } = await gwensPage((method) => (method === "DELETE" ? { status, body: {} } : { status: 404 }));
    tab.local.setItem("afAsAt", "2026-11-30");
    tab.clock.now += 900_000;
    p.shell.checkIdle();
    assert.equal(p.pageOff(), true);
    await p.settle();
    assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"], String(status));
    assert.ok(tab.local.getItem("afSessionChange"), "the other tabs are told");
    assert.equal(tab.local.getItem("afSignOutNote"), "idle");
    assert.equal(tab.local.getItem("afAsAt"), null);
    // The timer that would have given up on the request is put away.
    assert.deepEqual(p.timers.filter((t) => !t.every), []);
  }
  // A request that fails outright (no network): locked all the same, sign-in screen, no reload.
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? "fail" : { status: 404 }));
  tab.clock.now += 900_000;
  p.shell.checkIdle();
  assert.equal(p.pageOff(), true);
  await p.settle();
  assert.equal(p.signInScreenUp(), true);
  assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), []);
});

const STILL_SIGNED_IN = "You are still signed in: the dashboard couldn't be reached. Check the connection and try Switch user again.";
const alerts = (p: ReturnType<typeof loadPage>) => p.log.filter((l) => l.startsWith("alert"));

test("Switch user: a sign-out request that never answers is given up on, and the person is told in the page that they are still signed in", async () => {
  const { p } = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  const press = p.el("switch-user").fire("click");
  await p.settle();
  assert.equal(p.el("switch-user").disabled, true);
  assert.deepEqual(p.timers.filter((t) => !t.every).map((t) => t.ms), [8000], "nothing would ever end the wait");
  p.runTimers(8000);
  await press;
  // Said in the bar above the page. Never in a dialog: nothing in the page runs behind one.
  assert.deepEqual(alerts(p), [], "a dialog was raised");
  assert.equal(p.el("session-note").hidden, false, "nothing told the person they are still signed in");
  assert.equal(p.el("session-note-text").textContent, STILL_SIGNED_IN);
  // The bar is at the top of the page: far down a long list it has to be brought into view to be seen at all.
  assert.equal(p.el("session-note").scrolledTo, 1, "the bar was filled in but not brought into view");
  // Their own page, and they are standing at it: it stays, and the button works again.
  assert.equal(p.pageOff(), false);
  assert.equal(p.el("switch-user").disabled, false);
  assert.equal(p.shell.session?.user.name, "Gwen");
  // The same for a request that fails outright, with no wait.
  const down = await gwensPage((method) => (method === "DELETE" ? "fail" : { status: 404 }));
  await down.p.el("switch-user").fire("click");
  assert.deepEqual(alerts(down.p), []);
  assert.equal(down.p.el("session-note-text").textContent, STILL_SIGNED_IN);
  assert.equal(down.p.el("session-note").hidden, false);
  // No dialog anywhere on the way out of a session.
  for (const name of ["switchUser", "sayStillSignedIn", "endSession", "idleSignOut", "sessionChanged"])
    assert.doesNotMatch(fnSource(dashboard, name), /\b(alert|confirm)\(/, name);
});

test("Switch user that cannot reach the server: the idle clock keeps running, and the page is off the screen at the limit", async () => {
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  const opened = tab.clock.now;
  // The connection has stalled. Gwen presses Switch user and walks away; eight seconds later the page gives up.
  tab.clock.now += 60_000;
  void p.el("switch-user").fire("click");
  await p.settle();
  tab.clock.now += 8000;
  p.runTimers(8000);
  await p.settle();
  assert.deepEqual(alerts(p), [], "a dialog was raised, and nothing runs behind one");
  assert.equal(p.el("session-note-text").textContent, STILL_SIGNED_IN);
  assert.equal(p.pageOff(), false);
  assert.equal(p.timers.filter((t) => t.every && t.ms === 1000).length, 1, "the one-second idle check is no longer set");
  // Nobody comes back. A second short of the limit the page is still hers, with the warning up.
  tab.clock.now = opened + 899_000;
  p.runTimers(1000);
  assert.equal(p.pageOff(), false);
  assert.equal(p.el("idle-banner").hidden, false);
  // At the limit it goes, whatever else was showing, and takes the sentence with it.
  tab.clock.now = opened + 900_000;
  p.runTimers(1000);
  assert.equal(p.pageOff(), true, "Gwen's page was still on screen after the idle limit");
  assert.equal(p.el("main").innerHTML, "");
  assert.equal(p.el("side-user-name").textContent, "");
  assert.equal(p.el("session-note").hidden, true);
  assert.equal(p.el("session-note-text").textContent, "");
  assert.deepEqual(p.log.filter((l) => l.startsWith("DELETE")), [
    "DELETE /api/session?reason=switch (PAGE STILL SHOWING)",
    "DELETE /api/session?reason=idle (page off the screen)",
  ]);
});

test("Switch user that cannot reach the server: said once, beside a note still showing, and on a password form in its red line", async () => {
  // The note about wrong codes is still up when Gwen presses Switch user: both are said, the new one first.
  const WRONG_CODES = "3 wrong codes have been tried on your login from another computer, or on this one more than ten minutes ago. If that wasn't you, tell an admin.";
  const { p } = await gwensPage((method) => (method === "DELETE" ? "fail" : { status: 404 }));
  p.el("session-note-text").textContent = WRONG_CODES;
  p.el("session-note").hidden = false;
  await p.el("switch-user").fire("click");
  assert.equal(p.el("session-note-text").textContent, `${STILL_SIGNED_IN} ${WRONG_CODES}`);
  // Pressed again, it is not said twice.
  await p.el("switch-user").fire("click");
  assert.equal(p.el("session-note-text").textContent, `${STILL_SIGNED_IN} ${WRONG_CODES}`);
  // A note she had closed does not come back with it.
  await p.el("session-note-close").fire("click");
  assert.equal(p.el("session-note").hidden, true);
  await p.el("switch-user").fire("click");
  assert.equal(p.el("session-note").hidden, false);
  assert.equal(p.el("session-note-text").textContent, STILL_SIGNED_IN);

  // An admin made to choose a password has no page yet: Switch user is the form's way out, and the form says it.
  const forced = loadPage(fakeTab(), (method) => (method === "GET" ? { status: 200, body: { ...PAUL, mustChangePassword: true } } : "fail"));
  await forced.shell.startSession();
  assert.equal(forced.shell.gateShows, "password");
  assert.equal(forced.el("password-leave").textContent, "Switch user");
  await forced.el("password-leave").fire("click");
  await forced.settle();
  assert.deepEqual(alerts(forced), [], "a dialog was raised over the password form");
  assert.equal(forced.el("password-error").hidden, false, "nothing told the admin they are still signed in");
  assert.equal(forced.el("password-error").textContent, STILL_SIGNED_IN);
  assert.equal(forced.el("password-leave").disabled, false);
  assert.equal(forced.el("session-note").hidden, true, "said in a page that is not open");
  assert.equal(forced.pageOff(), true);

  // Change password from the sidebar puts the same form over the open page, and the keyboard can still
  // reach Switch user behind it. The bar is out of sight until the form is closed, so the form says it too.
  const over = loadPage(fakeTab(), (method) => (method === "GET" ? { status: 200, body: PAUL } : "fail"));
  await over.shell.startSession();
  await over.el("change-password").fire("click");
  assert.equal(over.shell.gateShows, "password");
  assert.equal(over.el("password-leave").textContent, "Cancel");
  assert.equal(over.shell.session?.user.name, "Paul");
  await over.el("switch-user").fire("click");
  assert.deepEqual(alerts(over), []);
  assert.equal(over.el("password-error").hidden, false, "Switch user failed behind the Change password form and nothing in sight said so");
  assert.equal(over.el("password-error").textContent, STILL_SIGNED_IN);
  assert.equal(over.el("switch-user").disabled, false);
  // Cancel: his page again, with the sentence still in the bar above it.
  await over.el("password-leave").fire("click");
  assert.equal(over.shell.gateShows, "");
  assert.equal(over.el("session-note").hidden, false);
  assert.equal(over.el("session-note-text").textContent, STILL_SIGNED_IN);
  // And the form opens clean the next time.
  await over.el("change-password").fire("click");
  assert.equal(over.el("password-error").hidden, true);
  assert.equal(over.el("password-error").textContent, "");

  // The idle limit passes while the request is out: the page locks, and the late answer adds nothing to it.
  const late = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  late.tab.clock.now += 895_000;
  void late.p.el("switch-user").fire("click");
  await late.p.settle();
  late.tab.clock.now += 5000;
  late.p.runTimers(1000);
  assert.equal(late.p.pageOff(), true);
  late.p.runTimers(8000);
  await late.p.settle();
  assert.deepEqual(alerts(late.p), []);
  assert.equal(late.p.el("session-note").hidden, true, "'You are still signed in' was put in a page already locked");
  assert.equal(late.p.el("session-note-text").textContent, "");
  assert.equal(late.p.signInScreenUp(), true);
  assert.equal(late.p.el("signin-note").textContent, "Signed out after 15 minutes without activity.");

  // The server ends the session while the request is out, and the sign-in screen
  // says so. Then the request is given up on: "still signed in" is no longer true.
  const ended = await gwensPage((method) => (method === "DELETE" ? "hang" : PLEASE_SIGN_IN("ended")));
  void ended.p.el("switch-user").fire("click");
  await ended.p.settle();
  await ended.p.shell.fetchJson("/api/insights/sync/status").catch(() => {});
  assert.equal(ended.p.signInScreenUp(), true);
  ended.p.runTimers(8000);
  await ended.p.settle();
  assert.deepEqual(alerts(ended.p), []);
  assert.equal(ended.p.el("session-note").hidden, true, "'You are still signed in' was put behind the sign-in screen");
  assert.equal(ended.p.el("session-note-text").textContent, "");
  assert.equal(ended.p.el("signin-note").textContent, "This login was signed out. Sign in again to carry on.");
  assert.equal(ended.p.el("password-error").textContent, "");
});

test("a tab brought to the front checks the idle clock at once, without waiting for its next tick", async () => {
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  // In the background the one-second check may not have run for minutes.
  tab.clock.now += 20 * 60_000;
  p.document.visibilityState = "hidden";
  await p.fireDocument("visibilitychange");
  assert.equal(p.pageOff(), false, "going to the background is not a reason to check");
  p.document.visibilityState = "visible";
  await p.fireDocument("visibilitychange");
  assert.equal(p.pageOff(), true, "the page was shown again, past the idle limit, and nothing took it down");
  assert.equal(p.el("main").innerHTML, "");
});

test("a change of person heard from another tab takes the page down before it reloads", async () => {
  const tab = fakeTab({ hash: "#/inventory?q=m12" });
  const p = loadPage(tab, () => ({ status: 200, body: GWEN }));
  await p.shell.startSession();
  assert.equal(p.pageOff(), false, "Gwen's page did not open");
  await p.fireWindow("storage", { key: "afSessionChange", newValue: "1800000000999" });
  assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"], "the last person's page stayed on screen while the reload was asked for");
  assert.equal(p.el("side-user-name").textContent, "", "the sidebar still named the last person");
  // Any other key leaves the page as it is.
  const other = loadPage(fakeTab(), () => ({ status: 200, body: GWEN }));
  await other.shell.startSession();
  await other.fireWindow("storage", { key: "afSomethingElse", newValue: "1" });
  assert.deepEqual(other.log.filter((l) => l.startsWith("reload")), [], "a reload for a key that is not a change of person");
  assert.equal(other.pageOff(), false, "the page went off for a key that is not a change of person");
});

test("a page the browser brings back as it was left is taken down before it reloads", async () => {
  const { p } = await gwensPage(() => ({ status: 404 }));
  await p.fireWindow("pageshow", { persisted: false });
  assert.equal(p.pageOff(), false, "an ordinary page load is left alone");
  await p.fireWindow("pageshow", { persisted: true });
  assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
  assert.equal(p.el("main").innerHTML, "");
  assert.equal(p.shell.gateShows, "wait");
});

/* ----- session-3: another tab's activity is read from storage, not only heard as an event ----- */

test("idle: activity in another tab counts even when this tab never heard the event", async () => {
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  // This tab slept for twenty minutes while Gwen worked in another one, which
  // wrote the time of her last keystroke where every tab can read it.
  tab.clock.now += 20 * 60_000;
  tab.local.setItem("afLastInput", tab.clock.now - 4000);
  assert.equal(p.shell.activity.lastSharedAt, 0, "no storage event reached this tab");
  p.shell.checkIdle();
  assert.equal(p.pageOff(), false, "a tab waking up signed out someone who was working in another tab");
  assert.equal(p.el("idle-banner").hidden, true);
  assert.deepEqual(p.sent.filter((s) => s.method === "DELETE"), []);
  // Nobody anywhere for the full limit: signed out.
  tab.clock.now += 900_000;
  p.shell.checkIdle();
  assert.equal(p.pageOff(), true);
  // A stored value that is not a time is no activity at all.
  const junk = await gwensPage((method) => (method === "DELETE" ? "hang" : { status: 404 }));
  junk.tab.clock.now += 900_000;
  junk.tab.local.setItem("afLastInput", "soon");
  junk.p.shell.checkIdle();
  assert.equal(junk.p.pageOff(), true);
});

test("opening the page starts the shared idle clock again, so the last person's activity is never read", async () => {
  const tab = fakeTab({ local: { afLastInput: String(1_800_000_000_000 + 10 * 60_000) } });
  const p = loadPage(tab, () => ({ status: 200, body: GWEN }));
  await p.shell.startSession();
  assert.equal(tab.local.getItem("afLastInput"), String(tab.clock.now));
});

/* ----- session-4: an idle sign-out the server never heard of is finished at the next load ----- */

test("after an idle sign-out that could not reach the server, a reload finishes it instead of opening the page", async () => {
  // The sign-in screen is up, but the cookie and the server's session are still good.
  const tab = fakeTab({ local: { afSignOutNote: "idle" }, hash: "#/inventory?q=acme-secret" });
  const p = loadPage(tab, (method) => (method === "GET" ? { status: 200, body: GWEN } : { status: 200, body: { ok: true } }));
  await p.shell.startSession();
  assert.equal(p.pageOff(), true, "the reload opened the previous person's page");
  assert.equal(p.signInScreenUp(), true);
  assert.equal(p.el("signin-note").textContent, "Signed out after 15 minutes without activity.");
  assert.equal(p.shell.session, null);
  assert.equal(p.el("side-user-name").textContent, "");
  assert.deepEqual(p.log.filter((l) => l.startsWith("route") || l === "poll"), [], "nothing of the page was drawn or asked for");
  // Asking who is signed in must not itself keep that session alive.
  assert.deepEqual(p.sent[0], { url: "/api/session", method: "GET", headers: { "x-idle": "1" } });
  // The sign-out goes with the token the answer carried, as an idle one.
  assert.deepEqual(p.sent[1], { url: "/api/session?reason=idle", method: "DELETE", headers: { "x-ui-version": "1.20.0", "x-csrf-token": "gwens-token" } });
  assert.equal(p.sent.length, 2);
  assert.equal(p.shell.csrfToken, "", "the token is not kept once the sign-out has gone");
  assert.equal(tab.session.getItem("afTabUser"), null);

  // The sign-out fails again: the sign-in screen all the same, never the page.
  const again = loadPage(fakeTab({ local: { afSignOutNote: "idle" } }), (method) => (method === "GET" ? { status: 200, body: GWEN } : "fail"));
  await again.shell.startSession();
  assert.equal(again.signInScreenUp(), true);
  assert.equal(again.shell.session, null);

  // The server had already ended it: the ordinary sign-in screen, and no sign-out to send.
  const ended = loadPage(fakeTab({ local: { afSignOutNote: "idle" } }), () => PLEASE_SIGN_IN("idle"));
  await ended.shell.startSession();
  assert.equal(ended.signInScreenUp(), true);
  assert.deepEqual(ended.sent.map((s) => s.method), ["GET"]);

  // No such note: the page opens, and asking counted as someone being here.
  const usual = loadPage(fakeTab(), () => ({ status: 200, body: GWEN }));
  await usual.shell.startSession();
  assert.equal(usual.pageOff(), false);
  assert.deepEqual(usual.sent[0], { url: "/api/session", method: "GET", headers: {} });
  // Once someone has signed in, the note is gone and the next load opens their page.
  const signedIn = fakeTab({ local: { afSignOutNote: "idle" } });
  const form = loadPage(signedIn, (method) => (method === "POST" ? { status: 200, body: { ...NOEL, forgivenCodes: 0 } } : PLEASE_SIGN_IN()));
  await form.shell.startSession();
  await form.signIn({ name: "Noel", code: "7305" });
  assert.equal(signedIn.local.getItem("afSignOutNote"), null);
  const noels = loadPage(signedIn, () => ({ status: 200, body: NOEL }));
  await noels.shell.startSession();
  assert.equal(noels.shell.session?.user.name, "Noel");
});

test("a mistyped code never keeps the last person's session alive: the older-server check is marked idle", async () => {
  const tab = fakeTab({ local: { afSignOutNote: "idle" } });
  const p = loadPage(tab, (method) => (method === "POST" ? { status: 401, body: { error: "That name and code don't match." } } : PLEASE_SIGN_IN("idle")));
  await p.shell.startSession();
  await p.signIn({ name: "Noel", code: "1111" });
  assert.deepEqual(p.sent.map((s) => `${s.method} ${s.url}`), ["GET /api/session", "POST /api/session", "GET /api/session"]);
  assert.equal(p.sent[2].headers["x-idle"], "1", "the check after a refused sign-in counted as activity");
  assert.equal(p.el("signin-error").textContent, "That name and code don't match.");
});

test("the idle note is read again once the server has answered: someone who signed in meanwhile from another tab is left alone", async () => {
  // This browser signed its last person out for idleness. The tab is reloaded and asks who is signed in.
  const tab = fakeTab({ local: { afSignOutNote: "idle" } });
  const p = loadPage(tab, (method) => {
    if (method !== "GET") return { status: 200, body: { ok: true } };
    // While the question is on its way Noel signs in from another tab, which takes the note away (signedIn).
    tab.local.removeItem("afSignOutNote");
    return { status: 200, body: NOEL };
  });
  await p.shell.startSession();
  assert.deepEqual(p.sent.map((s) => `${s.method} ${s.url}`), ["GET /api/session"], "the person who had just signed in was signed out as idle");
  assert.equal(p.shell.session?.user.name, "Noel");
  assert.equal(p.pageOff(), false);
});

test("Switch user forgets the idle note, so the sign-in screen it leads to does not say anyone was idle", async () => {
  const { p, tab } = await gwensPage((method) => (method === "DELETE" ? { status: 200, body: { ok: true } } : { status: 404 }));
  // A note in this browser that outlived its session: left by a tab's idle check about a session that had since been replaced.
  tab.local.setItem("afSignOutNote", "idle");
  await p.el("switch-user").fire("click");
  assert.equal(p.log.filter((l) => l.startsWith("reload")).length, 1);
  assert.equal(tab.local.getItem("afSignOutNote"), null, "Switch user left the idle note behind");
  // The reload: nobody is signed in, and the question is asked as an ordinary one.
  const next = loadPage(tab, () => PLEASE_SIGN_IN());
  await next.shell.startSession();
  assert.equal(next.signInScreenUp(), true);
  assert.deepEqual(next.sent, [{ url: "/api/session", method: "GET", headers: {} }]);
  assert.equal(next.el("signin-note").hidden, true, "a person who pressed Switch user was told they had been signed out for idleness");
  assert.equal(next.el("signin-note").textContent, "");
});

/* ----- D7: a tab that slept through a change of session ----- */

/**
 * The server's side of one browser: the session its cookie names, and what
 * became of each one. A sign-out carrying another session's token is refused,
 * as src/routes/session.ts refuses it; a sign-in ends the session it replaces.
 */
function fakeSessions(first: SessionBody | null = null) {
  const server = {
    current: first,
    /** Who the next sign-in is. */
    next: null as SessionBody | null,
    ended: [] as string[],
    answer: (method: string, url: string, headers: Record<string, string> = {}): Reply => {
      if (!url.startsWith("/api/session")) return { status: 404 };
      if (method === "GET") return server.current ? { status: 200, body: server.current } : PLEASE_SIGN_IN();
      if (method === "POST") {
        if (!server.next) return { status: 401, body: { error: "That name and code don't match." } };
        if (server.current) server.ended.push(`${server.current.csrf} (switch)`);
        server.current = server.next;
        return { status: 200, body: { ...server.current, forgivenCodes: 0 } };
      }
      if (server.current && headers["x-csrf-token"] !== server.current.csrf)
        return { status: 403, body: { error: "Your session has changed. Reload the page.", reload: true } };
      if (server.current) server.ended.push(`${server.current.csrf} (${/reason=(\w+)/.exec(url)?.[1] ?? "manual"})`);
      server.current = null;
      return { status: 200, body: { ok: true } };
    },
  };
  return server;
}

/** A second tab of the same browser: the same localStorage and clock, its own sessionStorage and address. */
const secondTab = (first: ReturnType<typeof fakeTab>, hash = "") => ({ ...fakeTab({ hash }), local: first.local, clock: first.clock });

/** What a browser may run first in a tab it wakes: nothing says which. */
const WAKE_ORDERS = {
  "the tab coming to the front": ["visible", "missed", "overdue"],
  "the storage events it missed": ["missed", "visible", "overdue"],
  "its overdue one-second check": ["overdue", "missed", "visible"],
} as const;

test("a tab that slept through a change of session starts again when it wakes, and leaves whoever is signed in now alone", async () => {
  for (const [first, order] of Object.entries(WAKE_ORDERS)) {
    // Paul, an admin at his own desk, signed in without the 30-day tick: two dashboard tabs on one session.
    const S1: SessionBody = { ...PAUL, csrf: "s1-token", idleSeconds: 900 };
    const S2: SessionBody = { ...PAUL, csrf: "s2-token", idleSeconds: null };
    const server = fakeSessions(S1);
    const tabA = fakeTab({ hash: "#/overview" });
    const tabB = secondTab(tabA, "#/inventory");
    const A = loadPage(tabA, server.answer);
    await A.shell.startSession();
    let B = loadPage(tabB, server.answer);
    await B.shell.startSession();
    assert.equal(A.shell.session?.csrf, "s1-token");
    // The browser puts tab A to sleep: from here none of its timers or listeners run.
    // In tab B he presses Switch user, then signs in again and ticks 30 days.
    tabA.clock.now += 2 * 60_000;
    await B.el("switch-user").fire("click");
    const missed = [tabA.local.getItem("afSessionChange")];
    B = loadPage(tabB, server.answer);
    await B.shell.startSession();
    assert.equal(B.signInScreenUp(), true);
    tabA.clock.now += 5000;
    server.next = S2;
    await B.el("signin-kind").fire("click");
    await B.signIn({ email: "paul@allied.example", password: "correct horse battery", remember: true });
    missed.push(tabA.local.getItem("afSessionChange"));
    B = loadPage(tabB, server.answer);
    await B.shell.startSession();
    assert.equal(B.shell.session?.csrf, "s2-token");
    assert.deepEqual(server.ended, ["s1-token (switch)"]);
    assert.equal(new Set(missed).size, 2, "each change of session is a new value for the other tabs to hear");

    // Twenty minutes with nobody at a dashboard page. The session he is on has no idle limit.
    tabA.clock.now += 20 * 60_000;
    B.shell.checkIdle();
    assert.equal(B.pageOff(), false);
    assert.deepEqual(B.log.filter((l) => l.startsWith("reload")), [], "a page whose session has not changed started again");

    // He clicks tab A. It still holds the session it opened with, fifteen idle minutes and more behind it.
    const steps = {
      visible: () => A.fireDocument("visibilitychange"),
      missed: async () => {
        for (const newValue of missed) await A.fireWindow("storage", { key: "afSessionChange", newValue });
      },
      overdue: async () => A.runTimers(1000),
    };
    for (const step of order) await steps[step]();
    await A.settle();
    const woke = `woken by ${first}`;
    assert.deepEqual(A.sent.filter((s) => s.method === "DELETE"), [], `${woke}: the stale tab sent a sign-out`);
    assert.equal(tabA.local.getItem("afSignOutNote"), null, `${woke}: the stale tab left an idle note about a session that is over`);
    assert.equal(A.pageOff(), true, `${woke}: the stale page stayed on screen`);
    assert.equal(A.shell.gateShows, "wait");
    assert.ok(A.log.some((l) => l === "reload (page off the screen)"), `${woke}: the stale tab did not start again`);
    assert.equal(tabA.local.getItem("afSessionChange"), missed[1], `${woke}: waking told the other tabs of a change that never happened`);

    // The reload opens Paul's page on the session he is on now, at his own address, and ends nothing.
    const again = loadPage(tabA, server.answer);
    await again.shell.startSession();
    assert.deepEqual(again.sent, [{ url: "/api/session", method: "GET", headers: {} }], woke);
    assert.equal(again.shell.session?.csrf, "s2-token");
    assert.equal(again.pageOff(), false);
    assert.equal(tabA.address.hash, "#/overview");
    assert.deepEqual(server.ended, ["s1-token (switch)"], `${woke}: the session Paul is on now was ended`);
    assert.equal(server.current, S2);
  }
});

test("a tab that slept through Switch user wakes to the plain sign-in screen, and a change while the server was being asked is not missed", async () => {
  // Gwen pressed Switch user in another tab and nobody has signed in since.
  const server = fakeSessions(GWEN);
  const tabA = fakeTab({ hash: "#/inventory?q=m12" });
  const A = loadPage(tabA, server.answer);
  await A.shell.startSession();
  const B = loadPage(secondTab(tabA), server.answer);
  await B.shell.startSession();
  tabA.clock.now += 60_000;
  await B.el("switch-user").fire("click");
  tabA.clock.now += 20 * 60_000;
  A.runTimers(1000);
  await A.settle();
  assert.deepEqual(A.sent.filter((s) => s.method === "DELETE"), []);
  assert.deepEqual(A.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
  const again = loadPage(tabA, server.answer);
  await again.shell.startSession();
  assert.equal(again.signInScreenUp(), true);
  assert.equal(again.el("signin-note").hidden, true, "Switch user in another tab was reported as an idle sign-out");

  // The value is kept from before the question is asked. A sign-in that lands
  // while it is on its way may or may not be who the answer names: the page
  // that opens is not trusted, and starts again at its first check.
  const tab = fakeTab({ local: { afSessionChange: "1799999990000" } });
  const p = loadPage(tab, (method) => {
    if (method === "GET") tab.local.setItem("afSessionChange", String(tab.clock.now));
    return { status: 200, body: GWEN };
  });
  await p.shell.startSession();
  assert.equal(p.shell.activity.changeSeen, "1799999990000");
  assert.equal(p.pageOff(), false);
  p.runTimers(1000);
  assert.equal(p.pageOff(), true);
  assert.deepEqual(p.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
  assert.deepEqual(p.sent.filter((s) => s.method === "DELETE"), []);
  // The minute tick asks again while an older server's banner is up. With the
  // page already open that must not move the value: a change this tab slept
  // through would then pass for the session it holds.
  const kept = fakeTab({ local: { afSessionChange: "1799999990000" } });
  const open = loadPage(kept, () => ({ status: 200, body: GWEN }));
  await open.shell.startSession();
  kept.local.setItem("afSessionChange", "1800000000001");
  await open.shell.startSession();
  assert.equal(open.shell.activity.changeSeen, "1799999990000", "asking again with the page open took the present value for the one the page opened under");
  open.runTimers(1000);
  assert.deepEqual(open.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
});

/* ----- frontend-2 and release-4: whose address, and whose saved settings ----- */

test("a tab that last showed someone else's page opens on the new person's own landing page", async () => {
  // The second tab on the counter PC: Gwen's filtered list, reloaded because Noel signed in elsewhere.
  const tab = fakeTab({ tab: { afTabUser: "3" }, hash: "#/inventory?q=acme-secret&tag=slow+movers" });
  tab.address.search = "?from=bookmark";
  const p = loadPage(tab, () => ({ status: 200, body: NOEL }));
  await p.shell.startSession();
  assert.equal(p.shell.session?.user.name, "Noel");
  assert.deepEqual(tab.address, { pathname: "/dashboard", search: "", hash: "" }, "Noel's tab opened at Gwen's address");
  // Dropped before anything is drawn from it.
  assert.deepEqual(p.log.filter((l) => l.startsWith("address") || l.startsWith("route")), ["address -> /dashboard", "route (bare address)"]);
  assert.equal(tab.session.getItem("afTabUser"), "7");

  // The same person again keeps their place, and so does a tab that has shown nobody yet.
  for (const before of [{ afTabUser: "7" }, {}] as Record<string, string>[]) {
    const same = fakeTab({ tab: before, hash: "#/inventory?q=m12" });
    const again = loadPage(same, () => ({ status: 200, body: NOEL }));
    await again.shell.startSession();
    assert.equal(same.address.hash, "#/inventory?q=m12");
    assert.deepEqual(again.log.filter((l) => l.startsWith("address")), []);
    assert.equal(same.session.getItem("afTabUser"), "7");
  }
  // Only the id is kept, never a name.
  assert.deepEqual([...tab.session.kept.keys()], ["afTabUser"]);
});

/**
 * Noel signs in on a tab, the tab reloads, and his page opens. `local` is what
 * the browser held before (who signed in last, their saved settings) and
 * `kept` what this tab did (whose page it last showed).
 */
async function noelSignsIn(local: Record<string, string>, kept: Record<string, string>, hash: string) {
  const tab = fakeTab({ local, tab: kept, hash });
  let signedIn = false;
  const server = (method: string): Reply => {
    if (method === "POST") {
      signedIn = true;
      return { status: 200, body: { ...NOEL, forgivenCodes: 0 } };
    }
    return signedIn ? { status: 200, body: NOEL } : PLEASE_SIGN_IN();
  };
  const form = loadPage(tab, server);
  await form.shell.startSession();
  await form.signIn({ name: "Noel", code: "7305" });
  assert.deepEqual(form.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
  assert.equal(tab.local.getItem("afLastUser"), "7");
  // Whatever becomes of the address, the sign-in itself leaves it alone.
  assert.deepEqual(form.log.filter((l) => l.startsWith("address")), [], "the sign-in rewrote the address before the reload");
  const page = loadPage(tab, server);
  await page.shell.startSession();
  assert.equal(page.shell.session?.user.name, "Noel");
  assert.equal(tab.session.getItem("afTabUser"), "7");
  return { tab, drawn: page.log.filter((l) => l.startsWith("address") || l.startsWith("route")) };
}

test("signing in: a different person loses the last one's saved settings; the same person, or the first ever, keeps them", async () => {
  const SAVED = { afWindowMonths: "12", afCoverUnit: "months", afMinWindow: "18" };
  const signInAs = async (local: Record<string, string>) => (await noelSignsIn({ ...SAVED, ...local }, {}, "#/purchasing?sort=cover")).tab;
  // Gwen was the last one here.
  const other = await signInAs({ afLastUser: "3" });
  for (const key of Object.keys(SAVED)) assert.equal(other.local.getItem(key), null, key);
  // Noel again.
  const same = await signInAs({ afLastUser: "7" });
  for (const [key, value] of Object.entries(SAVED)) assert.equal(same.local.getItem(key), value, key);
  // Nobody recorded: the first sign-in after sign-ins arrived. What 1.19 had
  // saved in this browser is this person's own.
  const first = await signInAs({});
  for (const [key, value] of Object.entries(SAVED)) assert.equal(first.local.getItem(key), value, `the first sign-in wiped ${key}`);
});

test("signing in: the address goes only from a tab that last showed someone else's page", async () => {
  const LINK = "#/item/8a1f-uid";
  // A link Noel was sent, opened in a new tab on the counter PC, where Gwen was the last to sign in.
  const link = await noelSignsIn({ afLastUser: "3" }, {}, LINK);
  assert.equal(link.tab.address.hash, LINK, "a link opened in a new tab was dropped because someone else signed in last on this browser");
  assert.deepEqual(link.drawn, [`route ${LINK}`]);
  // The tab Gwen was working in, at her filtered list: gone before anything is drawn from it.
  const hers = await noelSignsIn({ afLastUser: "3" }, { afTabUser: "3" }, "#/inventory?q=acme-secret&tag=slow+movers");
  assert.deepEqual(hers.tab.address, { pathname: "/dashboard", search: "", hash: "" }, "Noel's page opened at Gwen's address");
  assert.deepEqual(hers.drawn, ["address -> /dashboard", "route (bare address)"]);
  // Noel signing back in where he was keeps his place.
  const same = await noelSignsIn({ afLastUser: "7" }, { afTabUser: "7" }, "#/purchasing?sort=cover");
  assert.equal(same.tab.address.hash, "#/purchasing?sort=cover");
  assert.deepEqual(same.drawn, ["route #/purchasing?sort=cover"]);
  // So does his own tab when Gwen has signed in and out in another one since.
  const back = await noelSignsIn({ afLastUser: "3" }, { afTabUser: "7" }, "#/purchasing?sort=cover");
  assert.equal(back.tab.address.hash, "#/purchasing?sort=cover", "Noel's own tab lost its address because Gwen signed in elsewhere in between");
  // The first sign-in after sign-ins arrived: no record of anyone, in the
  // browser or the tab. The bookmark this browser opened on is this person's own.
  const first = await noelSignsIn({}, {}, "#/purchasing?sort=cover");
  assert.equal(first.tab.address.hash, "#/purchasing?sort=cover", "the first sign-in dropped a bookmarked address");
  assert.deepEqual(first.drawn, ["route #/purchasing?sort=cover"]);

  // An admin made to choose a password, signing in on the tab Gwen was working in. No page opens while
  // that form is up, so nothing is drawn from her address; it goes when his page does open.
  const tab = fakeTab({ local: { afLastUser: "3" }, tab: { afTabUser: "3" }, hash: "#/inventory?q=acme-secret" });
  const state = { signedIn: false, mustChange: true };
  const server = (method: string, url: string): Reply => {
    if (method === "POST" && url === "/api/session") {
      state.signedIn = true;
      return { status: 200, body: { ...PAUL, mustChangePassword: true, forgivenCodes: 0 } };
    }
    if (method === "POST" && url === "/api/session/password") {
      state.mustChange = false;
      return { status: 200, body: { ok: true } };
    }
    return state.signedIn ? { status: 200, body: { ...PAUL, mustChangePassword: state.mustChange } } : PLEASE_SIGN_IN();
  };
  const form = loadPage(tab, server);
  await form.shell.startSession();
  await form.el("signin-kind").fire("click");
  await form.signIn({ email: "paul@allied.example", password: "set by someone else" });
  const forced = loadPage(tab, server);
  await forced.shell.startSession();
  assert.equal(forced.shell.gateShows, "password");
  assert.equal(forced.pageOff(), true);
  assert.deepEqual(forced.log.filter((l) => l.startsWith("route") || l === "poll"), [], "something was drawn or asked for behind the forced password form");
  forced.el("password-current").value = "set by someone else";
  forced.el("password-next").value = "a password of his own";
  forced.el("password-repeat").value = "a password of his own";
  await forced.el("password-form").fire("submit");
  assert.deepEqual(forced.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
  const pauls = loadPage(tab, server);
  await pauls.shell.startSession();
  assert.equal(pauls.shell.session?.user.name, "Paul");
  assert.deepEqual(tab.address, { pathname: "/dashboard", search: "", hash: "" }, "Paul's page opened at Gwen's address");
  assert.deepEqual(pauls.log.filter((l) => l.startsWith("address") || l.startsWith("route")), ["address -> /dashboard", "route (bare address)"]);
});

/* ----- frontend-3 and requirements-4 (2): the sign-in form each time it is shown ----- */

test("the sign-in form is emptied every time it is shown, and 30 days is unticked", async () => {
  const p = loadPage(fakeTab(), () => PLEASE_SIGN_IN());
  // What a browser may put back into the boxes after a reload (Firefox does).
  p.el("signin-name").value = "Janscie";
  p.el("signin-code").value = "48";
  p.el("signin-email").value = "janscie@allied.example";
  p.el("signin-password").value = "left behind";
  p.el("signin-remember").checked = true;
  await p.shell.startSession();
  assert.equal(p.signInScreenUp(), true);
  for (const id of ["signin-name", "signin-code", "signin-email", "signin-password"]) assert.equal(p.el(id).value, "", `${id} still holds what the last person typed`);
  assert.equal(p.el("signin-remember").checked, false, "30 days was still ticked for the next person");
  // Shown once: a second "please sign in" must not wipe a code half typed.
  p.el("signin-code").value = "73";
  await p.shell.fetchJson("/api/insights/sync/status").catch(() => {});
  assert.equal(p.el("signin-code").value, "73");
  // The browser is also told not to remember the tick, and still not to save a name or code.
  assert.ok(tag(dashboardHtml, "signin-remember").includes('autocomplete="off"'), "the browser may remember the 30-days tick");
  assert.ok(tag(dashboardHtml, "signin-name").includes('autocomplete="off"'), "the browser may save the name");
  assert.ok(tag(dashboardHtml, "signin-code").includes('autocomplete="off"'), "the browser may save the code");
});

test("the sign-in screen opens on the form last used in this browser; the first time, name and code", async () => {
  const shown = async (local: Record<string, string>) => {
    const p = loadPage(fakeTab({ local }), () => PLEASE_SIGN_IN());
    await p.shell.startSession();
    return p;
  };
  const first = await shown({});
  assert.equal(first.shell.signInKind, "staff");
  assert.equal(first.el("signin-staff").hidden, false);
  assert.equal(first.el("signin-admin").hidden, true);
  assert.equal(first.focused, "signin-name");
  const admin = await shown({ afSignInKind: "admin" });
  assert.equal(admin.shell.signInKind, "admin", "an admin has to press Admin sign-in again at every sign-in");
  assert.equal(admin.el("signin-admin").hidden, false);
  assert.equal(admin.el("signin-staff").hidden, true);
  assert.equal(admin.el("signin-title").textContent, "Admin sign-in");
  assert.equal(admin.focused, "signin-email");
  // Anything else stored there is read as name and code.
  for (const junk of ["staff", "ADMIN", "paul@allied.example", ""]) assert.equal((await shown({ afSignInKind: junk })).shell.signInKind, "staff", junk);

  // It is set by a sign-in that worked, to one of two words, and nothing typed is kept anywhere.
  const tab = fakeTab();
  const p = loadPage(tab, (method) => (method === "POST" ? { status: 200, body: PAUL } : PLEASE_SIGN_IN()));
  await p.shell.startSession();
  await p.el("signin-kind").fire("click");
  await p.signIn({ email: "paul@allied.example", password: "correct horse battery", remember: true });
  assert.equal(tab.local.getItem("afSignInKind"), "admin");
  const kept = JSON.stringify([...tab.local.kept, ...tab.session.kept]);
  for (const typed of ["paul@allied.example", "Paul", "correct horse battery"]) assert.ok(!kept.includes(typed), `${typed} was stored in the browser`);
  // A refused sign-in changes nothing.
  const refusedTab = fakeTab({ local: { afSignInKind: "admin" } });
  const refusedForm = loadPage(refusedTab, (method) => (method === "POST" ? { status: 401, body: { error: "That name and code don't match." } } : PLEASE_SIGN_IN()));
  await refusedForm.shell.startSession();
  await refusedForm.el("signin-kind").fire("click");
  await refusedForm.signIn({ name: "Gwen", code: "0000" });
  assert.equal(refusedTab.local.getItem("afSignInKind"), "admin");
  // And a name-and-code sign-in puts it back.
  const staffTab = fakeTab({ local: { afSignInKind: "admin" } });
  const staffForm = loadPage(staffTab, (method) => (method === "POST" ? { status: 200, body: GWEN } : PLEASE_SIGN_IN()));
  await staffForm.shell.startSession();
  await staffForm.el("signin-kind").fire("click");
  await staffForm.signIn({ name: "Gwen", code: "4821" });
  assert.equal(staffTab.local.getItem("afSignInKind"), "staff");
});

/* ----- frontend-5: nothing of the last person stays in the page behind the sign-in screen ----- */

test("a session the server ended leaves nothing of the last person in the page", async () => {
  const p = loadPage(fakeTab(), (method, url) => (url === "/api/session" && method === "GET" ? { status: 200, body: PAUL } : PLEASE_SIGN_IN("ended")));
  await p.shell.startSession();
  assert.equal(p.el("side-user-name").textContent, "Paul");
  // What Paul had open, then closed (closing only hides), and what he was typing.
  p.el("main").innerHTML = "<h1>Activity</h1>";
  p.el("modal-title").textContent = "Record 812";
  p.el("modal-body").innerHTML = '<pre>{ "name": "Gwen", "lastFailedAddress": "203.0.113.9" }</pre>';
  p.el("side-drawer-title").textContent = "Compare suppliers: N12S16";
  p.el("side-drawer-body").innerHTML = "<table><tr><td>HANOVA</td><td>$1.50</td></tr></table>";
  p.el("sync-chip").title = "On order check failed: connection refused";
  p.el("session-note-text").textContent = "3 wrong codes have been tried on your login from another computer.";
  p.el("session-note").hidden = false;
  await p.el("change-password").fire("click");
  p.el("password-current").value = "pauls current password";
  p.el("password-next").value = "pauls next password";
  assert.equal(p.el("password-email").value, "paul@allied.example");

  // Another admin resets his password: the next request is told to sign in.
  await p.shell.fetchJson("/api/admin/activity/813").catch(() => {});
  assert.equal(p.signInScreenUp(), true);
  assert.equal(p.el("signin-note").textContent, "This login was signed out. Sign in again to carry on.");
  const left: Record<string, string> = {};
  for (const id of ["main", "modal-body", "side-drawer-body"]) left[id] = p.el(id).innerHTML;
  for (const id of ["modal-title", "side-drawer-title", "side-user-name", "session-note-text"]) left[id] = p.el(id).textContent;
  for (const id of ["password-current", "password-next", "password-repeat", "password-email"]) left[id] = p.el(id).value;
  left["sync-chip title"] = p.el("sync-chip").title;
  assert.deepEqual(Object.entries(left).filter(([, v]) => v !== ""), [], "left in the page behind the sign-in screen");
  assert.equal(p.el("modal-backdrop").hidden, true);
  assert.equal(p.el("side-drawer").hidden, true);
  assert.equal(p.el("session-note").hidden, true);
  assert.equal(p.el("password-form").hidden, true);
});

test("Change password: when the server ends the session over wrong passwords, the sign-in screen comes up and nothing typed is kept", async () => {
  // Contract C12: the fifth wrong current password in a session ends it, and the answer says so.
  let ended = false;
  const p = loadPage(fakeTab(), (method, url) => {
    if (method === "POST" && url === "/api/session/password") {
      ended = true;
      return { status: 401, body: { error: "That password doesn't match. You have been signed out.", needsSignIn: true, reason: "ended" } };
    }
    if (url === "/api/session") return ended ? PLEASE_SIGN_IN("ended") : { status: 200, body: PAUL };
    return { status: 404 };
  });
  await p.shell.startSession();
  await p.el("change-password").fire("click");
  p.el("password-current").value = "a fifth wrong guess";
  p.el("password-next").value = "a new long password";
  p.el("password-repeat").value = "a new long password";
  await p.el("password-form").fire("submit");
  await p.settle();
  assert.equal(p.signInScreenUp(), true);
  assert.equal(p.pageOff(), true);
  assert.equal(p.el("password-form").hidden, true);
  assert.equal(p.el("signin-note").textContent, "This login was signed out. Sign in again to carry on.");
  for (const id of ["password-current", "password-next", "password-repeat", "password-email"]) assert.equal(p.el(id).value, "", id);
  // The check behind the refusal did not count as activity either.
  assert.deepEqual(p.sent.map((s) => `${s.method} ${s.url}${s.headers["x-idle"] ? " [x-idle]" : ""}`), ["GET /api/session", "POST /api/session/password", "GET /api/session [x-idle]"]);
});

/* ----- C1: the note about wrong codes, after the sign-in reload ----- */

test("after signing in: wrong codes typed on this computer just before are said once, beside any from elsewhere", async () => {
  /** Sign in with the server reporting `forgivenCodes`, reload, and read the note bar. */
  const noteAfter = async (forgivenCodes: unknown, wrongCodes = 0) => {
    const tab = fakeTab();
    const form = loadPage(tab, (method) => (method === "POST" ? { status: 200, body: { ...GWEN, forgivenCodes } } : PLEASE_SIGN_IN()));
    await form.shell.startSession();
    await form.signIn({ name: "Gwen", code: "4821" });
    assert.deepEqual(form.log.filter((l) => l.startsWith("reload")), ["reload (page off the screen)"]);
    // GET /api/session does not carry forgivenCodes: the count has to cross the reload in the tab.
    const opened = loadPage(tab, () => ({ status: 200, body: { ...GWEN, wrongCodes } }));
    await opened.shell.startSession();
    const said = opened.el("session-note").hidden ? null : opened.el("session-note-text").textContent;
    // Said once: a second reload of the same tab says nothing.
    const again = loadPage(tab, () => ({ status: 200, body: { ...GWEN, wrongCodes } }));
    await again.shell.startSession();
    assert.equal(again.el("session-note").hidden, true, "the note came back on a later reload");
    assert.deepEqual([...tab.session.kept.keys()].filter((k) => k !== "afTabUser"), [], "nothing about the sign-in is left in the tab");
    return said;
  };
  const ELSEWHERE = "3 wrong codes have been tried on your login from another computer, or on this one more than ten minutes ago. If that wasn't you, tell an admin.";
  assert.equal(await noteAfter(2), "2 wrong codes were typed for your login on this computer just before you signed in. If that wasn't you, tell an admin.");
  assert.equal(await noteAfter(1), "1 wrong code was typed for your login on this computer just before you signed in. If that wasn't you, tell an admin.");
  // Both apply: the one about other computers first.
  assert.equal(await noteAfter(1, 3), `${ELSEWHERE} 1 wrong code was typed for your login on this computer just before you signed in. If that wasn't you, tell an admin.`);
  assert.equal(await noteAfter(0, 3), ELSEWHERE);
  assert.equal(await noteAfter(0, 1), "1 wrong code has been tried on your login from another computer, or on this one more than ten minutes ago. If that wasn't you, tell an admin.");
  // Nothing to say, and an answer without the field (an admin, or an older server) or with junk in it.
  for (const none of [0, undefined, null, -2, "<b>4</b>", Number.NaN, {}]) assert.equal(await noteAfter(none), null, String(none));
  assert.equal(await noteAfter("2"), "2 wrong codes were typed for your login on this computer just before you signed in. If that wasn't you, tell an admin.");
});

test("the wrong-codes note is not shown to a tab that merely reloaded", async () => {
  // Another tab of Gwen's: it reloads because she signed in, but it did not sign in itself.
  const p = loadPage(fakeTab({ tab: { afForgivenCodes: "2" } }), () => ({ status: 200, body: { ...GWEN, wrongCodes: 3 } }));
  await p.shell.startSession();
  assert.equal(p.el("session-note").hidden, true);
});

/* ----- session-6 and C5: the status poll ----- */

/** dashboard.js's own pollSyncChip, with a server that answers `status` or fails. */
function pollHarness(session: { can: Can } | null) {
  const sent: Record<string, string>[] = [];
  const clock = { now: 1_800_000_000_000 };
  const activity = { lastInputAt: clock.now, lastSharedAt: 0, lastStoredAt: clock.now, lastPollAt: 0, timer: null };
  /** What the other tabs and the Connection console have left in this browser's storage. */
  const stored = new Map<string, string>();
  const chip = { title: "" };
  const syncDot = { className: "" };
  const syncChipText = { textContent: "" };
  const server: { status: Record<string, unknown> | null } = { status: { release: { version: "1.20.0" }, running: false, entities: [{ entity: "items", last_synced_at: "2026-12-15T00:00:00.000Z" }], recentRuns: [] } };
  const poll = new Function(
    "session", "activity", "fetchJson", "checkRelease", "document", "syncDot", "syncChipText", "ago", "Date", "setTimeout", "clearTimeout", "readStored",
    `let syncPollTimer = null;
     ${fnSource(dashboard, "userCan")}
     ${fnSource(dashboard, "lastSuccessfulRun")}
     ${fnSource(dashboard, "onOrderBelowMyob")}
     ${fnSource(dashboard, "onOrderCheckError")}
     ${fnSource(dashboard, "pollSyncChip")}
     return pollSyncChip;`,
  )(
    session,
    activity,
    async (_url: string, options: { headers?: Record<string, string> } = {}) => {
      sent.push(options.headers ?? {});
      if (!server.status) throw new TypeError("Failed to fetch");
      return server.status;
    },
    () => {},
    { getElementById: (id: string) => (id === "sync-chip" ? chip : null) },
    syncDot, syncChipText,
    () => "2 hours ago",
    // The real Date, with "now" under the test's hand.
    class extends Date {
      static now() {
        return clock.now;
      }
    },
    () => 0, () => {},
    (key: string) => stored.get(key) ?? null,
  ) as () => Promise<void>;
  return { poll, sent, clock, activity, stored, chip, syncDot, syncChipText, server };
}

test("a status poll that fails does not use up the news that someone is here", async () => {
  const h = pollHarness({ can: STAFF });
  // Gwen moves the mouse; the poll that would tell the server fails.
  h.clock.now += 30_000;
  h.activity.lastInputAt = h.clock.now;
  h.clock.now += 30_000;
  h.server.status = null;
  await h.poll();
  assert.deepEqual(h.sent[0], {}, "the first poll after input is not marked idle");
  assert.equal(h.syncChipText.textContent, "Data status unavailable");
  // A minute on, no new input. The server still has not heard of that mouse move.
  h.clock.now += 60_000;
  h.server.status = { release: { version: "1.20.0" }, running: false, entities: [], recentRuns: [] };
  await h.poll();
  assert.deepEqual(h.sent[1], {}, "the poll after a failed one said nobody was here, though the server never heard otherwise");
  // That one got through: from here a quiet minute is reported as quiet.
  h.clock.now += 60_000;
  await h.poll();
  assert.deepEqual(h.sent[2], { "x-idle": "1" });
  // And a quiet poll that fails changes nothing: the next is still quiet, until there is input.
  h.server.status = null;
  h.clock.now += 60_000;
  await h.poll();
  assert.deepEqual(h.sent[3], { "x-idle": "1" });
  h.server.status = { release: { version: "1.20.0" }, running: false, entities: [], recentRuns: [] };
  h.activity.lastInputAt = h.clock.now + 5000;
  h.clock.now += 60_000;
  await h.poll();
  assert.deepEqual(h.sent[4], {});
  // Input while a poll is on its way is not counted as told: the next poll carries it.
  const mid = pollHarness({ can: STAFF });
  const asked = mid.poll();
  mid.activity.lastInputAt = mid.clock.now + 200;
  mid.clock.now += 400;
  await asked;
  mid.clock.now += 60_000;
  await mid.poll();
  assert.deepEqual(mid.sent, [{}, {}]);
});

test("the status poll passes on what another tab or the Connection console reported, once, and nothing dated in the future", async () => {
  const h = pollHarness({ can: ADMIN });
  const marks = () => h.sent.map((headers) => (headers["x-idle"] ? "nobody here" : "someone here"));
  // The page has just opened, then a minute with nobody anywhere.
  await h.poll();
  h.clock.now += 60_000;
  await h.poll();
  assert.deepEqual(marks(), ["someone here", "nobody here"]);
  // Paul is at work in the Connection console, which has no poll of its own. It
  // left the time of his last key in storage; this tab, behind it, was not touched.
  h.clock.now += 60_000;
  h.stored.set("afLastInput", String(h.clock.now - 20_000));
  await h.poll();
  assert.equal(marks()[2], "someone here", "the server was told nobody was here while an admin worked in the console");
  // Passed on once: with nothing new the next minute is quiet again.
  h.clock.now += 60_000;
  await h.poll();
  assert.equal(marks()[3], "nobody here", "one report of input kept every later poll counting as activity");
  // Heard as a storage event counts the same, and a poll that fails does not use the news up.
  h.clock.now += 60_000;
  h.activity.lastSharedAt = h.clock.now - 5000;
  const working = h.server.status;
  h.server.status = null;
  await h.poll();
  h.server.status = working;
  h.clock.now += 60_000;
  await h.poll();
  h.clock.now += 60_000;
  await h.poll();
  assert.deepEqual(marks().slice(4), ["someone here", "someone here", "nobody here"]);
  // A time later than now is not news of anyone (the clock was put back, or something
  // else wrote there): it must not hold the session open, however long it stays.
  for (const junk of [String(h.clock.now + 3_600_000 * 24), "soon", "", "-1"]) {
    h.stored.set("afLastInput", junk);
    h.clock.now += 60_000;
    await h.poll();
    assert.equal(marks().at(-1), "nobody here", `afLastInput = ${JSON.stringify(junk)} counted as someone being here`);
  }
  // This tab's own input still does, whatever storage holds.
  h.clock.now += 60_000;
  h.activity.lastInputAt = h.clock.now - 1000;
  await h.poll();
  assert.equal(marks().at(-1), "someone here");
});

test("the status chip: only an admin is pointed at Data & Sync, and only an admin's tooltip carries the error", async () => {
  const failed = (error: string) => ({
    release: { version: "1.20.0" },
    running: false,
    entities: [{ entity: "items", last_synced_at: "2026-12-15T00:00:00.000Z" }],
    recentRuns: [{ id: 41, status: "success", stats: { on_order_below_myob: [], on_order_below_myob_error: error } }],
  });
  // An admin gets today's answer and today's chip.
  const admin = pollHarness({ can: ADMIN });
  admin.server.status = failed('relation "purchase_order_lines" does not exist');
  await admin.poll();
  assert.equal(admin.syncChipText.textContent, "On order check did not run — see Data & Sync");
  assert.equal(admin.chip.title, 'On order check failed: relation "purchase_order_lines" does not exist');
  // Anyone else is sent the fixed word "failed" in place of the error, and cannot open Data & Sync.
  const staff = pollHarness({ can: STAFF });
  staff.server.status = failed("failed");
  await staff.poll();
  assert.equal(staff.syncChipText.textContent, "On order check did not run");
  assert.equal(staff.chip.title, "");
  assert.equal(staff.syncDot.className, "dot warn");
  // Even if error text did arrive, it is not put where a non-admin can read it.
  staff.server.status = failed("MYOB token exchange failed (400)");
  await staff.poll();
  assert.equal(staff.chip.title, "");
  assert.doesNotMatch(staff.syncChipText.textContent, /Data & Sync|token/);
  // The item list is not error text: everyone's tooltip names the items.
  for (const h of [admin, staff]) {
    h.server.status = { ...failed("failed"), recentRuns: [{ id: 42, status: "success", stats: { on_order_below_myob: ["N12S16", "BN1675G"], on_order_below_myob_error: null } }] };
    await h.poll();
    assert.equal(h.chip.title, "On order below MYOB: N12S16, BN1675G");
    assert.equal(h.syncChipText.textContent, "On order below MYOB on 2 items — check again after the next sync");
  }
  // All clear reads the same for both.
  for (const h of [admin, staff]) {
    h.server.status = { ...failed("failed"), recentRuns: [{ id: 43, status: "success", stats: { on_order_below_myob: [], on_order_below_myob_error: null } }] };
    await h.poll();
    assert.equal(h.chip.title, "");
    assert.equal(h.syncChipText.textContent, "Data synced 2 hours ago");
  }
});

/* ----- frontend-4: the Connection console ----- */

/** app.js, whole, run against index.html's elements and a pretend server. */
function loadConsole(
  answer: (method: string, url: string) => Reply,
  local: Record<string, string> | ReturnType<typeof fakeStorage> = {},
  clock = { now: 1_800_000_000_000 },
) {
  const storage = "getItem" in local ? (local as ReturnType<typeof fakeStorage>) : fakeStorage(local as Record<string, string>);
  const page = fakeElements(indexHtml);
  const sent: string[] = [];
  const went: string[] = [];
  const timers: number[] = [];
  const windowListeners: Record<string, Listener[]> = {};
  const body = new FakeEl("body", false, page);
  const made: FakeEl[] = [];
  const el = (id: string) => {
    const found = page.el(id);
    assert.ok(found, `index.html has no #${id}`);
    return found;
  };
  // Assigning innerHTML on the buttons' holder empties it, as in a browser.
  const actions = el("actions");
  Object.defineProperty(actions, "innerHTML", { get: () => "", set: () => void (actions.children.length = 0) });
  /** What can be seen of the connection details at this moment. */
  const showing = () => (body.hidden ? "nothing" : `${el("meta-user").textContent} / ${el("meta-company").textContent}`);
  new Function(
    "document", "window", "location", "history", "fetch", "confirm", "alert", "localStorage", "Date",
    "setInterval", "setTimeout", "clearInterval", "clearTimeout",
    app,
  )(
    { body, getElementById: (id: string) => page.el(id), createElement: (name: string) => (made.push(new FakeEl(`new-${name}`, false, page)), made.at(-1)) },
    {
      addEventListener: (type: string, fn: Listener) => void (windowListeners[type] ??= []).push(fn),
      removeEventListener: (type: string, fn: Listener) => void (windowListeners[type] = (windowListeners[type] ?? []).filter((f) => f !== fn)),
    },
    {
      href: "https://dashboard.test/",
      search: "",
      replace: (url: string) => void went.push(`${url} (showing ${showing()})`),
      assign: (url: string) => void went.push(`${url} (showing ${showing()})`),
      reload: () => void went.push(`reload (showing ${showing()})`),
    },
    { replaceState() {} },
    async (url: string, init: { method?: string } = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      sent.push(`${method} ${url}`);
      const reply = answer(method, url);
      if (reply === "fail" || reply === "hang") throw new TypeError("Failed to fetch");
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body ?? {} };
    },
    () => true,
    () => {},
    storage,
    // The real Date, with "now" under the test's hand.
    class extends Date {
      static now() {
        return clock.now;
      }
    },
    // Timers are recorded and never run: a real one would keep the test run alive (it would hang, not fail).
    (_fn: unknown, ms: number) => timers.push(ms),
    (_fn: unknown, ms: number) => timers.push(ms),
    () => {},
    () => {},
  );
  return {
    sent,
    went,
    timers,
    el,
    actions,
    local: storage,
    clock,
    settle: () => new Promise<void>((resolve) => setImmediate(resolve)),
    button: (text: string) => {
      const found = actions.children.find((b) => b.textContent === text);
      assert.ok(found, `no "${text}" among: ${actions.children.map((b) => b.textContent).join(", ")}`);
      return found;
    },
    fireWindow: async (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of windowListeners[type] ?? []) await fn(event);
    },
  };
}

/** A server with MYOB connected, and whatever `session` says about who is signed in. */
const consoleServer = (session: () => Reply) => (_method: string, url: string): Reply => {
  if (url === "/api/session") return session();
  if (url === "/auth/status")
    return { status: 200, body: { configured: true, activeBusinessId: "b1", connections: [{ businessId: "b1", username: "accounts@allied.example", displayName: "Allied Fastenings Ltd", tokenExpiresAt: null, scope: "" }] } };
  if (url === "/api/connection/probe") return { status: 200, body: { summary: { okCount: 0, total: 0 }, groups: [], probedAt: "2026-12-15T00:00:00.000Z" } };
  return { status: 404 };
};

test("Connection console: a sign-out or a change of person in another tab takes its details off the screen", async () => {
  const c = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })));
  await c.settle();
  assert.equal(c.el("meta-user").textContent, "accounts@allied.example");
  // Something else in storage is nobody's business here.
  await c.fireWindow("storage", { key: "afLastInput", newValue: "1" });
  assert.deepEqual(c.went, []);
  // Switch user, an idle sign-out or a new sign-in in a dashboard tab.
  await c.fireWindow("storage", { key: "afSessionChange", newValue: "1" });
  assert.deepEqual(c.went, ["reload (showing nothing)"], "the console went on showing Allied's MYOB connection to whoever came next");
  // A dashboard tab locking itself for idleness says so before it has reached
  // the server, and may never reach it: the console goes then, not after.
  const idle = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })));
  await idle.settle();
  await idle.fireWindow("storage", { key: "afSignOutNote", newValue: null });
  await idle.fireWindow("storage", { key: "afSignOutNote", newValue: "expired" });
  assert.deepEqual(idle.went, []);
  await idle.fireWindow("storage", { key: "afSignOutNote", newValue: "idle" });
  assert.deepEqual(idle.went, ["reload (showing nothing)"], "a console tab stayed open under an admin the dashboard had just signed out for idleness");
  // Back or Forward to a console the browser kept as it was.
  const kept = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })));
  await kept.settle();
  await kept.fireWindow("pageshow", { persisted: false });
  assert.deepEqual(kept.went, []);
  await kept.fireWindow("pageshow", { persisted: true });
  assert.deepEqual(kept.went, ["reload (showing nothing)"]);
});

test("Connection console: after an idle sign-out the server never heard of, it does not open for whoever is next", async () => {
  // The dashboard locked itself for idleness but could not tell the server, so
  // the last admin's session still answers for a minute or so. Someone opens the console.
  const c = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })), { afSignOutNote: "idle" });
  await c.settle();
  assert.equal(c.went.length, 1, "the console opened on the last admin's session");
  assert.match(c.went[0], /^\/dashboard /);
  // Nothing was asked, so nothing counted as that admin being here; the dashboard finishes the sign-out.
  assert.deepEqual(c.sent, []);
  assert.equal(c.el("meta-user").textContent, "");
  assert.equal(c.actions.children.length, 0, "no Disconnect to press");
  // Any other time it opens as it always did, and a browser that keeps nothing is not shut out.
  for (const local of [{}, { afSignOutNote: "expired" }, { afLastUser: "1" }] as Record<string, string>[]) {
    const usual = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })), local);
    await usual.settle();
    assert.deepEqual(usual.went, []);
    assert.equal(usual.el("meta-user").textContent, "accounts@allied.example");
  }
});

test("Connection console: Connect asks who is signed in first, and never lands on a page of JSON", async () => {
  let session: Reply = { status: 200, body: PAUL };
  const c = loadConsole(consoleServer(() => session));
  await c.settle();
  // Still an admin: on to MYOB.
  await c.button("Reconnect MYOB").fire("click");
  await c.settle();
  assert.deepEqual(c.sent.slice(-1), ["GET /api/session"]);
  assert.equal(c.went.length, 1);
  assert.match(c.went[0], /^\/auth\/login /);
  // Twenty minutes later the session has lapsed: the dashboard, which has the sign-in screen.
  for (const lapsed of [PLEASE_SIGN_IN("idle"), { status: 200, body: GWEN }, { status: 200, body: { ...PAUL, mustChangePassword: true } }] as Reply[]) {
    session = { status: 200, body: PAUL };
    const again = loadConsole(consoleServer(() => session));
    await again.settle();
    session = lapsed;
    await again.button("Reconnect MYOB").fire("click");
    await again.settle();
    assert.equal(again.went.length, 1, JSON.stringify(lapsed));
    assert.match(again.went[0], /^\/dashboard /, "Reconnect led somewhere other than the dashboard's sign-in");
  }
  // Can't tell (no connection, or the server is in trouble): stay put and say so.
  for (const trouble of ["fail", { status: 503, body: { error: "DATABASE_URL is not configured." } }] as Reply[]) {
    session = { status: 200, body: PAUL };
    const stuck = loadConsole(consoleServer(() => session));
    await stuck.settle();
    session = trouble;
    await stuck.button("Reconnect MYOB").fire("click");
    await stuck.settle();
    assert.deepEqual(stuck.went, []);
    assert.match(stuck.el("meta-status").textContent, trouble === "fail" ? /Can't reach the dashboard/ : /DATABASE_URL is not configured/);
  }
  // The link is still a link to /auth/login (open in a new tab, copy address), with the check on a plain click.
  assert.match(app, /connect\.href = "\/auth\/login";/);
});

/* ----- D10: the dashboard's idle clock hears the Connection console ----- */

test("Connection console: someone working in it is reported where the dashboard's idle clock reads, as a dashboard tab reports it", async () => {
  const c = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })));
  await c.settle();
  // Opening it for an admin counts, as opening the dashboard does.
  assert.equal(c.local.getItem("afLastInput"), String(c.clock.now), "the console left no word of anyone being here");
  // The same events dashboard.js listens for, the time in milliseconds, and at most one write in five seconds.
  const events = /^const ACTIVITY_EVENTS = (\[.*\]);$/m.exec(dashboard)?.[1];
  assert.equal(events, '["mousemove", "mousedown", "keydown", "touchstart", "scroll"]');
  assert.ok(app.includes(`const ACTIVITY_EVENTS = ${events};`), "the console listens for other events than the dashboard does");
  const opened = c.clock.now;
  c.clock.now += 4999;
  await c.fireWindow("mousemove");
  assert.equal(c.local.getItem("afLastInput"), String(opened), "written more often than every five seconds");
  for (const type of JSON.parse(events) as string[]) {
    c.clock.now += 5000;
    await c.fireWindow(type);
    assert.equal(c.local.getItem("afLastInput"), String(c.clock.now), type);
  }
  // Only that one key is written, and nothing else is asked of the server for it.
  assert.deepEqual([...c.local.kept.keys()], ["afLastInput"]);
  // What a person does, never the passing of time: a timer would report an empty desk as someone there.
  assert.deepEqual(c.timers, [], "the console set a timer: it must report what a person does, never the passing of time");
  assert.deepEqual(c.sent, ["GET /api/session", "GET /auth/status", "GET /api/connection/probe"]);

  // Once the page gives itself up (a change of person, an idle sign-out, a page brought back) it speaks for nobody.
  for (const event of [{ key: "afSessionChange", newValue: "1" }, { key: "afSignOutNote", newValue: "idle" }]) {
    const gone = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })));
    await gone.settle();
    const before = gone.local.getItem("afLastInput");
    gone.clock.now += 60_000;
    await gone.fireWindow("storage", event);
    assert.deepEqual(gone.went, ["reload (showing nothing)"]);
    for (const type of ["mousemove", "keydown"]) await gone.fireWindow(type);
    assert.equal(gone.local.getItem("afLastInput"), before, `after ${event.key} the console still reported activity`);
  }

  // Nothing is reported for anyone but an admin whose session has answered.
  for (const who of [PLEASE_SIGN_IN("idle"), { status: 200, body: GWEN }, { status: 200, body: { ...PAUL, mustChangePassword: true } }, "fail", { status: 503, body: { error: "DATABASE_URL is not configured." } }] as Reply[]) {
    const shut = loadConsole(consoleServer(() => who));
    await shut.settle();
    for (const type of ["mousemove", "keydown"]) await shut.fireWindow(type);
    assert.equal(shut.local.getItem("afLastInput"), null, `reported for ${JSON.stringify(who)}`);
  }
  // Nor after an idle sign-out the server never heard of: that session must be left to end.
  const idle = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })), { afSignOutNote: "idle" });
  await idle.settle();
  await idle.fireWindow("mousemove");
  assert.equal(idle.local.getItem("afLastInput"), null);
  // A browser that keeps nothing: the page works all the same.
  const none = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })), {
    kept: new Map<string, string>(),
    getItem: () => null,
    setItem: () => {
      throw new Error("storage is off");
    },
    removeItem: () => {},
  });
  await none.settle();
  await none.fireWindow("keydown");
  assert.equal(none.el("meta-user").textContent, "accounts@allied.example");
});

test("an admin at work in the Connection console is not signed out by a dashboard tab left open behind it", async () => {
  // One browser: a dashboard tab on Paul's session (15-minute idle limit), and the console in another tab.
  const tab = fakeTab();
  const p = loadPage(tab, (method) => (method === "GET" ? { status: 200, body: PAUL } : "hang"));
  await p.shell.startSession();
  assert.equal(p.shell.session?.idleSeconds, 900);
  const c = loadConsole(consoleServer(() => ({ status: 200, body: PAUL })), tab.local, tab.clock);
  await c.settle();
  // Twenty minutes in the console, a key every half minute. Nobody touches the dashboard tab.
  for (let i = 1; i <= 40; i++) {
    tab.clock.now += 30_000;
    await c.fireWindow("keydown");
    p.runTimers(1000);
    assert.equal(p.pageOff(), false, `the dashboard tab signed Paul out ${i / 2} minutes into his work in the console`);
    assert.equal(p.el("idle-banner").hidden, true, `the dashboard tab warned of a sign-out ${i / 2} minutes into his work in the console`);
  }
  assert.deepEqual(p.sent.filter((s) => s.method === "DELETE"), []);
  // He stops. Fifteen minutes after his last key the dashboard signs him out, as it would have for its own page.
  tab.clock.now += 899_000;
  p.runTimers(1000);
  assert.equal(p.pageOff(), false);
  assert.equal(p.el("idle-banner").hidden, false);
  tab.clock.now += 1000;
  p.runTimers(1000);
  assert.equal(p.pageOff(), true, "console activity kept the dashboard open past the idle limit");
  assert.deepEqual(p.sent.filter((s) => s.method === "DELETE").map((s) => s.url), ["/api/session?reason=idle"]);
});
