import { randomUUID } from "node:crypto";
import { Router } from "express";
import { currentActor, runAsActor, type Actor } from "../auth/actor.js";
import { asyncRoute, can, open, principalOf, protect } from "../auth/middleware.js";
import { sessionState } from "../auth/sessions.js";
import { authStore, type AuthStore } from "../auth/store.js";
import { hasMyobCredentials, onRender } from "../config.js";
import { getPool, hasDatabaseUrl } from "../db.js";
import { logChange } from "../insights/changeLog.js";
import { MYOB_OFF_HERE } from "../localGuard.js";
import { buildAuthorizeUrl, exchangeCodeForTokens } from "../myob/auth.js";
import { getCompanyInfo } from "../myob/client.js";
import {
  clearAllConnections,
  loadStore,
  removeConnection,
  setActiveBusinessId,
  storageBackend,
  upsertConnection,
} from "../store/connections.js";

export const authRouter = Router();

/*
 * Allied's MYOB connection: admins only (1.20), with one exception.
 *
 * `/auth/callback` cannot ask for a sign-in. MYOB sends the admin's browser
 * there from its own site, and a SameSite=Strict session cookie does not
 * travel with a redirect that starts on another site. It is protected by the
 * one-time `state` below instead. Everything else here is can("admin"):
 * these routes show who the connection belongs to and can sever it.
 */
authRouter.use(protect);

/*
 * One-time OAuth `state`, which is what keeps the open callback safe.
 *
 * The callback verifies that the round trip began at our own `/auth/login`,
 * which only a signed-in admin can reach. Without this, anyone could complete
 * an OAuth flow against their own MYOB file and `upsertConnection` would mark
 * it the active company, quietly repointing the whole dashboard.
 *
 * A state is single-use and short-lived. It lives in memory rather than the
 * database because the window is seconds long and losing them on restart costs
 * nothing worse than clicking Connect again.
 *
 * Each state remembers the admin who asked for it (1.20). The callback
 * arrives with no session, so that is the only way the log can say who
 * connected the company file.
 *
 * It also remembers which session they asked in (its stored key, never the
 * cookie), and the callback goes ahead only while that session is still an
 * admin's live one (starterStillAdmin below). Signing out, Switch user, a
 * password reset and deactivation all end a session "at once"; without this
 * a round trip begun before any of them could still be finished, for up to
 * ten minutes, by whoever was at that browser, and logged as that admin.
 *
 * The previous code accepted `?state=` from the caller and never checked it
 * coming back, which is the shape of a CSRF hole rather than a defence.
 */
const STATE_TTL_MS = 10 * 60 * 1000;
/** What a pending state stands for: who pressed Connect, and in which session. */
interface Pending {
  startedBy: Actor;
  sessionKey: string;
}
const pendingStates = new Map<string, Pending & { expires: number }>();

function pruneStates(): void {
  const now = Date.now();
  for (const [state, pending] of pendingStates) {
    if (pending.expires <= now) pendingStates.delete(state);
  }
}

function mintState(startedBy: Actor, sessionKey: string): string {
  pruneStates();
  const state = randomUUID();
  pendingStates.set(state, { expires: Date.now() + STATE_TTL_MS, startedBy, sessionKey });
  return state;
}

/** The admin who started this round trip and their session, or null when the state is unknown, used or expired. */
function consumeState(state: string | undefined): Pending | null {
  pruneStates();
  if (!state) return null;
  const pending = pendingStates.get(state);
  // Deleted whether or not it had expired: a state is good for one attempt.
  pendingStates.delete(state);
  return pending && pending.expires > Date.now() ? pending : null;
}

/**
 * Is the session a round trip was started in still an admin's live one at
 * `now`? Not ended for any reason, not idle past its limit, not past its
 * end, and its login still active and still an admin. The same tests a
 * request from that browser would have to pass (auth/middleware.ts).
 */
export async function starterStillAdmin(store: Pick<AuthStore, "findSession">, sessionKey: string, now: Date): Promise<boolean> {
  const found = await store.findSession(sessionKey);
  return found !== null && sessionState(found.session, now) === "ok" && found.user.active && found.user.role === "admin";
}

/*
 * Changes to the MYOB connection are logged (1.20): until now connecting,
 * switching and disconnecting left no record at all.
 *
 * A row holds the ids of the connected company files before and after, and
 * nothing else from the connection: never a token. The ids are read straight
 * from the table rather than through loadStore, which opens every stored
 * token and leaves out a connection whose token it cannot open; a connection
 * in that state is exactly one somebody will be removing.
 *
 * The connection store runs its own transactions, so the row is written
 * straight after the change, not inside it. In file-store mode (no database)
 * there is no log and nothing is recorded.
 */
async function connectedBusinessIds(): Promise<string[]> {
  const r = await getPool().query(`SELECT business_id FROM connections ORDER BY connected_at, business_id`);
  return r.rows.map((row) => row.business_id as string);
}

/** The connected company files as they are now, to log against once a change is made. Null when there is no log. */
async function connectionsBefore(): Promise<string[] | null> {
  return hasDatabaseUrl() ? connectedBusinessIds() : null;
}

async function logConnections(
  action: "connect" | "set_active" | "remove_connection" | "disconnect_all",
  before: string[] | null,
  businessId?: string,
): Promise<void> {
  if (before === null) return;
  await logChange(getPool(), {
    entity: "myob_connection",
    itemUid: null,
    action,
    before: { businessIds: before },
    after: { businessIds: await connectedBusinessIds() },
    // `items: []` keeps the row out of every item's history in the rollback tool.
    detail: { ...(businessId === undefined ? {} : { businessId }), items: [] },
  });
}

