/*
 * AutoBuild (1.22, plan Part B), in the browser: the words, the order and the
 * addresses the AutoBuild page and the item page's recipe use.
 *
 * Kept apart from dashboard.js, like locations.js, so test/autobuild-ui.test.ts
 * can import it: nothing here touches the DOM, the clock or the network. Every
 * figure comes from the server; this module only puts words to them and sorts
 * them. Number formatters are passed in as `fmt` (normally dashboard.js qty).
 */
import { locationEntryText, locationShortName } from "./locations.js";

/** The kinds of recipe the AutoBuild page can show besides MYOB's own, as its filter offers them. */
export const AUTOBUILD_EXTRA_KINDS = Object.freeze([
  Object.freeze({
    key: "builds",
    label: "Kits seen only in builds",
    tick: "Also kits seen only in builds",
    plural: "kits seen only in builds",
    title: "No recipe in MYOB: the dashboard knows what they are made of only from builds MYOB recorded",
  }),
  Object.freeze({
    key: "allied",
    label: "Allied-entered kits",
    tick: "Also Allied-entered kits",
    plural: "Allied-entered kits",
    title: "No recipe in MYOB: Allied entered what they are made of on Products & BOM",
  }),
]);

/** "(with kits seen only in builds and Allied-entered kits)": the kinds a list includes besides MYOB's, in the filter's words. */
export function includedKindsText(include) {
  const kinds = AUTOBUILD_EXTRA_KINDS.filter((k) => (include ?? []).includes(k.key));
  return kinds.length ? `(with ${kinds.map((k) => k.plural).join(" and ")})` : "";
}

/**
 * 'Tick “Also kits seen only in builds” above to include those too.' for the
 * kinds not ticked that hold any kits (a kind with none can't add anything);
 * "" when there is none to suggest.
 */
export function untickedKindsText(include, counts = null) {
  const off = AUTOBUILD_EXTRA_KINDS.filter((k) => !(include ?? []).includes(k.key) && (counts?.[k.key] ?? 1) > 0);
  if (!off.length) return "";
  return `Tick ${off.map((k) => `\u201c${k.tick}\u201d`).join(" and ")} above to include ${off.length === 1 ? "those" : "them"} too.`;
}

/**
 * The Full structure rows depth first, so each part sits under its own
 * sub-assembly (the server sends them by level, then quantity). Needs every
 * row's path (1.22); rows without one, or a tree that doesn't join up (a
 * sub-assembly missing from MYOB's item list), are kept as sent.
 */
export function structureInOrder(rows) {
  const list = rows ?? [];
  if (!list.length || !list.every((t) => Array.isArray(t.path) && t.path.length >= 2)) return list;
  const kids = new Map();
  for (const t of list) {
    const key = t.path.slice(0, -1).join(">");
    if (!kids.has(key)) kids.set(key, []);
    kids.get(key).push(t);
  }
  const out = [];
  const walk = (key, depth) => {
    if (depth > 64) return;
    for (const t of kids.get(key) ?? []) {
      out.push(t);
      walk(t.path.join(">"), depth + 1);
    }
  };
  walk(String(list[0].path[0]), 0);
  return out.length === list.length ? out : list;
}

/** What each kind of recipe is called, wherever it is named. */
export const RECIPE_KIND_LABEL = Object.freeze({
  myob: "AutoBuild (MYOB recipe)",
  allied: "Allied-entered kit",
  builds: "Seen only in builds",
});

/**
 * A recipe quantity, to four decimal places: one 3 m rod makes 11 studs, so a
 * stud takes 0.0909 of a rod, which the dashboard's one-decimal figures show
 * as 0.1. Whole numbers stay whole.
 */
export function recipeQty(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return Number(n).toLocaleString("en-NZ", { maximumFractionDigits: 4 });
}

/** MYOB's batch: "Makes 11". */
export function makesText(makes) {
  return makes == null ? "" : `Makes ${recipeQty(makes)}`;
}

