import crypto from "node:crypto";
import { authSecret, authSecretReplaced, bootstrapAdmin, onRender } from "../config.js";
import { runAsActor } from "./actor.js";
import { hashSecret, PASSWORD_MAX, secretFingerprint } from "./secrets.js";
import { cleanEmail, cleanName, emailProblem, nameKey, nameProblem, unlocked } from "./signIn.js";
import { authStore, publicUser, type AuthStore, type AuthTx, type UserRow } from "./store.js";

/**
 * The first admin (1.20).
 *
 * Logins are created by an admin on the Users page, so the first one has to
 * come from somewhere else: the server's settings. BOOTSTRAP_ADMIN_EMAIL and
 * BOOTSTRAP_ADMIN_PASSWORD describe one admin login, Esperion's support
 * login, and each boot makes sure it exists.
 *
 * The same two settings are the way back in when everyone is locked out:
 * change the password in the settings and restart, and the login is given
 * that password again, unlocked and reactivated. So that a restart does not
 * undo a password the person has since chosen, the login remembers which
 * setting was last applied to it (`bootstrap_mark`) and is touched only when
 * the setting has changed.
 *
 * The login is an ordinary admin on the Users page: Allied's admins can edit
 * it, reset it or deactivate it, and that is meant. What they cannot do is
 * take the way back in away. Should its email be edited there, the settings
 * still find it by its name and its mark, which only this file ever writes,
 * and a changed password in the settings puts the settings' email back too.
 *
 * The password from the settings is only ever a temporary one: whoever signs
 * in with it must choose their own before anything else. It is never printed.
 *
 * Before any of that, each boot checks that AUTH_SECRET is still the one the
 * logins were made with (checkAuthSecret, at the bottom).
 */

/** Who the log says made the change when it came from the settings, not from a person. */
const SERVER_SETTINGS = "server settings";

const BOOTSTRAP_PASSWORD_MIN = 12;

/**
 * Why the server must not start, or null when it may: on Render with no
 * active admin login, nobody could sign in to create one, so the deploy is
 * failed and the previous release keeps serving. Off Render a copy with no
 * admin still starts (ensureBootstrapAdmin only warns).
 */
export function noAdminProblem(onRender: boolean, activeAdminCount: number): string | null {
  if (!onRender || activeAdminCount > 0) return null;
  return "No admin login exists: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD on the Render service, then redeploy.";
}

export interface BootstrapDeps {
  store: AuthStore;
  /** AUTH_SECRET. */
  pepper: string;
  /** bootstrapAdmin() from config.ts: null when the two settings are not both set. */
  settings: { email: string; password: string; name: string } | null;
  onRender: boolean;
  now: Date;
}

/**
 * What the settings led to:
 *   not_asked  the two settings are not both set;
 *   created    the login did not exist and now does;
 *   reapplied  it existed, and the settings' password was put on it;
 *   unchanged  it already carries this setting (or another instance booting
 *              at the same moment applied it first);
 *   skipped    the settings could not be used; the console says why.
 */
export type BootstrapOutcome = "not_asked" | "created" | "reapplied" | "unchanged" | "skipped";

/** Which setting a login was last given: changes when the email or the password in the settings does. */
function markOf(pepper: string, email: string, password: string): string {
  return crypto.createHmac("sha256", pepper).update(`bootstrap:${email}:${password}`).digest("hex");
}

