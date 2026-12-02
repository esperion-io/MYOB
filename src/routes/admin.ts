import { Router } from "express";
import type { Request, Response } from "express";
import { appAuth, asyncRoute, can, principalOf, type AuthDeps, type UserPrincipal } from "../auth/middleware.js";
import { cleanGrants, GRANT_INFO, GRANTABLE, TEMPLATES, type Role } from "../auth/permissions.js";
import { codeProblem, hashSecret, passwordProblem, randomCode, SignInBusyError, verifySecret } from "../auth/secrets.js";
import { cleanEmail, cleanName, emailProblem, nameKey, nameProblem, unlocked } from "../auth/signIn.js";
import { LoginTakenError, publicUser, type AuthTx, type UserPatch, type UserRow } from "../auth/store.js";

/**
 * The Users page's API (1.20), mounted at /api/admin: who can sign in, and
 * what each person can open.
 *
 * Admins only, and tagged so at each route. index.ts mounts the stale-tab and
 * session checks once for the whole of /api/admin, ahead of this router, so
 * they are not repeated here.
 *
 * Every change is logged (entity `user`) in the same transaction as the
 * change, with the login as it was and as it is. Those are the public fields
 * only (store.ts publicUser): no code, password or hash ever reaches the log
 * or an answer. Who made the change is not passed in: the request already
 * runs as the signed-in admin (auth/actor.ts), and the log takes it from
 * there.
 *
 * The router is made by a function so the tests can run it against an
 * in-memory store; the app's own is `adminRouter`, at the bottom.
 */

/** What a handler decided: the status and the body to send. */
interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const refuse = (status: number, error: string): Answer => ({ status, body: { error } });
const NO_SUCH_LOGIN = refuse(404, "That login doesn't exist.");
const EMAIL_TAKEN = "Another login already uses that email address.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isRole = (value: unknown): value is Role => value === "admin" || value === "staff" || value === "warehouse";

/** The id in the address, or null when it is not one a login could have. */
function idOf(req: Request): number | null {
  return /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : null;
}

/**
 * "There is already a login called Sam (deactivated). Rename that one first,
 * or reactivate it if it is the same person." Renaming comes first on
 * purpose: a new person called Sam is a new login, not the old Sam's with
 * its history and its ticks.
 */
function nameTaken(other: UserRow): string {
  return other.active
    ? `There is already a login called ${other.name}. Choose a different name.`
    : `There is already a login called ${other.name} (deactivated). Rename that one first, or reactivate it if it is the same person.`;
}

/** Said when `grants` is sent as anything but an object of ticks, each of them true or false. */
const TICKS_MALFORMED = "Send the ticks as on or off for each one.";

/**
 * Were ticks sent in a form that cannot be taken as sent? Not an object at
 * all (null, a word, a list), or an object in which one of the ticks
 * (permissions.ts GRANTABLE) is anything but true or false: "false", 0, null.
 * cleanGrants would drop such a tick, and a dropped tick is the template's,
 * so an Inventory sent as "false" would come back on.
 *
 * Keys that are not ticks are not looked at: cleanGrants drops them and
 * nothing is read from them. Ticks left out altogether are not malformed.
 */
function ticksMalformed(grants: unknown): boolean {
  if (grants === undefined) return false;
  if (!isRecord(grants)) return true;
  return GRANTABLE.some((key) => Object.hasOwn(grants, key) && typeof grants[key] !== "boolean");
}

/**
 * The code (staff, warehouse) or password (admin) a request carries for a
 * login, or why it cannot be used. `who` is the login it is for: a password
 * may not be built around that person's own name or email.
 */
function secretFrom(
  body: Record<string, unknown>,
  role: Role,
  who: { email?: string | null; name?: string | null },
): { secret: string } | { problem: string } {
  const sent = role === "admin" ? body.password : body.code;
  const problem = role === "admin" ? passwordProblem(sent, who) : codeProblem(sent);
  return problem === null && typeof sent === "string" ? { secret: sent } : { problem: problem ?? "That can't be used." };
}

