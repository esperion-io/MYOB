import { NO_ACTOR } from "../insights/changeLog.js";
import { runOutsideActor } from "./actor.js";
import type { Role } from "./permissions.js";
import {
  dummyVerify,
  hashSecret,
  PASSWORD_MAX,
  passwordProblem,
  secretSlots,
  SignInBusyError,
  verifySecret,
  type SecretSlots,
} from "./secrets.js";
import {
  cleanAddress,
  cutUserAgent,
  isTryValue,
  newSessionValue,
  newTryValue,
  sessionShape,
  tokenHash,
  tryMark,
} from "./sessions.js";
import type { AuthLogEntry, AuthStore, AuthTx, SessionRow, UserRow } from "./store.js";

/**
 * Signing in (1.20): who a form is naming, how wrong guesses are counted, and
 * the one sequence that turns a name and a code into a session.
 *
 * Staff and warehouse sign in with their name and a 4-digit code; admins with
 * an email and a password. The two never cross (store.ts SignInLookup), so
 * admin power never hangs off a 4-digit code.
 *
 * A code has 10,000 values, so what protects a login is the count of wrong
 * ones: five lock it until an admin unlocks it. The rules for that count are
 * pure functions of the stored row and the time, further down; the sequence
 * around them (attemptSignIn) is written against the store interface, so the
 * tests run it whole against an in-memory store.
 *
 * Nothing typed into a sign-in box is ever written to the log or an error:
 * a code typed into the name box would otherwise be stored in clear. A log
 * row names a login only when the form matched one, and then by the name on
 * the row, not by what was typed.
 */

/* ---------- names and emails ---------- */

export const NAME_MAX = 40;
export const EMAIL_MAX = 200;

/**
 * The longest text, in UTF-16 units as it arrives, that is looked at as a
 * name at all: four units for each of the 40 characters, which is a letter
 * typed with three separate accents. (No Latin letter takes more than two,
 * so there is room left for the spaces around a pasted name.) Anything
 * longer is refused as it stands and never cleaned.
 *
 * Cleaning is NFKC, which puts accents typed out of order into order one at
 * a time: a "name" of 98 kB of them (about the most one request can carry)
 * held the one thread every request shares for seconds, from anybody, signed
 * in or not. So the length is looked at first, wherever a name comes in.
 */
export const NAME_RAW_MAX = 4 * NAME_MAX;
/** The same for an email, which is only trimmed and lower-cased: nothing is done with a longer text. */
const EMAIL_RAW_MAX = 4 * EMAIL_MAX;

/**
 * Names nobody can take: they are the fixed entries of Activity's "who"
 * (changes from before sign-ins, the rollback tool, server settings, unknown),
 * and a login with one would be indistinguishable from them in the log.
 */
export const RESERVED_NAMES: readonly string[] = [
  "dashboard",
  "system",
  "allied",
  "unknown",
  "server settings",
  "supplier-rollback.mjs",
  "esperion tool",
];

/**
 * A name as it is stored and shown: NFKC, trimmed, runs of whitespace made
 * one space. It cleans whatever it is handed, so a text straight from a
 * request goes through nameProblem (or parseSignIn) first: see NAME_RAW_MAX.
 */
export function cleanName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/**
 * The form of a name that sign-in matches on and that must be unique:
 * cleanName, lower-cased. So "gwen", "Gwen " and "GWEN" are one login.
 */
export function nameKey(name: string): string {
  return cleanName(name).toLowerCase();
}

/**
 * A control character (Unicode category Cc): NUL, tab, the line breaks,
 * escape, delete and the block after it. None belongs in a name, an email, a
 * code or a password, and Postgres refuses a NUL in text outright, so one that
 * got as far as a query would be an error page instead of an answer.
 */
const CONTROL = /\p{Cc}/u;

/**
 * An invisible format character (Unicode category Cf): a zero-width space or
 * joiner, a word joiner, a soft hyphen, a direction mark. One pasted along
 * with an email shows as nothing, and makes an address its owner can never
 * match by typing it.
 */
const FORMAT = /\p{Cf}/u;

/**
 * Why this cannot be a login's name, or null when it can: 1 to 40 characters;
 * letters of the Latin alphabet (accents and macrons included), the digits 0
 * to 9, space, apostrophe, hyphen and full stop, with at least one letter or
 * digit among them; not a reserved name. Whether it is already taken is the
 * store's to say.
 *
 * It is this narrow on purpose. A name is how people tell logins apart, on
 * the Users page and in Activity. Letters of another alphabet that look
 * Latin, and marks that show as nothing (a joiner, a variation selector, a
 * filler), each made a second "Paul" beside the first, or a "dashboard" past
 * the reserved list: the rule keeps out other alphabets and invisible marks.
 * It does not make every two names that read the same the same login.
 * Letters that merely look alike are still different names: a capital I and
 * a small l, a rare Latin letter drawn like a common one, a name with a full
 * stop added. A login is added or renamed only by an admin (the support
 * login by the server settings), and Activity records each one with who did
 * it.
 *
 * Both tests below run on the cleaned form, after NFKC has put an accent
 * typed as a separate mark onto its letter: so a mark still on its own there
 * has no letter to belong to, and is refused. The first test keeps to the
 * Latin script, the second to letters within it (the script also holds a few
 * signs that are not letters).
 *
 * The text's own length is looked at before it is cleaned at all (see
 * NAME_RAW_MAX).
 */
