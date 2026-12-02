/**
 * The Users and Activity pages (1.20). Run with `npm test`.
 *
 * Both pages are plain browser modules that build HTML from what the server
 * sends, and most of what they show was typed by a person: names, emails,
 * tags and notes inside a change, the address a failed sign-in reported. So
 * the first thing pinned here is that no builder lets any of it through as
 * markup, in text or inside an attribute. Then the decisions that would
 * mislead an admin if they went wrong:
 *   - the Status badge, one state at a time, the most blocking first;
 *   - a new login's ticks start from the template of the chosen type, and
 *     only the ticks that differ from it are stored;
 *   - times are New Zealand time on any computer, daylight saving included;
 *   - Deactivate and Reset ask first, and nothing is sent except through the
 *     dashboard's own fetchJson (which adds the session's headers);
 *   - Reactivate never brings a login back with the code or password it had:
 *     it asks for a new one and sends both in the one request.
 * No DOM: the builders are pure, and the drawing code is read from source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// @ts-ignore — plain browser module, no types
import * as users from "../public/users.js";
// @ts-ignore — plain browser module, no types
import * as activity from "../public/activity.js";

const source = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");

/* ---------- hostile text, and what "escaped" means ---------- */

// Every character esc must neutralise, then markup that would run if it didn't.
const EVIL = `'"<>&`;
const ESCAPED = "&#39;&quot;&lt;&gt;&amp;";
const evil = (tag: string) => `${tag}${EVIL}<img src=x onerror=alert(1)></td><script>alert(2)</script>`;

