import crypto from "node:crypto";
import type { Role } from "./permissions.js";

/**
 * Sessions (1.20): the cookie, what is stored for it, and when it stops
 * counting. Everything here is pure: the values, times and headers are passed
 * in, so the rules can be tested on their own and read the same on Render and
 * on a development copy.
 *
 * Signing in sets one cookie, `af_session`, holding 32 random bytes. The
 * database keeps only its SHA-256 (platform_sessions.token_hash), so a copy
 * of the database cannot be replayed as anyone's session. The cookie is
 * HttpOnly (page script cannot read it) and SameSite=Strict (another site
 * cannot make the browser send it), and every write must also carry a token
 * derived from it (csrfToken below).
 */

/** The session cookie. A request that carries it is judged by it alone, never by a key. */
export const SESSION_COOKIE = "af_session";
/**
 * Marks the browser a wrong code came from (signIn.ts): 16 random bytes, sent
 * only to the sign-in route. It lets a person's own typos be forgiven when
 * they then get the code right, without forgiving anybody else's guesses.
 */
export const TRY_COOKIE = "af_try";

/** A1.4: a login signs itself out after 15 minutes without activity. */
export const IDLE_SECONDS = 15 * 60;
/** Any session without "keep me signed in" ends after 12 hours, however busy. */
export const SESSION_SECONDS = 12 * 60 * 60;
/** A1.3: an admin who ticked "Keep me signed in on this computer for 30 days". */
export const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
/**
 * The browser signs an idle page out itself at IDLE_SECONDS; the server waits
 * this much longer before ending the session, so the browser's own sign-out
 * (and its "signed out after 15 minutes" note) normally gets there first, and
 * a last-active time that is up to TOUCH_SECONDS stale never ends a session
 * that was in use.
 */
export const IDLE_GRACE_SECONDS = 60;
/** last_active_at is written at most this often per session, not on every request. */
export const TOUCH_SECONDS = 30;
/** How long a browser keeps its wrong-code mark. */
export const TRY_SECONDS = 12 * 60 * 60;

/* ---------- values ---------- */

