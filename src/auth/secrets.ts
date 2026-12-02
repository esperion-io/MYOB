import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

/**
 * Codes and passwords (1.20): how they are stored, checked and judged.
 *
 * A staff or warehouse login is a name and a 4-digit code; an admin login is
 * an email and a password. Neither is ever stored: only a slow, salted hash,
 * mixed first with a secret that lives in the server's settings (AUTH_SECRET,
 * the "pepper") and not in the database. That last part matters for the
 * codes: there are only 10,000 of them, so a copy of the database alone must
 * not be enough to try them all.
 *
 * The hash is scrypt, which ships with Node. The plan says "bcrypt or
 * argon2"; scrypt is the same kind of deliberately slow password hash and
 * needs no new package to build on Render and in every worktree.
 *
 * Nothing here reads the environment: the pepper is an argument, so tests
 * pass their own and read the same wherever they run.
 */

/**
 * scrypt cost: N = 2^15, r = 8, p = 1. Each check takes about 32 MB and 40 ms
 * on a development laptop, and longer on Render's half CPU.
 */
const LOG_N = 15;
const R = 8;
const P = 1;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** scrypt refuses to start above this; twice what the cost above needs. */
const MAX_MEMORY = 64 * 1024 * 1024;

const PREFIX = `scrypt$${LOG_N}$${R}$${P}$`;
/** A hash this release wrote: the prefix, a 16-byte salt and a 32-byte key, both base64url. */
const STORED = new RegExp(`^scrypt\\$${LOG_N}\\$${R}\\$${P}\\$([A-Za-z0-9_-]{22})\\$([A-Za-z0-9_-]{43})$`);

/* ---------- at most two at once ---------- */

/** Said to the browser (429) when too many sign-ins are already waiting. */
export const SIGN_IN_BUSY = "Sign-in is busy. Try again in a moment.";

/** Thrown instead of queueing a seventeenth waiting check. The sign-in route answers 429 with its message. */
export class SignInBusyError extends Error {
  readonly busy = true;
  constructor() {
    super(SIGN_IN_BUSY);
    this.name = "SignInBusyError";
  }
}

/** A limit on how many hash computations run at once. */
export interface SecretSlots {
  /**
   * Runs `fn` holding one slot, waiting for one if need be; rejects with
   * SignInBusyError when the queue is already full. Work started inside `fn`
   * shares its slot rather than waiting for a second one.
   */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * A new limiter. The app uses the one below; tests make their own.
 *
 * The slot is taken around a whole sign-in attempt, BEFORE its database
 * connection, and the hash inside the attempt reuses it. Taken the other way
 * round, a flood of sign-ins would each hold a connection while queueing for
 * a slot and starve every other page of the pool.
 */
export function createSecretSlots(maxActive = 2, maxWaiting = 16): SecretSlots {
  let active = 0;
  const waiting: (() => void)[] = [];
  // Marks the async context that holds a slot, so a hash inside an attempt
  // does not queue behind its own attempt. `open` goes false on release, so
  // work that outlives the attempt cannot keep using a slot it gave back.
  const holding = new AsyncLocalStorage<{ open: boolean }>();
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (holding.getStore()?.open) return fn();
      if (active < maxActive) active += 1;
      else if (waiting.length < maxWaiting) await new Promise<void>((handOver) => waiting.push(handOver));
      else throw new SignInBusyError();
      const slot = { open: true };
      try {
        return await holding.run(slot, fn);
      } finally {
        slot.open = false;
        // Hand the slot straight to the next in line, or give it back.
        const next = waiting.shift();
        if (next) next();
        else active -= 1;
      }
    },
  };
}

/**
 * The process-wide limit: two hash computations at once, sixteen waiting.
 * Render's instance has half a CPU; without this a burst of sign-ins (or
 * somebody guessing) would take the dashboard down for everyone signed in.
 * Every hash below goes through it.
 */
export const secretSlots: SecretSlots = createSecretSlots();

/* ---------- hashing ---------- */

