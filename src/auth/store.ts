import type { Pool, PoolClient } from "pg";
import { getPool } from "../db.js";
import { inTransaction, logChange } from "../insights/changeLog.js";
import { cleanGrants, effectiveCan, type Can, type Grantable, type Role } from "./permissions.js";
import { lockStatus, wrongSoFar, type FailedEntry, type LockFields } from "./signIn.js";

/**
 * Where logins and sessions are kept (1.20): platform_users and
 * platform_sessions, behind one interface.
 *
 * The interface exists so the sign-in rules (signIn.ts) and the routes can be
 * run in tests against an in-memory store (test/support/memoryAuthStore.ts):
 * `npm test` has no database, by design. The Postgres implementation at the
 * bottom is the only one the app uses.
 *
 * Both tables live in Postgres rather than in memory because the process
 * does not last: every deploy, rollback, settings change and restart starts
 * a new one, and two run side by side during a deploy. "Locked until an
 * admin unlocks" and "signed in for 30 days" have to survive all of that.
 */

/* ---------- rows ---------- */

/**
 * One login, as stored. It carries the hash of the code or password and the
 * wrong-code marks, so it never leaves the server: anything sent to a
 * browser or written to the log goes through publicUser first.
 */
export interface UserRow extends LockFields {
  id: number;
  /** Shown everywhere; what staff type to sign in. */
  name: string;
  /** nameKey(name): unique across every login, active or not. */
  nameKey: string;
  /** Admins only, lower-cased; null for staff and warehouse. */
  email: string | null;
  /** hashSecret() of the 4-digit code (staff, warehouse) or the password (admin). */
  secretHash: string;
  /** An admin whose password was set by someone else: nothing but the password change is allowed until it is done. */
  mustChangeSecret: boolean;
  /** This person's own ticks over the role's template, cleaned. */
  grants: Partial<Record<Grantable, boolean>>;
  active: boolean;
  lastSignInAt: Date | null;
  /** Which server-setting password was last applied to the support login (auth/bootstrap.ts). */
  bootstrapMark: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedBy: string | null;
  updatedAt: Date;
}

/** One session, as stored. `tokenHash` is the SHA-256 of the cookie value; the value itself is never stored. */
export interface SessionRow {
  tokenHash: string;
  userId: number;
  createdAt: Date;
  lastActiveAt: Date;
  /** The absolute end. */
  expiresAt: Date;
  /** Seconds without activity before it ends; null for no idle limit. */
  idleSeconds: number | null;
  endedAt: Date | null;
  /**
   * Why it ended, as given to endSession, endUserSessions or endAllSessions:
   * a sign-out (manual, switch, idle, expired), the person's own password
   * change (password_changed), a fifth wrong current password on Change
   * password in this session (wrong_password), or whatever an admin action
   * or the boot check names its reason.
   */
  endedReason: string | null;
  /** The reported address at sign-in, cleaned (sessions.ts). */
  address: string | null;
  userAgent: string | null;
}

/** What a new login is created with. `at` becomes both created_at and updated_at. */
export interface NewUser {
  role: Role;
  name: string;
  nameKey: string;
  email: string | null;
  secretHash: string;
  mustChangeSecret: boolean;
  grants: Partial<Record<Grantable, boolean>>;
  bootstrapMark?: string | null;
  createdBy: string | null;
  at: Date;
}

/**
 * The columns a login can have changed, each exactly as given; a key left
 * out is left alone. `updatedBy` and `updatedAt` are set by the caller, and
 * only for a change a person made: a sign-in that moves the wrong-code count
 * is not an edit of the login.
 */
export type UserPatch = Partial<
  Pick<
    UserRow,
    | "role"
    | "name"
    | "nameKey"
    | "email"
    | "secretHash"
    | "mustChangeSecret"
    | "grants"
    | "active"
    | "failedAttempts"
    | "failedLog"
    | "lockedAt"
    | "lockedUntil"
    | "lastSignInAt"
    | "bootstrapMark"
    | "updatedBy"
    | "updatedAt"
  >
>;

/**
 * Which login a sign-in form is naming. The two forms never cross: the staff
 * form finds a name only among staff and warehouse logins, the admin form an
 * email only among admins. So a name typed on the staff form can never reach,
 * or count against, an admin login.
 */
export type SignInLookup = { kind: "staff"; nameKey: string } | { kind: "admin"; email: string };

/** A row for platform_change_log, exactly as logChange takes it. */
export type AuthLogEntry = Parameters<typeof logChange>[1];