export function nameProblem(name: unknown): string | null {
  if (typeof name !== "string") return "Enter a name.";
  if (name.length > NAME_RAW_MAX) return `A name can be at most ${NAME_MAX} characters.`;
  const cleaned = cleanName(name);
  if (!cleaned) return "Enter a name.";
  if ([...cleaned].length > NAME_MAX) return `A name can be at most ${NAME_MAX} characters.`;
  if (!/^[\p{Script=Latin}0-9 '.-]+$/u.test(cleaned) || !/^[\p{L}0-9 '.-]+$/u.test(cleaned))
    return "A name can use letters, digits, spaces, apostrophes, hyphens and full stops.";
  if (!/[\p{L}\p{Nd}]/u.test(cleaned)) return "A name needs at least one letter or digit.";
  if (RESERVED_NAMES.includes(nameKey(cleaned))) return "That name is reserved. Choose another.";
  return null;
}

/** An email as it is stored and matched: trimmed and lower-cased. */
export function cleanEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Why this cannot be an admin's email, or null when it can: it must look like
 * an address, with no white space, no control character and no invisible
 * format character in it, and be at most 200 characters. Like a name, its
 * length is looked at before anything else is done with it.
 */
export function emailProblem(email: unknown): string | null {
  if (typeof email !== "string") return "Enter an email address.";
  if (email.length > EMAIL_RAW_MAX) return `An email address can be at most ${EMAIL_MAX} characters.`;
  const cleaned = cleanEmail(email);
  if (!cleaned) return "Enter an email address.";
  if ([...cleaned].length > EMAIL_MAX) return `An email address can be at most ${EMAIL_MAX} characters.`;
  if (CONTROL.test(cleaned) || FORMAT.test(cleaned) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned))
    return "That doesn't look like an email address.";
  return null;
}

/* ---------- what a sign-in form may send ---------- */

/** A sign-in that has passed the shape checks. `name` and `email` are already cleaned. */
export type SignInInput =
  | { kind: "staff"; name: string; code: string }
  | { kind: "admin"; email: string; password: string; remember: boolean };

/**
 * The body of POST /api/session, checked for shape only, or the 400 to send.
 *
 * This runs before anything costly: a body that fails here takes no hashing
 * slot and no database connection and writes no log row. That does not make
 * it free, and anybody can send one, signed in or not. So nothing is done
 * with a box's text until its length has been looked at: a name longer than
 * NAME_RAW_MAX, or an email longer than four times its limit, is refused as
 * it stands and never cleaned, and a password is counted before it is
 * searched. (Cleaning a name first cost seconds for one request: see
 * NAME_RAW_MAX.)
 *
 * The limits are the stored ones (a name is at most 40 characters, a code is
 * 4 digits, an email or password at most 200), so nothing that could be a
 * real sign-in is turned away. The messages name no value that was sent.
 *
 * A control character in any box is refused here too. The rules a name, an
 * email, a code and a password are created under (nameProblem, emailProblem,
 * codeProblem, passwordProblem) allow none, so it can never be a real
 * sign-in, and a NUL that reached the look-up would be an error from
 * Postgres: a 500 and a stack trace in the console for every request, with
 * no log row. The name and email are tested as cleaned, so white space around
 * a pasted name is still only tidied away, as it always was. An invisible
 * format character in the email is refused the same way: emailProblem lets
 * no login be made with one.
 */
export function parseSignIn(body: unknown): { ok: true; input: SignInInput } | { ok: false; error: string } {
  const sent = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (sent.kind === "staff") {
    // Too long to be a name: not cleaned, and refused below like a name that was never sent.
    const name = typeof sent.name === "string" && sent.name.length <= NAME_RAW_MAX ? cleanName(sent.name) : "";
    const code = typeof sent.code === "string" ? sent.code : "";
    // The code's own test already allows nothing but four digits.
    if (!name || CONTROL.test(name) || [...name].length > NAME_MAX || !/^[0-9]{4}$/.test(code))
      return { ok: false, error: "Enter your name and your 4-digit code." };
    return { ok: true, input: { kind: "staff", name, code } };
  }
  if (sent.kind === "admin") {
    const email = typeof sent.email === "string" && sent.email.length <= EMAIL_RAW_MAX ? cleanEmail(sent.email) : "";
    const password = typeof sent.password === "string" ? sent.password : "";
    if (
      !email ||
      [...email].length > EMAIL_MAX ||
      CONTROL.test(email) ||
      FORMAT.test(email) ||
      !password ||
      // Counted before it is searched for a control character.
      [...password].length > PASSWORD_MAX ||
      CONTROL.test(password)
    )
      return { ok: false, error: "Enter your email and password." };
    return { ok: true, input: { kind: "admin", email, password, remember: sent.remember === true } };
  }
  return { ok: false, error: "That sign-in wasn't understood. Reload the page and try again." };
}

