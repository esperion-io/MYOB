const actions = document.getElementById("actions");
const setupPanel = document.getElementById("setup-panel");
const probeBtn = document.getElementById("probe-btn");
const probeSummary = document.getElementById("probe-summary");
const probeGroups = document.getElementById("probe-groups");
const metaStatus = document.getElementById("meta-status");
const metaUser = document.getElementById("meta-user");
const metaCompany = document.getElementById("meta-company");
const metaExpiry = document.getElementById("meta-expiry");
const metaScopes = document.getElementById("meta-scopes");

const IDLE_GROUPS = ["Contact", "Sale", "Purchase", "Inventory"];

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/* ---------- who may use this page (1.20) ----------
 *
 * The console manages Allied's MYOB connection: connect, reconnect, and the
 * Disconnect that severs it. Up to 1.19 it sat behind the same shared key as
 * the dashboard and asked for it in a prompt. From 1.20 it is for admins who
 * are signed in to the dashboard, and it has no sign-in of its own: anyone
 * else is sent to the dashboard, which shows the sign-in screen or their own
 * landing page.
 *
 * The server checks every request here against the session. This page only
 * keeps from showing buttons the server would refuse.
 */

/** Sent with the one write this page makes, so the server knows it came from here. */
let csrfToken = "";

async function fetchJson(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const isWrite = (options.method || "GET").toUpperCase() !== "GET";
  if (isWrite && csrfToken) headers["x-csrf-token"] = csrfToken;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.needsSignIn) {
    // The session ended while this page was open: the dashboard is where to sign in.
    location.replace("/dashboard");
    throw new Error(data.error || "Please sign in.");
  }
  // Any other 401 is not about the session. The MYOB routes answer 401 when
  // no company file is connected, and that is shown as the message it carries.
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// Up to 1.19 this page could be unlocked by putting the access key in the
// address, and a bookmark may still carry one. Nothing reads it any more: it
// is taken out of the address so it isn't left on screen.
const pageAddress = new URL(location.href);
if (pageAddress.searchParams.has("key")) {
  pageAddress.searchParams.delete("key");
  history.replaceState({}, "", `${pageAddress.pathname}${pageAddress.search}`);
}

/*
 * Connect and Reconnect go off to MYOB by way of /auth/login, which answers
 * only an admin's session. This page can sit open long after that session
 * has lapsed (it asks the server nothing by itself), and the link would then
 * land on a bare line of JSON in the middle of reconnecting. So a click asks
 * who is signed in first. No admin: the dashboard, which has the sign-in
 * screen. No answer, or one that is about something else: say so and stay.
 */
let connecting = false;

async function connectMyob() {
  if (connecting) return;
  connecting = true;
  try {
    let res;
    let session;
    try {
      res = await fetch("/api/session");
      session = await res.json().catch(() => ({}));
    } catch {
      metaStatus.textContent = "Can't reach the dashboard. Check the connection and try again.";
      return;
    }
    if (res.status === 401 || (res.ok && (session.can?.admin !== true || session.mustChangePassword))) {
      location.replace("/dashboard");
      return;
    }
    if (!res.ok) {
      metaStatus.textContent = session.error || `Request failed (${res.status})`;
      return;
    }
    location.assign("/auth/login");
  } finally {
    connecting = false;
  }
}

function renderActions(hasConnection) {
  actions.innerHTML = "";

  if (hasConnection) {
    const dash = document.createElement("a");
    dash.className = "btn primary";
    dash.href = "/dashboard";
    dash.textContent = "Open dashboard";
    actions.appendChild(dash);
  }

  const connect = document.createElement("a");
  connect.className = hasConnection ? "btn secondary" : "btn primary";
  connect.href = "/auth/login";
  connect.textContent = hasConnection ? "Reconnect MYOB" : "Connect MYOB";
  connect.addEventListener("click", (e) => {
    e.preventDefault();
    connectMyob();
  });
  actions.appendChild(connect);

  if (hasConnection) {
    const logout = document.createElement("button");
    logout.className = "btn ghost";
    logout.type = "button";
    logout.textContent = "Disconnect";
    logout.addEventListener("click", async () => {
      // One click used to cut Allied's MYOB connection with no way back but
      // reconnecting. Asked first now.
      if (
        !confirm(
          "Disconnect MYOB?\n\nThe dashboard keeps the data it already has but stops updating until MYOB is connected again.",
        )
      )
        return;
      logout.disabled = true;
      try {
        await fetchJson("/auth/logout", { method: "POST" });
        location.reload();
      } catch (err) {
        logout.disabled = false;
        alert(err.message);
      }
    });
    actions.appendChild(logout);
  }
}