/**
 * MYOB's recipe in MYOB's own form (plan B2(b)): "Makes 11 · uses 1 × 3THR20G".
 * Only MYOB's lines, in MYOB's order, each at MYOB's quantity for one batch;
 * after `max` lines the rest are counted.
 */
export function myobFormText(makes, lines, max = 4) {
  // One entry per line MYOB lists, so a component MYOB lists twice reads twice, as in MYOB.
  const myob = (lines ?? [])
    .filter((l) => l.inMyob)
    .flatMap((l) => (l.myobQtys?.length ? l.myobQtys : [l.myobQty]).map((q) => ({ qty: q, number: l.number })));
  if (makes == null || !myob.length) return "";
  const shown = myob.slice(0, max).map((l) => `${recipeQty(l.qty)} × ${l.number ?? "unnamed item"}`);
  const rest = myob.length - shown.length;
  return `${makesText(makes)} · uses ${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Where a recipe line comes from, honestly labelled (plan B4), as
 * { label, tone, title } for a badge. `kind` is the whole recipe's kind: on an
 * item with an MYOB recipe, a line MYOB's recipe doesn't list says so.
 */
export function lineSource(line, kind, fmt = recipeQty) {
  // An Allied row also hides a line seen in builds: say so, as the Components panel always has.
  const shadow =
    line.shadowedDerivedQty != null
      ? ` It replaces ${fmt(line.shadowedDerivedQty)} per item seen in builds${line.shadowedBuildCount ? ` (${plural(line.shadowedBuildCount, "build", "builds")})` : ""}.`
      : "";
  switch (line.kind) {
    case "myob":
      return { label: "MYOB recipe", tone: "ok", title: "A line of MYOB's own recipe (its Bill of Materials), at MYOB's quantity" };
    case "allied_replaces":
      return {
        label: `Allied ${fmt(line.qtyPer)} · MYOB ${fmt(line.myobQtyPer)}`,
        tone: "brand",
        title: `MYOB's recipe lists this component; an Allied-entered row replaces MYOB's quantity, and the dashboard uses Allied's (both per one item).${shadow}`,
      };
    case "allied_added":
      return kind === "myob"
        ? { label: "Added by Allied", tone: "brand", title: `Not in MYOB's recipe: an Allied-entered row adds it.${shadow}` }
        : { label: "Allied-entered", tone: "brand", title: `Entered by Allied on Products & BOM.${shadow}` };
    default: {
      const builds = Number(line.buildCount ?? 0);
      const seen = `seen in ${plural(builds, "build", "builds")}`;
      const sure = line.confidence != null ? ` Confidence ${Math.round(Number(line.confidence) * 100)}%: it grows with each build that agrees.` : "";
      // 1.23: on an item MYOB has a recipe for, a line MYOB's recipe doesn't list is shown but not counted.
      if (kind === "myob" && line.counts === false && line.seenQtyPer != null) {
        return {
          label: `Not counted · ${seen}`,
          tone: "idle",
          title: `MYOB's recipe doesn't list this component. Builds MYOB recorded used it, ${fmt(line.seenQtyPer)} per item, but the dashboard counts only MYOB's recipe (and lines Allied enter) for an item MYOB has a recipe for, so it is left out of the buildable figures.${sure}`,
        };
      }
      return kind === "myob"
        ? { label: `Not in MYOB's recipe · ${seen}`, tone: "warn", title: `MYOB's recipe doesn't list this component, but builds MYOB recorded used it, and the dashboard counts it.${sure}` }
        : { label: seen[0].toUpperCase() + seen.slice(1), tone: "idle", title: `Known only from builds MYOB recorded.${sure}` };
    }
  }
}

/** A recipe line's component as MYOB's item list has it (plan B2(d)). */
export const COMPONENT_FLAG_TEXT = Object.freeze({
  missing: "not found in MYOB",
  inactive: "inactive in MYOB",
  not_stocked: "not a stocked item",
});

export function componentFlagWords(flags) {
  return (flags ?? []).map((f) => COMPONENT_FLAG_TEXT[f] ?? f);
}

/**
 * A component MYOB lists more than once: MYOB's Auto-Build draws every line,
 * the dashboard counts the first (plan B0(c), B7). Empty when listed once.
 */