/* ---------- the count of wrong codes and passwords ---------- */

/** Wrong codes, or wrong passwords in a row, that lock a login. */
export const MAX_WRONG = 5;
/** How long an admin login pauses after five wrong passwords in a row. */
export const ADMIN_LOCK_SECONDS = 15 * 60;

/** One wrong code on a staff or warehouse login's count. */
export interface FailedEntry {
  /** When, ISO. */
  at: string;
  /** tryMark() of the af_try cookie of the browser it came from; null when unknown. Never leaves the server. */
  mark: string | null;
  /** The reported address it came from, cleaned. */
  address: string | null;
}

/** The part of a login the lock rules read. */
export interface LockFields {
  role: Role;
  /** Staff and warehouse: the length of failedLog. Admin: wrong passwords in a row. */
  failedAttempts: number;
  /** Staff and warehouse: the wrong codes on the count. Admin: always empty. */
  failedLog: FailedEntry[];
  /** Staff and warehouse: locked since then, until an admin unlocks. */
  lockedAt: Date | null;
  /** Admin: paused until then. */
  lockedUntil: Date | null;
}

/** The part of a login the lock rules write. Spread it into a UserPatch. */
export type LockPatch = Pick<LockFields, "failedAttempts" | "failedLog" | "lockedAt" | "lockedUntil">;

export type LockStatus =
  | { locked: false }
  /** `until` null: a staff or warehouse login, locked until an admin unlocks it. Otherwise an admin's pause. */
  | { locked: true; until: Date | null; retryAfterSeconds: number | null };

/**
 * Is this login locked at `now`?
 *
 * Staff and warehouse: locked from the fifth wrong code until an admin
 * unlocks it or resets the code. Time does not unlock it: the plan's bound is
 * five guesses per name until an admin acts, not five per day.
 *
 * Admin: paused for 15 minutes after five wrong passwords in a row, then
 * open again by itself. An admin has no one above them to unlock it, and a
 * 12-character password does not fall to five guesses every quarter hour.
 */
export function lockStatus(user: LockFields, now: Date): LockStatus {
  if (user.role === "admin") {
    const remainingMs = user.lockedUntil ? user.lockedUntil.getTime() - now.getTime() : 0;
    return remainingMs > 0
      ? { locked: true, until: user.lockedUntil, retryAfterSeconds: Math.ceil(remainingMs / 1000) }
      : { locked: false };
  }
  return user.lockedAt ? { locked: true, until: null, retryAfterSeconds: null } : { locked: false };
}

/**
 * How many wrong tries count against this login at `now`, as the Users page
 * shows it. Staff and warehouse: the wrong codes on the count. Admin: wrong
 * passwords in a row, which start again from none once a pause has passed.
 */
export function wrongSoFar(user: LockFields, now: Date): number {
  if (user.role !== "admin") return user.failedLog.length;
  return user.lockedUntil && user.lockedUntil.getTime() <= now.getTime() ? 0 : user.failedAttempts;
}

/**
 * The wrong codes on a login's count, for the note a person sees after
 * signing in ("N wrong codes have been tried on your login from another
 * computer"). Always 0 for an admin.
 */
export function wrongCodes(user: LockFields): number {
  return user.role === "admin" ? 0 : user.failedLog.length;
}

/**
 * The login after one more wrong code or password. Call only for a login
 * that is active and not locked; a locked one is refused before any check.
 *
 * Staff and warehouse: the wrong code goes on the count with the mark of the
 * browser it came from, and stays there. The fifth locks the login.
 *
 * Admin: one more in a row (starting again from none when an earlier pause
 * has passed). The fifth starts a 15-minute pause.
 */
export function afterWrongSecret(
  user: LockFields,
  now: Date,
  from: { mark: string | null; address: string | null },
): LockPatch & { attempts: number; lockedNow: boolean } {
  if (user.role === "admin") {
    const attempts = wrongSoFar(user, now) + 1;
    const lockedNow = attempts >= MAX_WRONG;
    return {
      failedAttempts: attempts,
      failedLog: [],
      lockedAt: null,
      lockedUntil: lockedNow ? new Date(now.getTime() + ADMIN_LOCK_SECONDS * 1000) : null,
      attempts,
      lockedNow,
    };
  }
  const failedLog = [...user.failedLog, { at: now.toISOString(), mark: from.mark, address: from.address }];
  const lockedNow = failedLog.length >= MAX_WRONG && !user.lockedAt;
  return {
    failedAttempts: failedLog.length,
    failedLog,
    lockedAt: lockedNow ? now : user.lockedAt,
    lockedUntil: null,
    attempts: failedLog.length,
    lockedNow,
  };
}

