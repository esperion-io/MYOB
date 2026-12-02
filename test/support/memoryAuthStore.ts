/**
 * An in-memory AuthStore, for tests: `npm test` has no database, and the
 * sign-in rules are written against the store interface (src/auth/store.ts)
 * so they can be run whole without one.
 *
 * It keeps the promises the Postgres store makes, because the rules lean on
 * them:
 *   - transactions run one at a time and are undone when their function
 *     throws (this stands in for BEGIN ... SELECT ... FOR UPDATE ... COMMIT:
 *     two attempts on one login can never both read "four wrong so far");
 *   - a name key and an email are unique: insertUser answers null on a taken
 *     one, updateUser throws LoginTakenError;
 *   - endSession ends a session once and reports it only to the call that
 *     ended it;
 *   - the sign-in look-up's lock on the name needs nothing here: with one
 *     transaction at a time, two attempts on any name already queue;
 *   - rows handed out are copies, so changing one changes nothing stored.
 *
 * The store's own writes (log, touchSession, deleteOldSessions) wait their
 * turn behind any open transaction, as a second connection would wait on a
 * lock. So inside a transaction, write through `tx`, never through the store.
 *
 * Log rows go through the real logChange, so what a test reads back in
 * `logged` is what would be in platform_change_log: stamped with the release,
 * and attributed the way the real function attributes it.
 */
import { nameKey } from "../../src/auth/signIn.js";
import {
  LoginTakenError,
  type AuthLogEntry,
  type AuthStore,
  type AuthTx,
  type NewUser,
  type SessionRow,
  type UserPatch,
  type UserRow,
} from "../../src/auth/store.js";
import { logChange } from "../../src/insights/changeLog.js";

/** One platform_change_log row as it would be stored (the JSON columns parsed). */
export interface LoggedRow {
  entity: string;
  itemUid: string | null;
  action: string;
  before: unknown;
  after: unknown;
  detail: unknown;
  /** null is SQL NULL: a row written with NO_ACTOR. */
  changedBy: string | null;
}

export interface MemoryAuthStore extends AuthStore {
  /**
   * Everything stored, for assertions. Each read is a snapshot (a copy as of
   * that moment), so a row kept from before a change still shows how it was.
   * Change the store through its methods or `addUser`.
   */
  readonly users: readonly UserRow[];
  readonly sessions: readonly SessionRow[];
  readonly logged: readonly LoggedRow[];
  /** platform_auth_meta as key and value (the fingerprint of AUTH_SECRET lives here). */
  readonly meta: Readonly<Record<string, string>>;
  /** How many transactions have been started, and how many were undone. */
  readonly transactions: { started: number; undone: number };
  /**
   * Seeds a login directly, as if an admin had created it earlier. Only
   * `role`, `name` and `secretHash` are needed; the rest default to a new,
   * active login with no ticks of its own.
   */
  addUser(user: Pick<NewUser, "role" | "name" | "secretHash"> & Partial<NewUser> & Partial<UserPatch>): UserRow;
}

interface State {
  users: UserRow[];
  sessions: SessionRow[];
  logged: LoggedRow[];
  meta: Record<string, { value: string; updatedAt: Date }>;
  nextId: number;
}