export function createAdminRouter(deps: Pick<AuthDeps, "store" | "now" | "authSecret">): Router {
  const { store } = deps;
  const router = Router();

  /**
   * Wraps a handler: it is given the signed-in admin and returns its answer.
   *
   * can("admin") has already refused everyone who is not an admin, except the
   * tooling key, which it waves through and protect stops at the door of
   * /api/admin. Nothing here is for a key, so a principal that is not a
   * person is refused here as well rather than trusted to the mounts.
   *
   * Two refusals arrive as errors and are turned into answers: sign-in is
   * busy hashing (429), and a name or email that another request took between
   * the check and the write (400).
   */
  const asAdmin = (work: (me: UserPrincipal, req: Request) => Promise<Answer>) => async (req: Request, res: Response) => {
    const me = principalOf(req);
    if (me?.kind !== "user") {
      res.status(403).json({ error: "Sign in as an admin to manage logins." });
      return;
    }
    let answer: Answer;
    try {
      answer = await work(me, req);
    } catch (err) {
      if (err instanceof SignInBusyError) answer = refuse(429, err.message);
      else if (err instanceof LoginTakenError) answer = refuse(400, err.field === "email" ? EMAIL_TAKEN : "Another login already has that name.");
      else throw err;
    }
    res.status(answer.status).json(answer.body);
  };

  /** A `user` log row: the login as it was and is, public fields only, and whose login it is. `extra` adds to its detail. */
  const logUser = (tx: AuthTx, action: string, before: UserRow | null, after: UserRow, now: Date, extra: Record<string, unknown> = {}) =>
    tx.log({
      entity: "user",
      itemUid: null,
      action,
      before: before ? publicUser(before, now) : null,
      after: publicUser(after, now),
      // `items: []` keeps the row out of every item's history in the rollback tool.
      detail: { subjectUserId: after.id, subjectName: after.name, ...extra, items: [] },
    });

  /** Everything the Users page draws from: the logins, what a new one starts with, the ticks, and a code to offer. */
  router.get("/users", can("admin"), asyncRoute(asAdmin(async (me) => {
    const now = deps.now();
    const users = await store.listUsers();
    return {
      status: 200,
      body: {
        users: users.map((user) => publicUser(user, now, me.user.id)),
        templates: TEMPLATES,
        grantInfo: GRANT_INFO,
        suggestedCode: randomCode(),
      },
    };
  })));

  /** Another code to offer ("New code"). Nothing is stored until a login is created or reset with it. */
  router.get("/users/suggest-code", can("admin"), asyncRoute(asAdmin(async () => ({ status: 200, body: { code: randomCode() } }))));

  /*
   * Add a person. Staff and warehouse: a name and a 4-digit code, with any
   * ticks. Admin: a name, an email and a temporary password, which they must
   * replace with their own at first sign-in; an admin opens everything, so
   * ticks are not kept.
   */
  router.post("/users", can("admin"), asyncRoute(asAdmin(async (me, req) => {
    const body = isRecord(req.body) ? req.body : {};
    const { role } = body;
    if (!isRole(role)) return refuse(400, "Choose Staff, Warehouse or Admin.");
    // Ticks sent as anything but an object would be read as "none", and a tick that is not true or false as "not sent": refused instead.
    if (ticksMalformed(body.grants)) return refuse(400, TICKS_MALFORMED);
    const badName = nameProblem(body.name);
    if (badName || typeof body.name !== "string") return refuse(400, badName ?? "Enter a name.");
    const name = cleanName(body.name);
    let email: string | null = null;
    if (role === "admin") {
      const badEmail = emailProblem(body.email);
      if (badEmail || typeof body.email !== "string") return refuse(400, badEmail ?? "Enter an email address.");
      email = cleanEmail(body.email);
    }
    const given = secretFrom(body, role, { email, name });
    if ("problem" in given) return refuse(400, given.problem);

    // Hashed before the transaction: hashing is slow on purpose, and a transaction holds a database connection.
    const secretHash = await hashSecret(given.secret, deps.authSecret());
    const now = deps.now();
    return store.transaction(async (tx): Promise<Answer> => {
      const sameName = await tx.userByNameKey(nameKey(name));
      if (sameName) return refuse(400, nameTaken(sameName));
      if (email !== null && (await tx.userByEmail(email))) return refuse(400, EMAIL_TAKEN);
      const created = await tx.insertUser({
        role,
        name,
        nameKey: nameKey(name),
        email,
        secretHash,
        mustChangeSecret: role === "admin",
        grants: role === "admin" ? {} : cleanGrants(body.grants),
        createdBy: me.user.name,
        at: now,
      });
      // Taken by another request between the two checks above and here.
      if (!created) return refuse(400, "Another login already has that name or email.");
      await logUser(tx, "create_user", null, created, now);
      return { status: 201, body: { user: publicUser(created, now, me.user.id) } };
    });
  })));

  /*
   * Edit a login: any of its name, its type, its ticks, its email.
   *
   * The type moves only between Staff and Warehouse. Making someone an admin,
   * or an admin not one, would swap a 4-digit code for a password or back:
   * that is a new login, not an edit. Ticks replace the person's whole set
   * and are ignored for an admin, who opens everything; an email is ignored
   * for anyone but an admin, who is the only kind of login that has one.
   *
   * Ticks left out stay as they are. Ticks sent as anything but an object
   * (null, a word, a list) are refused: read as an empty set, they would
   * quietly put the person back on the template, taking every extra tick
   * away and turning an unticked Inventory back on. So is an object in which
   * a tick is anything but true or false (ticksMalformed above): that one
   * tick would go back to the template the same way.
   */
  router.patch("/users/:id", can("admin"), asyncRoute(asAdmin(async (me, req) => {
    const id = idOf(req);
    if (id === null) return NO_SUCH_LOGIN;
    const body = isRecord(req.body) ? req.body : {};
    if (ticksMalformed(body.grants)) return refuse(400, TICKS_MALFORMED);
    const now = deps.now();
    return store.transaction(async (tx): Promise<Answer> => {
      const user = await tx.userById(id);
      if (!user) return NO_SUCH_LOGIN;
      const patch: UserPatch = {};

      if (body.name !== undefined) {
        const badName = nameProblem(body.name);
        if (badName || typeof body.name !== "string") return refuse(400, badName ?? "Enter a name.");
        patch.name = cleanName(body.name);
        patch.nameKey = nameKey(patch.name);
        const sameName = patch.nameKey === user.nameKey ? null : await tx.userByNameKey(patch.nameKey);
        if (sameName) return refuse(400, nameTaken(sameName));
      }
      if (body.role !== undefined && body.role !== user.role) {
        const staffKind = (role: unknown): role is "staff" | "warehouse" => role === "staff" || role === "warehouse";
        if (!staffKind(body.role) || !staffKind(user.role)) {
          return refuse(400, "A login's type can only change between Staff and Warehouse.");
        }
        patch.role = body.role;
      }
      if (body.grants !== undefined && user.role !== "admin") patch.grants = cleanGrants(body.grants);
      if (body.email !== undefined && user.role === "admin") {
        const badEmail = emailProblem(body.email);
        if (badEmail || typeof body.email !== "string") return refuse(400, badEmail ?? "Enter an email address.");
        patch.email = cleanEmail(body.email);
        const sameEmail = patch.email === user.email ? null : await tx.userByEmail(patch.email);
        if (sameEmail) return refuse(400, EMAIL_TAKEN);
      }

      const updated = await tx.updateUser(id, { ...patch, updatedBy: me.user.name, updatedAt: now });
      await logUser(tx, "update_user", user, updated, now);
      return { status: 200, body: { user: publicUser(updated, now, me.user.id) } };
    });
  })));

  /*
   * Reset someone's code or password. The old one stops working at once: the
   * login is unlocked, its wrong-code count cleared, and every session it has
   * is ended. An admin given a password this way must choose their own at
   * next sign-in.
   *
   * Not for your own login: changing your own password asks for the current
   * one first (/api/session/password), and this does not.
   */
  router.post("/users/:id/secret", can("admin"), asyncRoute(asAdmin(async (me, req) => {
    const id = idOf(req);
    if (id === null) return NO_SUCH_LOGIN;
    if (id === me.user.id) return refuse(400, "To change your own password, use Change password in the sidebar.");
    // Read first, to know whether this login takes a code or a password and to judge it before hashing.
    const target = await store.transaction((tx) => tx.userById(id));
    if (!target) return NO_SUCH_LOGIN;
    const given = secretFrom(isRecord(req.body) ? req.body : {}, target.role, target);
    if ("problem" in given) return refuse(400, given.problem);

    const secretHash = await hashSecret(given.secret, deps.authSecret());
    const now = deps.now();
    return store.transaction(async (tx): Promise<Answer> => {
      const user = await tx.userById(id);
      if (!user) return NO_SUCH_LOGIN;
      const updated = await tx.updateUser(id, {
        secretHash,
        mustChangeSecret: user.role === "admin",
        ...unlocked(),
        updatedBy: me.user.name,
        updatedAt: now,
      });
      await tx.endUserSessions(id, "secret_reset", now);
      await logUser(tx, "reset_secret", user, updated, now);
      return { status: 200, body: { user: publicUser(updated, now, me.user.id) } };
    });
  })));

  /** Unlock, and "Clear wrong codes": the same write, on a login that is locked or only part-way there. */
  router.post("/users/:id/unlock", can("admin"), asyncRoute(asAdmin(async (me, req) => {
    const id = idOf(req);
    if (id === null) return NO_SUCH_LOGIN;
    const now = deps.now();
    return store.transaction(async (tx): Promise<Answer> => {
      const user = await tx.userById(id);
      if (!user) return NO_SUCH_LOGIN;
      const updated = await tx.updateUser(id, { ...unlocked(), updatedBy: me.user.name, updatedAt: now });
      await logUser(tx, "unlock_user", user, updated, now);
      return { status: 200, body: { user: publicUser(updated, now, me.user.id) } };
    });
  })));

  /*
   * Deactivate or reactivate. A deactivated login cannot sign in and is
   * signed out everywhere at once; its name stays taken and its history
   * stays in Activity. Two refusals keep the Users page reachable: nobody
   * deactivates themselves, and the last active admin cannot be deactivated.
   *
   * Reactivating takes a new code (or, for an admin, a temporary password)
   * in the same request, and is otherwise a reset: the login comes back
   * unlocked, with nothing on its count, and an admin must choose their own
   * password at next sign-in. The code it had when it was deactivated never
   * works again. If it did, the login of someone who left would be open,
   * from any browser, the moment it was switched back on for someone new.
   *
   * So a staff or warehouse login is refused that very code as its new one
   * (400, nothing written): the typed code is checked against the stored
   * hash, which a hash that cannot be read never matches. An admin login is
   * not checked. "The same as before" would tell whoever asked that a guess
   * at a password the person chose themselves was right; a code was only
   * ever given out by an admin.
   *
   * A login that is already active has nothing written, whatever the request
   * carries. Asked only to be active, it is answered as it is. Sent a code or
   * a password as well, the answer is a 409 that says the code was not set:
   * the Users page shows a typed code as "X's code is 7305" on any 200, and
   * an admin whose page still showed the login as deactivated (another admin
   * reactivated it first) would otherwise hand over a code that never worked.
   */
  router.post("/users/:id/active", can("admin"), asyncRoute(asAdmin(async (me, req) => {
    const id = idOf(req);
    if (id === null) return NO_SUCH_LOGIN;
    const body = isRecord(req.body) ? req.body : {};
    const { active } = body;
    if (typeof active !== "boolean") return refuse(400, "Say whether the login should be active.");
    if (!active && id === me.user.id) return refuse(400, "You can't deactivate your own login.");
    const now = deps.now();
    if (active) {
      const asItIs = (user: UserRow): Answer => ({ status: 200, body: { user: publicUser(user, now, me.user.id) } });
      const secretSent = (user: UserRow): boolean => {
        const sent = user.role === "admin" ? body.password : body.code;
        return !(sent === undefined || sent === null || sent === "");
      };
      // The login as it stands rides along, so the page can redraw the row it had wrong.
      const alreadyActive = (user: UserRow): Answer =>
        secretSent(user)
          ? {
              status: 409,
              body: {
                error:
                  user.role === "admin"
                    ? `${user.name}'s login is already active. The password you typed was not set: use Reset password to change it.`
                    : `${user.name}'s login is already active. The code you typed was not set: use Reset code to change it.`,
                user: publicUser(user, now, me.user.id),
              },
            }
          : asItIs(user);
      // Read first, as a reset does: to know whether this login takes a code or a password, and to judge it before hashing.
      const target = await store.transaction((tx) => tx.userById(id));
      if (!target) return NO_SUCH_LOGIN;
      if (target.active) return alreadyActive(target);
      if (!secretSent(target)) {
        return refuse(
          400,
          target.role === "admin"
            ? `Give ${target.name} a temporary password to reactivate the login.`
            : `Give ${target.name} a new code to reactivate the login.`,
        );
      }
      const given = secretFrom(body, target.role, target);
      if ("problem" in given) return refuse(400, given.problem);
      // The code it had before is not a new one. Codes only: never said of an admin's password (see above).
      if (target.role !== "admin" && (await verifySecret(given.secret, target.secretHash, deps.authSecret()))) {
        return refuse(400, `That is the code ${target.name} had before. Give them a different one.`);
      }

      const secretHash = await hashSecret(given.secret, deps.authSecret());
      return store.transaction(async (tx): Promise<Answer> => {
        // Locked, and looked at again: another admin may have reactivated it while this was being hashed.
        // Then it is already active, the code that admin gave it stands, and this one is told theirs was not set.
        const user = await tx.userById(id);
        if (!user) return NO_SUCH_LOGIN;
        if (user.active) return alreadyActive(user);
        const updated = await tx.updateUser(id, {
          active: true,
          secretHash,
          mustChangeSecret: user.role === "admin",
          ...unlocked(),
          updatedBy: me.user.name,
          updatedAt: now,
        });
        // There should be none: deactivating ended them. One left live all the same must not come back with the login.
        await tx.endUserSessions(id, "secret_reset", now);
        await logUser(tx, "reactivate_user", user, updated, now, { secretReset: true });
        return asItIs(updated);
      });
    }
    return store.transaction(async (tx): Promise<Answer> => {
      // Counted (and those rows locked) before the login itself is locked, so
      // two admins deactivating each other at the same moment take their
      // locks in the same order: one goes through, the other is told no.
      const activeAdmins = await tx.activeAdminCount();
      const user = await tx.userById(id);
      if (!user) return NO_SUCH_LOGIN;
      if (!user.active) return { status: 200, body: { user: publicUser(user, now, me.user.id) } };
      if (user.role === "admin" && activeAdmins <= 1) {
        return refuse(400, "This is the only active admin login. Add another admin before deactivating it.");
      }
      const updated = await tx.updateUser(id, { active: false, updatedBy: me.user.name, updatedAt: now });
      await tx.endUserSessions(id, "deactivated", now);
      await logUser(tx, "deactivate_user", user, updated, now);
      return { status: 200, body: { user: publicUser(updated, now, me.user.id) } };
    });
  })));

  return router;
}

/** The app's own, on the Postgres store. */
export const adminRouter = createAdminRouter(appAuth.deps);