/** A right code forgives a wrong one from the same browser only when it was typed at most this long before. */
export const FORGIVE_WINDOW_SECONDS = 600;

/** Is this wrong code one the right code at `now`, from the browser marked `mark`, forgives? */
function forgivable(entry: FailedEntry, mark: string, now: Date): boolean {
  if (entry.mark !== mark) return false;
  const ageMs = now.getTime() - Date.parse(entry.at);
  // A time that is missing or cannot be read gives NaN, which fails both tests; one still to come fails the first.
  return ageMs >= 0 && ageMs <= FORGIVE_WINDOW_SECONDS * 1000;
}

/**
 * The login after the right code or password, and `forgiven`: how many wrong
 * codes that took off the count. `forgiven` is not a column: take it out
 * before spreading the rest into a UserPatch.
 *
 * Admin: the count of wrong passwords in a row goes back to none. `forgiven`
 * is 0.
 *
 * Staff and warehouse: a right code does NOT clear the count. If it did, a
 * stranger would get four free guesses every time the real person signed in,
 * which with a 15-minute idle sign-out is many times a day. Only what looks
 * like the person's own typos is forgiven, and that takes both of two things:
 * the entry's mark is `mark`, the mark of the af_try cookie on this very
 * request, AND it was typed in the ten minutes before it.
 *
 * The mark alone is not enough, because it belongs to the browser and not to
 * the person: on a shared PC everyone's wrong codes carry the same one, so a
 * colleague's four guesses at breakfast would be wiped by the owner signing
 * in there at lunch, for ever and unseen. A typo comes straight before the
 * right code; anything older stays on the count, however it is marked, until
 * an admin clears it. And because the server still cannot tell a typo from a
 * guess made minutes earlier at the same PC, the caller tells the person how
 * many were forgiven (`forgivenCodes` in the sign-in answer) and the log row
 * carries it.
 *
 * A request with no mark forgives nothing. Nothing here lifts a lock.
 */
export function afterRightSecret(user: LockFields, mark: string | null, now: Date): LockPatch & { forgiven: number } {
  if (user.role === "admin") return { ...unlocked(), forgiven: 0 };
  const failedLog = mark === null ? user.failedLog : user.failedLog.filter((entry) => !forgivable(entry, mark, now));
  return {
    failedAttempts: failedLog.length,
    failedLog,
    lockedAt: user.lockedAt,
    lockedUntil: null,
    forgiven: user.failedLog.length - failedLog.length,
  };
}

/** What an admin's Unlock, "Clear wrong codes", or a code or password reset writes: no wrong tries, no lock. */
export function unlocked(): LockPatch {
  return { failedAttempts: 0, failedLog: [], lockedAt: null, lockedUntil: null };
}

/* ---------- failures a stranger can produce without limit ---------- */

/**
 * A cap on how many log rows such failures may write.
 *
 * A wrong code against a real, unlocked login is always logged: there can be
 * at most five per login before an admin has to act. But a sign-in that names
 * no login, or one that is already locked or deactivated, can be repeated for
 * ever, and each one logged would let anybody fill the activity log. So those
 * share a budget of 30 rows per 15 minutes; past it they are only counted,
 * and one row with the count is written once the window has ended.
 *
 * The count is kept in memory, per instance: it is a limit on noise, not a
 * security decision, and losing it on a restart loses nothing that matters.
 */
export interface FloodBudget {
  /** Counts one more such failure. True: log it. False: this window's rows are used up, so it was only counted. */
  take(now: Date): boolean;
  /**
   * Call before take(). Once a window has ended this closes it and returns
   * what it left unlogged (null when nothing was), exactly once; the next
   * take() starts a new window.
   */
  roll(now: Date): { count: number; from: Date; to: Date } | null;
}

export function createFloodBudget(rows = 30, windowSeconds = 15 * 60): FloodBudget {
  let startedMs: number | null = null;
  let logged = 0;
  let unlogged = 0;
  return {
    take(now) {
      if (startedMs === null) startedMs = now.getTime();
      if (logged < rows) {
        logged += 1;
        return true;
      }
      unlogged += 1;
      return false;
    },
    roll(now) {
      if (startedMs === null || now.getTime() < startedMs + windowSeconds * 1000) return null;
      const left =
        unlogged > 0
          ? { count: unlogged, from: new Date(startedMs), to: new Date(startedMs + windowSeconds * 1000) }
          : null;
      startedMs = null;
      logged = 0;
      unlogged = 0;
      return left;
    },
  };
}

/** The app's budget. Tests pass their own. */
const signInFlood = createFloodBudget();

/* ---------- wrong current passwords on Change password ---------- */

