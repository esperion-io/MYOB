/*
 * The Users page (1.20): who can sign in, and what each person can open.
 *
 * The shared access key is gone; every person has a login of their own. This
 * is where an admin makes one (a name and a 4-digit code for Staff and
 * Warehouse, an email and a temporary password for another admin), ticks the
 * pages it can open, and later resets a code, unlocks or deactivates it.
 * Bringing a deactivated login back always gives it a new code or password
 * in the same step: the one it had must never start working again.
 *
 * None of this is the lock. The server checks every request and refuses, in a
 * plain sentence, what an admin may not do (deactivate themselves, remove the
 * last admin, reuse a name); this page shows that sentence beside the form it
 * came from. The ticks, their wording and each type's starting ticks all come
 * from the server (`grantInfo`, `templates`), so the two can't drift apart.
 *
 * A code is shown once, straight after it is set, and nowhere else: the
 * server keeps only a hash and never sends one back. The notice is built from
 * what was typed here.
 *
 * Nothing here touches the DOM at import, like order-list.js, so
 * test/admin-pages.test.ts can import the builders; renderUsersPage is the
 * only part that draws, and only when dashboard.js calls it. Every value a
 * builder puts into HTML goes through esc, and every attribute is in double
 * quotes.
 */
import { esc, nzDate, nzDateTime, nzTime } from "./activity.js";

const ROLE_LABEL = { staff: "Staff", warehouse: "Warehouse", admin: "Admin" };

// The three groups the ticks are drawn in, in this order. A group the server
// adds later still shows, after these, under its own name.
const GROUP_LABEL = { tab: "Tabs", action: "Can also", approver: "Approves" };
const GROUP_ORDER = ["tab", "action", "approver"];

/** "Staff" for "staff"; a type this page has never heard of is shown as it came. */
export function roleLabel(role) {
  return Object.hasOwn(ROLE_LABEL, role) ? ROLE_LABEL[role] : String(role ?? "");
}

/** "Gwen's". */
export function possessive(name) {
  return `${name ?? ""}'s`;
}

const grantList = (grantInfo) => (Array.isArray(grantInfo) ? grantInfo : []).filter((g) => g && g.key);

// Ids are compared as text: the same login must match whether an answer
// carries its id as 4 or as "4".
const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/* ---------- ticks ---------- */

/** The ticks a new login of this type starts with: the server's template, one true or false per tick. */
export function templateTicks(templates, role, grantInfo) {
  const template = templates && Object.hasOwn(templates, role) ? templates[role] : null;
  const ticks = {};
  for (const g of grantList(grantInfo)) ticks[g.key] = template?.[g.key] === true;
  return ticks;
}

/** The ticks an existing login has now: what it can open, template and overrides together. */
export function userTicks(user, grantInfo) {
  const ticks = {};
  for (const g of grantList(grantInfo)) ticks[g.key] = user?.can?.[g.key] === true;
  return ticks;
}

/**
 * What to store for a set of ticks: only the ones that differ from the type's
 * template. A login that matches its template stores nothing, so it follows
 * the template if Allied later changes what a type starts with.
 */
export function grantsFromTicks(ticks, template) {
  const grants = {};
  for (const key of Object.keys(ticks ?? {})) {
    const on = ticks[key] === true;
    if (on !== (template?.[key] === true)) grants[key] = on;
  }
  return grants;
}

/** The tick boxes, grouped Tabs / Can also / Approves, each ticked or not as `ticks` says. */
export function grantTicksHtml(grantInfo, ticks) {
  const groups = new Map();
  for (const g of grantList(grantInfo)) {
    const key = String(g.group ?? "");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(g);
  }
  const order = [...GROUP_ORDER.filter((k) => groups.has(k)), ...[...groups.keys()].filter((k) => !GROUP_ORDER.includes(k))];
  return `<div class="grant-groups">${order
    .map((group) => {
      const items = groups.get(group);
      // A hint shared by the whole group ("Used once counts and moves are released") is said once.
      const hints = [...new Set(items.map((g) => g.hint).filter(Boolean))];
      return `<fieldset class="grant-group">
        <legend>${esc(Object.hasOwn(GROUP_LABEL, group) ? GROUP_LABEL[group] : group || "Other")}</legend>
        ${items
          .map(
            (g) => `<label class="isup-check"><input type="checkbox" name="grant" value="${esc(g.key)}"${
              ticks?.[g.key] === true ? " checked" : ""
            } /> ${esc(g.label ?? g.key)}</label>`,
          )
          .join("")}
        ${hints.map((h) => `<p class="grant-hint muted">${esc(h)}</p>`).join("")}
      </fieldset>`;
    })
    .join("")}</div>`;
}