/** A new session cookie value: 32 random bytes, base64url (43 characters). */
export function newSessionValue(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** A new wrong-code mark value: 16 random bytes, base64url (22 characters). */
export function newTryValue(): string {
  return crypto.randomBytes(16).toString("base64url");
}

/** Whether `value` has the shape of a mark this server issued. Anything else is replaced, never stored. */
export function isTryValue(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** What is stored for a session cookie value (platform_sessions.token_hash). The value itself is never stored. */
export function tokenHash(cookieValue: string): string {
  return sha256Hex(cookieValue);
}

/** What is stored beside a wrong code for the browser it came from (failed_log[].mark). */
export function tryMark(tryValue: string): string {
  return sha256Hex(tryValue);
}

/* ---------- the Cookie header ---------- */

/**
 * The value of cookie `name` in a Cookie header: null when the request does
 * not carry it, and "" when it carries it empty. Callers that ask "is there a
 * session cookie at all?" must test for null, because a cookie that is
 * present but wrong is a 401 and must never fall through to a key.
 *
 * When a name appears twice the first wins, which is the more specific path
 * in every browser. Values are returned as sent: ours are base64url and need
 * no decoding.
 */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * Should cookies be marked Secure (sent over https only)? Yes on Render, and
 * anywhere the dashboard's own address is https. The local preview is plain
 * http://localhost, where a Secure cookie would never come back.
 */
export function cookieSecure(onRender: boolean, appBaseUrl: string): boolean {
  return onRender || /^https:/i.test(appBaseUrl.trim());
}

function cookie(name: string, value: string, path: string, secure: boolean, maxAgeSeconds: number | null): string {
  return [
    `${name}=${value}`,
    `Path=${path}`,
    "HttpOnly",
    "SameSite=Strict",
    ...(secure ? ["Secure"] : []),
    ...(maxAgeSeconds === null ? [] : [`Max-Age=${maxAgeSeconds}`]),
  ].join("; ");
}

/**
 * The Set-Cookie value that signs a browser in. `maxAgeSeconds` null makes
 * it a session cookie, gone when the browser closes; a number keeps it that
 * long (the 30-day tick). Take both from sessionShape.
 */
export function sessionCookie(value: string, opts: { secure: boolean; maxAgeSeconds: number | null }): string {
  return cookie(SESSION_COOKIE, value, "/", opts.secure, opts.maxAgeSeconds);
}

/** The Set-Cookie value that removes the session cookie (sign-out, or a session that has ended). */
export function clearedSessionCookie(opts: { secure: boolean }): string {
  return cookie(SESSION_COOKIE, "", "/", opts.secure, 0);
}

/** The Set-Cookie value for a wrong-code mark: 12 hours, and sent back only to the sign-in route. */
export function tryCookie(value: string, opts: { secure: boolean }): string {
  return cookie(TRY_COOKIE, value, "/api/session", opts.secure, TRY_SECONDS);
}

/* ---------- the write token ---------- */

/**
 * The token every write must send back in `x-csrf-token`:
 * base64url(HMAC-SHA256(AUTH_SECRET, "csrf:" + cookie value)).
 *
 * Another site can make a browser send a request but cannot read this value,
 * so it cannot forge a write. And because it is derived from the session
 * cookie, a tab still showing the previous person after "Switch user" holds a
 * token for a session that has gone, and cannot write as the new person.
 */
export function csrfToken(authSecret: string, cookieValue: string): string {
  return crypto.createHmac("sha256", authSecret).update(`csrf:${cookieValue}`).digest("base64url");
}

/** Is `provided` the write token for this session cookie? Compared in constant time; a missing header is no. */
export function csrfMatches(authSecret: string, cookieValue: string, provided: string | undefined): boolean {
  if (!provided) return false;
  // Hash both sides first so the buffers are the same length whatever was sent.
  const sent = crypto.createHash("sha256").update(provided).digest();
  const expected = crypto.createHash("sha256").update(csrfToken(authSecret, cookieValue)).digest();
  return crypto.timingSafeEqual(sent, expected);
}

/* ---------- how long a session lasts ---------- */

/** What a new session is given: when it ends, its idle limit, and how long the browser keeps the cookie. */
export interface SessionShape {
  /** The absolute end (platform_sessions.expires_at). */
  expiresAt: Date;
  /** Seconds without activity before it ends; null for no idle limit. */
  idleSeconds: number | null;
  /** Max-Age for the cookie; null for a session cookie. */
  cookieMaxAgeSeconds: number | null;
}

/**
 * The shape of a new session. Staff, warehouse, and an admin who did not
 * tick the box: gone when the browser closes, after 15 idle minutes, or after
 * 12 hours. Only an admin who ticked "Keep me signed in on this computer for
 * 30 days" gets 30 days with no idle limit. The tick is opt-in so that an
 * admin who signs in on a counter PC to unlock someone does not leave that PC
 * an admin for a month. `remember` from anyone but an admin is ignored.
 */
export function sessionShape(role: Role, remember: boolean, now: Date): SessionShape {
  if (role === "admin" && remember === true) {
    return {
      expiresAt: new Date(now.getTime() + REMEMBER_SECONDS * 1000),
      idleSeconds: null,
      cookieMaxAgeSeconds: REMEMBER_SECONDS,
    };
  }
  return {
    expiresAt: new Date(now.getTime() + SESSION_SECONDS * 1000),
    idleSeconds: IDLE_SECONDS,
    cookieMaxAgeSeconds: null,
  };
}

/* ---------- is this session still good? ---------- */

/** The part of a stored session these rules read. */
export interface SessionTimes {
  lastActiveAt: Date;
  expiresAt: Date;
  idleSeconds: number | null;
  endedAt: Date | null;
  endedReason: string | null;
}

/** "ok", or why not: also the `reason` of the 401 the browser is sent. */
export type SessionState = "ok" | "idle" | "expired" | "ended";

/**
 * Whether a stored session still signs its browser in at `now`.
 *
 *   ended    it was ended (sign-out, switch, a reset, a deactivation)
 *   expired  past its absolute end
 *   idle     nothing has used it for its idle limit plus the grace minute
 *
 * "idle" and "expired" are returned both for a session that has just crossed
 * the line and for one already ended for that reason (so a second tab is told
 * why it was signed out). In either case the caller ends it with signOut,
 * which does nothing, and logs nothing, when it has already ended. The caller
 * also checks that the login itself is still active.
 */
export function sessionState(session: SessionTimes, now: Date): SessionState {
  if (session.endedAt) {
    return session.endedReason === "idle" || session.endedReason === "expired" ? session.endedReason : "ended";
  }
  if (now.getTime() >= session.expiresAt.getTime()) return "expired";
  if (session.idleSeconds !== null) {
    const idleMs = now.getTime() - session.lastActiveAt.getTime();
    if (idleMs > (session.idleSeconds + IDLE_GRACE_SECONDS) * 1000) return "idle";
  }
  return "ok";
}

/**
 * Should this request move the session's last-active time?
 *
 * Not when it carries `x-idle: 1`: the page polls once a minute by itself,
 * and sends that header when nobody has touched it since the last poll. If
 * the poll counted as activity, an abandoned page would stay signed in for
 * ever. And not when the stored time is under 30 seconds old, so a page that
 * makes twenty requests writes the row once.
 */
export function shouldTouch(session: { lastActiveAt: Date }, now: Date, idleHeader: string | undefined): boolean {
  if (idleHeader?.trim() === "1") return false;
  return now.getTime() - session.lastActiveAt.getTime() >= TOUCH_SECONDS * 1000;
}

/* ---------- what is recorded about the caller ---------- */

/** How many entries of an X-Forwarded-For chain are kept, counted from the right. */
const ADDRESS_ENTRIES = 3;

/**
 * An address reduced to what an address can contain (hex digits, dots,
 * colons, commas, spaces), then to its last three comma-separated entries
 * and at most 100 characters, or null when nothing is left. X-Forwarded-For
 * is whatever the caller's side chose to send, and this goes into the
 * activity log and onto the Users page, so nothing that could be a name, a
 * code or markup is let through.
 *
 * The RIGHT-hand end is the one kept, because that is the end to believe:
 * each proxy on the way in adds the address it really saw after whatever the
 * header already held, so the left is the caller's to invent and to pad.
 * Kept from the left, a dozen made-up addresses pushed the real one out of
 * what was stored. Empty entries are dropped first, so commas cannot do the
 * same. When three long addresses still pass 100 characters, the cut is
 * taken off the left again.
 */
export function cleanAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const entries = raw
    .replace(/[^0-9a-fA-F.:, ]/g, "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  // A cut that lands on a separator would leave it in front: taken off.
  const cleaned = entries.slice(-ADDRESS_ENTRIES).join(", ").slice(-100).replace(/^[, ]+/, "");
  return cleaned || null;
}

/**
 * The "reported address" of a request: the end of the X-Forwarded-For chain
 * on Render (the socket there is only Render's proxy), else the socket
 * address. It can be forged and is shown for information only, never used to
 * decide anything. `trust proxy` stays off for the same reason.
 */
export function reportedAddress(from: {
  onRender: boolean;
  forwardedFor: string | undefined;
  socketAddress: string | undefined;
}): string | null {
  return (from.onRender ? cleanAddress(from.forwardedFor) : null) ?? cleanAddress(from.socketAddress);
}

/** A User-Agent header as stored on the session: cut to 200 characters; null when absent. */
export function cutUserAgent(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  return raw.trim().slice(0, 200) || null;
}