/**
 * How many wrong current passwords each session has sent to Change password
 * (changeOwnPassword), keyed by the session's stored hash.
 *
 * These are counted against the SESSION and not the login, because the
 * login's count belongs to the sign-in form, which anybody can reach: were
 * the two shared, a stranger who kept an admin's email paused from outside
 * would also stop that admin changing their password, the one thing a
 * session made to choose a new password is allowed to do. The fifth wrong
 * one ends the session, which sends whoever is guessing back to the sign-in
 * form and its own count.
 *
 * Kept in memory, per instance: a restart forgets it, which gives a guesser
 * five more tries and nothing else. Only so many sessions are remembered;
 * when one more arrives, the one that was wrong longest ago is dropped.
 */
export interface PasswordTries {
  /** Wrong current passwords this session has sent so far. */
  count(tokenHash: string): number;
  /** Counts one more for this session and returns its new total. */
  wrong(tokenHash: string): number;
  /**
   * Takes one back off this session's count: the database did not keep the
   * record of the wrong one just counted (changeOwnPassword).
   */
  undo(tokenHash: string): void;
  /** Forgets a session's count: it has changed the password. */
  clear(tokenHash: string): void;
}

export function createPasswordTries(maxSessions = 1000): PasswordTries {
  const counts = new Map<string, number>();
  return {
    count: (tokenHash) => counts.get(tokenHash) ?? 0,
    wrong(tokenHash) {
      const total = (counts.get(tokenHash) ?? 0) + 1;
      // Put back at the end, so the map stays in order of "wrong longest ago first".
      counts.delete(tokenHash);
      counts.set(tokenHash, total);
      if (counts.size > maxSessions) {
        for (const stalest of counts.keys()) {
          counts.delete(stalest);
          break;
        }
      }
      return total;
    },
    undo(tokenHash) {
      const total = counts.get(tokenHash) ?? 0;
      if (total > 1) counts.set(tokenHash, total - 1);
      else counts.delete(tokenHash);
    },
    clear(tokenHash) {
      counts.delete(tokenHash);
    },
  };
}

/** The app's count. Tests pass their own. */
const passwordTries = createPasswordTries();

/* ---------- the sequence ---------- */

/** What the sign-in sequences need from outside. Nothing is read from the environment here. */
export interface SignInDeps {
  store: AuthStore;
  /** AUTH_SECRET: authSecret() from config.ts in the app, a fixed string in tests. */
  pepper: string;
  /** Defaults to the process-wide hashing limit. */
  slots?: SecretSlots;
  /** Defaults to the process-wide budget for failures that are not always logged. */
  flood?: FloodBudget;
  /** Defaults to the process-wide count of wrong current passwords per session (changeOwnPassword only). */
  passwordTries?: PasswordTries;
}

/** The facts of the request a sign-in arrived on. */
export interface SignInRequest {
  now: Date;
  /** reportedAddress() of the request. Cleaned again here, so an uncleaned one can never be stored. */
  address: string | null;
  /** The User-Agent header. */
  userAgent: string | null;
  /** The af_try cookie on this request (readCookie), or null. */
  tryCookie: string | null;
  /** The af_session cookie on this request, or null. A successful sign-in ends that session (reason "switch"). */
  sessionCookie: string | null;
}

/** A refusal: the status to answer with and the `error` to send. Sign-in answers are `{ error }`, never `needsSignIn`. */
export interface Refusal {
  ok: false;
  status: 400 | 401 | 403 | 423 | 429;
  error: string;
  /** With an admin's 423: how long until the login can be tried again. Send it as `retryAfterSeconds`. */
  retryAfterSeconds?: number;
}

export type SignInResult =
  | {
      ok: true;
      /** The login as it now is. A stored row: build the answer from it (publicUser, effectiveCan), never send it. */
      user: UserRow;
      /** The session that was stored. */
      session: SessionRow;
      /** The cookie value to set with sessionCookie(). It exists only here and in the browser. */
      cookieValue: string;
      /** Max-Age for that cookie; null for a session cookie. */
      cookieMaxAgeSeconds: number | null;
      /**
       * How many wrong codes this sign-in took off the login's count: ones
       * typed on this browser in the ten minutes before it (afterRightSecret).
       * Always 0 for an admin. The person is told when it is above 0, since
       * on a shared PC they may not have been the one who typed them.
       */
      forgivenCodes: number;
    }
  /** `tryCookie`: when present, also set it with tryCookie(). */
  | (Refusal & { status: 401 | 423 | 429; tryCookie?: string });

export const STAFF_MISMATCH = "That name and code don't match.";
export const ADMIN_MISMATCH = "That email and password don't match.";
export const STAFF_LOCKED = "This login is locked after five wrong codes. Ask an admin to unlock it.";

/** How long ended sessions are kept before a sign-in clears them out. */
const KEEP_ENDED_SECONDS = 30 * 24 * 60 * 60;

