import type { NextFunction, Request, RequestHandler, Response } from "express";
import { authSecret, config, onRender } from "../config.js";
import { hasDatabaseUrl } from "../db.js";
import { displayVersion, release } from "../release.js";
import { keyMatches, legacyKey, toolingKey } from "../routes/guard.js";
import { runAsActor } from "./actor.js";
import { allows, effectiveCan, type Can, type Permission, type Role } from "./permissions.js";
import { csrfToken, readCookie, SESSION_COOKIE, sessionState, shouldTouch, tokenHash } from "./sessions.js";
import { signOut, wrongCodes } from "./signIn.js";
import { authStore, type AuthStore, type SessionRow, type UserRow } from "./store.js";

/**
 * Who a request is from, and what it may reach (1.20).
 *
 * Up to 1.19 one shared key opened every route. Now a request is a signed-in
 * person (the session cookie), Esperion's release tooling (a read-only key),
 * or a tab left open from 1.19 (the old key, which is only told to reload).
 * The checks are in three layers, so each can be read and tested on its own:
 *
 *   authenticate   on /api and /auth: who is this? Nobody: 401.
 *   protect        on each router: may this kind of caller be here at all,
 *                  and is a write really from the page the person is using?
 *   can(...)       on each route: does this login include it?
 *
 * Every route says who may use it at the route itself, with can(...) or
 * open(...), and the server refuses to start when one does not
 * (routeTable.ts). Hiding a tab in the browser is only cosmetic.
 *
 * Nothing the browser sends is ever read as a name: the person is whoever the
 * session belongs to, and the rest of the request runs as them (actor.ts).
 */

/** Who a request is from. */
export type Principal =
  | {
      kind: "user";
      user: { id: number; name: string; role: Role; email: string | null; mustChangeSecret: boolean };
      can: Can;
      /** The stored key of this session (the hash of its cookie), to end it or to spare it. */
      sessionKey: string;
      /** The token this session's writes must send back in `x-csrf-token`. */
      csrf: string;
      idleSeconds: number | null;
      expiresAt: string;
      wrongCodes: number;
    }
  | { kind: "tooling" }
  | { kind: "legacy" };

export type UserPrincipal = Extract<Principal, { kind: "user" }>;

/** Why there is no session: also the `reason` of the 401, which the sign-in screen turns into a sentence. */
export type SignInReason = "none" | "idle" | "expired" | "ended";

/** What identify() found: a principal, or nobody and why. */
export type Identified = { principal: Principal } | { principal: null; reason: SignInReason };

const SOMETHING_WRONG = "Something went wrong. Try again.";
const UPDATED = "The dashboard has been updated. Reload the page.";

/*
 * The principal rides on the request object itself, set once by authenticate.
 * A WeakMap rather than a property: nothing else can set or read it by
 * accident, and it goes when the request does.
 */
const principals = new WeakMap<Request, Principal>();

/** Who this request is from, once authenticate has run; undefined when it has not, or found nobody. */
export function principalOf(req: Request): Principal | undefined {
  return principals.get(req);
}

/*
 * The requests `protect` has run for, kept the same way. can() lets the
 * tooling key through, and asks a signed-in person's write for no token,
 * only because protect has already dealt with both: so can() looks here
 * first, and a route on a router that forgot to mount protect answers
 * nobody instead of everybody.
 */
const protectedRequests = new WeakSet<Request>();

/**
 * The one 401 the sign-in layer sends. JSON, never a redirect: the browser
 * shows its own sign-in screen, and stage-check treats a redirect as a
 * failure. `needsSignIn` is how the browser tells it from the live MYOB
 * routes' 401 for "no company file connected".
 */
export function askToSignIn(res: Response, reason: SignInReason): void {
  res.status(401).json({ error: "Please sign in.", needsSignIn: true, reason });
}