async function applySettings(deps: BootstrapDeps): Promise<BootstrapOutcome> {
  const { store, pepper, settings, now } = deps;
  if (!settings) return "not_asked";

  const skip = (problem: string): BootstrapOutcome => {
    console.error(`The support login in the server settings (BOOTSTRAP_ADMIN_*) was not applied. ${problem}`);
    return "skipped";
  };
  const email = cleanEmail(settings.email);
  const name = cleanName(settings.name);
  const length = [...settings.password].length;
  if (emailProblem(email)) return skip("BOOTSTRAP_ADMIN_EMAIL doesn't look like an email address.");
  if (length < BOOTSTRAP_PASSWORD_MIN) return skip(`BOOTSTRAP_ADMIN_PASSWORD needs at least ${BOOTSTRAP_PASSWORD_MIN} characters.`);
  // The sign-in form takes no more than this, so a longer one could never be typed in.
  if (length > PASSWORD_MAX) return skip(`BOOTSTRAP_ADMIN_PASSWORD can be at most ${PASSWORD_MAX} characters.`);
  // Nor one with a tab or a line break pasted into it: the form refuses those as well (signIn.ts parseSignIn).
  if (/\p{Cc}/u.test(settings.password)) return skip("BOOTSTRAP_ADMIN_PASSWORD can't contain tabs, line breaks or other hidden characters.");
  const badName = nameProblem(name);
  if (badName) return skip(`BOOTSTRAP_ADMIN_NAME can't be used as a name. ${badName}`);

  const mark = markOf(pepper, email, settings.password);
  /*
   * Which login the settings are about. The one with the settings' email;
   * failing that, the admin with the settings' name that carries a mark.
   * Only this file writes a mark, so that login is the one the settings made,
   * with its email since edited on the Users page (or changed in the
   * settings). An admin of that name with no mark is somebody else's.
   */
  const key = nameKey(name);
  const madeHere = (user: UserRow | null): user is UserRow => user !== null && user.role === "admin" && user.bootstrapMark !== null && user.nameKey === key;
  const supportLogin = async (tx: AuthTx): Promise<UserRow | null> => {
    const byEmail = await tx.userByEmail(email);
    if (byEmail) return byEmail;
    const byName = await tx.userByNameKey(key);
    return madeHere(byName) ? byName : null;
  };
  // Looked at first without hashing: on every boot but the first, this is all that happens.
  const seen = await store.transaction(supportLogin);
  if (seen?.bootstrapMark === mark) return "unchanged";

  // Hashed before the transaction, which should hold its connection for as short a time as it can.
  const secretHash = await hashSecret(settings.password, pepper);
  const subject = (id: number, subjectName: string) => ({ subjectUserId: id, subjectName, items: [] });

  const apply = async (tx: AuthTx): Promise<BootstrapOutcome> => {
    const existing = await supportLogin(tx);
    if (!existing) {
      const created = await tx.insertUser({
        role: "admin",
        name,
        nameKey: nameKey(name),
        email,
        secretHash,
        mustChangeSecret: true,
        grants: {},
        bootstrapMark: mark,
        createdBy: SERVER_SETTINGS,
        at: now,
      });
      if (!created) {
        // Nothing was written. Either another instance booting at the same
        // moment has just created it (and logged it), or the name is another login's.
        if (await tx.userByEmail(email)) return "unchanged";
        return skip("Another login already has the name in BOOTSTRAP_ADMIN_NAME. Set a different name.");
      }
      await tx.log({
        entity: "user",
        itemUid: null,
        action: "bootstrap_admin",
        before: null,
        after: publicUser(created, now),
        detail: subject(created.id, created.name),
      });
      return "created";
    }

    // Locked from here on, and read again: a second instance may have got here first.
    const user = await tx.userById(existing.id);
    if (!user || (user.email !== email && !madeHere(user))) return "unchanged";
    if (user.bootstrapMark === mark) return "unchanged";
    if (user.role !== "admin") return skip("The email in BOOTSTRAP_ADMIN_EMAIL belongs to a login that is not an admin.");
    const updated = await tx.updateUser(user.id, {
      // The settings' email as well: the same one, unless the login was found by its mark.
      email,
      secretHash,
      mustChangeSecret: true,
      ...unlocked(),
      active: true,
      bootstrapMark: mark,
      updatedBy: SERVER_SETTINGS,
      updatedAt: now,
    });
    // Whoever was signed in with the old password is not any more.
    await tx.endUserSessions(user.id, "bootstrap", now);
    await tx.log({
      entity: "user",
      itemUid: null,
      action: "bootstrap_admin",
      before: publicUser(user, now),
      after: publicUser(updated, now),
      detail: subject(updated.id, updated.name),
    });
    return "reapplied";
  };

  // The log row is written in the same transaction as the change, so it
  // exists only when a login was created or given the password: two instances
  // booting together cannot both log it.
  return runAsActor({ userId: null, name: SERVER_SETTINGS }, () => store.transaction(apply));
}

/**
 * Run at boot, after the schema and before the server listens (index.ts).
 *
 * First applies the support login from the server settings, if they ask for
 * one. A setting that cannot be used (not an email, a short password, a name
 * that is taken) is said on the console and skipped; it does not stop the boot
 * by itself.
 *
 * Then checks that somebody can sign in as an admin at all. On Render, when
 * nobody can, this throws (noAdminProblem). Off Render it only warns.
 */
export async function ensureBootstrapAdmin(deps?: BootstrapDeps): Promise<BootstrapOutcome> {
  const using = deps ?? { store: authStore, pepper: authSecret(), settings: bootstrapAdmin(), onRender, now: new Date() };
  const outcome = await applySettings(using);
  if (outcome === "created") {
    console.log("Support login created from the server settings. It must choose its own password at first sign-in.");
  } else if (outcome === "reapplied") {
    console.log("Support login given the password in the server settings again. It must choose its own at next sign-in.");
  }

  const admins = await using.store.transaction((tx) => tx.activeAdminCount());
  const problem = noAdminProblem(using.onRender, admins);
  if (problem) throw new Error(problem);
  if (admins === 0) {
    console.warn(
      "No admin login exists on this copy: nobody can open Users or the other admin pages. " +
        "Start it with BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD set to create one.",
    );
  }
  return outcome;
}

