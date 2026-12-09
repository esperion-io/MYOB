/*
 * The item page's panels (1.24, Allied's feedback of 9 Dec 2026): which
 * panels can be minimised, which ones a person has minimised, and where
 * Purchase history sits.
 *
 * Kept apart from dashboard.js, like locations.js, so
 * test/item-panels-ui.test.ts can import it: nothing here touches the DOM,
 * storage, the clock or the network. dashboard.js reads and writes the
 * remembered list and draws the buttons.
 */

/**
 * Every panel an item page can draw, by its id, in page order. A panel not
 * listed here (the two drawn only for a server before 1.21) has no minimise
 * button. Minimise all folds every one of these, including panels this item
 * doesn't have, so the next item opens folded too.
 */
export const ITEM_PANELS = Object.freeze([
  "item-locations",
  "item-orders",
  "item-incoming",
  "item-movements",
  "item-demand",
  "pack-pull",
  "item-purchases",
  "item-outlook",
  "item-suggestion",
  "item-risk",
  "item-components",
  "item-used-in",
  "item-tags",
  "item-ledger",
  "item-suppliers",
  "item-kit",
]);

/**
 * Where a person's minimised panels are remembered in this browser: one entry
 * per person, so the next person to sign in on a shared PC sees every panel.
 */
export function minimisedStoreName(userId) {
  return `afItemPanelsMin.${userId ?? ""}`;
}

/** The remembered list, as a Set of panel ids. Anything unreadable counts as nothing minimised. */
export function readMinimised(text) {
  if (text == null || text === "") return new Set();
  try {
    const ids = JSON.parse(text);
    return new Set(Array.isArray(ids) ? ids.filter((id) => ITEM_PANELS.includes(id)) : []);
  } catch {
    return new Set();
  }
}

/** The list to remember, in page order; null when nothing is minimised (forget the entry). */
export function minimisedText(ids) {
  const list = ITEM_PANELS.filter((id) => ids.has(id));
  return list.length ? JSON.stringify(list) : null;
}

/** One panel minimised or opened, the rest as they were. */
export function withPanel(ids, id, minimised) {
  const next = new Set(ids);
  if (!ITEM_PANELS.includes(id)) return next;
  if (minimised) next.add(id);
  else next.delete(id);
  return next;
}

/** Minimise all (every panel) or Expand all (none). */
export function everyPanel(minimised) {
  return new Set(minimised ? ITEM_PANELS : []);
}

/**
 * Purchase history leads the right-hand column, just above Stock outlook,
 * when the item has bills: Allied asked for it there, because a busy item's
 * latest 60 movement lines are mostly stock going out (sales, and builds that
 * use it) and its deliveries fall off them.
 * An item never billed (a kit Allied build) keeps it at the foot of the
 * left-hand column, so its page doesn't open on an empty panel.
 */
export function purchasesOnTop(purchases) {
  return Array.isArray(purchases) && purchases.length > 0;
}

/** The minimise button's words, for its tooltip and for a screen reader. */
export function minimiseButtonLabel(title, minimised) {
  const name = String(title ?? "").trim() || "this panel";
  return `${minimised ? "Expand" : "Minimise"} ${name}`;
}