/** Thrown by updateUser when the new name or email already belongs to another login. Nothing was changed. */
export class LoginTakenError extends Error {
  constructor(readonly field: "name" | "email") {
    super(`Another login already has that ${field}.`);
    this.name = "LoginTakenError";
  }
}

/* ---------- the interface ---------- */

/** What can be done inside one transaction. Everything written through it commits, or is undone, together. */
export interface AuthTx {
  /**
   * The login a sign-in form names, with its row LOCKED until the transaction
   * ends, or null when the form matches no login. The lock is what stops
   * parallel guesses from each reading "four wrong so far" and all being
   * allowed a fifth.
   *
   * Before the row, the NAME is locked (the form and what was typed), also
   * until the transaction ends, and that lock is there whether or not any
   * login has the name. The caller hashes inside the transaction either way,
   * so two attempts at once on a name nobody has wait for each other exactly
   * as two on a real one do, and the time a pair takes gives no name away.
   */
  userForSignIn(lookup: SignInLookup): Promise<UserRow | null>;
  /** The login with this id, row LOCKED until the transaction ends; null when there is none. Lock before changing. */
  userById(id: number): Promise<UserRow | null>;
  /** Whichever login holds this name key (any role, active or not), for "there is already a login called…". Not locked. */
  userByNameKey(nameKey: string): Promise<UserRow | null>;
  /** Whichever login holds this email (lower-cased). Not locked. */
  userByEmail(email: string): Promise<UserRow | null>;
  /**
   * How many admin logins are active, with those rows locked: two admins
   * deactivating each other at the same moment cannot both be told "there is
   * still another one".
   */
  activeAdminCount(): Promise<number>;
  /** Adds a login. Null when its name or email is already taken: nothing was written and the transaction is still good. */
  insertUser(user: NewUser): Promise<UserRow | null>;
  /** Changes a login and returns it as it now is. Throws LoginTakenError on a taken name or email. */
  updateUser(id: number, patch: UserPatch): Promise<UserRow>;
  insertSession(session: SessionRow): Promise<void>;
  /**
   * Ends one session, unless it has already ended. Returns it, with the name
   * of the login it belonged to, only when THIS call ended it, so the caller
   * writes one sign-out row however many tabs or instances notice.
   */
  endSession(tokenHash: string, reason: string, at: Date): Promise<{ session: SessionRow; userName: string } | null>;
  /** Ends every live session of a login, optionally sparing one (the session doing the asking). Returns how many. */
  endUserSessions(userId: number, reason: string, at: Date, exceptTokenHash?: string): Promise<number>;
  /**
   * Ends every live session of every login. Returns how many. For the one
   * case where nobody's session can stand: AUTH_SECRET was replaced, so no
   * write token made with the old one matches any more. It writes no log
   * rows; the caller logs what it did.
   */
  endAllSessions(reason: string, at: Date): Promise<number>;
  /**
   * A fact about the sign-in set-up (platform_auth_meta) by its key, or null
   * when none is recorded. The row is LOCKED until the transaction ends, so
   * of two instances booting together the second waits, then reads what the
   * first wrote.
   */
  authMeta(key: string): Promise<string | null>;
  /** Records such a fact, replacing what the key held. */
  setAuthMeta(key: string, value: string, at: Date): Promise<void>;
  /** Writes a change-log row in this transaction, so it exists exactly when the change does. */
  log(entry: AuthLogEntry): Promise<void>;
}

export interface AuthStore {
  /**
   * Runs `fn` in one transaction: committed when it returns, undone when it
   * throws. When the work inside will hash a code or password, take the
   * hashing slot first (secretSlots.run, or hashSecret before calling this):
   * a transaction holds a database connection for as long as it is open.
   */
  transaction<T>(fn: (tx: AuthTx) => Promise<T>): Promise<T>;
  /** The session stored for this cookie hash and the login it belongs to, whatever state either is in; null when unknown. */
  findSession(tokenHash: string): Promise<{ session: SessionRow; user: UserRow } | null>;
  /** Moves a live session's last-active time forward to `at`. See shouldTouch for when. */
  touchSession(tokenHash: string, at: Date): Promise<void>;
  /** Deletes sessions that ended, or expired, before `before`. Returns how many. */
  deleteOldSessions(before: Date): Promise<number>;
  /** Every login: active ones first, then by name. */
  listUsers(): Promise<UserRow[]>;
  /** Writes a change-log row on its own, for the few that go with no other write (a failed sign-in that named no login). */
  log(entry: AuthLogEntry): Promise<void>;
}