function lockedRefusal(lock: LockStatus & { locked: true }): Refusal & { status: 423 } {
  if (lock.retryAfterSeconds === null) return { ok: false, status: 423, error: STAFF_LOCKED };
  const minutes = Math.max(1, Math.ceil(lock.retryAfterSeconds / 60));
  return {
    ok: false,
    status: 423,
    error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    retryAfterSeconds: lock.retryAfterSeconds,
  };
}

/**
 * A `session / sign_in_failed` row. `user` is the login the form matched, or
 * null: then nobody is named (NO_ACTOR stores NULL) and nothing identifies
 * what was typed. `items: []` keeps the row out of every item's history in
 * the rollback tool, which reads a missing list as "applies to all".
 */
function failedRow(user: UserRow | null, detail: Record<string, unknown>): AuthLogEntry {
  return {
    entity: "session",
    itemUid: null,
    action: "sign_in_failed",
    before: null,
    after: null,
    changedBy: user ? user.name : NO_ACTOR,
    detail: { ...(user ? { userId: user.id } : {}), ...detail, items: [] },
  };
}

/** Ends a session and, only if this call is what ended it, writes its `session / sign_out` row. */
async function endAndLog(tx: AuthTx, hash: string, reason: SignOutReason, now: Date): Promise<boolean> {
  const ended = await tx.endSession(hash, reason, now);
  if (!ended) return false;
  await tx.log({
    entity: "session",
    itemUid: null,
    action: "sign_out",
    before: null,
    after: null,
    changedBy: ended.userName,
    detail: { userId: ended.session.userId, reason, items: [] },
  });
  return true;
}

/** For writes that are deliberately not awaited: say so on the console and carry on. */
function background(what: string, work: () => Promise<unknown>): void {
  void Promise.resolve()
    .then(work)
    .catch((err) => console.error(`${what} failed:`, err));
}

/**
 * One sign-in attempt, start to finish. `input` comes from parseSignIn.
 *
 * In order:
 *  1. A hashing slot is taken (at most two attempts hash at once; 429 when
 *     sixteen are already waiting), and only then a database connection.
 *  2. In one transaction, the login the form names is read with its row
 *     locked, so parallel guesses queue and cannot pass the limit together.
 *     The look-up first takes a lock on the name itself (store.ts
 *     userForSignIn), which is there whether or not any login has it.
 *  3. No such login: the time of a real check is burnt, nothing is touched
 *     and nothing counts against anyone. 401. The check runs inside the
 *     transaction, so with the name's lock held: two attempts at once on a
 *     name nobody has then queue exactly as two on a real one do, and how
 *     long a pair takes says nothing about which names exist.
 *     Deactivated: the check runs and its answer is ignored. Same time, same
 *     401, so a deactivated login cannot be told from a wrong code.
 *     Locked: refused before any hashing. 423.
 *     Wrong: counted (afterWrongSecret). 401, or 423 on the one that locks.
 *     Right: wrong codes typed on this browser in the last ten minutes are
 *     forgiven and counted in `forgivenCodes` (afterRightSecret), any session
 *     the browser already had is ended as "switch", a session is stored. The
 *     caller sets the cookie.
 *  4. The log row of design section 8 is written in the same transaction.
 *
 * Every staff-form refusal comes with an af_try value to set when the browser
 * sent none, whichever refusal it was: setting it only for a real login's
 * wrong code would tell a stranger which names exist.
 *
 * It runs outside any actor: each row it writes says for itself whose it is,
 * and must not pick up the person a "Switch user" request was still signed in
 * as.
 */
