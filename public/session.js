/*
 * Who is signed in, and what that lets the page show (1.20).
 *
 * Kept apart from dashboard.js, like release-banner.js and order-list.js, so
 * test/session-ui.test.ts can import it: nothing here touches the DOM, the
 * clock or the network. dashboard.js asks these the questions and does the
 * drawing.
 *
 * None of this is the lock. The server checks every request against the
 * signed-in person's permissions; hiding a link or a button here only keeps
 * people from being offered something that would be refused.
 *
 * `can` everywhere below is the object GET /api/session returns: one true or
 * false per permission, plus `admin`.
 */

/** The permission each page needs. `item` is an item page, opened from Inventory. */
export const VIEW_PERMISSION = Object.freeze({
  overview: "overview",
  inventory: "inventory",
  item: "inventory",
  // MYOB's locations and what each holds (1.21): part of Inventory, no tick of its own.
  locations: "inventory",
  // MYOB's AutoBuilds and their recipes (1.22): part of Inventory too, read only.
  autobuild: "inventory",
  products: "products",
  suppliers: "suppliers",
  purchasing: "purchasing",
  counts: "admin",
  data: "admin",
  users: "admin",
  activity: "admin",
});

/** True when the person may open that page. An unknown page, or no session, is a no. */
export function viewAllowed(view, can) {
  // Own keys only: "#/constructor" is a page nobody has.
  if (!Object.prototype.hasOwnProperty.call(VIEW_PERMISSION, view)) return false;
  return can?.[VIEW_PERMISSION[view]] === true;
}

/*
 * Where a bare address opens. Admins land on Overview, as everyone did before
 * sign-ins. Anyone else lands on the first page they have been given, tried in
 * the order they are most likely to work in: a new Staff or Warehouse login
 * has Inventory alone. "none" means nothing has been ticked for them yet.
 */
const LANDING_ORDER = ["inventory", "purchasing", "overview", "products", "suppliers"];

export function landingRoute(can) {
  if (can?.admin === true) return "overview";
  return LANDING_ORDER.find((view) => viewAllowed(view, can)) ?? "none";
}

/** Whether the sidebar shows the link for a page: only pages the person may open. */
export function navVisible(route, can) {
  return viewAllowed(route, can);
}

/*
 * Where an idle session stands (A1.4). `lastInputMs` is the last time anyone
 * touched the dashboard in this browser, in any tab; `idleSeconds` is the
 * session's limit, or null for an admin who chose to stay signed in.
 *
 * The warning covers the last minute, so there is time to move the mouse.
 * `secondsLeft` is null when there is no limit.
 */
export const IDLE_WARNING_SECONDS = 60;

export function idleState(nowMs, lastInputMs, idleSeconds) {
  const limit = Number(idleSeconds);
  if (idleSeconds == null || !Number.isFinite(limit) || limit <= 0)
    return { warn: false, signOut: false, secondsLeft: null };
  const idleFor = Math.max(0, (nowMs - lastInputMs) / 1000);
  const secondsLeft = Math.max(0, Math.ceil(limit - idleFor));
  const signOut = idleFor >= limit;
  return { warn: !signOut && secondsLeft <= IDLE_WARNING_SECONDS, signOut, secondsLeft };
}

/*
 * What is wrong with a sign-in form before it is sent, or null. Shape only:
 * whether a name and code match is the server's to say, and it says the same
 * thing for a wrong name as for a wrong code. `field` is the box to put the
 * cursor in.
 *
 * `kind` is "staff" (name + 4-digit code) or "admin" (email + password).
 */
export function signInProblem(kind, fields) {
  const text = (v) => String(v ?? "").trim();
  if (kind === "admin") {
    if (!text(fields?.email)) return { field: "email", message: "Type your email address." };
    // A password is taken as typed: a space at either end may be part of it.
    if (!String(fields?.password ?? "")) return { field: "password", message: "Type your password." };
    return null;
  }
  if (!text(fields?.name)) return { field: "name", message: "Type your name." };
  if (!/^\d{4}$/.test(String(fields?.code ?? ""))) return { field: "code", message: "Your code is 4 digits." };
  return null;
}

/*
 * What a 401 means.
 *
 * From 1.20 the server's own "you are not signed in" always carries
 * `needsSignIn`: that is "sign_in", and the page shows the sign-in screen.
 *
 * A 401 without it, from the session or the dashboard's own data routes, can
 * only come from a server older than 1.20, which wants the old access key:
 * the dashboard was rolled back, or this request landed on the old instance
 * while a deploy was cutting over. That is "old_server": a sign-in screen
 * would be no use there, so the page says it was changed back instead.
 *
 * The Users and Activity pages' routes (/api/admin/) count among them. An
 * older server has no such routes, but it guarded everything under /api, so
 * it answers them the same way; and 1.20 never answers them 401 without
 * `needsSignIn`. Otherwise an admin on Users during a rollback would be shown
 * the older server's own words about an access key.
 *
 * Anything else is null and handled as any other refusal. The live MYOB
 * routes, for one, answer 401 for "no company file connected".
 */
export function unauthorisedKind(status, body, url) {
  if (status !== 401) return null;
  if (body?.needsSignIn === true) return "sign_in";
  const path = String(url ?? "").split(/[?#]/)[0];
  if (
    path === "/api/session" ||
    path.startsWith("/api/session/") ||
    path.startsWith("/api/insights/") ||
    path.startsWith("/api/admin/")
  )
    return "old_server";
  return null;
}