/* ---------- what may leave the server ---------- */

/** A login as the Users page and the log see it. No hash, and of the wrong codes only the latest one's time and address. */
export interface PublicUser {
  id: number;
  name: string;
  role: Role;
  email: string | null;
  active: boolean;
  locked: boolean;
  /** When an admin's 15-minute pause ends; null for staff (locked until an admin unlocks) and when not locked. */
  lockedUntil: string | null;
  failedAttempts: number;
  lastFailedAt: string | null;
  lastFailedAddress: string | null;
  mustChangeSecret: boolean;
  grants: Partial<Record<Grantable, boolean>>;
  can: Can;
  lastSignInAt: string | null;
  createdAt: string;
  createdBy: string | null;
  isYou?: boolean;
}

/**
 * The public view of a login at `now`. Pass `viewerId` for an API answer, to
 * mark the viewer's own row; leave it out for a log row's before/after, which
 * must read the same whoever made the change.
 */
export function publicUser(user: UserRow, now: Date, viewerId?: number): PublicUser {
  const lock = lockStatus(user, now);
  const last = user.failedLog.at(-1);
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    email: user.email,
    active: user.active,
    locked: lock.locked,
    lockedUntil: lock.locked && lock.until ? lock.until.toISOString() : null,
    failedAttempts: wrongSoFar(user, now),
    lastFailedAt: last?.at ?? null,
    lastFailedAddress: last?.address ?? null,
    mustChangeSecret: user.mustChangeSecret,
    grants: cleanGrants(user.grants),
    can: effectiveCan(user.role, user.grants),
    lastSignInAt: user.lastSignInAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    createdBy: user.createdBy,
    ...(viewerId === undefined ? {} : { isYou: user.id === viewerId }),
  };
}

/* ---------- Postgres ---------- */

const USER_COLUMNS = [
  "id",
  "role",
  "name",
  "name_key",
  "email",
  "secret_hash",
  "must_change_secret",
  "grants",
  "active",
  "failed_attempts",
  "failed_log",
  "locked_at",
  "locked_until",
  "last_sign_in_at",
  "bootstrap_mark",
  "created_by",
  "created_at",
  "updated_by",
  "updated_at",
] as const;

const SESSION_COLUMNS = [
  "token_hash",
  "user_id",
  "created_at",
  "last_active_at",
  "expires_at",
  "idle_seconds",
  "ended_at",
  "ended_reason",
  "address",
  "user_agent",
] as const;

const USER_SELECT = `SELECT ${USER_COLUMNS.join(", ")} FROM platform_users`;

type Row = Record<string, unknown>;

/** failed_log as stored, keeping only entries of the shape this code writes. */
function failedLogOf(value: unknown): FailedEntry[] {
  if (!Array.isArray(value)) return [];
  const out: FailedEntry[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const { at, mark, address } = entry as Row;
    if (typeof at !== "string") continue;
    out.push({ at, mark: typeof mark === "string" ? mark : null, address: typeof address === "string" ? address : null });
  }
  return out;
}

function userOf(row: Row, prefix = ""): UserRow {
  const col = (name: (typeof USER_COLUMNS)[number]) => row[prefix + name];
  return {
    // BIGSERIAL arrives from node-postgres as text.
    id: Number(col("id")),
    role: col("role") as Role,
    name: col("name") as string,
    nameKey: col("name_key") as string,
    email: (col("email") as string | null) ?? null,
    secretHash: col("secret_hash") as string,
    mustChangeSecret: col("must_change_secret") === true,
    grants: cleanGrants(col("grants")),
    active: col("active") === true,
    failedAttempts: Number(col("failed_attempts")) || 0,
    failedLog: failedLogOf(col("failed_log")),
    lockedAt: (col("locked_at") as Date | null) ?? null,
    lockedUntil: (col("locked_until") as Date | null) ?? null,
    lastSignInAt: (col("last_sign_in_at") as Date | null) ?? null,
    bootstrapMark: (col("bootstrap_mark") as string | null) ?? null,
    createdBy: (col("created_by") as string | null) ?? null,
    createdAt: col("created_at") as Date,
    updatedBy: (col("updated_by") as string | null) ?? null,
    updatedAt: col("updated_at") as Date,
  };
}