export async function attemptSignIn(deps: SignInDeps, input: SignInInput, request: SignInRequest): Promise<SignInResult> {
  const { store, pepper } = deps;
  const slots = deps.slots ?? secretSlots;
  const flood = deps.flood ?? signInFlood;
  const { now } = request;
  const { kind } = input;
  const address = cleanAddress(request.address);
  const secret = input.kind === "staff" ? input.code : input.password;
  const lookup =
    input.kind === "staff"
      ? ({ kind: "staff", nameKey: nameKey(input.name) } as const)
      : ({ kind: "admin", email: cleanEmail(input.email) } as const);

  // The browser's wrong-code mark: the one it sent, else a new one to send back with a refusal.
  const carried = kind === "staff" && isTryValue(request.tryCookie) ? request.tryCookie : null;
  const fresh = kind === "staff" && carried === null ? newTryValue() : null;
  const mark = carried ?? fresh;
  const refuse = <R extends Refusal>(refusal: R): R & { tryCookie?: string } =>
    fresh === null ? refusal : { ...refusal, tryCookie: fresh };
  const mismatch = { ok: false, status: 401, error: kind === "staff" ? STAFF_MISMATCH : ADMIN_MISMATCH } as const;

  const attempt = async (tx: AuthTx): Promise<SignInResult> => {
    const logIfBudgeted = async (user: UserRow | null, reason: string): Promise<void> => {
      if (flood.take(now)) await tx.log(failedRow(user, { kind, reason, address }));
    };

    const user = await tx.userForSignIn(lookup);
    if (!user) {
      // Here, not after the transaction: the name's lock must be held for as long as a real check would hold the row.
      await dummyVerify(pepper);
      await logIfBudgeted(null, "unknown_login");
      return refuse(mismatch);
    }
    if (!user.active) {
      await verifySecret(secret, user.secretHash, pepper);
      await logIfBudgeted(user, "inactive");
      return refuse(mismatch);
    }
    const lock = lockStatus(user, now);
    if (lock.locked) {
      await logIfBudgeted(user, "locked");
      return refuse(lockedRefusal(lock));
    }

    if (!(await verifySecret(secret, user.secretHash, pepper))) {
      const { attempts, lockedNow, ...patch } = afterWrongSecret(user, now, {
        mark: mark === null ? null : tryMark(mark),
        address,
      });
      const counted = await tx.updateUser(user.id, patch);
      await tx.log(
        failedRow(user, { kind, reason: "wrong_secret", attempts, ...(lockedNow ? { lockedNow: true } : {}), address }),
      );
      const nowLocked = lockStatus(counted, now);
      return refuse(nowLocked.locked ? lockedRefusal(nowLocked) : mismatch);
    }

    const { forgiven, ...count } = afterRightSecret(user, carried === null ? null : tryMark(carried), now);
    const signedIn = await tx.updateUser(user.id, { ...count, lastSignInAt: now });
    if (request.sessionCookie) await endAndLog(tx, tokenHash(request.sessionCookie), "switch", now);
    const remember = input.kind === "admin" && input.remember;
    const shape = sessionShape(user.role, remember, now);
    const cookieValue = newSessionValue();
    const session: SessionRow = {
      tokenHash: tokenHash(cookieValue),
      userId: user.id,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: shape.expiresAt,
      idleSeconds: shape.idleSeconds,
      endedAt: null,
      endedReason: null,
      address,
      userAgent: cutUserAgent(request.userAgent),
    };
    await tx.insertSession(session);
    await tx.log({
      entity: "session",
      itemUid: null,
      action: "sign_in",
      before: null,
      after: null,
      changedBy: user.name,
      detail: {
        userId: user.id,
        kind,
        ...(kind === "admin" ? { remember } : {}),
        // Only when there were any: Activity then says so on this row.
        ...(forgiven > 0 ? { forgiven } : {}),
        address,
        items: [],
      },
    });
    return {
      ok: true,
      user: signedIn,
      session,
      cookieValue,
      cookieMaxAgeSeconds: shape.cookieMaxAgeSeconds,
      forgivenCodes: forgiven,
    };
  };

  return runOutsideActor(async () => {
    // A window of unlogged failures that has ended is summed up now, in one row. Not waited for.
    const left = flood.roll(now);
    if (left) {
      background("Recording the failed sign-ins that were not logged one by one", () =>
        store.log({
          entity: "session",
          itemUid: null,
          action: "sign_in_failed",
          before: null,
          after: null,
          changedBy: NO_ACTOR,
          detail: { reason: "many", count: left.count, from: left.from.toISOString(), to: left.to.toISOString(), items: [] },
        }),
      );
    }

    let result: SignInResult;
    try {
      // The slot first, the connection second: see createSecretSlots.
      result = await slots.run(() => store.transaction(attempt));
    } catch (err) {
      if (err instanceof SignInBusyError) return { ok: false, status: 429, error: err.message };
      throw err;
    }
    if (result.ok) {
      background("Clearing out old sessions", () =>
        store.deleteOldSessions(new Date(now.getTime() - KEEP_ENDED_SECONDS * 1000)),
      );
    }
    return result;
  });
}

/* ---------- signing out ---------- */

/** Why a session ended, as the log records a sign-out. The browser may ask for the first three; "expired" is the server's. */
export const SIGN_OUT_REASONS = ["manual", "switch", "idle", "expired"] as const;
export type SignOutReason = (typeof SIGN_OUT_REASONS)[number];

/**
 * Ends the session stored for this cookie hash and logs `session / sign_out`
 * in the same transaction. Safe to call for a session that has already ended
 * or never existed: it then does nothing, writes nothing and returns false,
 * so two tabs (or the browser and the server) noticing the same idle session
 * leave one row, not two.
 */
export function signOut(store: AuthStore, args: { tokenHash: string; reason: SignOutReason; now: Date }): Promise<boolean> {
  return runOutsideActor(() => store.transaction((tx) => endAndLog(tx, args.tokenHash, args.reason, args.now)));
}

/* ---------- an admin changing their own password ---------- */

export type PasswordChangeResult =
  | { ok: true }
  /**
   * `needsSignIn`: the login behind the session has gone, or this session
   * has just been ended for its fifth wrong current password; answer with
   * the standard "Please sign in." 401 (reason "ended").
   */
  | (Refusal & { needsSignIn?: true });

