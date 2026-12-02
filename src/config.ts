import dotenv from "dotenv";
import path from "node:path";
import {
  isRender,
  MYOB_OFF_HERE,
  myobCredentialsUsable,
  syncIntervalHoursFor,
  type Env,
} from "./localGuard.js";

/*
 * Are we on Render? Read from the real environment BEFORE .env is loaded, so
 * a .env file can never claim to be Render and switch off the guards below
 * (localGuard.ts). Render sets RENDER=true itself; there is no .env there.
 */
export const onRender = isRender(process.env);

dotenv.config();

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required env var ${name}. Set it on the Render service (Environment), then redeploy.`,
    );
  }
  return value;
}

/** Off Render the MYOB key and secret do not exist, whatever the environment says. */
function myobCredential(name: string): string {
  if (!onRender) throw new Error(MYOB_OFF_HERE);
  return required(name);
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  appBaseUrl: process.env.APP_BASE_URL?.trim() || "http://localhost:3000",
  /** Railway Postgres connection string. When set, tokens persist in the DB. */
  databaseUrl: optional("DATABASE_URL"),
  /**
   * Optional AES key material for encrypting tokens at rest in Postgres.
   * Generate with: openssl rand -base64 32
   */
  tokenEncryptionKey: optional("TOKEN_ENCRYPTION_KEY"),
  myob: {
    apiKey: () => myobCredential("MYOB_API_KEY"),
    apiSecret: () => myobCredential("MYOB_API_SECRET"),
    redirectUri: () =>
      optional("MYOB_REDIRECT_URI") ||
      `${process.env.APP_BASE_URL?.trim() || "http://localhost:3000"}/auth/callback`,
    scopes:
      optional("MYOB_SCOPES") ||
      "sme-company-file sme-contacts-customer sme-contacts-supplier sme-contacts-employee sme-contacts-personal sme-sales sme-purchases sme-inventory",
    apiBaseUrl:
      optional("MYOB_API_BASE_URL") ||
      "https://arl2.api.myob.com/accountright",
    authorizeUrl: "https://secure.myob.com/oauth2/account/authorize",
    tokenUrl: "https://secure.myob.com/oauth2/v1/authorize",
    cfUsername: optional("MYOB_CF_USERNAME"),
    cfPassword: optional("MYOB_CF_PASSWORD"),
  },
  dataDir: path.resolve(process.cwd(), process.env.DATA_DIR || ".data"),
  insights: {
    /**
     * How far back transactional history is mirrored on a full sync.
     * Superseded by SYNC_SINCE when that is set.
     */
    syncWindowDays: Number(process.env.SYNC_WINDOW_DAYS || 365),
    /**
     * Absolute earliest transaction date to mirror (ISO yyyy-mm-dd). Pins the
     * history floor, taking precedence over the rolling syncWindowDays window,
     * so it cannot creep forward and silently drop the runway the as-at stock
     * ledger needs. Two years is already loaded for Allied.
     */
    syncSince: optional("SYNC_SINCE") || "2024-07-01",
    /** Stock-cover target used by purchasing suggestions. */
    targetCoverWeeks: Number(process.env.TARGET_COVER_WEEKS || 8),
    /** Optional auto-refresh interval (hours). 0 disables. Always 0 off Render. */
    syncIntervalHours: syncIntervalHoursFor(process.env.SYNC_INTERVAL_HOURS, onRender),
    /*
     * The run that closes each business day, as HH:MM in Allied's timezone.
     *
     * A daily position row freezes in whatever state the last sync of its NZ
     * day left it in, so this time decides how much of the trading day the
     * permanent record captures. The whole schedule is counted backwards from
     * here in SYNC_INTERVAL_HOURS steps, which keeps it fixed across deploys
     * instead of drifting with process start.
     *
     * 23:45 leaves the day essentially complete while staying clear of
     * midnight, where an overrun would land the snapshot on the wrong date.
     */
    syncCloseTime: optional("SYNC_CLOSE_TIME") || "23:45",
    /*
     * Remove records MYOB no longer sends (1.16, sync/reconcile.ts). Set
     * SYNC_REMOVE_DELETED=off (or 0 / false) on Render to make the check
     * report only: it still lists what is missing on Data & Sync, removes
     * nothing, and leaves no list for a later sync to confirm. The lever for
     * a list nobody expected, without a code release.
     */
    removeDeleted: !/^(0|false|off|no)$/i.test(process.env.SYNC_REMOVE_DELETED ?? ""),
    /** Cover beyond which stock counts as excess. */
    excessCoverWeeks: Number(process.env.EXCESS_COVER_WEEKS || 26),
    /** Ignore excess worth less than this (NZD) to avoid noise. */
    excessMinValue: Number(process.env.EXCESS_MIN_VALUE || 250),
    /**
     * Allied is a New Zealand business: their month-end is a New Zealand
     * calendar date, and MYOB stores transaction dates in local terms. The
     * server and database both run in UTC, which is 12-13 hours behind, so any
     * date derived from UTC is wrong for a chunk of every day. Every calendar
     * date the platform produces — snapshot dates, "today", as-at defaults — is
     * resolved in this zone instead.
     */
    businessTimeZone: optional("BUSINESS_TIMEZONE") || "Pacific/Auckland",
    /**
     * DASHBOARD_ACCESS_KEY, the shared key every browser held up to 1.19.
     * From 1.20 it opens nothing: people sign in, and a request that still
     * carries this key is a tab left open from 1.19, which is only told to
     * reload (see legacyKey below). It keeps its value on Render all the
     * same: 1.19 is wide open without it, so a rollback must find it set.
     */
    dashboardAccessKey: optional("DASHBOARD_ACCESS_KEY"),
  },
};

/** Both MYOB credentials are set and usable: never off Render. */
export function hasMyobCredentials(): boolean {
  return myobCredentialsUsable(process.env, onRender);
}

/*
 * Sign-in settings (1.20).
 *
 * All four are read when asked for, never at import: this file is loaded by
 * nearly everything, including the build's tests, which run with none of
 * them set. Each takes the environment as an argument (defaulting to the real
 * one) so its rule can be tested as a pure function. The two whose rule is
 * stricter on Render take that as an argument too, defaulting to `onRender`,
 * which was settled before .env was loaded: a .env file cannot claim to be
 * Render, or not to be.
 */

/** Stands in for AUTH_SECRET off Render, so a development copy needs no setup. Protects nothing real. */
const DEVELOPMENT_AUTH_SECRET = "development-only-auth-secret-not-used-on-render";

/**
 * AUTH_SECRET: the server-side secret mixed into every code and password
 * hash and into the token that guards writes.
 *
 * On Render it must be set and at least 32 characters, or this throws: boot
 * calls it, so the deploy fails and the previous release keeps serving,
 * rather than every login being hashed with a secret anyone can read here.
 * Off Render a missing one falls back to a fixed development value.
 *
 * It is never changed after first use: a different value makes every stored
 * code and password wrong and signs nobody in.
 */
export function authSecret(env: Env = process.env, render: boolean = onRender): string {
  const value = env.AUTH_SECRET?.trim();
  if (!render) return value || DEVELOPMENT_AUTH_SECRET;
  if (!value || value.length < 32) {
    throw new Error(
      "AUTH_SECRET must be set to at least 32 characters. Set it on the Render service (Environment), then redeploy.",
    );
  }
  return value;
}

/**
 * AUTH_SECRET_REPLACED=yes: the one way to say that AUTH_SECRET was changed
 * on purpose.
 *
 * Boot keeps a fingerprint of the secret the logins were made with and
 * compares it at every start (auth/bootstrap.ts). On Render a different
 * secret stops the boot, so a mistyped value fails the deploy instead of
 * quietly making every code and password wrong. Setting this to exactly
 * "yes" for one boot accepts the new secret instead: every session is ended
 * and every code and password must then be reset by an admin. Anything else,
 * or nothing, means no.
 */
export function authSecretReplaced(env: Env = process.env): boolean {
  return env.AUTH_SECRET_REPLACED?.trim() === "yes";
}

/**
 * DASHBOARD_ACCESS_KEY as 1.20 reads it: the key of a tab left open from
 * 1.19. A request carrying it gets no data and writes nothing; it is told the
 * release has changed so the tab shows its Reload banner. Undefined when unset.
 */
export function legacyKey(env: Env = process.env): string | undefined {
  return env.DASHBOARD_ACCESS_KEY?.trim() || undefined;
}

/**
 * TOOLING_ACCESS_KEY: Esperion's release tooling (stage-check), read-only.
 * Undefined means no tooling access.
 *
 * A value equal to the old shared key counts as unset: that key sits in
 * every Allied browser, and the tooling key reads every figure. On Render it
 * must also be 32 characters or more, so a short or copied value fails closed
 * instead of becoming a second shared key.
 */
export function toolingKey(env: Env = process.env, render: boolean = onRender): string | undefined {
  const value = env.TOOLING_ACCESS_KEY?.trim();
  if (!value || value === legacyKey(env)) return undefined;
  if (render && value.length < 32) return undefined;
  return value;
}

/**
 * The support login the server settings ask for, or null when
 * BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are not both set.
 * BOOTSTRAP_ADMIN_NAME is optional. Values are trimmed and otherwise as
 * given: whether the email and password are acceptable is for the code that
 * creates the login to say (auth/bootstrap.ts). Never log the result.
 */
export function bootstrapAdmin(env: Env = process.env): { email: string; password: string; name: string } | null {
  const email = env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  const password = env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  if (!email || !password) return null;
  return { email, password, name: env.BOOTSTRAP_ADMIN_NAME?.trim() || "Esperion support" };
}