authRouter.get("/status", can("admin"), asyncRoute(async (_req, res) => {
  const store = await loadStore();
  res.json({
    configured: hasMyobCredentials(),
    // 1.19: true off Render, where MYOB is off on purpose (localGuard.ts).
    myobOffHere: !onRender,
    storage: storageBackend(),
    connections: store.connections.map((c) => ({
      businessId: c.businessId,
      displayName: c.displayName,
      connectedAt: c.connectedAt,
      username: c.tokens.username,
      scope: c.tokens.scope,
      tokenExpiresAt: new Date(c.tokens.expiresAt).toISOString(),
    })),
    activeBusinessId: store.activeBusinessId ?? store.connections[0]?.businessId,
  });
}));

authRouter.get("/login", can("admin"), asyncRoute((req, res) => {
  if (!hasMyobCredentials()) {
    res.status(503).json({
      error: onRender
        ? "MYOB credentials not configured. Set MYOB_API_KEY and MYOB_API_SECRET on the Render service, then redeploy."
        : MYOB_OFF_HERE,
    });
    return;
  }
  // The request runs as the signed-in admin (auth/actor.ts); the state carries them, and their session, to the callback.
  const startedBy = currentActor();
  const starter = principalOf(req);
  if (!startedBy || starter?.kind !== "user") {
    res.status(403).json({ error: "Sign in as an admin to connect MYOB." });
    return;
  }

  // Always our own state, never the caller's — see the note above.
  res.redirect(buildAuthorizeUrl(mintState(startedBy, starter.sessionKey)));
}));

authRouter.get("/callback", open("MYOB redirect; one-time state"), asyncRoute(async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : undefined;
  const businessId =
    typeof req.query.businessId === "string"
      ? req.query.businessId
      : typeof req.query.businessid === "string"
        ? req.query.businessid
        : undefined;
  const error =
    typeof req.query.error === "string" ? req.query.error : undefined;
  const errorDescription =
    typeof req.query.error_description === "string"
      ? req.query.error_description
      : undefined;

  if (error) {
    res.status(400).send(renderResultPage(false, errorDescription || error));
    return;
  }

  /*
   * Prove this round trip started at our own guarded /auth/login before any
   * code is exchanged, and that the admin who started it is still signed in
   * with that session. Everything below writes to the connection store and
   * changes which company file the dashboard reads.
   */
  const state = typeof req.query.state === "string" ? req.query.state : undefined;
  const pending = consumeState(state);
  const startedBy = pending && (await starterStillAdmin(authStore, pending.sessionKey, new Date())) ? pending.startedBy : null;
  if (!startedBy) {
    res
      .status(400)
      .send(
        renderResultPage(
          false,
          "This sign-in link has expired or did not start from the connection console. Open the console and choose Connect MYOB again.",
        ),
      );
    return;
  }

  if (!code) {
    res.status(400).send(renderResultPage(false, "Missing OAuth code in callback."));
    return;
  }

  if (!businessId) {
    res
      .status(400)
      .send(
        renderResultPage(
          false,
          "Missing businessId in callback. Ensure prompt=consent is used and an Administrator authorises the company file.",
        ),
      );
    return;
  }

  try {
    const tokens = await exchangeCodeForTokens(code);
    let displayName: string | undefined;
    try {
      const info = await getCompanyInfo({
        businessId,
        connectedAt: new Date().toISOString(),
        tokens,
      });
      displayName =
        (info.Name as string | undefined) ||
        (info.CompanyName as string | undefined);
    } catch {
      // Company metadata fetch is best-effort; tokens still saved.
    }

    // Saved, and logged, as the admin who pressed Connect: this request has no session of its own.
    await runAsActor(startedBy, async () => {
      const before = await connectionsBefore();
      await upsertConnection(businessId, tokens, displayName);
      await logConnections("connect", before, businessId);
    });
    res.redirect("/?connected=1");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).send(renderResultPage(false, message));
  }
}));

authRouter.post("/active", can("admin"), asyncRoute(async (req, res) => {
  const businessId = typeof req.body?.businessId === "string" ? req.body.businessId : "";
  if (!businessId) {
    res.status(400).json({ error: "businessId is required" });
    return;
  }
  const before = await connectionsBefore();
  try {
    await setActiveBusinessId(businessId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(404).json({ error: message });
    return;
  }
  await logConnections("set_active", before, businessId);
  res.json({ ok: true, activeBusinessId: businessId });
}));

authRouter.delete("/connections/:businessId", can("admin"), asyncRoute(async (req, res) => {
  const before = await connectionsBefore();
  await removeConnection(req.params.businessId);
  await logConnections("remove_connection", before, req.params.businessId);
  res.json({ ok: true });
}));

authRouter.post("/logout", can("admin"), asyncRoute(async (_req, res) => {
  const before = await connectionsBefore();
  await clearAllConnections();
  await logConnections("disconnect_all", before);
  res.json({ ok: true });
}));

function renderResultPage(ok: boolean, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>MYOB Auth ${ok ? "OK" : "Error"}</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <main class="wrap">
    <h1>${ok ? "Connected" : "Authentication failed"}</h1>
    <p>${escapeHtml(message)}</p>
    <p><a href="/">Back to connection console</a></p>
  </main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