export function repeatText(line, fmt = recipeQty) {
  const qtys = line.myobQtys ?? [];
  if (qtys.length < 2) return "";
  const times = qtys.length === 2 ? "twice" : `${qtys.length} times`;
  return `MYOB's recipe lists this ${times} (${qtys.map((q) => fmt(q)).join(" and ")} per batch); the dashboard counts the first line only (${fmt(qtys[0])}).`;
}

/**
 * A component's location cell on the recipe (plan B2(c)), by A2's rules: the
 * default location and MYOB's quantity there ("BC2: 1,200", "BC2: empty",
 * "BC2: not known", never 0 for not known), then how many more; with no
 * default, the first linked location and a "no default" mark; with no
 * location at all, why. Returns { main, more, title, tone, noDefault }.
 */
export function componentLocationModel(location, fmt, { missing = false, unavailable = false } = {}) {
  if (!location) {
    const title = missing
      ? "Not in MYOB's item list, so MYOB holds no location for it"
      : unavailable
        ? "MYOB's location figures could not be read just now"
        : "No location figures for this item";
    return { main: "—", more: 0, title, tone: "muted", noDefault: false };
  }
  const plain = (e) => locationEntryText({ ...e, isDefault: false, isReceiveDefault: false }, fmt);
  const title = (location.linked ?? []).map((e) => locationEntryText(e, fmt, { hover: true })).join("\n");
  const def = (location.linked ?? []).find((e) => e.isDefault);
  if (def) {
    return { main: plain(def), more: location.more ?? 0, title, tone: def.qty != null && def.qty < 0 ? "neg" : "", noDefault: false };
  }
  const first = location.linked?.[0];
  if (first) return { main: plain(first), more: Math.max((location.more ?? 0) - 1, 0), title, tone: first.qty != null && first.qty < 0 ? "neg" : "", noDefault: true };
  if (location.status === "missing") return { main: "location data missing", more: 0, title: "MYOB has stock of this item but lists no location for it", tone: "muted", noDefault: true };
  return { main: "none", more: 0, title: "No location recorded in MYOB, and MYOB holds none of it", tone: "muted", noDefault: true };
}

/**
 * The neutral note under a component whose default location MYOB says holds
 * less than one MYOB batch takes, while another location holds some (plan
 * B2(c)): "Default BC2: empty · BH5: 500. One MYOB batch takes 11. Check where
 * the build will draw from." It lists the default and up to three other
 * locations holding stock. Whether an Auto-Build draws from the default
 * location is Allied's to confirm (Q12), so it never says to move stock.
 * Empty unless the server flagged both: with no stock anywhere else there is
 * nowhere to check, and the Builds column already says 0.
 */
export function batchNoteText(line, fmt) {
  if (!line?.defaultShort || !line.stockElsewhere || !line.location) return "";
  const linked = line.location.linked ?? [];
  const def = linked.find((e) => e.isDefault);
  if (!def) return "";
  const others = linked.filter((e) => !e.isDefault && e.qty != null && e.qty > 0).sort((a, b) => b.qty - a.qty);
  const shown = others.slice(0, 3).map((e) => locationEntryText({ ...e, isReceiveDefault: false }, fmt));
  const rest = others.length - shown.length;
  if (!others.length) return "";
  const where = [locationEntryText({ ...def, isReceiveDefault: false }, fmt), ...shown].join(" · ") + (rest > 0 ? ` · ${rest} more` : "");
  return `${where}. One MYOB batch takes ${fmt(line.batchNeed)}. Check where the build will draw from.`;
}

/**
 * How an item reaches a product it ends up in (plan B2(e)): "directly", or
 * "in BP16100G, which is in DS16" for DS16 two levels up.
 */
export function usedInPathText(entry) {
  if (!entry || entry.depth <= 1 || !entry.via?.length) return "directly";
  const names = [...entry.via.map((v) => v.number ?? "an unnamed item"), entry.number ?? "this product"];
  return `in ${names[0]}${names.slice(1).map((n) => `, which is in ${n}`).join("")}`;
}