// The only elements these pages draw. Anything else in a builder's output came from data.
const ALLOWED_TAGS = new Set([
  "a", "br", "button", "details", "div", "fieldset", "form", "h1", "h2", "h3", "input", "label", "legend", "li",
  "option", "p", "pre", "section", "select", "span", "strong", "summary", "table", "tbody", "td", "th", "thead",
  "time", "tr", "ul",
]);
const OPEN_TAG = /^<([a-z][a-z0-9]*)(?:\s+[a-z][a-z-]*(?:="[^"]*")?)*\s*\/?>$/;
const CLOSE_TAG = /^<\/([a-z][a-z0-9]*)>$/;

/**
 * Hostile text is safe when: the raw characters never appear together, each
 * marked value is there in its escaped form, and every tag in the output is
 * one of ours with every attribute intact in double quotes (a quote that
 * leaked would end an attribute early and leave a tag this pattern rejects).
 */
function assertEscaped(html: string, marks: string[], escaped = ESCAPED) {
  assert.ok(!html.includes(EVIL), "raw hostile text reached the HTML");
  for (const mark of marks) assert.ok(html.includes(`${mark}${escaped}`), `${mark} is missing, or was not escaped`);
  for (const tag of html.match(/<[^>]*>/g) ?? []) {
    const m = OPEN_TAG.exec(tag) ?? CLOSE_TAG.exec(tag);
    assert.ok(m, `malformed tag: ${tag}`);
    assert.ok(ALLOWED_TAGS.has(m[1]), `unexpected <${m[1]}> in the output`);
  }
}

const GRANT_INFO = [
  { key: "inventory", label: "Inventory", group: "tab" },
  { key: "overview", label: "Overview", group: "tab" },
  { key: "products", label: "Products & BOM", group: "tab" },
  { key: "suppliers", label: "Suppliers", group: "tab" },
  { key: "purchasing", label: "Purchasing", group: "tab" },
  { key: "item_edits", label: "Edit suppliers and kit settings on item pages", group: "action" },
  { key: "tags", label: "Add and remove tags", group: "action" },
  { key: "approve_counts", label: "Approves stock counts", group: "approver", hint: "Used once counts and moves are released" },
  { key: "approve_moves", label: "Approves stock moves", group: "approver", hint: "Used once counts and moves are released" },
];
const NONE = Object.fromEntries(GRANT_INFO.map((g) => [g.key, false]));
// The live templates are identical today; these differ so a mix-up shows.
const TEMPLATES = {
  staff: { ...NONE, inventory: true },
  warehouse: { ...NONE, inventory: true, tags: true },
};

const gwen = (over: Record<string, unknown> = {}) => ({
  id: 4,
  name: "Gwen",
  role: "staff",
  email: null,
  active: true,
  locked: false,
  lockedUntil: null,
  failedAttempts: 0,
  lastFailedAt: null,
  lastFailedAddress: null,
  mustChangeSecret: false,
  grants: {},
  can: { admin: false, ...NONE, inventory: true },
  lastSignInAt: "2026-12-15T02:10:00.000Z",
  createdAt: "2026-12-14T20:00:00.000Z",
  createdBy: "Paul",
  isYou: false,
  ...over,
});
const paul = (over: Record<string, unknown> = {}) =>
  gwen({ id: 3, name: "Paul", role: "admin", email: "paul@example.co.nz", can: { admin: true }, ...over });

const checked = (html: string) => [...html.matchAll(/value="([^"]*)" checked/g)].map((m) => m[1]);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

/* ---------- the modules load without a page ---------- */

test("users.js and activity.js load under node with no DOM, and export the two pages", () => {
  assert.equal(typeof (globalThis as { document?: unknown }).document, "undefined");
  assert.equal(typeof users.renderUsersPage, "function");
  assert.equal(typeof activity.renderActivityPage, "function");
  // Nothing is sent except through the fetchJson dashboard.js hands over: a
  // fetch of their own would carry neither the session's write token nor the
  // page's version, and would skip the reload banner.
  for (const file of ["users.js", "activity.js"]) {
    const text = source(file);
    assert.doesNotMatch(text, /\bfetch\(/, `${file} calls fetch itself`);
    assert.doesNotMatch(text, /localStorage|sessionStorage|x-dashboard-key|[?&]key=/, `${file} keeps or sends a key`);
  }
});

test("esc neutralises all five characters, and null is empty", () => {
  assert.equal(activity.esc(EVIL), ESCAPED);
  assert.equal(activity.esc("O'Brien & Sons"), "O&#39;Brien &amp; Sons");
  assert.equal(activity.esc(null), "");
  assert.equal(activity.esc(undefined), "");
  assert.equal(activity.esc(0), "0");
});

/* ---------- New Zealand time ---------- */

test("times are New Zealand time on any computer: summer, winter, and both daylight-saving changes", () => {
  assert.equal(activity.NZ_TIME_ZONE, "Pacific/Auckland");
  // Summer (NZDT, UTC+13) and winter (NZST, UTC+12).
  assert.equal(activity.nzDateTime("2026-12-15T02:42:10.000Z"), "15 Dec 2026, 3:42 pm");
  assert.equal(activity.nzDateTime("2026-06-15T02:42:10.000Z"), "15 Jun 2026, 2:42 pm");
  // Clocks go forward on Sunday 27 September 2026: 1:59 am is followed by 3:00 am.
  assert.equal(activity.nzDateTime("2026-09-26T13:59:00.000Z"), "27 Sep 2026, 1:59 am");
  assert.equal(activity.nzDateTime("2026-09-26T14:00:00.000Z"), "27 Sep 2026, 3:00 am");
  // And back on Sunday 5 April 2026: 2:59 am happens twice, an hour apart.
  assert.equal(activity.nzDateTime("2026-04-04T13:59:00.000Z"), "5 Apr 2026, 2:59 am");
  assert.equal(activity.nzDateTime("2026-04-04T14:59:00.000Z"), "5 Apr 2026, 2:59 am");
  assert.equal(activity.nzDateTime("2026-04-04T15:00:00.000Z"), "5 Apr 2026, 3:00 am");
  // The New Zealand date, not the UTC one: late morning UTC is already tomorrow.
  assert.equal(activity.nzDateTime("2026-12-31T11:30:00.000Z"), "1 Jan 2027, 12:30 am");
  // Midnight and midday read as 12, never 0 or 24.
  assert.equal(activity.nzDateTime("2026-12-14T11:00:00.000Z"), "15 Dec 2026, 12:00 am");
  assert.equal(activity.nzDateTime("2026-12-14T23:05:00.000Z"), "15 Dec 2026, 12:05 pm");
});

test("the formatter takes a Date or a string, shows seconds on request, and never guesses", () => {
  assert.equal(activity.nzDateTime(new Date("2026-12-15T02:42:10.000Z")), "15 Dec 2026, 3:42 pm");
  assert.equal(activity.nzDateTime("2026-12-15T02:42:10.000Z", { seconds: true }), "15 Dec 2026, 3:42:10 pm");
  assert.equal(activity.nzDateTime("2026-12-15T02:42:05.000Z", { seconds: true }), "15 Dec 2026, 3:42:05 pm");
  assert.equal(activity.nzTime("2026-12-15T02:57:00.000Z"), "3:57 pm");
  // The date alone is the New Zealand date too: 11:30 am UTC on the 31st is already 1 January.
  assert.equal(activity.nzDate("2026-12-31T11:30:00.000Z"), "1 Jan 2027");
  for (const nothing of [null, undefined, "", "not a date", evil("WHEN")]) {
    assert.equal(activity.nzDateTime(nothing), "—");
    assert.equal(activity.nzTime(nothing), "—");
    assert.equal(activity.nzDate(nothing), "—");
  }
  // Read from Intl with the zone named, built on first use so a browser
  // without the zone can't break the page at load.
  const text = source("activity.js");
  assert.match(text, /timeZone: NZ_TIME_ZONE/);
  assert.match(text, /nzFormat \?\?= new Intl\.DateTimeFormat\(/);
});

test("a browser without New Zealand's zone says UTC outright, never the reader's own clock", async () => {
  // A fresh copy of the module, so its formatter has not been built yet.
  // @ts-ignore — plain browser module, no types
  const fresh = await import("../public/activity.js?no-zone");
  const real = Intl.DateTimeFormat;
  try {
    (Intl as { DateTimeFormat: unknown }).DateTimeFormat = function () {
      throw new RangeError("Invalid time zone specified: Pacific/Auckland");
    };
    assert.equal(fresh.nzDateTime("2026-12-15T02:42:10.000Z"), "15 Dec 2026, 2:42 am UTC");
    assert.equal(fresh.nzDateTime("2026-12-15T14:05:09.000Z", { seconds: true }), "15 Dec 2026, 2:05:09 pm UTC");
    assert.equal(fresh.nzTime("2026-12-15T00:00:00.000Z"), "12:00 am UTC");
    assert.equal(fresh.nzDate("2026-12-15T02:42:10.000Z"), "15 Dec 2026 UTC");
    assert.equal(fresh.nzDateTime("not a date"), "—");
  } finally {
    Intl.DateTimeFormat = real;
  }
  // The copy imported at the top is untouched.
  assert.equal(activity.nzDateTime("2026-12-15T02:42:10.000Z"), "15 Dec 2026, 3:42 pm");
});

/* ---------- Users: the Status badge ---------- */

test("status badge: one state at a time, the most blocking first", () => {
  const now = Date.parse("2026-12-15T02:00:00.000Z");
  const soon = "2026-12-15T02:12:00.000Z";
  const earlier = "2026-12-15T01:30:00.000Z";
  assert.deepEqual(users.userStatus(gwen(), now), { label: "Active", tone: "ok" });
  assert.deepEqual(users.userStatus(gwen({ active: false }), now), { label: "Deactivated", tone: "idle" });
  // Deactivated wins over everything: that login can't sign in whatever else is true.
  assert.equal(users.userStatus(gwen({ active: false, locked: true, mustChangeSecret: true }), now).label, "Deactivated");
  // Staff and warehouse: locked until an admin unlocks, so no time.
  assert.deepEqual(users.userStatus(gwen({ locked: true }), now), { label: "Locked", tone: "fail" });
  // An admin's lock is 15 minutes, shown as the New Zealand time it ends.
  assert.deepEqual(users.userStatus(paul({ locked: true, lockedUntil: soon }), now), { label: "Locked until 3:12 pm", tone: "fail" });
  // Still locked when only the time says so, and over once that time has passed.
  assert.equal(users.userStatus(paul({ lockedUntil: soon }), now).label, "Locked until 3:12 pm");
  assert.equal(users.isLocked(paul({ lockedUntil: soon }), now), true);
  assert.equal(users.userStatus(paul({ lockedUntil: earlier }), now).label, "Active");
  assert.equal(users.isLocked(paul({ lockedUntil: earlier }), now), false);
  assert.equal(users.isLocked(paul({ lockedUntil: "not a date" }), now), false);
  // A password someone else set must be changed; locked still comes first.
  assert.deepEqual(users.userStatus(paul({ mustChangeSecret: true }), now), { label: "Must choose a password", tone: "warn" });
  assert.equal(users.userStatus(paul({ mustChangeSecret: true, locked: true, lockedUntil: soon }), now).label, "Locked until 3:12 pm");
});

test("wrong codes are said beside the badge, with when and the reported address", () => {
  assert.equal(users.wrongCodesHtml(gwen()), "");
  assert.equal(users.wrongCodesHtml(gwen({ failedAttempts: "x" })), "");
  const three = users.wrongCodesHtml(
    gwen({ failedAttempts: 3, lastFailedAt: "2026-12-15T02:42:10.000Z", lastFailedAddress: "203.0.113.9" }),
  );
  assert.match(three, /3 wrong codes, last 15 Dec 2026, 3:42 pm from <span title="[^"]+">203\.0\.113\.9<\/span>/);
  assert.match(users.wrongCodesHtml(gwen({ failedAttempts: 1 })), />1 wrong code</);
  assert.match(users.wrongCodesHtml(paul({ failedAttempts: 2 })), />2 wrong passwords</);
});

/* ---------- Users: ticks ---------- */

test("Add a person: the ticks start from the template of the chosen type", () => {
  const form = (role: string) => ({ role, name: "", code: "4821", ticks: users.templateTicks(TEMPLATES, role, GRANT_INFO) });
  assert.deepEqual(users.templateTicks(TEMPLATES, "staff", GRANT_INFO), { ...NONE, inventory: true });
  assert.deepEqual(users.templateTicks(TEMPLATES, "warehouse", GRANT_INFO), { ...NONE, inventory: true, tags: true });
  // A type with no template, or no templates at all, starts with nothing ticked.
  assert.deepEqual(users.templateTicks(TEMPLATES, "admin", GRANT_INFO), NONE);
  assert.deepEqual(users.templateTicks(undefined, "staff", GRANT_INFO), NONE);
  assert.deepEqual(users.templateTicks(TEMPLATES, "constructor", GRANT_INFO), NONE);

  const staff = users.addFormHtml(form("staff"), GRANT_INFO);
  assert.deepEqual(checked(staff), ["inventory"]);
  const warehouse = users.addFormHtml(form("warehouse"), GRANT_INFO);
  assert.deepEqual(checked(warehouse), ["inventory", "tags"]);
  // Every tick is offered, in the three groups, and the shared hint is said once.
  for (const html of [staff, warehouse]) {
    assert.equal((html.match(/name="grant"/g) ?? []).length, GRANT_INFO.length);
    assert.deepEqual([...html.matchAll(/<legend>([^<]*)<\/legend>/g)].map((m) => m[1]), ["Tabs", "Can also", "Approves"]);
    assert.equal((html.match(/Used once counts and moves are released/g) ?? []).length, 1);
    // The suggested code is already in the box, and New code is beside it.
    assert.match(html, /name="code"[^>]*value="4821"/);
    assert.match(html, /data-act="new-code"/);
    assert.doesNotMatch(html, /name="email"|name="password"/);
    assert.match(html, /<option value="[a-z]+" selected>/);
  }
  assert.match(staff, /<option value="staff" selected>Staff<\/option>/);
  assert.match(warehouse, /<option value="warehouse" selected>Warehouse<\/option>/);

  // Admin: an email and a temporary password, no code and no ticks.
  const admin = users.addFormHtml({ role: "admin", name: "Janscie", email: "j@example.co.nz" }, GRANT_INFO);
  assert.doesNotMatch(admin, /name="grant"|name="code"|new-code/);
  assert.match(admin, /name="email"[^>]*value="j@example\.co\.nz"/);
  assert.match(admin, /name="password"/);
  assert.match(admin, /they choose their own at first sign-in/);
  assert.match(admin, /Admins can open everything/);
  // Enter in any box sends the form: one submit button, and New code is not one.
  for (const html of [staff, admin]) {
    assert.match(html, /^<form /);
    assert.equal((html.match(/type="submit"/g) ?? []).length, 1);
    assert.match(html, /<button class="btn primary" type="submit">Create login<\/button>/);
  }
  assert.match(staff, /<button class="btn" type="button" data-act="new-code">/);
  // A type nobody offers falls back to Staff rather than drawing a form for it.
  assert.match(users.addFormHtml({ role: "owner", ticks: {} }, GRANT_INFO), /<option value="staff" selected>/);
});

test("only the ticks that differ from the type's template are stored", () => {
  const ticks = { ...NONE, inventory: true };
  assert.deepEqual(users.grantsFromTicks(ticks, TEMPLATES.staff), {});
  assert.deepEqual(users.grantsFromTicks({ ...ticks, purchasing: true }, TEMPLATES.staff), { purchasing: true });
  assert.deepEqual(users.grantsFromTicks({ ...ticks, inventory: false }, TEMPLATES.staff), { inventory: false });
  // The same ticks against Warehouse's template: Tags is now the difference.
  assert.deepEqual(users.grantsFromTicks(ticks, TEMPLATES.warehouse), { tags: false });
  // No template known: everything ticked is stored, nothing unticked.
  assert.deepEqual(users.grantsFromTicks({ inventory: true, tags: false }, undefined), { inventory: true });
});

test("Edit sends only what changed, and nothing when nothing did", () => {
  const user = gwen({ grants: { tags: true }, can: { admin: false, ...NONE, inventory: true, tags: true } });
  const same = { name: " Gwen ", role: "staff", ticks: users.userTicks(user, GRANT_INFO) };
  assert.deepEqual(users.userTicks(user, GRANT_INFO), { ...NONE, inventory: true, tags: true });
  assert.deepEqual(users.editPatch(user, same, TEMPLATES), {});
  assert.deepEqual(users.editPatch(user, { ...same, name: "Gwen T" }, TEMPLATES), { name: "Gwen T" });
  // A tick changed: the whole override object is sent, as differences from the template.
  assert.deepEqual(users.editPatch(user, { ...same, ticks: { ...same.ticks, purchasing: true } }, TEMPLATES), {
    grants: { tags: true, purchasing: true },
  });
  assert.deepEqual(users.editPatch(user, { ...same, ticks: { ...same.ticks, tags: false } }, TEMPLATES), { grants: {} });
  // Type changed: the ticks on screen are sent against the new type's template.
  assert.deepEqual(users.editPatch(user, { ...same, role: "warehouse" }, TEMPLATES), { role: "warehouse", grants: {} });
  // Staff and Warehouse only: a type the form doesn't offer is ignored.
  assert.deepEqual(users.editPatch(user, { ...same, role: "admin" }, TEMPLATES), {});
  // An admin: name and email, never ticks or type; the email compares without case.
  const admin = paul();
  assert.deepEqual(users.editPatch(admin, { name: "Paul", email: "Paul@Example.co.nz" }, TEMPLATES), {});
  assert.deepEqual(users.editPatch(admin, { name: "Paul", email: "paul@allied.example", role: "staff", ticks: { tags: true } }, TEMPLATES), {
    email: "paul@allied.example",
  });
});

test("the forms say what is missing before anything is sent", () => {
  assert.equal(users.addProblem({ role: "staff", name: "Gwen", code: "4821" }), null);
  assert.deepEqual(users.addProblem({ role: "staff", name: "  ", code: "4821" }), { field: "name", text: "Type the person's name." });
  for (const code of ["", "482", "48215", "48a1", " 4821"]) {
    assert.equal(users.addProblem({ role: "warehouse", name: "Gwen", code })?.field, "code", `code "${code}"`);
  }
  assert.equal(users.addProblem({ role: "admin", name: "Paul", email: "", password: "a-long-enough-one" })?.field, "email");
  assert.equal(users.addProblem({ role: "admin", name: "Paul", email: "p@x.nz", password: "short" })?.field, "password");
  assert.equal(users.addProblem({ role: "admin", name: "Paul", email: "p@x.nz", password: "twelve chars" }), null);
  assert.equal(users.resetProblem(gwen(), { code: "12" })?.field, "code");
  assert.equal(users.resetProblem(gwen(), { code: "7305" }), null);
  assert.equal(users.resetProblem(paul(), { password: "short" })?.field, "password");
  assert.equal(users.resetProblem(paul(), { password: "a-long-enough-one" }), null);
});

/* ---------- Users: the list ---------- */

test("the list keeps the server's order after a change: active first, then by name", () => {
  const list = [gwen({ id: 1, name: "sam", active: false }), gwen({ id: 2, name: "Zoe" }), gwen({ id: 3, name: "darren" }), gwen({ id: 4, name: "Gwen" })];
  assert.deepEqual(users.sortUsers(list).map((u: { name: string }) => u.name), ["darren", "Gwen", "Zoe", "sam"]);
  // A changed login replaces its row (the id may arrive as text); a new one is added.
  const renamed = users.mergeUser(list, gwen({ id: "3", name: "Aaron" }));
  assert.deepEqual(renamed.map((u: { name: string }) => u.name), ["Aaron", "Gwen", "Zoe", "sam"]);
  const added = users.mergeUser(list, gwen({ id: 9, name: "Hemi" }));
  assert.deepEqual(added.map((u: { name: string }) => u.name), ["darren", "Gwen", "Hemi", "Zoe", "sam"]);
  const off = users.mergeUser(list, gwen({ id: 4, name: "Gwen", active: false }));
  assert.deepEqual(off.map((u: { name: string }) => u.name), ["darren", "Zoe", "Gwen", "sam"]);
  // An answer with no login in it changes nothing.
  assert.equal(users.mergeUser(list, undefined).length, 4);
});

test("each row offers what fits its state, and your own row can't be reset or deactivated", () => {
  const ctx = { grantInfo: GRANT_INFO, youId: 3 };
  assert.deepEqual(buttons(users.userRowHtml(gwen(), ctx)), ["Edit", "Reset code", "Deactivate"]);
  assert.deepEqual(buttons(users.userRowHtml(gwen({ locked: true, failedAttempts: 5 }), ctx)), ["Edit", "Reset code", "Unlock", "Deactivate"]);
  assert.deepEqual(buttons(users.userRowHtml(gwen({ failedAttempts: 2 }), ctx)), ["Edit", "Reset code", "Clear wrong codes", "Deactivate"]);
  assert.deepEqual(buttons(users.userRowHtml(gwen({ active: false }), ctx)), ["Edit", "Reset code", "Reactivate"]);
  assert.deepEqual(buttons(users.userRowHtml(paul({ id: 8, name: "Janscie", failedAttempts: 1 }), ctx)), ["Edit", "Reset password", "Clear wrong passwords", "Deactivate"]);
  // You: marked, and only Edit. Told apart by the server's flag or by the session's id.
  const mine = users.userRowHtml(paul(), ctx);
  assert.deepEqual(buttons(mine), ["Edit"]);
  assert.match(mine, /<strong>Paul<\/strong> <span class="muted">\(you\)<\/span>/);
  assert.deepEqual(buttons(users.userRowHtml(paul({ id: 77, isYou: true }), ctx)), ["Edit"]);
  assert.deepEqual(buttons(users.userRowHtml(paul({ id: "3" }), ctx)), ["Edit"]);
  assert.doesNotMatch(users.userRowHtml(gwen(), ctx), /\(you\)/);

  // What each column says.
  const row = users.userRowHtml(gwen({ can: { ...NONE, inventory: true, purchasing: true, tags: true } }), ctx);
  assert.match(row, /<td>Staff<\/td>/);
  assert.match(row, /<td>Name \+ code<\/td>/);
  assert.match(row, /<span class="badge ok">Active<\/span>/);
  assert.match(row, /<td class="user-can">Inventory, Purchasing<span class="user-extras">Also: Add and remove tags<\/span><\/td>/);
  assert.match(row, /<td class="nowrap">15 Dec 2026<br \/><span class="muted">3:10 pm<\/span><\/td>/);
  assert.match(mine, /<td>paul@example\.co\.nz<\/td>/);
  assert.match(mine, /<td class="user-can">Everything<\/td>/);
  assert.match(users.userRowHtml(gwen({ lastSignInAt: null, can: {} }), ctx), /No pages<\/span><\/td>\s*<td class="nowrap"><span class="muted">Never<\/span>/);

  // The Edit or Reset form opens under its own row only, and a refusal is said on that row.
  const table = users.usersTableHtml([gwen(), paul()], { ...ctx, panel: { id: 4, kind: "reset", code: "7305" }, rowError: { id: 3, text: "Not that one." } });
  assert.equal((table.match(/class="user-panel-row"/g) ?? []).length, 1);
  assert.match(table, /<h3>Reset Gwen&#39;s code<\/h3>/);
  assert.match(table, /name="code"[^>]*value="7305"/);
  assert.equal((table.match(/role="alert">Not that one\.</g) ?? []).length, 1);
  const editing = users.usersTableHtml([gwen({ can: { ...NONE, inventory: true, tags: true } })], { ...ctx, panel: { id: 4, kind: "edit" } });
  assert.match(editing, /<h3>Edit Gwen&#39;s login<\/h3>/);
  assert.deepEqual(checked(editing), ["inventory", "tags"]);
  assert.match(editing, /<option value="staff" selected>Staff<\/option><option value="warehouse">Warehouse<\/option>/);
  assert.doesNotMatch(editing, /<option value="admin"/);
  assert.match(users.usersTableHtml([], ctx), /No logins yet\./);
});

test("a code is shown once, in a notice built from what was typed", () => {
  const notice = users.codeNoticeHtml(gwen(), "4821");
  assert.match(notice, /<strong>Gwen&#39;s code is <span class="code-shown">4821<\/span>\.<\/strong> Tell them in person; it isn't shown again\./);
  // Read out as it appears: the holder is the live region, on the page from the start.
  assert.match(users.usersPageHtml(), /<div id="users-notices" aria-live="polite"><\/div>/);
  assert.match(notice, /data-act="hide-notice"/);
  // A temporary password is never repeated on screen.
  const reset = users.passwordNoticeHtml(paul(), false);
  assert.match(reset, /Paul&#39;s password was reset\./);
  assert.match(users.passwordNoticeHtml(paul(), true), /Paul&#39;s admin login is ready\./);
  // And nothing a login carries is drawn but its public fields: no hash, no marks.
  const row = users.userRowHtml(gwen({ secretHash: "scrypt$15$8$1$abc$def", failedLog: [{ mark: "deadbeef" }] }), { grantInfo: GRANT_INFO });
  assert.doesNotMatch(row, /scrypt|deadbeef/);
});

/* ---------- Users: reactivating a login ---------- */

test("Reactivate opens a form for a new code or temporary password, under the login's own row", () => {
  const sam = gwen({ id: 6, name: "Sam", role: "warehouse", active: false });
  const staff = users.reactivatePanelHtml(sam, "7305");
  assert.match(staff, /^<form class="admin-form" data-form="reactivate" data-id="6" autocomplete="off" novalidate>/);
  assert.match(staff, /<h3>Reactivate Sam<\/h3>/);
  // The suggested code is already in the box, as on Reset code, with New code beside it.
  assert.match(staff, /name="code"[^>]*value="7305"/);
  assert.match(staff, /<button class="btn" type="button" data-act="new-code" data-id="6">New code<\/button>/);
  assert.match(staff, /<p class="admin-note">The old code no longer works\. Give them this new one\.<\/p>/);
  assert.doesNotMatch(staff, /name="password"|password/i);
  // An admin: a temporary password the admin can read out, and no code.
  const janscie = paul({ id: 9, name: "Janscie", active: false });
  const admin = users.reactivatePanelHtml(janscie);
  assert.match(admin, /<h3>Reactivate Janscie<\/h3>/);
  assert.match(admin, /<label>Temporary password\s*<input class="password-input" type="text" name="password" maxlength="200"/);
  assert.match(admin, /<p class="admin-note">The old password no longer works\. They choose their own at first sign-in\.<\/p>/);
  assert.doesNotMatch(admin, /name="code"|new-code/);
  // One step: Enter or the one submit button sends it; Cancel puts the form away.
  for (const html of [staff, admin]) {
    assert.equal((html.match(/type="submit"/g) ?? []).length, 1);
    assert.match(html, /<button class="btn primary" type="submit">Reactivate<\/button>/);
    assert.match(html, /<button class="btn" type="button" data-act="cancel" data-id="\d">Cancel<\/button>/);
    assert.match(html, /data-role="error" role="alert" hidden/);
    // The box is not one a browser offers to save or fill.
    assert.match(html, /name="(?:code|password)"[^>]*autocomplete="off"/);
  }
  // Drawn under that login's row, and only there.
  const ctx = { grantInfo: GRANT_INFO, youId: 3, panel: { id: 6, kind: "reactivate", code: "7305" } };
  const table = users.usersTableHtml([gwen(), sam], ctx);
  assert.equal((table.match(/class="user-panel-row"/g) ?? []).length, 1);
  assert.ok(table.indexOf("<h3>Reactivate Sam</h3>") > table.indexOf('<tr class="user-off user-open" data-id="6">'), "the Reactivate form is not under Sam's own row");
  assert.doesNotMatch(table, /<h3>(?:Reset|Edit) /);
  // The button that opens it is on a deactivated login's row, never on an active one's or your own.
  assert.match(users.userRowHtml(sam, ctx), /<button class="btn small" type="button" data-act="reactivate" data-id="6">Reactivate<\/button>/);
  assert.doesNotMatch(users.userRowHtml(gwen(), ctx), /data-act="reactivate"/);
  assert.doesNotMatch(users.userRowHtml(paul({ active: false }), ctx), /data-act="reactivate"/);
});

test("reactivating sends the new code or password with it, in one request, and never a bare 'active: true'", () => {
  const sam = gwen({ id: 6, name: "Sam", role: "warehouse", active: false });
  const janscie = paul({ id: 9, name: "Janscie", active: false });
  assert.deepEqual(users.reactivateBody(sam, { code: "7305", password: "ignored for a code login" }), { active: true, code: "7305" });
  assert.deepEqual(users.reactivateBody(janscie, { password: "a temporary one", code: "7305" }), { active: true, password: "a temporary one" });
  // The same checks as a reset before anything is sent.
  assert.equal(users.resetProblem(sam, { code: "73" })?.field, "code");
  assert.equal(users.resetProblem(janscie, { password: "short" })?.field, "password");

  const text = source("users.js");
  const body = (name: string) => {
    const start = text.indexOf(`async function ${name}(`);
    assert.ok(start > 0, `${name} not found`);
    const next = text.slice(start + 1).search(/\n {2}(?:async )?function |\n {2}listEl\.addEventListener/);
    return text.slice(start, start + 1 + next);
  };
  const reactivate = body("reactivate");
  // Checked first, then one write to /active carrying the secret, then the code shown once as after a reset.
  const checked = reactivate.indexOf("resetProblem(user, fields)");
  const written = reactivate.indexOf("write(`${encodeURIComponent(user.id)}/active`, post(reactivateBody(user, fields)))");
  const shown = reactivate.indexOf("codeNoticeHtml(saved, fields.code)");
  assert.ok(checked > 0 && written > checked && shown > written, "check, then one write, then the notice");
  assert.equal((reactivate.match(/\bwrite\(/g) ?? []).length, 1);
  assert.match(reactivate, /admin \? passwordNoticeHtml\(saved, false\) : codeNoticeHtml\(saved, fields\.code\)/);
  // A refusal (a code that is too easy, a password that is too short) is said in the form, which stays open.
  assert.match(reactivate, /\n\s*showFormError\(form, err\.message\);\n\s*\}\n\s*\}\s*$/);
  // One refusal is not the form's to keep: the login was already active (another admin got there first),
  // so the code typed here was never set. The row is redrawn from the server's answer and says so under
  // itself, the form closes, and no code notice is shown for a code that does not work.
  const refused = reactivate.slice(reactivate.indexOf("} catch (err) {"));
  assert.match(
    refused,
    /if \(err\.status === 409 && err\.body\?\.user\) \{\n\s*state\.users = mergeUser\(state\.users, err\.body\.user\);\n\s*state\.panel = null;\n\s*state\.rowError = \{ id: user\.id, text: err\.message \};\n\s*drawList\(\);\n\s*return;\n\s*\}/,
  );
  assert.doesNotMatch(refused, /showNotice|codeNoticeHtml|toast\(/);
  // No second question: the form is the confirmation.
  assert.doesNotMatch(reactivate, /confirm\(/);
  // Nothing else on the page can switch a login back on: the row button opens
  // the form, and the buttons that act at once only ever send "off".
  assert.match(text, /if \(act === "edit" \|\| act === "reset" \|\| act === "reactivate"\) return openPanel\(user, act, btn\);/);
  assert.match(text, /if \(act === "unlock" \|\| act === "deactivate"\) return rowAction\(user, act\);/);
  const row = body("rowAction");
  assert.match(row, /post\(\{ active: false \}\)/);
  assert.doesNotMatch(row, /"reactivate"|active: true|post\(\{ active \}\)/);
  assert.equal((text.match(/\/active`/g) ?? []).length, 2, "one place deactivates, one reactivates");
  assert.match(text, /if \(form\.dataset\.form === "edit"\) saveEdit\(user, form\);\n\s*else if \(form\.dataset\.form === "reactivate"\) reactivate\(user, form\);\n\s*else resetSecret\(user, form\);/);
  // The form opens with a suggested code already fetched, as Reset code does.
  assert.match(body("openPanel"), /if \(\(kind === "reset" \|\| kind === "reactivate"\) && user\.role !== "admin"\) \{/);
});

test("Deactivate and Reset ask first; Unlock and Reactivate don't need to", () => {
  const text = source("users.js");
  const body = (name: string) => {
    const start = text.indexOf(`async function ${name}(`);
    assert.ok(start > 0, `${name} not found`);
    const next = text.slice(start + 1).search(/\n {2}(?:async )?function |\n {2}listEl\.addEventListener/);
    return text.slice(start, start + 1 + next);
  };
  const reset = body("resetSecret");
  assert.ok(reset.indexOf("confirm(") > 0 && reset.indexOf("confirm(") < reset.indexOf("write("), "reset must confirm before it writes");
  const row = body("rowAction");
  assert.match(row, /act === "deactivate" &&\s+!confirm\(/);
  assert.ok(row.indexOf("confirm(") < row.indexOf("write("), "deactivate must confirm before it writes");
  // Exactly those two.
  assert.equal((text.match(/confirm\(/g) ?? []).length, 2);
});

/* ---------- Users: nothing typed by a person is read as markup ---------- */

test("users.js builders escape '\"<>& in names, emails, addresses, labels, codes and messages", () => {
  const hostileInfo = [
    { key: evil("KEY"), label: evil("LABEL"), group: evil("GROUP"), hint: evil("HINT") },
    { key: "inventory", label: evil("TAB"), group: "tab" },
  ];
  const staff = gwen({
    id: evil("ID"),
    name: evil("NAME"),
    role: evil("ROLE"),
    email: evil("EMAIL"),
    locked: true,
    lockedUntil: evil("UNTIL"),
    failedAttempts: 3,
    lastFailedAt: evil("FAILED"),
    lastFailedAddress: evil("ADDR"),
    lastSignInAt: evil("SEEN"),
    createdBy: evil("BY"),
    can: { [evil("KEY")]: true, inventory: true },
  });
  const admin = paul({ id: evil("ADMINID"), name: evil("ADMIN"), email: evil("EMAIL"), lastFailedAddress: evil("ADDR"), failedAttempts: 1 });

  const ctx = { grantInfo: hostileInfo, youId: evil("YOU"), rowError: { id: evil("ID"), text: evil("ERR") } };
  assertEscaped(users.userRowHtml(staff, ctx), ["ID", "NAME", "ROLE", "ADDR", "LABEL", "TAB", "ERR"]);
  assertEscaped(users.userRowHtml(admin, ctx), ["ADMINID", "ADMIN", "EMAIL", "ADDR"]);
  // With the Edit form open (ticks, name) and with the Reset form open (a suggested code).
  assertEscaped(users.usersTableHtml([staff, admin], { ...ctx, panel: { id: evil("ID"), kind: "edit" } }), ["ID", "NAME", "KEY", "LABEL", "GROUP", "HINT", "TAB"]);
  assertEscaped(users.usersTableHtml([staff, admin], { ...ctx, panel: { id: evil("ADMINID"), kind: "edit" } }), ["ADMINID", "ADMIN", "EMAIL"]);
  assertEscaped(users.usersTableHtml([staff], { ...ctx, panel: { id: evil("ID"), kind: "reset", code: evil("CODE") } }), ["ID", "NAME", "CODE"]);
  assertEscaped(users.editPanelHtml(admin, hostileInfo), ["ADMINID", "ADMIN", "EMAIL"]);
  assertEscaped(users.resetPanelHtml(admin), ["ADMINID", "ADMIN"]);
  assertEscaped(users.reactivatePanelHtml(admin), ["ADMINID", "ADMIN"]);
  assertEscaped(users.reactivatePanelHtml(staff, evil("CODE")), ["ID", "NAME", "CODE"]);
  assertEscaped(users.usersTableHtml([staff], { ...ctx, panel: { id: evil("ID"), kind: "reactivate", code: evil("CODE") } }), ["ID", "NAME", "CODE"]);

  assertEscaped(users.grantTicksHtml(hostileInfo, { [evil("KEY")]: true }), ["KEY", "LABEL", "GROUP", "HINT", "TAB"]);
  assertEscaped(users.canOpenHtml(staff, hostileInfo), ["LABEL", "TAB"]);
  assertEscaped(users.wrongCodesHtml(staff), ["ADDR"]);
  assertEscaped(users.addFormHtml({ role: "staff", name: evil("NAME"), code: evil("CODE"), ticks: {} }, hostileInfo), ["NAME", "CODE", "KEY", "LABEL"]);
  assertEscaped(users.addFormHtml({ role: "admin", name: evil("NAME"), email: evil("EMAIL"), password: evil("PASSWORD") }, hostileInfo), ["NAME", "EMAIL"]);
  assertEscaped(users.addFormHtml({ role: evil("ROLE"), name: evil("NAME"), code: evil("CODE"), ticks: {} }, hostileInfo), ["NAME", "CODE"]);
  assertEscaped(users.codeNoticeHtml(staff, evil("CODE")), ["ID", "NAME", "CODE"]);
  assertEscaped(users.passwordNoticeHtml(admin, true), ["ADMINID", "ADMIN"]);
  // A status label is the page's own words, or a time worked out from numbers.
  assert.deepEqual(users.userStatus(staff), { label: "Locked", tone: "fail" });
  assert.equal(users.roleLabel("constructor"), "constructor");
});

/* ---------- Activity ---------- */

const change = (over: Record<string, unknown> = {}) => ({
  id: 812,
  at: "2026-12-15T21:42:10.000Z",
  who: "Paul",
  whoLabel: "Paul",
  group: "min_stock",
  groupLabel: "Minimum stock",
  action: "set_manual",
  summary: "min stock N12S16 500 → 600",
  lines: [],
  noChange: false,
  item: { uid: "07df-a1", number: "N12S16", name: "NUT HEX M12 SS316" },
  ...over,
});

test("activity table: when, who, what; details folded; no-change dimmed; Older only while there is more", () => {
  const row = activity.activityRowHtml(change());
  assert.match(row, /<td class="nowrap"><time datetime="2026-12-15T21:42:10\.000Z">16 Dec 2026, 10:42 am<\/time><\/td>\s*<td>Paul<\/td>\s*<td>Minimum stock<\/td>/);
  assert.match(row, /<td class="act-what">min stock N12S16 500 → 600<span class="act-item"><a href="#\/item\/07df-a1">N12S16<\/a>/);
  assert.match(row, /<button class="btn small" type="button" data-act="record" data-id="812">Record<\/button>/);
  assert.doesNotMatch(row, /no change|<details/);

  assert.match(activity.activityRowHtml(change({ noChange: true })), /600 <span class="muted">\(no change\)<\/span>/);
  const bulk = activity.activityRowHtml(change({ item: null, lines: ["N12S16 500 → 600", "BN1675G 40 → 60"] }));
  assert.match(bulk, /<details class="act-lines">\s*<summary>Show details \(2\)<\/summary>\s*<ul><li>N12S16 500 → 600<\/li><li>BN1675G 40 → 60<\/li><\/ul>/);
  assert.doesNotMatch(bulk, /act-item/);
  // A renamed person's current name, as the server labels it; a row with no person.
  assert.match(activity.activityRowHtml(change({ who: "Gwen", whoLabel: "Gwen T (was Gwen)" })), /<td>Gwen T \(was Gwen\)<\/td>/);
  assert.match(activity.activityRowHtml(change({ who: null, whoLabel: undefined })), /<td>Unknown<\/td>/);
  // An item uid is placed in the address encoded.
  assert.match(activity.activityRowHtml(change({ item: { uid: "a/b c", number: "X1" } })), /href="#\/item\/a%2Fb%20c"/);

  const more = activity.activityTableHtml([change(), change({ id: 811 })], 761);
  assert.match(more, /<thead><tr><th>When<\/th><th>Who<\/th><th>Type<\/th><th>What<\/th><th><\/th><\/tr><\/thead>/);
  assert.equal((more.match(/<tr data-id=/g) ?? []).length, 2);
  assert.match(more, /<button class="btn small" type="button" data-act="older">Older<\/button><span>Showing the newest 2\.<\/span>/);
  const end = activity.activityTableHtml([change()], null);
  assert.doesNotMatch(end, /data-act="older"/);
  assert.match(end, /Showing all 1\./);

  // Nothing to show: the design's sentence, with a way back only when a filter is on.
  assert.match(activity.activityTableHtml([], null), /Nothing matches these filters\./);
  assert.doesNotMatch(activity.activityTableHtml([], null), /Clear filters/);
  assert.match(activity.activityTableHtml([], null, true), /data-act="clear">Clear filters<\/button>/);
  assert.match(activity.activityTableHtml(undefined, undefined), /Nothing matches these filters\./);
});

test("activity filters: Person and Type from the server, defaults first, and only what is set is asked for", () => {
  const people = [{ value: "u:3", label: "Paul" }, { value: "dashboard", label: "Before sign-ins (shared key)" }, { value: "(unknown)", label: "Unknown" }];
  const groups = [{ key: "sign_in", label: "Sign-ins" }, { key: "min_stock", label: "Minimum stock" }];
  const bar = activity.activityFiltersHtml({ person: "u:3", group: "", from: "2026-12-01", to: "" }, people, groups);
  assert.match(bar, /<select name="person"><option value="">Everyone<\/option><option value="u:3" selected>Paul<\/option>/);
  // No Type chosen is the list without sign-ins and sign-outs, and says so.
  assert.match(bar, /<select name="group"><option value="">Changes and failed sign-ins<\/option><option value="sign_in">Sign-ins<\/option>/);
  assert.match(bar, /<input type="date" name="from" value="2026-12-01" \/>/);
  assert.match(bar, /<input type="date" name="to" value="" \/>/);
  assert.equal((bar.match(/ selected/g) ?? []).length, 1);
  // First drawn before any answer: the two defaults alone.
  const empty = activity.activityFiltersHtml(activity.ACTIVITY_DEFAULTS);
  assert.equal((empty.match(/<option /g) ?? []).length, 2);
  const page = activity.activityPageHtml(activity.ACTIVITY_DEFAULTS);
  assert.match(page, /<h1>Activity<\/h1>/);
  assert.match(page, /Who changed what, and when\. Times are New Zealand time\./);
  assert.match(page, /Sign-ins and sign-outs are under Type › Sign-ins\./);

  assert.equal(activity.activityUrl(activity.ACTIVITY_DEFAULTS), "/api/admin/activity");
  assert.equal(activity.activityUrl({ person: "u:3", group: "min_stock", from: "2026-12-01", to: "2026-12-15" }), "/api/admin/activity?person=u%3A3&group=min_stock&from=2026-12-01&to=2026-12-15");
  assert.equal(activity.activityUrl({ person: "(unknown)" }, 761), "/api/admin/activity?person=%28unknown%29&before=761");
  assert.equal(activity.activityUrl({ group: "a&b=c#d" }), "/api/admin/activity?group=a%26b%3Dc%23d");
  assert.equal(activity.activityUrl(undefined, 0), "/api/admin/activity?before=0");
  assert.equal(activity.activityFiltered(activity.ACTIVITY_DEFAULTS), false);
  assert.equal(activity.activityFiltered({ ...activity.ACTIVITY_DEFAULTS, to: "2026-12-15" }), true);
});

test("the raw record is shown whole, as escaped JSON inside <pre>", () => {
  const html = activity.recordHtml({
    id: 812,
    at: "2026-12-15T21:42:10.000Z",
    who: "Paul",
    entity: "min_stock",
    action: "set_manual",
    itemUid: "07df-a1",
    before: [{ item_uid: "07df-a1", min_level: 500 }],
    after: [{ item_uid: "07df-a1", min_level: 600 }],
    detail: { userId: 3, minLevel: 600, release: "1.20.0" },
  });
  assert.match(html, /<span>When<\/span><span>16 Dec 2026, 10:42:10 am \(New Zealand time\)<\/span>/);
  assert.match(html, /<span>Recorded as<\/span><span>Paul<\/span>/);
  assert.match(html, /<span>Kind<\/span><span>min_stock \/ set_manual<\/span>/);
  assert.equal((html.match(/<pre class="record-pre">/g) ?? []).length, 3);
  assert.match(html, /<h3 class="sub-h">Before<\/h3><pre class="record-pre">\[\n {2}\{\n {4}&quot;item_uid&quot;: &quot;07df-a1&quot;,\n {4}&quot;min_level&quot;: 500\n {2}\}\n\]<\/pre>/);
  // Odd shapes the log really holds: nothing before, a bare string, no detail at all.
  const odd = activity.recordHtml({ id: 1, at: null, who: null, entity: "restore", action: "restore", itemUid: null, before: null, after: "note", detail: undefined });
  assert.match(odd, /<span>When<\/span><span>— \(New Zealand time\)<\/span>/);
  assert.match(odd, /<span>Recorded as<\/span><span>—<\/span>/);
  assert.match(odd, /Before<\/h3><pre class="record-pre">null<\/pre>/);
  assert.match(odd, /After<\/h3><pre class="record-pre">&quot;note&quot;<\/pre>/);
  assert.match(odd, /Detail<\/h3><pre class="record-pre">null<\/pre>/);
  assert.match(activity.recordHtml(undefined), /<pre class="record-pre">null<\/pre>/);
});

test("activity.js builders escape '\"<>& in summaries, lines, people, filters and the raw record", () => {
  const row = change({
    id: evil("ID"),
    at: evil("AT"),
    who: evil("WHO"),
    whoLabel: evil("WHOLABEL"),
    group: evil("GROUP"),
    groupLabel: evil("GROUPLABEL"),
    action: evil("ACTION"),
    summary: evil("SUMMARY"),
    lines: [evil("LINE1"), evil("LINE2")],
    noChange: true,
    item: { uid: evil("UID"), number: evil("NUMBER"), name: evil("ITEMNAME") },
  });
  assertEscaped(activity.activityRowHtml(row), ["ID", "AT", "WHOLABEL", "GROUPLABEL", "SUMMARY", "LINE1", "LINE2", "NUMBER", "ITEMNAME"]);
  // With no label the raw who and group are what show, escaped the same.
  assertEscaped(activity.activityRowHtml({ ...row, whoLabel: undefined, groupLabel: undefined }), ["WHO", "GROUP"]);
  // The uid sits in a link: encoded for the address first, then escaped for the attribute.
  assert.match(activity.activityRowHtml(row), /href="#\/item\/UID&#39;%22%3C%3E%26%3Cimg/);
  assertEscaped(activity.activityTableHtml([row, row], evil("NEXT")), ["SUMMARY", "LINE1"]);
  assertEscaped(activity.activityPagerHtml(evil("SHOWN"), 1), ["SHOWN"]);

  const people = [{ value: evil("PVALUE"), label: evil("PLABEL") }];
  const groups = [{ key: evil("GKEY"), label: evil("GLABEL") }];
  const filters = { person: evil("PVALUE"), group: evil("GKEY"), from: evil("FROM"), to: evil("TO") };
  assertEscaped(activity.activityFiltersHtml(filters, people, groups), ["PVALUE", "PLABEL", "GKEY", "GLABEL", "FROM", "TO"]);
  assertEscaped(activity.filterOptionsHtml(evil("FIRST"), people, evil("PVALUE")), ["FIRST", "PVALUE", "PLABEL"]);
  assertEscaped(activity.activityPageHtml(filters), ["FROM", "TO"]);

  // The raw record: JSON puts a backslash before each double quote, then esc does the rest.
  const record = {
    id: evil("ID"),
    at: evil("AT"),
    who: evil("WHO"),
    entity: evil("ENTITY"),
    action: evil("ACTION"),
    itemUid: evil("UID"),
    before: { note: evil("BEFORE"), nested: [{ tag: "</pre><script>alert(3)</script>" }] },
    after: [evil("AFTER")],
    detail: { [evil("DKEY")]: evil("DETAIL"), address: evil("ADDR") },
  };
  const html = activity.recordHtml(record);
  assertEscaped(html, ["WHO", "ENTITY", "ACTION", "UID"]);
  assertEscaped(html, ["BEFORE", "AFTER", "DKEY", "DETAIL", "ADDR"], "&#39;\\&quot;&lt;&gt;&amp;");
  assert.equal((html.match(/<\/pre>/g) ?? []).length, 3);
  assert.ok(!html.includes("<script"), "a script tag reached the page unescaped");
});
