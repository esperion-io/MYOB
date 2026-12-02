/*
 * The Activity page (1.20): who changed what, and when.
 *
 * From 1.20 everyone signs in as themselves, so every change the dashboard
 * records carries a person. This page is where an admin reads that record:
 * newest first, with the person, the kind of change and a one-line summary.
 * The server words each summary (src/insights/activity.ts), so this page only
 * lays the lines out; the raw record behind a line opens from its Record
 * button.
 *
 * Times are New Zealand time whatever the reader's computer is set to: "who
 * changed this on Tuesday afternoon" has to mean Allied's Tuesday. Nothing
 * else in the dashboard shows a time of day in a fixed zone (dateFmt is a
 * date only, in the browser's zone), so that formatter lives here and the
 * Users page borrows it.
 *
 * Nothing here touches the DOM at import, like order-list.js, so
 * test/admin-pages.test.ts can import the builders; renderActivityPage is the
 * only part that draws, and only when dashboard.js calls it. Every value a
 * builder puts into HTML goes through esc, and every attribute is in double
 * quotes.
 */

/**
 * Escapes a value for HTML text or a double-quoted attribute. The apostrophe
 * is escaped as well (dashboard.js's own esc leaves it alone): names here are
 * typed by people, O'Brien among them, and a builder must stay safe wherever
 * it is reused.
 */