/* ---------- checks made before anything is sent ---------- */

/*
 * Only the shape: the server decides what is acceptable (a code that is too
 * easy to guess, a name already taken, a password containing the name) and
 * its sentence is shown as it arrives.
 */
function codeProblem(code) {
  return /^\d{4}$/.test(String(code ?? "")) ? null : "The code needs to be exactly 4 digits.";
}

function passwordProblem(password) {
  return String(password ?? "").length >= 12 ? null : "The temporary password needs at least 12 characters.";
}

/** What is wrong with the Add a person form, as { field, text }, or null when it can be sent. */
export function addProblem(form) {
  if (!String(form?.name ?? "").trim()) return { field: "name", text: "Type the person's name." };
  if (form?.role === "admin") {
    if (!String(form.email ?? "").trim()) return { field: "email", text: "Type their email address." };
    const text = passwordProblem(form.password);
    return text ? { field: "password", text } : null;
  }
  const text = codeProblem(form?.code);
  return text ? { field: "code", text } : null;
}

/** The same for a reset: the new code, or the new temporary password. */
export function resetProblem(user, fields) {
  const admin = user?.role === "admin";
  const text = admin ? passwordProblem(fields?.password) : codeProblem(fields?.code);
  return text ? { field: admin ? "password" : "code", text } : null;
}

/**
 * What an Edit sends: only what was changed, so the activity log records the
 * change that was made and not a restatement of everything on the form.
 * An empty object means nothing changed and nothing is sent.
 *
 * When the type changes, the ticks are always sent (worked out against the
 * new type's template): what was ticked on screen is what the login gets,
 * even if the two templates differ one day.
 */
export function editPatch(user, fields, templates) {
  const patch = {};
  const name = String(fields?.name ?? "").trim();
  if (name !== user?.name) patch.name = name;
  if (user?.role === "admin") {
    const email = String(fields?.email ?? "").trim();
    if (email.toLowerCase() !== String(user.email ?? "").toLowerCase()) patch.email = email;
    return patch;
  }
  const role = fields?.role === "staff" || fields?.role === "warehouse" ? fields.role : user?.role;
  if (role !== user?.role) patch.role = role;
  const ticks = fields?.ticks ?? {};
  const ticksChanged = Object.keys(ticks).some((k) => (ticks[k] === true) !== (user?.can?.[k] === true));
  if (ticksChanged || patch.role) {
    patch.grants = grantsFromTicks(ticks, templates && Object.hasOwn(templates, role) ? templates[role] : null);
  }
  return patch;
}

/* ---------- the list ---------- */

/** Active logins first, then by name: the order the server sends, kept after a change. */
export function sortUsers(users) {
  return [...(Array.isArray(users) ? users : [])].sort(
    (a, b) =>
      Number(b?.active !== false) - Number(a?.active !== false) ||
      String(a?.name ?? "").localeCompare(String(b?.name ?? ""), undefined, { sensitivity: "base" }),
  );
}

/** The list with one login replaced by the server's answer, or added when it is new. */
export function mergeUser(users, user) {
  if (!user || user.id == null) return sortUsers(users);
  return sortUsers([...(Array.isArray(users) ? users : []).filter((u) => !sameId(u?.id, user.id)), user]);
}

/**
 * Locked now: a staff or warehouse login until an admin unlocks it, an admin
 * for 15 minutes. Both shapes are read, the flag and the time, so an admin
 * whose pause is still running counts whichever one the server sets.
 */
export function isLocked(user, now = Date.now()) {
  if (user?.locked === true) return true;
  const until = user?.lockedUntil ? new Date(user.lockedUntil).getTime() : NaN;
  return Number.isFinite(until) && until > now;
}

/**
 * The one badge in the Status column, as { label, tone }. One state at a
 * time, the most blocking first: a deactivated login can't sign in whatever
 * else is true of it, a locked one can't until it is unlocked.
 */
