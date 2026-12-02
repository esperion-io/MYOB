import { Router } from "express";
import type { Request, RequestHandler } from "express";
import {
  appAuth,
  askToSignIn,
  asyncRoute,
  open,
  principalOf,
  strictStaleWrites,
  type AuthMiddleware,
  type UserPrincipal,
} from "../auth/middleware.js";
import {
  clearedSessionCookie,
  cookieSecure,
  readCookie,
  reportedAddress,
  SESSION_COOKIE,
  sessionCookie,
  TRY_COOKIE,
  tryCookie,
} from "../auth/sessions.js";
import { attemptSignIn, changeOwnPassword, parseSignIn, signOut } from "../auth/signIn.js";

/**
 * Signing in and out (1.20), mounted at /api/session.
 *
 * This router sits AHEAD of the sign-in check on /api (index.ts), because its
 * whole job is to answer people who are not signed in yet. So every route is
 * tagged open(...), and each works out for itself who is asking, with the
 * same function the check uses (auth.identify).
 *
 * Nothing typed into the sign-in boxes is echoed back, logged or put in an
 * error: the rules are in auth/signIn.ts, and a fault here is answered by the
 * error handler in index.ts in one fixed sentence.
 *
 * The router is made by a function so the tests can run it against an
 * in-memory store; the app's own is `sessionRouter`, at the bottom.
 */

/** What GET and POST answer: who is signed in, and what the page may show them. (POST adds `forgivenCodes`.) */
function sessionBody(principal: UserPrincipal) {
  const { user } = principal;
  return {
    user: { id: user.id, name: user.name, role: user.role, email: user.email },
    can: principal.can,
    // Sent back by the page in `x-csrf-token` on every write.
    csrf: principal.csrf,
    idleSeconds: principal.idleSeconds,
    mustChangePassword: user.mustChangeSecret,
    expiresAt: principal.expiresAt,
    // Wrong codes still on this login's count: after a sign-in, ones typed on some other browser.
    wrongCodes: principal.wrongCodes,
  };
}

/** Why the browser says it is signing out. Anything else is recorded as a plain sign-out. */
function signOutReason(sent: unknown): "manual" | "switch" | "idle" {
  return sent === "switch" || sent === "idle" ? sent : "manual";
}