function renderIdleGroups() {
  probeGroups.innerHTML = IDLE_GROUPS.map(
    (group) => `
      <article class="group">
        <div class="group-head">
          <span class="group-title">${group}</span>
          <span class="badge idle">Idle</span>
        </div>
        <p class="probe-summary">Awaiting Allied Fastenings authorisation.</p>
      </article>`,
  ).join("");
}

function formatScopes(scope) {
  if (!scope) return "—";
  return scope
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `<code>${escapeHtml(s)}</code>`)
    .join(" ");
}

function renderProbe(report) {
  const { summary, groups, probedAt } = report;
  probeSummary.textContent = `${summary.okCount}/${summary.total} endpoints OK · probed ${new Date(
    probedAt,
  ).toLocaleString()}`;

  probeGroups.innerHTML = groups
    .map((group) => {
      const badge = group.ok
        ? `<span class="badge ok">${group.okCount}/${group.total} OK</span>`
        : `<span class="badge fail">${group.okCount}/${group.total} OK</span>`;

      const rows = group.endpoints
        .map((ep) => {
          const state = ep.ok
            ? `<span class="badge ok">OK</span>`
            : `<span class="badge fail">FAIL</span>`;
          return `
            <tr>
              <td class="path">/${escapeHtml(ep.path)}</td>
              <td>${state}</td>
              <td>${ep.status ?? "—"}</td>
              <td>${ep.latencyMs} ms</td>
              <td>${ep.count == null ? "—" : ep.count}</td>
              <td class="err">${ep.error ? escapeHtml(ep.error) : "—"}</td>
            </tr>`;
        })
        .join("");

      return `
        <article class="group">
          <div class="group-head">
            <span class="group-title">${escapeHtml(group.group)}</span>
            ${badge}
          </div>
          <table class="endpoint-table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>State</th>
                <th>HTTP</th>
                <th>Latency</th>
                <th>Count</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </article>`;
    })
    .join("");
}

async function runProbe() {
  probeBtn.disabled = true;
  probeSummary.textContent = "Probing MYOB endpoints…";
  try {
    const report = await fetchJson("/api/connection/probe");
    renderProbe(report);
  } catch (err) {
    probeSummary.textContent = err.message;
    renderIdleGroups();
  } finally {
    probeBtn.disabled = false;
  }
}

async function loadStatus() {
  const status = await fetchJson("/auth/status");

  if (!status.configured) {
    // 1.19: off Render MYOB is off on purpose, not missing (myobOffHere).
    const offHere = status.myobOffHere ?? false;
    setupPanel.hidden = false;
    document.getElementById("setup-missing").hidden = offHere;
    document.getElementById("setup-off-here").hidden = !offHere;
    metaStatus.textContent = offHere ? "MYOB off on this machine" : "Credentials missing";
    renderActions(false);
    probeBtn.disabled = true;
    renderIdleGroups();
    return;
  }

  setupPanel.hidden = true;
  const connections = status.connections || [];
  renderActions(connections.length > 0);

  if (!connections.length) {
    metaStatus.textContent = "Not connected";
    metaUser.textContent = "—";
    metaCompany.textContent = "—";
    metaExpiry.textContent = "—";
    metaScopes.textContent = "—";
    probeBtn.disabled = true;
    probeSummary.textContent =
      "Connect the Allied Fastenings company file to run probes.";
    renderIdleGroups();
    return;
  }

  // Single-customer mode: use the active/first connected file only.
  const active =
    connections.find((c) => c.businessId === status.activeBusinessId) ||
    connections[0];

  metaStatus.textContent = "Connected";
  metaUser.textContent = active.username || "—";
  metaCompany.textContent = active.displayName || active.businessId;
  metaExpiry.textContent = active.tokenExpiresAt
    ? new Date(active.tokenExpiresAt).toLocaleString()
    : "—";
  metaScopes.innerHTML = formatScopes(active.scope);

  probeBtn.disabled = false;
  await runProbe();
}

probeBtn.addEventListener("click", () => {
  runProbe();
});

if (new URLSearchParams(location.search).get("connected") === "1") {
  history.replaceState({}, "", "/");
}