export function esc(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/* ---------- New Zealand date and time ---------- */

/** The same zone the server's BUSINESS_TIMEZONE and the as-at date use. */
export const NZ_TIME_ZONE = "Pacific/Auckland";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Built on first use, never at import: a browser without that zone's data
// throws here, and a throw at import would leave the whole dashboard blank.
let nzFormat = null;

/*
 * The New Zealand calendar and clock fields of an instant, or null when the
 * value isn't one. Only numbers are read from Intl; the words are put
 * together below, because browsers disagree on the rest ("3:42 pm",
 * "3:42 PM", "15 Dec 2026 at 3:42 pm") and a test can't pin a moving target.
 */
function nzFields(value) {
  if (value == null || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  try {
    nzFormat ??= new Intl.DateTimeFormat("en-NZ", {
      timeZone: NZ_TIME_ZONE,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
    const f = {};
    for (const p of nzFormat.formatToParts(d)) if (p.type !== "literal") f[p.type] = Number(p.value);
    // Some engines write midnight as 24.
    return { ...f, hour: f.hour % 24, zone: "" };
  } catch {
    // No zone data: say UTC outright, rather than show the reader's own clock
    // under a heading that says New Zealand time.
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      zone: " UTC",
    };
  }
}

const two = (n) => String(n).padStart(2, "0");

function clock(f, seconds) {
  const secs = seconds ? `:${two(f.second)}` : "";
  return `${f.hour % 12 || 12}:${two(f.minute)}${secs} ${f.hour < 12 ? "am" : "pm"}${f.zone}`;
}

/**
 * "15 Dec 2026, 3:42 pm" in New Zealand time, daylight saving included,
 * whatever zone the browser is in. "—" when there is no date.
 */
export function nzDateTime(value, { seconds = false } = {}) {
  const f = nzFields(value);
  if (!f) return "—";
  return `${f.day} ${MONTHS[f.month - 1]} ${f.year}, ${clock(f, seconds)}`;
}

/** The date alone, "15 Dec 2026", for a cell that puts the time on a second line. */
export function nzDate(value) {
  const f = nzFields(value);
  return f ? `${f.day} ${MONTHS[f.month - 1]} ${f.year}${f.zone}` : "—";
}

/** The time alone, "3:57 pm": for something over within the hour, such as an admin's 15-minute lock. */
export function nzTime(value) {
  const f = nzFields(value);
  return f ? clock(f, false) : "—";
}

/* ---------- what to ask the server for ---------- */

/** The filters a fresh page starts with: everyone, every kind of change, any date. */
export const ACTIVITY_DEFAULTS = Object.freeze({ person: "", group: "", from: "", to: "" });

/** True when any filter is narrowing the list. */
export function activityFiltered(filters) {
  return Object.keys(ACTIVITY_DEFAULTS).some((k) => (filters?.[k] ?? "") !== "");
}

/**
 * The list request for these filters. `before` is the server's `nextBefore`
 * from the page above, for the Older button. A filter left alone is left out,
 * so the server's own defaults apply (no Type means sign-ins and sign-outs
 * are left out).
 */
export function activityUrl(filters, before = null) {
  const p = new URLSearchParams();
  for (const k of Object.keys(ACTIVITY_DEFAULTS)) {
    const v = String(filters?.[k] ?? "");
    if (v !== "") p.set(k, v);
  }
  if (before != null) p.set("before", String(before));
  const query = p.toString();
  return `/api/admin/activity${query ? `?${query}` : ""}`;
}

/* ---------- builders ---------- */

/** The options of one filter menu: the "everything" choice first, then the server's list. */
export function filterOptionsHtml(firstLabel, options, current = "") {
  const list = Array.isArray(options) ? options : [];
  return [
    `<option value="">${esc(firstLabel)}</option>`,
    ...list.map((o) => {
      const value = String(o?.value ?? o?.key ?? "");
      return `<option value="${esc(value)}"${value === String(current ?? "") && value !== "" ? " selected" : ""}>${esc(o?.label ?? value)}</option>`;
    }),
  ].join("");
}

/** The filter bar. `people` and `groups` come with the first page of rows, so it is first drawn without them. */
export function activityFiltersHtml(filters, people = [], groups = []) {
  const f = { ...ACTIVITY_DEFAULTS, ...(filters ?? {}) };
  return `
    <label>Person
      <select name="person">${filterOptionsHtml("Everyone", people, f.person)}</select>
    </label>
    <label>Type
      <select name="group">${filterOptionsHtml("Changes and failed sign-ins", groups, f.group)}</select>
    </label>
    <label>From
      <input type="date" name="from" value="${esc(f.from)}" />
    </label>
    <label>To
      <input type="date" name="to" value="${esc(f.to)}" />
    </label>`;
}

/** The extra lines of a bulk change ("N12S16 500 → 600"), folded away under the summary. */
function linesHtml(lines) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return "";
  return `<details class="act-lines">
      <summary>Show details (${list.length})</summary>
      <ul>${list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    </details>`;
}

/** One line of the table: when, who, what kind of change, and what it was. */
export function activityRowHtml(r) {
  const item = r?.item?.uid
    ? `<span class="act-item"><a href="#/item/${esc(encodeURIComponent(r.item.uid))}">${esc(r.item.number ?? "Open item")}</a>${
        r.item.name ? ` <span class="muted">${esc(r.item.name)}</span>` : ""
      }</span>`
    : "";
  return `<tr data-id="${esc(r?.id)}">
      <td class="nowrap"><time datetime="${esc(r?.at)}">${esc(nzDateTime(r?.at))}</time></td>
      <td>${esc(r?.whoLabel ?? r?.who ?? "Unknown")}</td>
      <td>${esc(r?.groupLabel ?? r?.group ?? "")}</td>
      <td class="act-what">${esc(r?.summary ?? "")}${r?.noChange ? ' <span class="muted">(no change)</span>' : ""}${item}${linesHtml(r?.lines)}</td>
      <td class="nowrap"><button class="btn small" type="button" data-act="record" data-id="${esc(r?.id)}">Record</button></td>
    </tr>`;
}

export function activityRowsHtml(rows) {
  return (Array.isArray(rows) ? rows : []).map(activityRowHtml).join("");
}

/** Under the table: Older while the server has more, and how much is on screen. */
export function activityPagerHtml(shown, nextBefore) {
  return nextBefore != null
    ? `<button class="btn small" type="button" data-act="older">Older</button><span>Showing the newest ${esc(shown)}.</span>`
    : `<span>Showing all ${esc(shown)}.</span>`;
}

/** The table and its pager, or the empty state. `filtered` adds the way back to an unfiltered list. */
export function activityTableHtml(rows, nextBefore, filtered = false) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return `<div class="notice">Nothing matches these filters.${
      filtered ? ' <button class="linkish" type="button" data-act="clear">Clear filters</button>' : ""
    }</div>`;
  }
  return `<div class="table-wrap"><table class="act-table">
      <thead><tr><th>When</th><th>Who</th><th>Type</th><th>What</th><th></th></tr></thead>
      <tbody>${activityRowsHtml(list)}</tbody>
    </table></div>
    <div class="pager">${activityPagerHtml(list.length, nextBefore)}</div>`;
}