export function createSessionRouter(auth: AuthMiddleware): Router {
  const { deps } = auth;
  const router = Router();

  const secure = () => cookieSecure(deps.onRender, deps.appBaseUrl);
  /** Where the request says it came from. Recorded for information only; see sessions.ts reportedAddress. */
  const addressOf = (req: Request) =>
    reportedAddress({
      onRender: deps.onRender,
      forwardedFor: req.get("x-forwarded-for"),
      socketAddress: req.socket?.remoteAddress,
    });

  /*
   * With no DATABASE_URL (file-store mode) there are no logins to sign in
   * to. Said plainly, as the dashboard's own routes say it, rather than as a
   * 401 that would put up a sign-in screen nobody could get past.
   */
  const needsDatabase: RequestHandler = (_req, res, next) => {
    if (deps.hasDatabase()) {
      next();
      return;
    }
    res.status(503).json({ error: "DATABASE_URL is not configured. The dashboard needs Postgres before anyone can sign in." });
  };
  router.use(needsDatabase);

  /** Who is signed in on this browser, or the 401 that puts up the sign-in screen. */
  router.get("/", open("session"), asyncRoute(async (req, res) => {
    const who = await auth.identify(req);
    if (who.principal?.kind === "user") res.json(sessionBody(who.principal));
    // A key is not a person: nobody is signed in.
    else askToSignIn(res, who.principal ? "none" : who.reason);
  }));

  /*
   * Sign in. A body of the wrong shape is refused first (400), before any
   * hashing and before the database is touched. That is cheap, not free:
   * parseSignIn looks at each box's length before it does anything else with
   * it (see NAME_RAW_MAX in src/auth/signIn.ts).
   *
   * The stale-tab check runs with nobody identified, on purpose: its answer
   * to an out of date sign-in form is "reload, then sign in", with nothing
   * about versions, and reading the session first would spend a database
   * query on every junk request that carried a cookie.
   */
  router.post("/", open("session"), strictStaleWrites, asyncRoute(async (req, res) => {
    const parsed = parseSignIn(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const cookies = req.headers.cookie;
    const result = await attemptSignIn({ store: deps.store, pepper: deps.authSecret() }, parsed.input, {
      now: deps.now(),
      address: addressOf(req),
      userAgent: req.get("user-agent") ?? null,
      tryCookie: readCookie(cookies, TRY_COOKIE),
      // Someone else's session on this browser ends when this sign-in succeeds ("Switch user").
      sessionCookie: readCookie(cookies, SESSION_COOKIE),
    });
    if (!result.ok) {
      if (result.tryCookie) res.setHeader("Set-Cookie", tryCookie(result.tryCookie, { secure: secure() }));
      const { status, error, retryAfterSeconds } = result;
      res.status(status).json(retryAfterSeconds === undefined ? { error } : { error, retryAfterSeconds });
      return;
    }
    res.setHeader("Set-Cookie", sessionCookie(result.cookieValue, { secure: secure(), maxAgeSeconds: result.cookieMaxAgeSeconds }));
    res.json({
      ...sessionBody(auth.userPrincipal(result.user, result.session, result.cookieValue)),
      // Wrong codes this sign-in took off the count: typed on this browser in the ten minutes before it (signIn.ts
      // afterRightSecret). Said here and not by GET, so the page can tell the person once: on a shared PC it may not
      // have been them.
      forgivenCodes: result.forgivenCodes,
    });
  }));

  /*
   * Sign out. Never refused for coming from an out of date page: whatever
   * else is wrong with a tab, it must be able to sign out.
   *
   * With a live session the write token is needed, so another site cannot
   * sign someone out. With none (already ended, or never signed in) there is
   * nothing to protect: the cookie is cleared and the answer is the same.
   */
  router.delete("/", open("session"), asyncRoute(async (req, res) => {
    const who = await auth.identify(req);
    if (who.principal?.kind === "user") {
      const problem = auth.writeProblem(req, who.principal);
      if (problem) {
        res.status(403).json(problem);
        return;
      }
      await signOut(deps.store, {
        tokenHash: who.principal.sessionKey,
        reason: signOutReason(req.query.reason),
        now: deps.now(),
      });
    }
    res.setHeader("Set-Cookie", clearedSessionCookie({ secure: secure() }));
    res.json({ ok: true });
  }));

  /*
   * An admin changes their own password; this is also how the "choose your
   * own password" gate is passed. (Staff and warehouse codes are reset by an
   * admin on the Users page.)
   *
   * A signed-in person's write like any other, so the order is the usual one:
   * 401, then the stale-tab 409, then the write token.
   */
  router.post("/password", open("session"), auth.authenticate, strictStaleWrites, asyncRoute(async (req, res) => {
    const principal = principalOf(req);
    if (principal?.kind !== "user") {
      res.status(403).json({ error: "Sign in to change a password." });
      return;
    }
    const problem = auth.writeProblem(req, principal);
    if (problem) {
      res.status(403).json(problem);
      return;
    }
    const result = await changeOwnPassword(
      { store: deps.store, pepper: deps.authSecret() },
      { userId: principal.user.id, keepTokenHash: principal.sessionKey, current: req.body?.current, next: req.body?.next },
      { now: deps.now(), address: addressOf(req) },
    );
    if (result.ok) {
      res.json({ ok: true });
      return;
    }
    if (result.needsSignIn) {
      // The login was removed or deactivated while this was on its way, or this was the session's fifth wrong
      // current password and the session has just been ended for it (signIn.ts changeOwnPassword).
      askToSignIn(res, "ended");
      return;
    }
    const { status, error, retryAfterSeconds } = result;
    res.status(status).json(retryAfterSeconds === undefined ? { error } : { error, retryAfterSeconds });
  }));

  return router;
}

/** The app's own, on the Postgres store. */
export const sessionRouter = createSessionRouter(appAuth);