/** What the session that asked is told once it has been ended, or its login has gone: the standard "Please sign in." */
const signInAgain = (): PasswordChangeResult => ({ ok: false, status: 401, error: "Please sign in.", needsSignIn: true });

/**
 * POST /api/session/password: an admin replaces their own password. (Staff
 * and warehouse codes are reset by an admin, never by the person.)
 *
 * `current` is checked, so a session left open on a shared PC does not hand
 * the login to whoever sits down at it. A wrong one is counted against the
 * SESSION that sent it (`keepTokenHash`; see PasswordTries for why not the
 * login): each is logged as `session / sign_in_failed` with
 * `during: "password_change"` and `attempts`, the count in this session, and
 * the fifth ends that session (reason "wrong_password") and answers "Please
 * sign in.", so whoever is guessing is back at the sign-in form with its own
 * count. Nothing here reads or moves the login's own wrong-password count or
 * its 15-minute pause: an admin whose email is being kept paused from
 * outside can still change their password.
 *
 * The count is in memory and is raised while the login's row is locked, so
 * requests sent together cannot pass it; the row and the end of the session
 * are written after it. If that transaction then fails, the database keeps
 * neither, and the wrong one comes off the count again. Otherwise a database
 * fault on the fifth would leave a session that is still live answered
 * "Please sign in." on this form for ever, the right password included.
 *
 * On success, in one transaction: the new hash is stored, the "must choose a
 * password" flag and the login's wrong-password count are cleared, every
 * OTHER session of this login is ended (`keepTokenHash` is the one asking),
 * and `session / password_changed` is logged. The slot is taken before the
 * database connection, as for a sign-in.
 */
export async function changeOwnPassword(
  deps: SignInDeps,
  args: { userId: number; keepTokenHash: string; current: unknown; next: unknown },
  request: { now: Date; address: string | null },
): Promise<PasswordChangeResult> {
  const { store, pepper } = deps;
  const slots = deps.slots ?? secretSlots;
  const tries = deps.passwordTries ?? passwordTries;
  const { now } = request;
  const { current, next } = args;
  const usable = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0 && [...value].length <= PASSWORD_MAX;
  if (!usable(current) || !usable(next)) {
    return { ok: false, status: 400, error: "Enter your current password and a new one." };
  }

  // Whether this request put a wrong one on the session's count: if its transaction fails, that one is taken back.
  let counted = false;
  const change = async (tx: AuthTx): Promise<PasswordChangeResult> => {
    // The row lock also puts this login's password changes in a queue, so the count below cannot be raced past.
    const user = await tx.userById(args.userId);
    if (!user || !user.active) return signInAgain();
    if (user.role !== "admin") return { ok: false, status: 403, error: "Codes are reset by an admin." };
    // This session has had its five: it was ended on the fifth, and a request that was already on its way gets no sixth.
    if (tries.count(args.keepTokenHash) >= MAX_WRONG) return signInAgain();
    // Checked before the current password: a new one that can't be used costs no hashing and no wrong-password count.
    const problem =
      next === current ? "Choose a password different from your current one." : passwordProblem(next, user);
    if (problem) return { ok: false, status: 400, error: problem };

    if (!(await verifySecret(current, user.secretHash, pepper))) {
      const attempts = tries.wrong(args.keepTokenHash);
      counted = true;
      await tx.log(
        failedRow(user, {
          kind: "admin",
          reason: "wrong_secret",
          attempts,
          during: "password_change",
          address: cleanAddress(request.address),
        }),
      );
      if (attempts < MAX_WRONG) return { ok: false, status: 401, error: "That isn't your current password." };
      // The row above is the record of this (Activity words the fifth as a sign-out), so no separate sign_out row.
      await tx.endSession(args.keepTokenHash, "wrong_password", now);
      return signInAgain();
    }

    await tx.updateUser(user.id, {
      // An admin here (checked above), so this is "no wrong passwords, no pause".
      ...unlocked(),
      secretHash: await hashSecret(next, pepper),
      mustChangeSecret: false,
      updatedBy: user.name,
      updatedAt: now,
    });
    await tx.endUserSessions(user.id, "password_changed", now, args.keepTokenHash);
    await tx.log({
      entity: "session",
      itemUid: null,
      action: "password_changed",
      before: null,
      after: null,
      changedBy: user.name,
      detail: { userId: user.id, items: [] },
    });
    // The count went with the old password.
    tries.clear(args.keepTokenHash);
    return { ok: true };
  };

  return runOutsideActor(async () => {
    try {
      return await slots.run(() => store.transaction(change));
    } catch (err) {
      // Nothing that transaction wrote was kept: no row for the wrong one, no session ended. So it is not counted either.
      if (counted) tries.undo(args.keepTokenHash);
      if (err instanceof SignInBusyError) return { ok: false, status: 429, error: err.message };
      throw err;
    }
  });
}