/*
 * Ask who is signed in before a button is drawn or anything is asked about
 * MYOB. index.html ships with no buttons: Connect, Reconnect and Disconnect
 * appear only once an admin's session has answered.
 *
 * Nobody signed in, or someone who is not an admin (or an admin who has yet to
 * choose their password): off to the dashboard. Any other answer, such as no
 * database behind the server, is shown as the message it carries and nothing
 * is redirected, so the reason stays on screen.
 *
 * One case is sent to the dashboard without asking. When the dashboard signs
 * someone out for idleness it leaves a note in this browser until the next
 * sign-in (`afSignOutNote`). If the server could not be told, that person's
 * session still answers for a minute or so, and asking here would open their
 * console, Disconnect and all, for whoever is at the PC now, and count as
 * them being back. The dashboard knows how to finish that sign-out.
 */
function signedOutForIdleness() {
  try {
    return localStorage.getItem("afSignOutNote") === "idle";
  } catch {
    // A browser that keeps nothing has no such note.
    return false;
  }
}

async function start() {
  if (signedOutForIdleness()) {
    location.replace("/dashboard");
    return;
  }
  let res;
  let session;
  try {
    res = await fetch("/api/session");
    session = await res.json().catch(() => ({}));
  } catch {
    metaStatus.textContent = "Can't reach the dashboard. Check the connection and reload.";
    return;
  }
  if (res.status === 401 || (res.ok && (session.can?.admin !== true || session.mustChangePassword))) {
    location.replace("/dashboard");
    return;
  }
  if (!res.ok) {
    metaStatus.textContent = session.error || `Request failed (${res.status})`;
    return;
  }
  csrfToken = session.csrf ?? "";
  watchActivity();
  await loadStatus();
}

/*
 * Someone working here is at the PC, and the dashboard's idle clock has to
 * hear it. That clock runs in the dashboard's tabs and is shared between them
 * through `afLastInput`, the time anyone last touched one. This page used to
 * write nothing there, so an admin busy in the console (or coming back from
 * MYOB's own sign-in page) was signed out by a dashboard tab left open behind
 * it, 15 minutes after last touching that tab.
 *
 * Kept to what dashboard.js does (noteActivity, startIdleWatch): the same
 * key, the same events, a time in milliseconds, written at most every five
 * seconds, with opening the page counted as the first. It starts only once
 * an admin's session has answered, and stops the moment this page gives
 * itself up (startAgain): a page that is not open for anyone speaks for
 * nobody.
 *
 * That keeps a dashboard tab from signing the admin out, and the tab's status
 * poll passes the news on to the server (pollSyncChip). This page asks the
 * server nothing between clicks, so with no dashboard tab open the server
 * still ends the session by its own clock.
 */
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
let activityStoredAt = 0;

function noteActivity() {
  const now = Date.now();
  if (now - activityStoredAt < 5000) return;
  activityStoredAt = now;
  try {
    localStorage.setItem("afLastInput", String(now));
  } catch {
    // A browser that keeps nothing: the dashboard's tabs go by their own input.
  }
}

function watchActivity() {
  noteActivity();
  for (const type of ACTIVITY_EVENTS) window.addEventListener(type, noteActivity, { capture: true, passive: true });
}

function stopWatchingActivity() {
  for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, noteActivity, { capture: true });
}

/*
 * This page checks who is signed in once, when it loads. Two things can
 * change that under it, and both start it again from nothing, with what it
 * was showing (the MYOB user, the company file, the token) taken off the
 * screen first, because the reload's answer may be slow:
 *   - someone signed in or out in a dashboard tab on this browser (Switch
 *     user, an idle sign-out, the next person signing in). The dashboard
 *     tells every tab through `afSessionChange`, and this is one of them;
 *   - a dashboard tab locked itself for idleness. It leaves its note
 *     (`afSignOutNote`) before it has reached the server, and it may never
 *     reach it, so this page goes on the note and does not wait for the rest;
 *   - Back or Forward brought this page on screen exactly as the browser
 *     kept it, from whenever that was.
 * start() then sends anyone who is not a signed-in admin to the dashboard.
 */
function startAgain() {
  stopWatchingActivity();
  document.body.hidden = true;
  location.reload();
}

window.addEventListener("storage", (e) => {
  if (e.key === "afSessionChange" || (e.key === "afSignOutNote" && e.newValue === "idle")) startAgain();
});

window.addEventListener("pageshow", (e) => {
  if (e.persisted) startAgain();
});

renderIdleGroups();
start().catch((err) => {
  metaStatus.textContent = err.message;
});