/** GET and HEAD only read. Everything else is a write. */
function isRead(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

/*
 * The two routes anyone may call, by their full path. They are tagged
 * open(...) at the route as well; test/auth-http.test.ts holds the two lists
 * together.
 *
 * Matched exactly. Express would also route "/api/health/" or "/API/health"
 * to the same handler; those spellings are simply not open, and need a
 * sign-in like everything else.
 */
const OPEN_PATHS: ReadonlySet<string> = new Set(["/api/health", "/auth/callback"]);

/** Is this one of the two routes that need no sign-in? */
export function isOpenPath(req: Request): boolean {
  return OPEN_PATHS.has(req.baseUrl + req.path);
}

/** The host (with any port) of an address, lower-cased; null when it is not an address at all. */
function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** What the checks need from outside. The app's own are at the bottom; tests pass theirs. */
export interface AuthDeps {
  store: AuthStore;
  now: () => Date;
  /**
   * AUTH_SECRET. A function, asked on each use: on Render it throws when the
   * secret is missing, and that must happen at boot (index.ts asks then), not
   * when this file is imported by a test or the build.
   */
  authSecret: () => string;
  /** TOOLING_ACCESS_KEY, or undefined when there is no tooling access. */
  toolingKey: () => string | undefined;
  /** DASHBOARD_ACCESS_KEY: the key of a tab left open from 1.19. */
  legacyKey: () => string | undefined;
  /** False in file-store mode (no DATABASE_URL): there are no logins, so nobody is signed in. */
  hasDatabase: () => boolean;
  /** APP_BASE_URL: the dashboard's own address, for the cookie's Secure flag and the Origin check. */
  appBaseUrl: string;
  onRender: boolean;
}

export interface AuthMiddleware {
  /** What it was made with, for the routers built on it (routes/session.ts, routes/admin.ts). */
  deps: AuthDeps;
  /**
   * Who a request is from, without answering it: the session route uses this
   * directly, because "nobody is signed in" is an ordinary answer there.
   */
  identify(req: Request): Promise<Identified>;
  /** The principal for a stored login and session. `cookieValue` is the session cookie that names it. */
  userPrincipal(user: UserRow, session: SessionRow, cookieValue: string): UserPrincipal;
  /** For a write from a signed-in person: null when it may go ahead, else the body of the 403. */
  writeProblem(req: Request, principal: UserPrincipal): { error: string; reload?: true } | null;
  authenticate: RequestHandler;
  protect: RequestHandler;
}

export function createAuthMiddleware(deps: AuthDeps): AuthMiddleware {
  function userPrincipal(user: UserRow, session: SessionRow, cookieValue: string): UserPrincipal {
    return {
      kind: "user",
      user: { id: user.id, name: user.name, role: user.role, email: user.email, mustChangeSecret: user.mustChangeSecret },
      // Worked out on every request from the stored row, so a tick an admin
      // changes, or a rename, applies from the person's next click.
      can: effectiveCan(user.role, user.grants),
      sessionKey: session.tokenHash,
      csrf: csrfToken(deps.authSecret(), cookieValue),
      idleSeconds: session.idleSeconds,
      expiresAt: session.expiresAt.toISOString(),
      wrongCodes: wrongCodes(user),
    };
  }

  /** The session behind a cookie value, if it still signs its browser in. */
  async function fromCookie(req: Request, cookieValue: string): Promise<Identified> {
    if (!cookieValue || !deps.hasDatabase()) return { principal: null, reason: "none" };
    const hash = tokenHash(cookieValue);
    const found = await deps.store.findSession(hash);
    // A cookie this server holds nothing for: a session cleared out long ago, or never one of ours.
    if (!found) return { principal: null, reason: "ended" };
    const now = deps.now();
    const state = sessionState(found.session, now);
    if (state === "idle" || state === "expired") {
      // Ends it and logs the sign-out; does nothing when it has already ended,
      // so however many tabs notice, there is one row.
      await signOut(deps.store, { tokenHash: hash, reason: state, now });
      return { principal: null, reason: state };
    }
    // A deactivation ends the login's sessions too; this is the second lock on the same door.
    if (state !== "ok" || !found.user.active) return { principal: null, reason: "ended" };
    /*
     * A request with a key header, whatever the key, is not somebody at the
     * 1.20 page, which never sends one: it is the release tooling, or a page
     * from before 1.20 that knows nothing of `x-idle` and polls once a
     * minute. Counted as activity, that poll kept a session alive for its
     * whole 12 hours with nobody there.
     */
    if (req.get("x-dashboard-key") === undefined && shouldTouch(found.session, now, req.get("x-idle"))) {
      // Not waited for: a request should not be held up, or failed, by bookkeeping.
      void Promise.resolve()
        .then(() => deps.store.touchSession(hash, now))
        .catch((err) => console.error("Recording session activity failed:", err));
    }
    return { principal: userPrincipal(found.user, found.session, cookieValue) };
  }

  async function identify(req: Request): Promise<Identified> {
    // Header only. `?key=` is not read: it put the key into addresses.
    const sent = req.get("x-dashboard-key");
    /*
     * The old key first, whatever else the request carries. Only a page from
     * before 1.20 sends it, and once somebody has signed in on that browser
     * the session cookie rides along on its requests. Judged by the cookie,
     * such a tab read as that person, and was sent a 401 when their session
     * ended, which a 1.19 page shows as its old key prompt. So the cookie is
     * not even looked up: the tab gets the "reload" answers below and nothing
     * else. This can only take access away, since this key opens no data.
     */
    if (keyMatches(sent, deps.legacyKey())) return { principal: { kind: "legacy" } };
    /*
     * Then the cookie, and alone. A request that carries a session cookie is
     * judged by it whatever key it carries: a cookie that is no longer good
     * is a 401, never a reason to try the tooling key. Otherwise a browser
     * whose session had ended could go on reading with a key left in a header.
     */
    const cookieValue = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (cookieValue !== null) return fromCookie(req, cookieValue);
    if (keyMatches(sent, deps.toolingKey())) return { principal: { kind: "tooling" } };
    return { principal: null, reason: "none" };
  }

  /*
   * A tab left open from 1.19. It still holds the old key and knows nothing
   * of sign-ins, so a 401 would only make it ask for the key again. What it
   * does understand is `release`: its once-a-minute status poll, and any 409
   * that carries one, raise its "reload" banner. So it is told exactly that,
   * and given no data and no write.
   */
  function answerLegacy(req: Request, res: Response): void {
    const path = req.baseUrl + req.path;
    if (req.method === "GET" && path === "/api/insights/sync/status") {
      res.json({ release });
      return;
    }
    if (path === "/api/insights" || path.startsWith("/api/insights/")) {
      res.status(409).json({ error: UPDATED, release });
      return;
    }
    res.status(403).json({ error: UPDATED });
  }

  /*
   * Resolves who the request is from and runs the rest of it as them.
   * Mounted on /api and /auth (index.ts), ahead of every router.
   *
   * A fault here (the database is down) is answered in one fixed sentence,
   * with the detail on the console only.
   */
  const authenticate: RequestHandler = (req, res, next) => {
    const answered = identify(req).then(
      (who) => {
        if (!who.principal) {
          askToSignIn(res, who.reason);
          return;
        }
        if (who.principal.kind === "legacy") {
          answerLegacy(req, res);
          return;
        }
        principals.set(req, who.principal);
        if (who.principal.kind === "user") {
          // Everything the request goes on to write is logged against this person (changeLog.ts).
          runAsActor({ userId: who.principal.user.id, name: who.principal.user.name }, next);
        } else {
          next();
        }
      },
      (err) => {
        console.error("Checking who is signed in failed:", err);
        res.status(500).json({ error: SOMETHING_WRONG });
      },
    );
    // Whatever might still go wrong while answering goes to the error handler: a rejection nothing holds ends the process.
    answered.catch(next);
  };

  /**
   * Is this request from the dashboard's own page? Browsers say where a
   * request came from, and another site cannot forge either header:
   *   Origin          its host must be ours: the Host this request names, or
   *                   APP_BASE_URL's (behind a proxy that rewrites Host);
   *   Sec-Fetch-Site  must be "same-origin", or "none" (typed or bookmarked).
   * A header that is absent decides nothing; the write token still has to match.
   */
  function fromOurPage(req: Request): boolean {
    const site = req.get("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && site !== "none") return false;
    const origin = req.get("origin");
    if (origin === undefined) return true;
    const host = hostOf(origin);
    return host !== null && (host === req.get("host")?.toLowerCase() || host === hostOf(deps.appBaseUrl));
  }

  function writeProblem(req: Request, principal: UserPrincipal): { error: string; reload?: true } | null {
    /*
     * The token is derived from the session cookie (sessions.ts csrfToken), so
     * it is wrong in two cases: another site made the browser send this, or
     * someone else has signed in on this browser since the tab was drawn. A
     * real tab is told to reload: the page it shows belongs to a session that
     * has gone. Compared in constant time, as the keys are.
     */
    if (!keyMatches(req.get("x-csrf-token"), principal.csrf)) {
      return { error: "Your session has changed. Reload the page.", reload: true };
    }
    if (!fromOurPage(req)) return { error: "That request didn't come from the dashboard. Reload the page and try again." };
    return null;
  }

  /*
   * The checks that hold for a whole router, mounted once on each (after the
   * stale-tab check on /api/insights, so the order is 401, then 409, then 403).
   *
   * It notes each request it has run for, which can() asks for, and carries
   * `protects`, which is how the boot check (routeTable.ts) finds it on a
   * router.
   */
  const protect: RequestHandler = (req, res, next) => {
    protectedRequests.add(req);
    const principal = principalOf(req);
    if (!principal) {
      // Fails closed: a router mounted where authenticate has not run lets nobody in.
      if (isOpenPath(req)) next();
      else askToSignIn(res, "none");
      return;
    }
    if (principal.kind !== "user") {
      /*
       * The tooling key reads the figures: GET and HEAD under /api/insights,
       * whatever a route's own permission. It never writes, and never reaches
       * logins, activity, the live MYOB routes or the MYOB connection. Refused
       * here, at the router, so a route with no can() of its own is covered.
       */
      if (principal.kind === "tooling" && isRead(req.method) && req.baseUrl === "/api/insights") next();
      else res.status(403).json({ error: "This key only reads /api/insights." });
      return;
    }
    if (!isRead(req.method)) {
      const problem = writeProblem(req, principal);
      if (problem) {
        res.status(403).json(problem);
        return;
      }
    }
    // An admin whose password someone else set chooses their own before anything else (/api/session is not behind this).
    if (principal.user.mustChangeSecret) {
      res.status(403).json({ error: "Choose your own password before you carry on.", passwordChangeRequired: true });
      return;
    }
    next();
  };
  Object.assign(protect, { protects: true });

  return { deps, identify, userPrincipal, writeProblem, authenticate, protect };
}

/**
 * The per-route check: allowed with ANY of the listed permissions.
 * can("admin") is admins only; can("signed_in") is anyone signed in.
 *
 * The tooling key passes: protect has already limited it to reading
 * /api/insights, and there it reads every route. With no principal at all it
 * answers the standard 401, so a router mounted in the wrong order lets
 * nobody in rather than everybody.
 *
 * All of that leans on protect having run. Where it has not (a router that
 * never mounted it), the tooling key could write and a person's write would
 * need no token, so can() answers nobody at all there: a 500 in the one fixed
 * sentence, with the route named on the console. The boot check stops such a
 * router before it serves (routeTable.ts); this is for one that got past it.
 *
 * The handler carries its list as `.permissions`, which is how the route
 * table (routeTable.ts) knows the route is tagged, and with what.
 */
export function can(...perms: Permission[]): RequestHandler & { permissions: readonly Permission[] } {
  const handler: RequestHandler = (req, res, next) => {
    if (!protectedRequests.has(req)) {
      console.error(`${req.method} ${req.baseUrl}${req.path}: this route has can(...) on it, but its router never mounted protect. Nobody is let in until it does.`);
      res.status(500).json({ error: SOMETHING_WRONG });
      return;
    }
    const principal = principalOf(req);
    if (!principal) {
      askToSignIn(res, "none");
      return;
    }
    if (principal.kind === "tooling" || (principal.kind === "user" && allows(principal.can, perms))) {
      next();
      return;
    }
    res.status(403).json({ error: "Your login doesn't include this. Ask an admin if you need it.", forbidden: true });
  };
  return Object.assign(handler, { permissions: Object.freeze([...perms]) });
}

/**
 * Marks a route that is deliberately not behind a permission, and says why.
 * It checks nothing; the reason is for whoever reads the route, and `.open`
 * is how the route table tells "open on purpose" from "somebody forgot".
 */
export function open(reason: string): RequestHandler & { open: string } {
  const handler: RequestHandler = (_req, _res, next) => next();
  return Object.assign(handler, { open: reason });
}

/**
 * Registers an async handler so that a rejection reaches the error
 * middleware. Express 4 does not wait for a handler's promise: without this
 * a handler that throws after an `await` leaves the request hanging, and Node
 * ends the whole process on the unhandled rejection.
 */
export function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => unknown): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * The stale-tab rule for routes that are new in 1.20: a write must say which
 * version of the page sent it, and it must be this server's.
 *
 * Stricter than the rule on /api/insights (release.ts staleWriteError), which
 * lets a write with no `x-ui-version` through for the sake of tabs older than
 * 1.0. No page older than 1.20 calls these routes, so a missing header is
 * refused too. A sign-out is never held to this (routes/session.ts): an out of
 * date page must still be able to sign out.
 *
 * Someone signed in is sent `release`, which raises their tab's reload
 * banner. Anyone else (the sign-in form of an out of date page) is told to
 * reload and learns nothing about versions.
 */
export const strictStaleWrites: RequestHandler = (req, res, next) => {
  if (isRead(req.method) || req.get("x-ui-version")?.trim() === release.version) {
    next();
    return;
  }
  if (principalOf(req)) {
    res.status(409).json({
      error: `The dashboard is now on version ${displayVersion(release.version)}. Reload the page to continue.`,
      release,
    });
  } else {
    res.status(409).json({ error: "The dashboard has been updated. Reload the page, then sign in.", reload: true });
  }
};

/**
 * On everything under /api and /auth. `no-store`: what these routes answer is
 * one person's view (their pages, the activity log, a CSV), and on a shared
 * PC neither the browser's cache nor its Back button may show it to the next
 * person. `nosniff`: an answer is never to be read as anything but the type
 * it says it is.
 */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
};

