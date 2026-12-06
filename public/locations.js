/*
 * Inventory by location (1.21): the words and shapes the dashboard uses for
 * MYOB's location figures.
 *
 * Kept apart from dashboard.js, like inventory.js and gaps.js, so
 * test/locations-ui.test.ts can import it: nothing here touches the DOM, the
 * clock or the network. Every figure comes from the server; this only says
 * them. In particular a missing quantity is never shown as 0: the server sends
 * null for "not known" and 0 only when MYOB holds none there.
 */

/** The three location checks (plan A2.5), in the order the chips show them. */
export const LOCATION_CHECKS = Object.freeze([
  {
    key: "default_empty",
    label: "Default empty, stock elsewhere",
    title: "The default (picking) location holds nothing, while another location holds stock: bring it down to the picking face",
  },
  {
    key: "no_default",
    label: "Stock but no default location",
    title: "MYOB holds stock of the item, but it has no default location. Set one on the item in MYOB",
  },
  {
    key: "negative_location",
    label: "Below zero at a location",
    title: "MYOB has the item below zero at one of its locations",
  },
]);

/** The Inventory filter keys the location checks use: a server before 1.21 lists everything for them. */
export const LOCATION_CHECK_FILTERS = new Set(LOCATION_CHECKS.map((c) => c.key));

/** What a location's name says beside its code: nothing when it only repeats it. */
export function locationLabel(loc) {
  if (!loc) return "";
  return loc.name && loc.name !== loc.code ? `${loc.code} · ${loc.name}` : (loc.code ?? "");
}

/**
 * What a location is called where there is room for one word: its MYOB name
 * for the few locations that have one ("Primary Location" rather than its code
 * "location", "Quarantine" rather than "Q"), and its code for every shelf
 * (AC3), which has none. The code stays in the hover text (locationHover).
 */
export function locationShortName(loc) {
  if (!loc) return "";
  const name = typeof loc.name === "string" ? loc.name.trim() : "";
  if (name && name !== loc.code) return name;
  return loc.code ?? "";
}

/** A location named in full for hover text: "Primary Location (MYOB code: location)", or the code alone. */
export function locationHover(loc) {
  const short = locationShortName(loc);
  // An unknown location MYOB gave no code for carries the words "unknown location" as its code: no code to show.
  const code = loc?.code && loc.code !== "unknown location" ? loc.code : null;
  return code && short !== code ? `${short} (MYOB code: ${code})` : short;
}

/**
 * One of an item's other locations, in words: "Default Primary Location:
 * empty", "Receive default AB2: empty", "AA4: 1,650", "BC2: -30 (below
 * zero)". The default (picking) location says so first, so an empty one reads
 * as where the item should be, not as somewhere it is. `hover` names it with
 * its code too. Below zero is said in words, and the page shows it in red.
 */
export function locationEntryText(entry, fmt, { hover = false } = {}) {
  const where = hover ? locationHover(entry) : locationShortName(entry);
  const role = entry.isDefault ? "Default " : entry.isReceiveDefault ? "Receive default " : "";
  const q = entry.qty;
  const amount = q == null ? "not known" : q === 0 ? "empty" : q < 0 ? `${fmt(q)} (below zero)` : fmt(q);
  return `${role}${where}: ${amount}`;
}

/**
 * The badges on a linked location (plan A2.1): why it is linked, and anything
 * odd about it. Each is [label, tone, title].
 */
export function locationBadges(row) {
  const out = [];
  if (row.isDefault) out.push(["Default", "brand", "The default sell location: the picking location orders start from"]);
  if (row.isReceiveDefault) out.push(["Receive default", "idle", "Where stock is received into by default"]);
  if (row.known === false) out.push(["Unknown location", "warn", "MYOB's location list doesn't hold this location"]);
  if (row.active === false) out.push(["Inactive", "warn", "This location is inactive in MYOB"]);
  if (row.qty != null && row.qty < 0) out.push(["Below zero", "fail", "MYOB has this location below zero"]);
  if (row.qty === 0) out.push(["Empty", "idle", "MYOB holds none of this item here"]);
  return out;
}

/**
 * The line under the Locations panel's heading when MYOB lists the item at no
 * location: "location data missing" (never 0) when MYOB still has stock of it,
 * or none held anywhere.
 */
export function locationStatusText(status, hasDefault) {
  if (status === "missing") {
    return hasDefault
      ? "Location data missing: MYOB has stock of this item but lists no location for it."
      : "No location recorded in MYOB, and location data missing: MYOB has stock of this item but lists no location for it.";
  }
  if (status === "held_nowhere") {
    return hasDefault
      ? "MYOB holds none of this item at any location."
      : "No location recorded in MYOB. MYOB holds none of this item at any location.";
  }
  return "";
}

/** A transaction line's location: its code (its MYOB name, when it has one), or why there is none. */
export function lineLocationText(location) {
  if (location == null) return "location not recorded";
  if (location.known === false || location.code == null) return "unknown location";
  return locationShortName(location);
}

/**
 * "Moved BC4 → BC2, BH5" for a split move; null when it isn't one. The server
 * sends the codes; `nameOf` turns a code into what the page calls it
 * ("Primary Location" for code "location").
 */
export function moveText(move, nameOf = (code) => code) {
  if (!move) return null;
  const uniq = (list) => [...new Set(list.map((c) => (c === "location not recorded" ? c : nameOf(c) || c)))];
  const from = uniq(move.from);
  const to = uniq(move.to);
  if ([...from, ...to].every((c) => c === "location not recorded")) {
    return "Moved between locations (locations not recorded)";
  }
  return `Moved ${from.join(", ")} → ${to.join(", ")}`;
}