function sessionOf(row: Row): SessionRow {
  return {
    tokenHash: row.token_hash as string,
    userId: Number(row.user_id),
    createdAt: row.created_at as Date,
    lastActiveAt: row.last_active_at as Date,
    expiresAt: row.expires_at as Date,
    idleSeconds: row.idle_seconds === null || row.idle_seconds === undefined ? null : Number(row.idle_seconds),
    endedAt: (row.ended_at as Date | null) ?? null,
    endedReason: (row.ended_reason as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    userAgent: (row.user_agent as string | null) ?? null,
  };
}

/** Each patchable field's column. The two JSONB columns are sent as text and cast. */
const PATCH_COLUMNS: { [K in keyof Required<UserPatch>]: { column: string; json?: true } } = {
  role: { column: "role" },
  name: { column: "name" },
  nameKey: { column: "name_key" },
  email: { column: "email" },
  secretHash: { column: "secret_hash" },
  mustChangeSecret: { column: "must_change_secret" },
  grants: { column: "grants", json: true },
  active: { column: "active" },
  failedAttempts: { column: "failed_attempts" },
  failedLog: { column: "failed_log", json: true },
  lockedAt: { column: "locked_at" },
  lockedUntil: { column: "locked_until" },
  lastSignInAt: { column: "last_sign_in_at" },
  bootstrapMark: { column: "bootstrap_mark" },
  updatedBy: { column: "updated_by" },
  updatedAt: { column: "updated_at" },
};

/** Which unique index a Postgres "duplicate key" error (23505) came from. */
function takenField(err: unknown): "name" | "email" | null {
  const e = err as { code?: unknown; constraint?: unknown } | null;
  if (!e || e.code !== "23505") return null;
  if (e.constraint === "platform_users_name_key") return "name";
  if (e.constraint === "platform_users_email") return "email";
  return null;
}

function pgTx(client: PoolClient): AuthTx {
  const one = async (sql: string, params: unknown[]): Promise<UserRow | null> => {
    const r = await client.query(sql, params);
    return r.rows[0] ? userOf(r.rows[0] as Row) : null;
  };
  return {
    async userForSignIn(lookup) {
      // An advisory lock on "<form>:<what was typed>", released when the
      // transaction ends. A row lock cannot do this job: a name nobody has
      // has no row to lock. Nothing else takes these locks, and a sign-in
      // takes exactly one, always before its row lock, so they cannot deadlock.
      const named = lookup.kind === "staff" ? lookup.nameKey : lookup.email;
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${lookup.kind}:${named}`]);
      return lookup.kind === "staff"
        ? one(`${USER_SELECT} WHERE name_key = $1 AND role IN ('staff', 'warehouse') FOR UPDATE`, [lookup.nameKey])
        : one(`${USER_SELECT} WHERE email = $1 AND role = 'admin' FOR UPDATE`, [lookup.email]);
    },
    userById(id) {
      return one(`${USER_SELECT} WHERE id = $1 FOR UPDATE`, [id]);
    },
    userByNameKey(nameKey) {
      return one(`${USER_SELECT} WHERE name_key = $1`, [nameKey]);
    },
    userByEmail(email) {
      return one(`${USER_SELECT} WHERE email = $1`, [email]);
    },
    async activeAdminCount() {
      // In id order, so two transactions taking these locks cannot take them crosswise.
      const r = await client.query(`SELECT id FROM platform_users WHERE role = 'admin' AND active ORDER BY id FOR UPDATE`);
      return r.rows.length;
    },
    insertUser(user) {
      // ON CONFLICT DO NOTHING on either unique index: a taken name or email
      // is an answer (null), not an error that would abort the transaction.
      return one(
        `INSERT INTO platform_users
           (role, name, name_key, email, secret_hash, must_change_secret, grants, bootstrap_mark,
            created_by, created_at, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $9, $10)
         ON CONFLICT DO NOTHING
         RETURNING ${USER_COLUMNS.join(", ")}`,
        [
          user.role,
          user.name,
          user.nameKey,
          user.email,
          user.secretHash,
          user.mustChangeSecret,
          JSON.stringify(cleanGrants(user.grants)),
          user.bootstrapMark ?? null,
          user.createdBy,
          user.at,
        ],
      );
    },
    async updateUser(id, patch) {
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const key of Object.keys(PATCH_COLUMNS) as (keyof UserPatch)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        const { column, json } = PATCH_COLUMNS[key];
        params.push(json ? JSON.stringify(key === "grants" ? cleanGrants(value) : value) : value);
        sets.push(`${column} = $${params.length}${json ? "::jsonb" : ""}`);
      }
      let updated: UserRow | null;
      try {
        updated = sets.length
          ? await one(`UPDATE platform_users SET ${sets.join(", ")} WHERE id = $1 RETURNING ${USER_COLUMNS.join(", ")}`, params)
          : await one(`${USER_SELECT} WHERE id = $1`, [id]);
      } catch (err) {
        const field = takenField(err);
        if (field) throw new LoginTakenError(field);
        throw err;
      }
      if (!updated) throw new Error(`No login with id ${id}.`);
      return updated;
    },
    async insertSession(s) {
      await client.query(
        `INSERT INTO platform_sessions (${SESSION_COLUMNS.join(", ")})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [s.tokenHash, s.userId, s.createdAt, s.lastActiveAt, s.expiresAt, s.idleSeconds, s.endedAt, s.endedReason, s.address, s.userAgent],
      );
    },
    async endSession(tokenHash, reason, at) {
      // `ended_at IS NULL` makes this the only call that ends it. The join
      // reads the login's name without locking that row.
      const r = await client.query(
        `UPDATE platform_sessions s SET ended_at = $2, ended_reason = $3
         FROM platform_users u
         WHERE s.token_hash = $1 AND s.ended_at IS NULL AND u.id = s.user_id
         RETURNING ${SESSION_COLUMNS.map((c) => `s.${c}`).join(", ")}, u.name AS user_name`,
        [tokenHash, at, reason],
      );
      const row = r.rows[0] as Row | undefined;
      return row ? { session: sessionOf(row), userName: row.user_name as string } : null;
    },
    async endUserSessions(userId, reason, at, exceptTokenHash) {
      const r = await client.query(
        `UPDATE platform_sessions SET ended_at = $2, ended_reason = $3
         WHERE user_id = $1 AND ended_at IS NULL AND ($4::text IS NULL OR token_hash <> $4)`,
        [userId, at, reason, exceptTokenHash ?? null],
      );
      return r.rowCount ?? 0;
    },
    async endAllSessions(reason, at) {
      const r = await client.query(`UPDATE platform_sessions SET ended_at = $1, ended_reason = $2 WHERE ended_at IS NULL`, [at, reason]);
      return r.rowCount ?? 0;
    },
    async authMeta(key) {
      const r = await client.query(`SELECT value FROM platform_auth_meta WHERE key = $1 FOR UPDATE`, [key]);
      const row = r.rows[0] as Row | undefined;
      return row ? (row.value as string) : null;
    },
    async setAuthMeta(key, value, at) {
      await client.query(
        `INSERT INTO platform_auth_meta (key, value, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [key, value, at],
      );
    },
    log(entry) {
      return logChange(client, entry);
    },
  };
}

/**
 * The store over Postgres. `pool` is asked for on each use, never at
 * construction, so importing this module needs no database (the tests, and
 * the app in file-store mode, where the routes answer 503 before calling it).
 */
export function createPgAuthStore(pool: () => Pool = getPool): AuthStore {
  return {
    transaction(fn) {
      return inTransaction(pool(), (client) => fn(pgTx(client)));
    },
    async findSession(tokenHash) {
      const r = await pool().query(
        `SELECT ${SESSION_COLUMNS.map((c) => `s.${c}`).join(", ")},
                ${USER_COLUMNS.map((c) => `u.${c} AS u_${c}`).join(", ")}
         FROM platform_sessions s JOIN platform_users u ON u.id = s.user_id
         WHERE s.token_hash = $1`,
        [tokenHash],
      );
      const row = r.rows[0] as Row | undefined;
      return row ? { session: sessionOf(row), user: userOf(row, "u_") } : null;
    },
    async touchSession(tokenHash, at) {
      await pool().query(
        `UPDATE platform_sessions SET last_active_at = $2
         WHERE token_hash = $1 AND ended_at IS NULL AND last_active_at < $2`,
        [tokenHash, at],
      );
    },
    async deleteOldSessions(before) {
      const r = await pool().query(`DELETE FROM platform_sessions WHERE COALESCE(ended_at, expires_at) < $1`, [before]);
      return r.rowCount ?? 0;
    },
    async listUsers() {
      const r = await pool().query(`${USER_SELECT} ORDER BY active DESC, name_key, id`);
      return r.rows.map((row) => userOf(row as Row));
    },
    log(entry) {
      return logChange(pool(), entry);
    },
  };
}

/** The app's store. Tests use createMemoryAuthStore instead. */
export const authStore: AuthStore = createPgAuthStore();