export function userStatus(user, now = Date.now()) {
  if (user?.active === false) return { label: "Deactivated", tone: "idle" };
  if (isLocked(user, now)) {
    const until = user.lockedUntil ? nzTime(user.lockedUntil) : "—";
    return { label: until === "—" ? "Locked" : `Locked until ${until}`, tone: "fail" };
  }
  if (user?.mustChangeSecret === true) return { label: "Must choose a password", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

/** Beside the badge: "3 wrong codes, last 15 Dec 2026, 3:42 pm from 203.0.113.9". Empty with none on the count. */
export function wrongCodesHtml(user) {
  const n = Number(user?.failedAttempts ?? 0);
  if (!(n > 0)) return "";
  const what = user.role === "admin" ? "wrong password" : "wrong code";
  const when = nzDateTime(user.lastFailedAt);
  // Reported, not known: it is whatever the request claimed, and can be faked.
  const from = user.lastFailedAddress
    ? ` from <span title="The address the attempt reported. It can be faked, so treat it as a hint.">${esc(user.lastFailedAddress)}</span>`
    : "";
  return `<span class="user-fails">${esc(n)} ${what}${n === 1 ? "" : "s"}${when === "—" ? "" : `, last ${esc(when)}`}${from}</span>`;
}

/** The Can open cell: the tabs, then anything else that is ticked. */
export function canOpenHtml(user, grantInfo) {
  if (user?.role === "admin") return "Everything";
  const on = grantList(grantInfo).filter((g) => user?.can?.[g.key] === true);
  const tabs = on.filter((g) => g.group === "tab").map((g) => g.label ?? g.key);
  const extras = on.filter((g) => g.group !== "tab").map((g) => g.label ?? g.key);
  return `${tabs.length ? esc(tabs.join(", ")) : '<span class="muted">No pages</span>'}${
    extras.length ? `<span class="user-extras">Also: ${esc(extras.join(" · "))}</span>` : ""
  }`;
}

function roleOptions(current, roles) {
  return roles
    .map((r) => `<option value="${esc(r)}"${r === current ? " selected" : ""}>${esc(roleLabel(r))}</option>`)
    .join("");
}

// Plain text boxes with autocomplete off: on a shared PC the browser must not
// offer to save, or to fill in, anything typed on this page.
const TEXT_ATTRS = 'autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"';
// A name starts with a capital, as on the sign-in screen.
const NAME_ATTRS = 'autocomplete="off" autocapitalize="words" autocorrect="off" spellcheck="false"';

function codeInput(code) {
  return `<input class="code-input" type="text" name="code" inputmode="numeric" maxlength="4" ${TEXT_ATTRS} value="${esc(code ?? "")}" />`;
}

/*
 * Shown as typed, not masked: the admin has to read it out to the person, and
 * it only works until they choose their own at their next sign-in.
 */
function passwordInput() {
  return `<input class="password-input" type="text" name="password" maxlength="200" ${TEXT_ATTRS} />`;
}

const ERROR_LINE = '<p class="min-status fail" data-role="error" role="alert" hidden></p>';

/** The inline Edit form under a row: name, type (Staff or Warehouse), an admin's email, the ticks. */
export function editPanelHtml(user, grantInfo) {
  const admin = user?.role === "admin";
  return `<form class="admin-form" data-form="edit" data-id="${esc(user?.id)}" autocomplete="off" novalidate>
      <h3>Edit ${esc(possessive(user?.name))} login</h3>
      <div class="form-row">
        <label>Name
          <input class="name-input" type="text" name="name" maxlength="40" ${NAME_ATTRS} value="${esc(user?.name)}" />
        </label>
        ${
          admin
            ? `<label>Email
          <input class="email-input" type="email" name="email" maxlength="200" ${TEXT_ATTRS} value="${esc(user?.email)}" />
        </label>`
            : `<label>Type
          <select name="role">${roleOptions(user?.role, ["staff", "warehouse"])}</select>
        </label>`
        }
      </div>
      ${admin ? '<p class="admin-note">Admins can open everything.</p>' : grantTicksHtml(grantInfo, userTicks(user, grantInfo))}
      <div class="form-row">
        <button class="btn primary" type="submit">Save</button>
        <button class="btn" type="button" data-act="cancel" data-id="${esc(user?.id)}">Cancel</button>
      </div>
      ${ERROR_LINE}
    </form>`;
}

/** The inline Reset form under a row: a new code (a suggestion already in the box) or a new temporary password. */
export function resetPanelHtml(user, code = "") {
  const admin = user?.role === "admin";
  const id = esc(user?.id);
  return `<form class="admin-form" data-form="reset" data-id="${id}" autocomplete="off" novalidate>
      <h3>Reset ${esc(possessive(user?.name))} ${admin ? "password" : "code"}</h3>
      <div class="form-row">
        ${
          admin
            ? `<label>Temporary password
          ${passwordInput()}
        </label>`
            : `<label>New 4-digit code
          ${codeInput(code)}
        </label>
        <button class="btn" type="button" data-act="new-code" data-id="${id}">New code</button>`
        }
        <button class="btn primary" type="submit">${admin ? "Reset password" : "Reset code"}</button>
        <button class="btn" type="button" data-act="cancel" data-id="${id}">Cancel</button>
      </div>
      <p class="admin-note">${
        admin
          ? "At least 12 characters. They choose their own the next time they sign in. Their current password stops working straight away and they are signed out everywhere."
          : "Their current code stops working straight away and they are signed out everywhere. Any wrong codes on the count are cleared."
      }</p>
      ${ERROR_LINE}
    </form>`;
}

/**
 * The inline Reactivate form under a deactivated login's row: the same boxes
 * as a reset, because a login only comes back with a new code (or a new
 * temporary password). The one it had on the day it was switched off may be
 * known to someone who has since left, or be written on a note somewhere.
 */
export function reactivatePanelHtml(user, code = "") {
  const admin = user?.role === "admin";
  const id = esc(user?.id);
  return `<form class="admin-form" data-form="reactivate" data-id="${id}" autocomplete="off" novalidate>
      <h3>Reactivate ${esc(user?.name)}</h3>
      <div class="form-row">
        ${
          admin
            ? `<label>Temporary password
          ${passwordInput()}
        </label>`
            : `<label>New 4-digit code
          ${codeInput(code)}
        </label>
        <button class="btn" type="button" data-act="new-code" data-id="${id}">New code</button>`
        }
        <button class="btn primary" type="submit">Reactivate</button>
        <button class="btn" type="button" data-act="cancel" data-id="${id}">Cancel</button>
      </div>
      <p class="admin-note">${
        admin
          ? "The old password no longer works. They choose their own at first sign-in."
          : "The old code no longer works. Give them this new one."
      }</p>
      ${ERROR_LINE}
    </form>`;
}

/** What reactivating sends: back on, and the new code or temporary password with it, in the one request. */
export function reactivateBody(user, fields) {
  return user?.role === "admin" ? { active: true, password: fields?.password } : { active: true, code: fields?.code };
}

const COLUMNS = 7;

/**
 * One login's row, and under it the Edit, Reset or Reactivate form when that is open.
 * `ctx`: { grantInfo, youId, panel: { id, kind, code }, rowError: { id, text }, now }.
 */
export function userRowHtml(user, ctx = {}) {
  const id = esc(user?.id);
  const you = user?.isYou === true || sameId(user?.id, ctx.youId);
  const admin = user?.role === "admin";
  const status = userStatus(user, ctx.now);
  const open = sameId(ctx.panel?.id, user?.id);
  const button = (act, label) => `<button class="btn small" type="button" data-act="${act}" data-id="${id}">${label}</button>`;
  const secret = admin ? "password" : "code";
  // Your own row has no Reset (Change password in the sidebar does that, and
  // asks for the current one) and no Deactivate (the server refuses it).
  const actions = [
    button("edit", "Edit"),
    you ? "" : button("reset", `Reset ${secret}`),
    isLocked(user, ctx.now)
      ? button("unlock", "Unlock")
      : Number(user?.failedAttempts ?? 0) > 0
        ? button("unlock", `Clear wrong ${secret}s`)
        : "",
    you ? "" : user?.active === false ? button("reactivate", "Reactivate") : button("deactivate", "Deactivate"),
  ].join("");
  const error =
    sameId(ctx.rowError?.id, user?.id)
      ? `<p class="min-status fail" role="alert">${esc(ctx.rowError.text)}</p>`
      : "";
  const classes = [user?.active === false ? "user-off" : "", open ? "user-open" : ""].filter(Boolean).join(" ");
  const row = `<tr class="${classes}" data-id="${id}">
      <td><strong>${esc(user?.name)}</strong>${you ? ' <span class="muted">(you)</span>' : ""}</td>
      <td>${esc(roleLabel(user?.role))}</td>
      <td>${admin ? esc(user?.email ?? "—") : "Name + code"}</td>
      <td><span class="badge ${status.tone}">${esc(status.label)}</span>${wrongCodesHtml(user)}</td>
      <td class="user-can">${canOpenHtml(user, ctx.grantInfo)}</td>
      <td class="nowrap">${
        user?.lastSignInAt
          ? `${esc(nzDate(user.lastSignInAt))}<br /><span class="muted">${esc(nzTime(user.lastSignInAt))}</span>`
          : '<span class="muted">Never</span>'
      }</td>
      <td><div class="user-actions">${actions}</div>${error}</td>
    </tr>`;
  if (!open) return row;
  const panel =
    ctx.panel.kind === "reset"
      ? resetPanelHtml(user, ctx.panel.code)
      : ctx.panel.kind === "reactivate"
        ? reactivatePanelHtml(user, ctx.panel.code)
        : editPanelHtml(user, ctx.grantInfo);
  return `${row}<tr class="user-panel-row"><td colspan="${COLUMNS}"><div class="user-panel">${panel}</div></td></tr>`;
}

/** The table of logins. */
export function usersTableHtml(users, ctx = {}) {
  const list = Array.isArray(users) ? users : [];
  return `<div class="table-wrap"><table class="users-table">
      <thead><tr>
        <th>Name</th><th>Type</th><th>Signs in with</th><th>Status</th><th>Can open</th><th>Last signed in</th><th></th>
      </tr></thead>
      <tbody>${
        list.length
          ? list.map((u) => userRowHtml(u, ctx)).join("")
          : `<tr><td colspan="${COLUMNS}" class="muted">No logins yet.</td></tr>`
      }</tbody>
    </table></div>`;
}

/* ---------- Add a person ---------- */

/**
 * The Add a person form for `form` = { role, name, code, email, password,
 * ticks }. Staff and Warehouse get the code box and the ticks; Admin gets an
 * email and a temporary password, and no ticks, because admins can open
 * everything.
 */
export function addFormHtml(form, grantInfo) {
  const role = Object.hasOwn(ROLE_LABEL, form?.role) ? form.role : "staff";
  const admin = role === "admin";
  return `<form class="admin-form" data-form="add" autocomplete="off" novalidate>
      <div class="form-row">
        <label>Name
          <input class="name-input" type="text" name="name" maxlength="40" ${NAME_ATTRS} value="${esc(form?.name)}" />
        </label>
        <label>Type
          <select name="role">${roleOptions(role, ["staff", "warehouse", "admin"])}</select>
        </label>
        ${
          admin
            ? `<label>Email
          <input class="email-input" type="email" name="email" maxlength="200" ${TEXT_ATTRS} value="${esc(form?.email)}" />
        </label>
        <label>Temporary password
          ${passwordInput()}
        </label>`
            : `<label>4-digit code
          ${codeInput(form?.code)}
        </label>
        <button class="btn" type="button" data-act="new-code">New code</button>`
        }
      </div>
      ${
        admin
          ? `<p class="admin-note">Admins sign in with their email and a password. Give them this temporary one (at least
        12 characters); they choose their own at first sign-in. Admins can open everything.</p>`
          : `<p class="admin-note">They sign in with this name and the code. The code in the box is a suggestion: keep it,
        press New code for another, or type your own.</p>
      ${grantTicksHtml(grantInfo, form?.ticks)}`
      }
      <div class="form-row">
        <button class="btn primary" type="submit">Create login</button>
      </div>
      ${ERROR_LINE}
    </form>`;
}

/* ---------- notices ---------- */

function noticeHtml(user, body) {
  return `<div class="notice code-notice" tabindex="-1" data-user="${esc(user?.id)}">
      <p>${body}</p>
      <button class="btn small" type="button" data-act="hide-notice">Hide</button>
    </div>`;
}

/** The one time a code is on screen: straight after it was set. */
export function codeNoticeHtml(user, code) {
  return noticeHtml(
    user,
    `<strong>${esc(possessive(user?.name))} code is <span class="code-shown">${esc(code)}</span>.</strong> Tell them in person; it isn't shown again.`,
  );
}

/** After an admin login is made, or its password reset. The password itself is never repeated. */
export function passwordNoticeHtml(user, created) {
  return noticeHtml(
    user,
    `<strong>${esc(possessive(user?.name))} ${created ? "admin login is ready" : "password was reset"}.</strong> Give them the temporary password you typed, in person or by phone; they choose their own the next time they sign in.`,
  );
}

/**
 * The page before the list has arrived. The Add panel stays out of sight
 * until the ticks are known. The notices' holder is there from the start and
 * is the live region, so a screen reader reads each code as it appears.
 */
export function usersPageHtml() {
  return `
    <div class="page-head">
      <div>
        <h1>Users</h1>
        <p class="page-sub">Who can sign in, and what each person can open.</p>
      </div>
    </div>
    <div id="users-notices" aria-live="polite"></div>
    <section class="panel" id="users-add" hidden></section>
    <section class="panel">
      <h2>Logins</h2>
      <div id="users-list"><p class="loading">Loading logins…</p></div>
    </section>`;
}

/* ---------- the page ---------- */

/** What is in a form right now: each named box, plus the ticks when it has any. */
function readFields(form) {
  const fields = {};
  const ticks = {};
  let hasTicks = false;
  for (const el of form.querySelectorAll("input[name], select[name]")) {
    if (el.name === "grant") {
      ticks[el.value] = el.checked;
      hasTicks = true;
    } else {
      fields[el.name] = el.value;
    }
  }
  if (hasTicks) fields.ticks = ticks;
  return fields;
}

/** A plain sentence in the form's own error line; an empty one hides it. */
function showFormError(form, text) {
  const line = form.querySelector('[data-role="error"]');
  if (!line) return;
  line.textContent = text ?? "";
  line.hidden = !text;
}

/**
 * Draws the Users page into `root`. `deps` is handed over by dashboard.js:
 * its fetchJson (which signs each request and throws the server's own
 * sentence), the signed-in session and the toast. All state lives in this
 * call, so nothing outlives the page or reaches the next person to sign in.
 *
 * Never rejects: a failed load is shown in the page with a way to try again.
 * (route()'s own error block suggests running a sync, which is no help here.)
 */
export async function renderUsersPage(root, deps) {
  const { fetchJson, session, toast } = deps;
  const youId = session?.user?.id ?? null;
  const state = { users: [], templates: {}, grantInfo: [], add: null, panel: null, rowError: null };

  root.innerHTML = usersPageHtml();
  // Everything after this writes into these three, never into `root`: if the
  // person has moved to another page, a late answer lands in elements that
  // are no longer on screen instead of over the new page.
  const noticesEl = root.querySelector("#users-notices");
  const addEl = root.querySelector("#users-add");
  const listEl = root.querySelector("#users-list");

  const post = (body) => ({ method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const suggestCode = async () => String((await fetchJson("/api/admin/users/suggest-code"))?.code ?? "");
  const findUser = (id) => state.users.find((u) => sameId(u.id, id));

  const blankAdd = (code) => ({
    role: "staff",
    name: "",
    code: code ?? "",
    email: "",
    password: "",
    ticks: templateTicks(state.templates, "staff", state.grantInfo),
  });

  function drawAdd() {
    addEl.innerHTML = `<h2>Add a person</h2>${addFormHtml(state.add, state.grantInfo)}`;
  }

  function drawList() {
    listEl.innerHTML = usersTableHtml(state.users, {
      grantInfo: state.grantInfo,
      youId,
      panel: state.panel,
      rowError: state.rowError,
    });
  }

  function focusRow(id, act = "edit") {
    [...listEl.querySelectorAll("button[data-act]")]
      .find((b) => b.dataset.act === act && b.dataset.id === String(id))
      ?.focus();
  }

  /*
   * Newest on top, and the earlier ones stay until hidden: an admin setting
   * up several people in a row still has every code on screen when they look
   * up. A second notice for the same login replaces its first, so a code
   * that has just been reset is never left showing.
   */
  function showNotice(user, html, focus) {
    for (const old of [...noticesEl.children]) if (old.dataset.user === String(user?.id)) old.remove();
    noticesEl.insertAdjacentHTML("afterbegin", html);
    if (focus) noticesEl.firstElementChild?.focus();
  }

  noticesEl.addEventListener("click", (e) => {
    const notice = e.target.closest('[data-act="hide-notice"]')?.closest(".notice");
    if (!notice) return;
    notice.remove();
    // The button that was pressed has gone with it; the keyboard carries on in the form below.
    addEl.querySelector('[name="name"]')?.focus();
  });

  /** New code, in Add a person or a Reset or Reactivate form: a fresh suggestion into that form's code box. */
  async function newCode(btn) {
    const form = btn.closest("form");
    btn.disabled = true;
    showFormError(form, "");
    try {
      const code = await suggestCode();
      const box = form.querySelector('[name="code"]');
      if (box) box.value = code;
    } catch (err) {
      showFormError(form, err.message);
    } finally {
      btn.disabled = false;
    }
  }

  /* ----- Add a person ----- */

  // The form is redrawn from `state.add`, so what has been typed is read back first.
  const syncAdd = () => Object.assign(state.add, readFields(addEl.querySelector("form")));

  async function createUser(form) {
    if (form.dataset.busy) return;
    const f = syncAdd();
    const problem = addProblem(f);
    if (problem) {
      showFormError(form, problem.text);
      form.querySelector(`[name="${problem.field}"]`)?.focus();
      return;
    }
    const admin = f.role === "admin";
    const body = admin
      ? { name: f.name.trim(), role: "admin", email: f.email.trim(), password: f.password }
      : { name: f.name.trim(), role: f.role, code: f.code, grants: grantsFromTicks(f.ticks, state.templates?.[f.role]) };
    // Only the buttons go off: the boxes stay as they are, so a refusal
    // leaves the cursor where it was and nothing has to be typed again.
    form.dataset.busy = "1";
    const buttons = [...form.querySelectorAll("button")];
    for (const b of buttons) b.disabled = true;
    showFormError(form, "");
    try {
      const res = await fetchJson("/api/admin/users", post(body));
      const user = res?.user ?? { id: null, name: body.name };
      state.users = mergeUser(state.users, res?.user);
      state.rowError = null;
      drawList();
      showNotice(user, admin ? passwordNoticeHtml(user, true) : codeNoticeHtml(user, body.code), false);
      // Ready for the next person at once: an empty form, cursor in Name.
      // The next suggestion goes into the code box when it arrives, unless
      // something has been typed there by then. If it can't be fetched the
      // box stays empty, and New code asks again and says why.
      state.add = blankAdd("");
      drawAdd();
      addEl.querySelector('[name="name"]')?.focus();
      suggestCode()
        .then((code) => {
          const box = addEl.querySelector('[name="code"]');
          if (box && box.value === "") box.value = code;
        })
        .catch(() => {});
    } catch (err) {
      delete form.dataset.busy;
      for (const b of buttons) b.disabled = false;
      showFormError(form, err.message);
    }
  }

  addEl.addEventListener("submit", (e) => {
    e.preventDefault();
    createUser(e.target);
  });

  addEl.addEventListener("change", (e) => {
    if (e.target.name !== "role") return;
    syncAdd();
    // The ticks start again from the chosen type's template.
    if (state.add.role !== "admin") state.add.ticks = templateTicks(state.templates, state.add.role, state.grantInfo);
    drawAdd();
    addEl.querySelector('[name="role"]')?.focus();
  });

  addEl.addEventListener("click", (e) => {
    const btn = e.target.closest('button[data-act="new-code"]');
    if (btn && !btn.disabled) newCode(btn);
  });

  /* ----- the list ----- */

  /*
   * One write at a time: every button in the list is off until the answer is
   * back, and the list is then redrawn from that answer by the caller. On a
   * refusal the buttons come back and whatever was typed in an open form is
   * still there.
   */
  async function write(path, options) {
    const buttons = [...listEl.querySelectorAll("button")];
    listEl.dataset.busy = "1";
    for (const b of buttons) b.disabled = true;
    try {
      const res = await fetchJson(`/api/admin/users/${path}`, options);
      state.users = mergeUser(state.users, res?.user);
      return res?.user;
    } catch (err) {
      for (const b of buttons) b.disabled = false;
      throw err;
    } finally {
      delete listEl.dataset.busy;
    }
  }

  function closePanel() {
    const id = state.panel?.id;
    // Back to the button that opened it.
    const act = state.panel?.kind === "reset" || state.panel?.kind === "reactivate" ? state.panel.kind : "edit";
    state.panel = null;
    drawList();
    if (id != null) focusRow(id, act);
  }

  async function openPanel(user, kind, btn) {
    state.rowError = null;
    if (sameId(state.panel?.id, user.id) && state.panel.kind === kind) return closePanel();
    let code = "";
    if ((kind === "reset" || kind === "reactivate") && user.role !== "admin") {
      // The box opens with a suggestion already in it, as Add a person does.
      // Nothing else in the list may start while it is fetched.
      btn.disabled = true;
      listEl.dataset.busy = "1";
      try {
        code = await suggestCode().catch(() => "");
      } finally {
        delete listEl.dataset.busy;
      }
    }
    state.panel = { id: user.id, kind, code };
    drawList();
    const first = listEl.querySelector(".user-panel input");
    first?.focus();
    first?.select();
  }

  /** The buttons that act at once: Unlock, Clear wrong codes, Deactivate. (Reactivate opens a form: see reactivate.) */
  async function rowAction(user, act) {
    const name = user.name;
    const secret = user.role === "admin" ? "password" : "code";
    if (
      act === "deactivate" &&
      !confirm(`Deactivate ${possessive(name)} login?\n\n${name} is signed out and can't sign in again until an admin reactivates it. What they changed stays on the Activity page.`)
    ) {
      return;
    }
    // One thing at a time: an open Edit or Reset form on another row is put away.
    state.panel = null;
    state.rowError = null;
    try {
      if (act === "unlock") {
        const wasLocked = isLocked(user);
        await write(`${encodeURIComponent(user.id)}/unlock`, post());
        toast(wasLocked ? `Unlocked ${possessive(name)} login.` : `Cleared the wrong ${secret}s on ${possessive(name)} login.`);
      } else {
        await write(`${encodeURIComponent(user.id)}/active`, post({ active: false }));
        toast(`Deactivated ${possessive(name)} login.`);
      }
    } catch (err) {
      state.rowError = { id: user.id, text: err.message };
    }
    drawList();
    focusRow(user.id);
  }

  async function saveEdit(user, form) {
    const fields = readFields(form);
    if (!String(fields.name ?? "").trim()) {
      showFormError(form, "Type the person's name.");
      form.querySelector('[name="name"]')?.focus();
      return;
    }
    const patch = editPatch(user, fields, state.templates);
    if (!Object.keys(patch).length) return closePanel();
    showFormError(form, "");
    try {
      const saved = await write(encodeURIComponent(user.id), { method: "PATCH", body: JSON.stringify(patch) });
      toast(`Saved the changes to ${possessive(saved?.name ?? user.name)} login.`);
      closePanel();
    } catch (err) {
      showFormError(form, err.message);
    }
  }

  async function resetSecret(user, form) {
    const admin = user.role === "admin";
    const fields = readFields(form);
    const problem = resetProblem(user, fields);
    if (problem) {
      showFormError(form, problem.text);
      form.querySelector(`[name="${problem.field}"]`)?.focus();
      return;
    }
    const secret = admin ? "password" : "code";
    if (!confirm(`Reset ${possessive(user.name)} ${secret}?\n\nThe current ${secret} stops working straight away and ${user.name} is signed out everywhere.`)) return;
    showFormError(form, "");
    try {
      const saved = (await write(`${encodeURIComponent(user.id)}/secret`, post(admin ? { password: fields.password } : { code: fields.code }))) ?? user;
      state.panel = null;
      state.rowError = null;
      drawList();
      // The row may be far down the list; the notice is at the top, so go to it.
      showNotice(saved, admin ? passwordNoticeHtml(saved, false) : codeNoticeHtml(saved, fields.code), true);
    } catch (err) {
      showFormError(form, err.message);
    }
  }

  /*
   * Reactivate: one request that switches the login back on and gives it the
   * new code or temporary password typed in the form. There is no question
   * first, as there is for a reset: nobody is signed in to be signed out, and
   * the form itself is the step that has to be taken. The server refuses a
   * reactivation that brings no new code, so the old one can't come back.
   */
  async function reactivate(user, form) {
    const admin = user.role === "admin";
    const fields = readFields(form);
    const problem = resetProblem(user, fields);
    if (problem) {
      showFormError(form, problem.text);
      form.querySelector(`[name="${problem.field}"]`)?.focus();
      return;
    }
    showFormError(form, "");
    try {
      const saved = (await write(`${encodeURIComponent(user.id)}/active`, post(reactivateBody(user, fields)))) ?? user;
      state.panel = null;
      state.rowError = null;
      drawList();
      toast(`Reactivated ${possessive(saved.name ?? user.name)} login.`);
      // The code is shown once, exactly as after a reset.
      showNotice(saved, admin ? passwordNoticeHtml(saved, false) : codeNoticeHtml(saved, fields.code), true);
    } catch (err) {
      // Already active (another admin reactivated it first): the code typed here was not set.
      // The row is redrawn from the server's answer and says so, in place of a code notice.
      if (err.status === 409 && err.body?.user) {
        state.users = mergeUser(state.users, err.body.user);
        state.panel = null;
        state.rowError = { id: user.id, text: err.message };
        drawList();
        return;
      }
      showFormError(form, err.message);
    }
  }

  listEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn || btn.disabled || listEl.dataset.busy) return;
    const act = btn.dataset.act;
    if (act === "retry") return load();
    if (act === "cancel") return closePanel();
    const user = findUser(btn.dataset.id);
    if (!user) return;
    if (act === "edit" || act === "reset" || act === "reactivate") return openPanel(user, act, btn);
    if (act === "new-code") return newCode(btn);
    if (act === "unlock" || act === "deactivate") return rowAction(user, act);
  });

  listEl.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target;
    if (listEl.dataset.busy) return;
    const user = findUser(form.dataset.id);
    if (!user) return;
    if (form.dataset.form === "edit") saveEdit(user, form);
    else if (form.dataset.form === "reactivate") reactivate(user, form);
    else resetSecret(user, form);
  });

  /* ----- first load ----- */

  async function load() {
    listEl.innerHTML = '<p class="loading">Loading logins…</p>';
    try {
      const data = await fetchJson("/api/admin/users");
      state.users = sortUsers(data?.users);
      state.templates = data?.templates ?? {};
      state.grantInfo = grantList(data?.grantInfo);
      state.add = blankAdd(data?.suggestedCode);
      drawAdd();
      addEl.hidden = false;
      drawList();
      // The cursor starts in Name: the usual reason to be here is to add someone.
      if (addEl.isConnected) addEl.querySelector('[name="name"]')?.focus();
    } catch (err) {
      listEl.innerHTML = `<p class="min-status fail" role="alert">Could not load the logins: ${esc(err.message)}</p>
        <button class="btn small" type="button" data-act="retry">Try again</button>`;
    }
  }

  await load();
}