/* ---------- the secret the logins were made with ---------- */

/** The key, in platform_auth_meta, of the fingerprint of the AUTH_SECRET in use. */
const SECRET_CHECK = "secret_check";

export interface SecretCheckDeps {
  store: AuthStore;
  /** AUTH_SECRET. */
  pepper: string;
  /** authSecretReplaced() from config.ts: AUTH_SECRET_REPLACED is exactly "yes". */
  replaced: boolean;
  onRender: boolean;
  now: Date;
}

/**
 * What the check found:
 *   recorded  no fingerprint was kept yet (the first boot of 1.20): it is now;
 *   same      the secret is the one the logins were made with;
 *   replaced  it is a different one, on purpose: accepted, and everyone signed out;
 *   differs   it is a different one, off Render: warned about, nothing changed.
 * On Render a different one that was not asked for throws instead.
 */
export type SecretCheckOutcome = "recorded" | "same" | "replaced" | "differs";

/**
 * Run at boot, after the schema and before ensureBootstrapAdmin (index.ts).
 *
 * Every code and password is hashed with AUTH_SECRET, so a server started
 * with a different one finds all of them wrong. Until this check that was
 * silent: a value mistyped while putting the settings back booted clean, and
 * the one login the operator would then try, the support login, worked,
 * because the next step read the changed secret as changed settings and gave
 * it its password again. Everybody else was "wrong", and staff logins locked
 * on their fifth try with the right code.
 *
 * So the first boot keeps a fingerprint of the secret (secrets.ts
 * secretFingerprint) and every boot compares:
 *
 *   - the same: nothing;
 *   - different, on Render: this throws, so the deploy fails and the previous
 *     instance, which has the right secret, keeps serving. Nothing is changed;
 *   - different, with AUTH_SECRET_REPLACED=yes: the new secret is taken on
 *     purpose. Every open session is ended (its write token was made with the
 *     old one), the fact is logged, and the support login then gets the
 *     settings' password again in the next step: the way in, to reset
 *     everybody else's;
 *   - different, off Render: a warning, and the copy starts as it is.
 *
 * All of it in one transaction, so a boot that fails has changed nothing,
 * and of two instances starting together only one makes the replacement.
 */
export async function checkAuthSecret(deps?: SecretCheckDeps): Promise<SecretCheckOutcome> {
  const using = deps ?? { store: authStore, pepper: authSecret(), replaced: authSecretReplaced(), onRender, now: new Date() };
  const { store, replaced, now } = using;
  const fingerprint = secretFingerprint(using.pepper);

  const check = async (tx: AuthTx): Promise<SecretCheckOutcome> => {
    const kept = await tx.authMeta(SECRET_CHECK);
    if (kept === fingerprint) return "same";
    if (kept === null) {
      await tx.setAuthMeta(SECRET_CHECK, fingerprint, now);
      return "recorded";
    }
    if (replaced) {
      await tx.setAuthMeta(SECRET_CHECK, fingerprint, now);
      await tx.endAllSessions("secret_replaced", now);
      // `items: []` keeps the row out of every item's history in the rollback tool.
      await tx.log({ entity: "session", itemUid: null, action: "secret_replaced", before: null, after: null, detail: { items: [] } });
      return "replaced";
    }
    if (using.onRender) {
      throw new Error(
        "AUTH_SECRET is not the one the logins were made with. Put the earlier value back (it is recorded in production.env); nothing was changed. " +
          "To replace it on purpose, also set AUTH_SECRET_REPLACED=yes for one boot: every code and password must then be reset.",
      );
    }
    return "differs";
  };

  // Logged, when it is, as the server settings' doing: there is no person behind it.
  const outcome = await runAsActor({ userId: null, name: SERVER_SETTINGS }, () => store.transaction(check));
  if (outcome === "replaced") {
    console.log("AUTH_SECRET was replaced on purpose: every code and password must be reset by an admin.");
  } else if (outcome === "differs") {
    console.warn(
      "AUTH_SECRET is different from the one the logins on this copy were made with, so their codes and passwords will not match. " +
        "Put the earlier value back, or start once with AUTH_SECRET_REPLACED=yes and reset them.",
    );
  } else if (replaced) {
    // Left on, it would wave the next changed secret through as well, a mistyped one included.
    console.warn("AUTH_SECRET_REPLACED is still set. Take it out of the server settings: it is for the one boot that replaces the secret.");
  }
  return outcome;
}