/**
 * What the last-resort error handler (index.ts) answers for an error nothing
 * else caught: the error's own status when it is a 4xx (a body that is not
 * JSON, or too large), else 500.
 *
 * The text of a 500 is one fixed sentence everywhere: a database error can
 * quote the row it stopped on. Under /api/session and /api/admin a 4xx is a
 * fixed sentence as well: the parser's own message quotes what was sent, and
 * what is sent there is a code or a password.
 */
export function errorAnswer(err: unknown, path: string): { status: number; error: string } {
  const claimed = (err as { status?: unknown } | null)?.status;
  const status = typeof claimed === "number" && Number.isInteger(claimed) && claimed >= 400 && claimed < 500 ? claimed : 500;
  if (status === 500) return { status, error: SOMETHING_WRONG };
  const guarded = /^\/api\/(session|admin)(?:[/?]|$)/i.test(path);
  const message = err instanceof Error ? err.message : "";
  return { status, error: guarded || !message ? "That request couldn't be read. Reload the page and try again." : message };
}

/** The app's own: the Postgres store, the real clock, and the server's settings read when asked for. */
export const appAuth: AuthMiddleware = createAuthMiddleware({
  store: authStore,
  now: () => new Date(),
  authSecret: () => authSecret(),
  toolingKey: () => toolingKey(),
  legacyKey: () => legacyKey(),
  hasDatabase: hasDatabaseUrl,
  appBaseUrl: config.appBaseUrl,
  onRender,
});

/** Resolves the principal; 401 when there is none. Mounted on /api and /auth by index.ts. */
export const authenticate: RequestHandler = appAuth.authenticate;

/** The router-level checks. Mounted on every router behind authenticate. */
export const protect: RequestHandler = appAuth.protect;