/**
 * The first whole documents of a movement list that hold at least `lines`
 * lines (the Inventory row preview). Never cuts a document.
 */
export function previewGroups(groups, lines = 5) {
  const out = [];
  let count = 0;
  for (const g of groups ?? []) {
    if (count >= lines) break;
    out.push(g);
    count += g.lines?.length ?? 1;
  }
  return out;
}

/**
 * An item's quantity at the location the table is filtered to (or searched
 * by): { text, tone, title }. Empty is 0 and says so; not known is never 0.
 */
export function atLocationCell(at, fmt) {
  if (!at) return { text: "—", tone: "", title: "" };
  const where = locationHover(at);
  switch (at.state) {
    case "not_linked":
      return { text: "—", tone: "muted", title: `Not linked to ${where}` };
    case "default_empty":
      return { text: "0", tone: "", title: `${where} is this item's default location, and it is empty`, note: "default, empty" };
    case "receive_empty":
      return { text: "0", tone: "", title: `${where} is where this item is received by default, and it is empty`, note: "receive default, empty" };
    case "empty":
      return { text: "0", tone: "", title: `MYOB lists ${where} for this item with nothing in it` };
    case "not_known":
      return { text: "data missing", tone: "muted", title: "MYOB lists no locations for this item, so its quantity here isn't known" };
    case "negative":
      return { text: fmt(at.qty), tone: "neg", title: `MYOB has this item below zero at ${where}` };
    default:
      return { text: fmt(at.qty), tone: "", title: `MYOB's quantity at ${where}` };
  }
}

/**
 * The Inventory table's Location cell (plan A2.3): the default location, plus
 * "+N more" for the other linked ones, with every location and quantity in
 * the hover text. A location MYOB names is shown by its name ("Primary
 * Location"), its code in the hover text.
 */
export function locationCellModel(summary, fmt) {
  if (!summary) return null;
  const all = (summary.linked ?? []).map((l) => locationEntryText(l, fmt, { hover: true })).join("\n");
  if (summary.defaultCode) {
    return { main: locationShortName({ code: summary.defaultCode, name: summary.defaultName }), more: summary.more, title: all, noDefault: false };
  }
  const first = summary.linked?.[0];
  return {
    main: first ? locationShortName(first) : null,
    more: first ? summary.more - 1 : 0,
    title: all || (summary.status === "missing" ? "Location data missing in MYOB" : "No location recorded in MYOB"),
    noDefault: true,
  };
}

const ANCHOR_WORDS = {
  myob_adjustment: "last count",
  manual: "last count",
  csv_import: "last count",
};

/**
 * The reconciliation lines under the Locations panel (plan A2.6), from the
 * ledger's comparison: a data error in MYOB, and the dashboard's own figure
 * when it differs. Both can show; neither is chosen over the other.
 * Each is { tone, text, linkToLedger }.
 */
export function reconcileLines(rec, fmt, dateFmt) {
  if (!rec) return [];
  const out = [];
  if (rec.dataError) {
    out.push({
      tone: "fail",
      text: `MYOB's locations add up to ${fmt(rec.dataError.locationTotal)}, but MYOB's on hand for the item is ${fmt(rec.dataError.myobOnHand)}: a data error in MYOB, to put right there.`,
      linkToLedger: false,
    });
  }
  if (rec.dashboardDiffers) {
    const d = rec.dashboardDiffers;
    // The dashboard figure counts from its anchor: a count, or the opening
    // balance (a bookkeeping conversion, which is not a count).
    let how;
    if (d.anchorSource && ANCHOR_WORDS[d.anchorSource] && d.anchorDate) {
      how = `last count ${dateFmt(d.anchorDate)}`;
    } else if (d.anchorDate) {
      how = `from the opening balance of ${dateFmt(d.anchorDate)}; ${
        d.lastCount ? `last count ${dateFmt(d.lastCount.date)}` : "never counted"
      }`;
    } else {
      how = d.lastCount ? `last count ${dateFmt(d.lastCount.date)}` : "no count recorded";
    }
    out.push({
      tone: "warn",
      text: `Locations add up to ${fmt(d.locations)} (MYOB); dashboard on hand ${fmt(d.dashboard)} (${how}).`,
      linkToLedger: true,
    });
  }
  return out;
}

/** The Locations page address: #/locations, one location by its uid, or an aisle to print. */
export function locationsHashFor(state = {}) {
  if (state.location) return `#/locations/${encodeURIComponent(state.location)}`;
  const p = new URLSearchParams();
  if (state.aisle) p.set("aisle", state.aisle);
  if (state.q) p.set("q", state.q);
  const qs = p.toString();
  return `#/locations${qs ? `?${qs}` : ""}`;
}

/** A location row matches the Locations page's search: its code, name or notes. */
export function locationMatches(loc, q) {
  const wanted = String(q ?? "").trim().toLowerCase();
  if (!wanted) return true;
  return [loc.code, loc.name, loc.notes].some((v) => String(v ?? "").toLowerCase().includes(wanted));
}

/** What one item at one location reads as on the Locations page. */
export function locationItemQty(item, fmt) {
  switch (item.state) {
    case "default_empty":
      return { text: "0", note: "default here, empty", tone: "" };
    case "receive_empty":
      return { text: "0", note: "receive default here, empty", tone: "" };
    case "empty":
      return { text: "0", note: "empty", tone: "" };
    case "not_known":
      return { text: "—", note: "location data missing", tone: "muted" };
    case "negative":
      return { text: fmt(item.qty), note: "below zero", tone: "neg" };
    default:
      return { text: fmt(item.qty), note: "", tone: "" };
  }
}