const rawJson = (v) => JSON.stringify(v ?? null, null, 2);

/**
 * The raw record behind a line, for the modal: exactly what was stored, as
 * escaped JSON inside <pre>, so text a person typed (a tag, a note, a name)
 * can never be read as markup.
 */
export function recordHtml(rec) {
  const fact = (label, value) => `<div class="kv"><span>${label}</span><span>${esc(value)}</span></div>`;
  const block = (label, value) => `<h3 class="sub-h">${label}</h3><pre class="record-pre">${esc(rawJson(value))}</pre>`;
  return `<div class="record-facts">
      ${fact("When", `${nzDateTime(rec?.at, { seconds: true })} (New Zealand time)`)}
      ${fact("Recorded as", rec?.who ?? "—")}
      ${fact("Kind", `${rec?.entity ?? "—"} / ${rec?.action ?? "—"}`)}
      ${fact("Item id", rec?.itemUid ?? "—")}
    </div>
    ${block("Before", rec?.before)}
    ${block("After", rec?.after)}
    ${block("Detail", rec?.detail)}`;
}

/** The page before any row has arrived. */
export function activityPageHtml(filters) {
  return `
    <div class="page-head">
      <div>
        <h1>Activity</h1>
        <p class="page-sub">Who changed what, and when. Times are New Zealand time.<br />
        Sign-ins and sign-outs are under Type › Sign-ins.</p>
      </div>
    </div>
    <div class="form-row admin-form act-filters" id="act-filters">${activityFiltersHtml(filters)}</div>
    <div id="act-table"><p class="loading">Loading activity…</p></div>`;
}

/* ---------- the page ---------- */

/**
 * Draws the Activity page into `root`. `deps` is handed over by dashboard.js:
 * its fetchJson (which signs requests and throws the server's own sentence)
 * and openModal. All state lives in this call, so a second visit starts
 * clean and nothing outlives the page.
 *
 * Never rejects: a failed load is shown in the page with a way to try again.
 * (route()'s own error block suggests running a sync, which is no help here.)
 */