/**
 * How a search for a component's code found a row (plan B3): "uses N12S16
 * directly", or "uses BN16100G in BP16100G" when through a sub-assembly. Empty
 * for a row the search found by its own code or name.
 */
export function componentMatchText(match, componentNumber) {
  if (!match || match.by !== "component") return "";
  const c = componentNumber ?? "it";
  if (match.depth <= 1 || !match.via?.length) return `uses ${c} directly`;
  const names = match.via.map((v) => v.number ?? "an unnamed item");
  return `uses ${c} in ${names[0]}${names.slice(1).map((n) => `, which is in ${n}`).join("")}`;
}

/** The buildable cells: "—" for an incomplete recipe, never a number worked out without a line. */
export function buildableText(value, row, fmt) {
  if (row?.incomplete) return "—";
  return value == null ? "—" : fmt(value);
}

/** The columns the AutoBuild table sorts by, each with the way it first sorts. */
export const AUTOBUILD_SORTS = Object.freeze({
  item: { dir: "asc", label: "Item" },
  makes: { dir: "desc", label: "Makes" },
  components: { dir: "desc", label: "Components" },
  sub: { dir: "desc", label: "Sub-assemblies" },
  free: { dir: "desc", label: "Free stock" },
  buildable: { dir: "desc", label: "Buildable now" },
  deep: { dir: "desc", label: "With sub-builds" },
  policy: { dir: "asc", label: "Sourced" },
  location: { dir: "asc", label: "Default location" },
});

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const SORT_VALUE = {
  item: (r) => r.number ?? "",
  makes: (r) => r.makes,
  components: (r) => r.components,
  sub: (r) => r.subAssemblies,
  free: (r) => r.freeStock,
  buildable: (r) => (r.incomplete ? null : r.buildable),
  deep: (r) => (r.incomplete ? null : r.buildableDeep),
  policy: (r) => (r.policy ? `${r.policy.form}${r.policy.overridden ? "~" : ""}` : null),
  location: (r) => (r.location?.defaultCode ? locationShortName({ code: r.location.defaultCode, name: r.location.defaultName }) : null),
};

/**
 * Rows in the order asked for. Empty values (no figure, no default location)
 * go last whichever way, and ties fall back to the item code, so the order
 * never depends on the order rows arrived in. Returns a new array.
 */
export function sortAutobuildRows(rows, key = "item", dir) {
  const k = Object.prototype.hasOwnProperty.call(SORT_VALUE, key) ? key : "item";
  const d = dir === "asc" || dir === "desc" ? dir : AUTOBUILD_SORTS[k].dir;
  const sign = d === "asc" ? 1 : -1;
  const value = SORT_VALUE[k];
  const cmp = (a, b) => (typeof a === "number" && typeof b === "number" ? a - b : COLLATOR.compare(String(a), String(b)));
  return [...(rows ?? [])].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    const ea = va == null || va === "";
    const eb = vb == null || vb === "";
    if (ea !== eb) return ea ? 1 : -1;
    const c = ea ? 0 : cmp(va, vb) * sign;
    return c || COLLATOR.compare(a.number ?? "", b.number ?? "") || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0);
  });
}

/** The page's address for a search and filter: "#/autobuild?q=N12S16&include=builds". */
export function autobuildHashFor(state = {}) {
  const params = new URLSearchParams();
  const q = typeof state.q === "string" ? state.q.trim() : "";
  if (q) params.set("q", q);
  const include = (state.include ?? []).filter((k) => AUTOBUILD_EXTRA_KINDS.some((x) => x.key === k));
  if (include.length) params.set("include", include.join(","));
  const s = params.toString();
  return `#/autobuild${s ? `?${s}` : ""}`;
}

/** The search and filter an address asks for. Unknown kinds are dropped. */
export function parseAutobuildQuery(query) {
  const params = new URLSearchParams(query ?? "");
  const include = (params.get("include") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((k) => AUTOBUILD_EXTRA_KINDS.some((x) => x.key === k));
  return { q: params.get("q") ?? "", include: [...new Set(include)] };
}