function derive(secret: string, pepper: string, salt: Buffer): Promise<Buffer> {
  if (!pepper) throw new Error("No pepper given: codes and passwords cannot be hashed without AUTH_SECRET.");
  // The pepper goes in through an HMAC, so scrypt sees 32 bytes however long
  // the password is, and the same code under a different pepper is unrelated.
  const peppered = crypto.createHmac("sha256", pepper).update(`pw:${secret}`).digest();
  return new Promise((resolve, reject) => {
    crypto.scrypt(peppered, salt, KEY_BYTES, { N: 2 ** LOG_N, r: R, p: P, maxmem: MAX_MEMORY }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/**
 * The value to store for a code or password:
 * `scrypt$15$8$1$<salt>$<hash>`, salt and hash in base64url. Takes a slot, so
 * call it before opening a transaction, not inside one (unless the caller
 * already holds a slot, as a sign-in attempt does).
 */
export async function hashSecret(secret: string, pepper: string): Promise<string> {
  return secretSlots.run(async () => {
    const salt = crypto.randomBytes(SALT_BYTES);
    const key = await derive(secret, pepper, salt);
    return `${PREFIX}${salt.toString("base64url")}$${key.toString("base64url")}`;
  });
}

/**
 * Is `secret` the code or password behind `stored`? Compared in constant
 * time. A stored value this release did not write is never a match, and
 * costs the same time to refuse, so a damaged row neither lets anyone in nor
 * answers faster than a real one.
 */
export async function verifySecret(secret: string, stored: string, pepper: string): Promise<boolean> {
  const parts = STORED.exec(stored);
  if (!parts) return dummyVerify(pepper);
  return secretSlots.run(async () => {
    const expected = Buffer.from(parts[2], "base64url");
    const key = await derive(secret, pepper, Buffer.from(parts[1], "base64url"));
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  });
}

const DUMMY_SALT = crypto.randomBytes(SALT_BYTES);

/**
 * Burns the time of one real check and answers false. For a sign-in that
 * names no login: answering at once would tell a stranger which names exist.
 */
export async function dummyVerify(pepper: string): Promise<false> {
  await secretSlots.run(() => derive("", pepper, DUMMY_SALT));
  return false;
}

/* ---------- which secret the logins were made with ---------- */

/**
 * A fingerprint of AUTH_SECRET that is safe to keep in the database: the
 * hex HMAC-SHA256 of a fixed label under the secret. It says nothing about
 * the secret itself, and it is not the hash of anything else made from it.
 *
 * Boot stores it the first time and compares it every time after
 * (auth/bootstrap.ts): a server started with a different secret would
 * otherwise come up clean and find every code and password wrong.
 */
export function secretFingerprint(pepper: string): string {
  if (!pepper) throw new Error("No pepper given: AUTH_SECRET has no fingerprint without a value.");
  return crypto.createHmac("sha256", pepper).update("auth-secret-check").digest("hex");
}

/* ---------- 4-digit codes ---------- */

/** Said when a code is one of the few that people try first. */
export const CODE_TOO_EASY = "That code is too easy to guess. Use the suggested one or pick another.";

/** 1234 or 4321: each digit one more, or one less, than the one before. */
function isRun(code: string): boolean {
  const steps = [1, 2, 3].map((i) => Number(code[i]) - Number(code[i - 1]));
  return steps.every((step) => step === 1) || steps.every((step) => step === -1);
}

/**
 * Why this cannot be someone's code, or null when it can. A code is exactly
 * four digits and not one a stranger would try in their five guesses: four
 * the same, a run up or down (0123 to 6789, 9876 to 3210), a pair repeated
 * (1212, 9090), the keypad column 2580 and its reverse, or a year from 1930
 * to 2029 (birth years and "this year"). That leaves 9,785 codes.
 */
export function codeProblem(code: unknown): string | null {
  if (typeof code !== "string" || !/^[0-9]{4}$/.test(code)) return "A code is exactly 4 digits.";
  const year = Number(code);
  const easy =
    code.slice(0, 2) === code.slice(2) || // 1212, and four the same
    isRun(code) ||
    code === "2580" ||
    code === "0852" ||
    (year >= 1930 && year <= 2029);
  return easy ? CODE_TOO_EASY : null;
}

/** A code to suggest: any allowed code, each as likely as the next. */
export function randomCode(): string {
  for (;;) {
    const code = String(crypto.randomInt(10_000)).padStart(4, "0");
    if (codeProblem(code) === null) return code;
  }
}

/* ---------- passwords ---------- */

const PASSWORD_MIN = 12;
/** Also the most the sign-in form accepts, so nobody can choose a password they cannot then type in. */
export const PASSWORD_MAX = 200;

/** Length as a person counts it: characters, not UTF-16 units. */
function characters(text: string): number {
  return [...text].length;
}

/**
 * Why this cannot be an admin's password, or null when it can: 12 to 200
 * characters, and not built around their own email name or their name (the
 * first things anyone who knows them would try). Short names are skipped: a
 * three-letter name turns up inside ordinary words by accident.
 *
 * No control character either (a tab, a line break, a NUL): the sign-in form
 * refuses a password that has one (signIn.ts parseSignIn), so one chosen
 * here could never be typed in again.
 */
export function passwordProblem(password: unknown, who: { email?: string | null; name?: string | null }): string | null {
  if (typeof password !== "string" || characters(password) < PASSWORD_MIN)
    return `A password needs at least ${PASSWORD_MIN} characters.`;
  if (characters(password) > PASSWORD_MAX) return `A password can be at most ${PASSWORD_MAX} characters.`;
  if (/\p{Cc}/u.test(password)) return "A password can't contain tabs, line breaks or other hidden characters.";
  const lower = password.toLowerCase();
  const localPart = (who.email ?? "").trim().toLowerCase().split("@")[0];
  const name = (who.name ?? "").trim().toLowerCase();
  for (const part of [localPart, name]) {
    if (characters(part) >= 4 && lower.includes(part)) return "A password can't contain your name or email address.";
  }
  return null;
}