export function createMemoryAuthStore(): MemoryAuthStore {
  let state: State = { users: [], sessions: [], logged: [], meta: {}, nextId: 1 };
  const transactions = { started: 0, undone: 0 };
  const copy = <T>(value: T): T => structuredClone(value);

  // One write at a time, in the order asked for.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  };

  // logChange writes through a `query`; this one keeps what it is given.
  const logSink = {
    query: async (_text: string, params: unknown[]) => {
      state.logged.push({
        entity: params[0] as string,
        itemUid: params[1] as string | null,
        action: params[2] as string,
        before: JSON.parse(params[3] as string),
        after: JSON.parse(params[4] as string),
        detail: JSON.parse(params[5] as string),
        changedBy: params[6] as string | null,
      });
      return { rows: [] };
    },
  };
  const log = (entry: AuthLogEntry): Promise<void> => logChange(logSink as never, entry);

  /** A patch without its undefined keys: a key left out, or undefined, leaves the column alone. */
  const given = (patch: Partial<UserPatch>): Partial<UserPatch> =>
    Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

  const taken = (candidate: { nameKey: string; email: string | null }, exceptId?: number): "name" | "email" | null => {
    for (const other of state.users) {
      if (other.id === exceptId) continue;
      if (other.nameKey === candidate.nameKey) return "name";
      if (candidate.email !== null && other.email === candidate.email) return "email";
    }
    return null;
  };

  const insert = (user: NewUser, extra: Partial<UserPatch> = {}): UserRow | null => {
    if (taken(user)) return null;
    const row: UserRow = {
      id: state.nextId++,
      role: user.role,
      name: user.name,
      nameKey: user.nameKey,
      email: user.email,
      secretHash: user.secretHash,
      mustChangeSecret: user.mustChangeSecret,
      grants: copy(user.grants),
      active: true,
      failedAttempts: 0,
      failedLog: [],
      lockedAt: null,
      lockedUntil: null,
      lastSignInAt: null,
      bootstrapMark: user.bootstrapMark ?? null,
      createdBy: user.createdBy,
      createdAt: user.at,
      updatedBy: user.createdBy,
      updatedAt: user.at,
      ...copy(given(extra)),
    };
    state.users.push(row);
    return copy(row);
  };

  const find = (match: (user: UserRow) => boolean): UserRow | null => {
    const found = state.users.find(match);
    return found ? copy(found) : null;
  };

  const tx: AuthTx = {
    async userForSignIn(lookup) {
      return lookup.kind === "staff"
        ? find((u) => u.nameKey === lookup.nameKey && (u.role === "staff" || u.role === "warehouse"))
        : find((u) => u.email === lookup.email && u.role === "admin");
    },
    async userById(id) {
      return find((u) => u.id === id);
    },
    async userByNameKey(key) {
      return find((u) => u.nameKey === key);
    },
    async userByEmail(email) {
      return find((u) => u.email === email);
    },
    async activeAdminCount() {
      return state.users.filter((u) => u.role === "admin" && u.active).length;
    },
    async insertUser(user) {
      return insert(user);
    },
    async updateUser(id, patch) {
      const row = state.users.find((u) => u.id === id);
      if (!row) throw new Error(`No login with id ${id}.`);
      const next: UserRow = { ...row, ...copy(given(patch)) };
      const clash = taken(next, id);
      if (clash) throw new LoginTakenError(clash);
      Object.assign(row, next);
      return copy(row);
    },
    async insertSession(session) {
      if (state.sessions.some((s) => s.tokenHash === session.tokenHash)) throw new Error("duplicate session");
      state.sessions.push(copy(session));
    },
    async endSession(tokenHash, reason, at) {
      const session = state.sessions.find((s) => s.tokenHash === tokenHash && s.endedAt === null);
      const user = session && state.users.find((u) => u.id === session.userId);
      if (!session || !user) return null;
      session.endedAt = at;
      session.endedReason = reason;
      return { session: copy(session), userName: user.name };
    },
    async endUserSessions(userId, reason, at, exceptTokenHash) {
      let ended = 0;
      for (const session of state.sessions) {
        if (session.userId !== userId || session.endedAt !== null || session.tokenHash === exceptTokenHash) continue;
        session.endedAt = at;
        session.endedReason = reason;
        ended += 1;
      }
      return ended;
    },
    async endAllSessions(reason, at) {
      let ended = 0;
      for (const session of state.sessions) {
        if (session.endedAt !== null) continue;
        session.endedAt = at;
        session.endedReason = reason;
        ended += 1;
      }
      return ended;
    },
    async authMeta(key) {
      return Object.hasOwn(state.meta, key) ? state.meta[key].value : null;
    },
    async setAuthMeta(key, value, at) {
      state.meta[key] = { value, updatedAt: at };
    },
    log,
  };

  return {
    get users() {
      return copy(state.users);
    },
    get sessions() {
      return copy(state.sessions);
    },
    get logged() {
      return copy(state.logged);
    },
    get meta() {
      return Object.fromEntries(Object.entries(state.meta).map(([key, row]) => [key, row.value]));
    },
    transactions,
    addUser(user) {
      const { role, name, secretHash, email, mustChangeSecret, grants, bootstrapMark, createdBy, at, nameKey: key, ...rest } = user;
      const row = insert(
        {
          role,
          name,
          nameKey: key ?? nameKey(name),
          email: email ?? null,
          secretHash,
          mustChangeSecret: mustChangeSecret ?? false,
          grants: grants ?? {},
          bootstrapMark,
          createdBy: createdBy ?? "test",
          at: at ?? new Date("2026-12-01T00:00:00.000Z"),
        },
        rest,
      );
      if (!row) throw new Error(`A login called ${name}, or with that email, already exists in this store.`);
      return row;
    },
    transaction(fn) {
      return inTurn(async () => {
        transactions.started += 1;
        const before = copy(state);
        try {
          return await fn(tx);
        } catch (err) {
          state = before;
          transactions.undone += 1;
          throw err;
        }
      });
    },
    async findSession(tokenHash) {
      const session = state.sessions.find((s) => s.tokenHash === tokenHash);
      const user = session && state.users.find((u) => u.id === session.userId);
      return session && user ? { session: copy(session), user: copy(user) } : null;
    },
    touchSession(tokenHash, at) {
      return inTurn(async () => {
        const session = state.sessions.find((s) => s.tokenHash === tokenHash && s.endedAt === null);
        if (session && session.lastActiveAt.getTime() < at.getTime()) session.lastActiveAt = at;
      });
    },
    deleteOldSessions(before) {
      return inTurn(async () => {
        const kept = state.sessions.filter((s) => (s.endedAt ?? s.expiresAt).getTime() >= before.getTime());
        const deleted = state.sessions.length - kept.length;
        state.sessions = kept;
        return deleted;
      });
    },
    async listUsers() {
      return copy(state.users).sort(
        (a, b) => Number(b.active) - Number(a.active) || a.nameKey.localeCompare(b.nameKey) || a.id - b.id,
      );
    },
    log(entry) {
      return inTurn(() => log(entry));
    },
  };
}