export async function renderActivityPage(root, deps) {
  const { fetchJson, openModal } = deps;
  const state = { filters: { ...ACTIVITY_DEFAULTS }, rows: [], nextBefore: null, seq: 0, menus: false };

  root.innerHTML = activityPageHtml(state.filters);
  // Everything after this writes into these two, never into `root`: if the
  // person has moved to another page, a late answer lands in elements that
  // are no longer on screen instead of over the new page.
  const filtersEl = root.querySelector("#act-filters");
  const tableEl = root.querySelector("#act-table");

  const focusOlder = () => tableEl.querySelector('[data-act="older"]')?.focus();

  async function load(older = false) {
    // A filter changed while an earlier answer was on its way: only the
    // latest request may draw.
    const seq = ++state.seq;
    const olderBtn = tableEl.querySelector('[data-act="older"]');
    const hadFocus = older && document.activeElement === olderBtn;
    tableEl.querySelector(".act-load-error")?.remove();
    if (older) {
      olderBtn.disabled = true;
    } else if (state.rows.length) {
      // Dim the rows in place while the new list loads; the table doesn't jump.
      tableEl.classList.add("is-saving");
    } else {
      tableEl.innerHTML = '<p class="loading">Loading activity…</p>';
    }
    try {
      const data = await fetchJson(activityUrl(state.filters, older ? state.nextBefore : null));
      if (seq !== state.seq) return;
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      state.nextBefore = data?.nextBefore ?? null;
      if (!state.menus) {
        // The menus are filled once, from the first answer, and keep whatever
        // was already chosen while it loaded.
        filtersEl.querySelector('[name="person"]').innerHTML = filterOptionsHtml("Everyone", data?.people, state.filters.person);
        filtersEl.querySelector('[name="group"]').innerHTML = filterOptionsHtml("Changes and failed sign-ins", data?.groups, state.filters.group);
        state.menus = true;
      }
      tableEl.classList.remove("is-saving");
      if (older) {
        // Added under the rows already there, so the place being read stays
        // put and any opened details stay open.
        state.rows = state.rows.concat(rows);
        tableEl.querySelector("tbody").insertAdjacentHTML("beforeend", activityRowsHtml(rows));
        tableEl.querySelector(".pager").innerHTML = activityPagerHtml(state.rows.length, state.nextBefore);
        if (hadFocus) {
          // Keyboard: stay on Older while there is more, else move to the first new line.
          if (state.nextBefore != null) focusOlder();
          else if (rows.length) tableEl.querySelector(`tbody tr:nth-last-child(${rows.length}) [data-act="record"]`)?.focus();
        }
        return;
      }
      state.rows = rows;
      tableEl.innerHTML = activityTableHtml(state.rows, state.nextBefore, activityFiltered(state.filters));
    } catch (err) {
      if (seq !== state.seq) return;
      tableEl.classList.remove("is-saving");
      const message = `<p class="min-status fail act-load-error" role="alert">Could not load activity: ${esc(err.message)}</p>`;
      if (older) {
        // The rows on screen are still good: say so under them and let Older be tried again.
        olderBtn.disabled = false;
        tableEl.insertAdjacentHTML("beforeend", message);
        if (hadFocus) focusOlder();
      } else {
        state.rows = [];
        state.nextBefore = null;
        tableEl.innerHTML = `${message}<button class="btn small" type="button" data-act="retry">Try again</button>`;
      }
    }
  }

  // Filters apply as soon as one changes; a date box fires once the date is whole.
  filtersEl.addEventListener("change", (e) => {
    const name = e.target.name;
    if (!Object.hasOwn(ACTIVITY_DEFAULTS, name)) return;
    state.filters[name] = e.target.value;
    load();
  });

  async function openRecord(btn) {
    const row = btn.closest("tr");
    tableEl.querySelector(".act-error-row")?.remove();
    btn.disabled = true;
    try {
      const rec = await fetchJson(`/api/admin/activity/${encodeURIComponent(btn.dataset.id)}`);
      // Not if the page has been left, or the list redrawn, in the meantime.
      if (btn.isConnected) openModal(`Record ${rec?.id ?? btn.dataset.id}`, recordHtml(rec));
    } catch (err) {
      // Said on the line it belongs to; a message at the top of a long list would go unseen.
      row?.insertAdjacentHTML(
        "afterend",
        `<tr class="act-error-row"><td colspan="5"><p class="min-status fail" role="alert">Could not open the record: ${esc(err.message)}</p></td></tr>`,
      );
    } finally {
      btn.disabled = false;
    }
  }

  tableEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    if (act === "record") openRecord(btn);
    else if (act === "older") load(true);
    else if (act === "retry") load();
    else if (act === "clear") {
      state.filters = { ...ACTIVITY_DEFAULTS };
      for (const el of filtersEl.querySelectorAll("select, input")) el.value = "";
      // The button that was pressed is about to go; leave the keyboard on the filters.
      filtersEl.querySelector("select")?.focus();
      load();
    }
  });

  await load();
}
