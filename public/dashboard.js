/* Allied Fastenings — Inventory Intelligence (read-only MYOB). */

import { displayVersion, releaseBanner } from "./release-banner.js";
import {
  BY_ITEM_COLUMNS,
  coveredByOnOrderTitle,
  minLeadOwner,
  orderByItemRows,
  orderListSummary,
  ORDER_FILTER_DEFAULTS,
  orderFilterActive,
  orderFilterQuery,
  orderSortQuery,
  orderSortSummary,
  orderViewQuery,
  parseOrderFilter,
  parseOrderSort,
  presetOrderSort,
  PURCHASING_SORTS,
  qtyCell,
  rowLeadTimes,
  rowsInView,
  sortDirection,
  leadBasisSentence,
  leadOwner,
  leadTimeNote,
  quantityChangedMessage,
  sortRows,
  sortWord,
  supplierChangedMessage,
  supplierChangeRequest,
  supplierOptionLabel,
  supplierRole,
  supplierSelect,
} from "./order-list.js";
import {
  basisText,
  expectedText,
  nextDeliveryNote,
  PROMISED_FOOTNOTE,
  promisedDateGaps,
  promisedDateGapsText,
  promisedHistoryText,
  shortDate,
  statusModel,
} from "./incoming.js";
import { gapCell, gapSentence, gapTile, hasGapFields, outlookModel } from "./gaps.js";
import { figuresLine, hasUnseen, newVersions, releaseDays, releaseTitle } from "./whats-new.js";
import { inventoryHashFor, overviewTileHash, overviewTileState, usedInCount, usedInTitle } from "./inventory.js";
import { idleState, landingRoute, navVisible, signInProblem, unauthorisedKind, viewAllowed } from "./session.js";
import { renderUsersPage } from "./users.js";
import {
  ITEM_PANELS,
  everyPanel,
  minimiseButtonLabel,
  minimisedStoreName,
  minimisedText,
  purchasesOnTop,
  readMinimised,
  withPanel,
} from "./item-panels.js";
import { renderActivityPage } from "./activity.js";
import { nzDateTime } from "./activity.js";
import {
  LOCATION_CHECKS,
  LOCATION_CHECK_FILTERS,
  atLocationCell,
  lineLocationText,
  locationBadges,
  locationCellModel,
  locationEntryText,
  locationHover,
  locationItemQty,
  locationLabel,
  locationMatches,
  locationShortName,
  locationStatusText,
  locationsHashFor,
  moveText,
  previewGroups,
  reconcileLines,
} from "./locations.js";
import {
  AUTOBUILD_EXTRA_KINDS,
  AUTOBUILD_SORTS,
  RECIPE_KIND_LABEL,
  autobuildHashFor,
  batchNoteText,
  buildableText,
  componentFlagWords,
  componentLocationModel,
  componentMatchText,
  includedKindsText,
  lineSource,
  myobFormText,
  parseAutobuildQuery,
  recipeQty,
  repeatText,
  sortAutobuildRows,
  structureInOrder,
  untickedKindsText,
  usedInPathText,
} from "./autobuild.js";

/*
 * Which version this tab is running, and what each version changed (1.0).
 *
 * UI_VERSION is the version of THIS file, not of the server: a tab keeps the
 * JS it loaded, so the two can differ after a deploy or a rollback, and the
 * reload banner exists to say so. `npm run build` refuses to build unless
 * UI_VERSION, package.json and the newest RELEASES entry all agree, and the
 * entries run newest first (scripts/check-release.mjs).
 *
 * RELEASES is the change log Allied read, in the help drawer under What's new.
 * It lives here so it ships and reverts with the code it describes. Each entry
 * is written for Allied, not for us: what you'll see, the numbers that
 * changed (with an example item), and how to check. A withdrawn release keeps
 * its entry, marked `withdrawn: "<the version that withdrew it>"`, so the list
 * still explains what was live on a given day.
 */
const UI_VERSION = "1.24.0";

const RELEASES = [
  {
    version: "1.24.0",
    // The ship date: pushed on Thu 10 Dec 2026 NZ, just after the 11:45 sync, at Anthony's request.
    date: "2026-12-10",
    stage: "Stage 26: Item page panels",
    title: "Item pages: Purchase history moved up, and panels you can minimise",
    summary: "Purchase history now sits just above Stock outlook, so a busy item's latest deliveries are easy to find. Every panel has a − button to fold it to its heading, with Minimise all and Expand all at the top. Your choice is kept on this browser.",
    numbersChanged: false,
    changes: [
      "Purchase history (MYOB's latest bills: date, supplier, quantity, unit cost) now sits just above Stock outlook: on a wide screen, beside Latest movements rather than below the demand chart. On a busy item the latest movements are mostly stock going out (sales, and builds that use it), so its deliveries drop off that list; Purchase history shows them. An item with no bills (a kit Allied build) keeps it where it was. On a narrow screen, where the panels stack, it stays where it was.",
      "Every panel on an item page has a − button at its top right. Press it, or the heading, to fold the panel down to its heading; press + to open it again.",
      "Minimise all and Expand all sit at the top of the item page. Minimise all folds every panel, on every item you open next, until you expand them again.",
      "What you minimise is remembered for you on this browser, so a panel you never use stays out of the way on every item. Someone else signing in on the same computer sees every panel open.",
      "A link that jumps to a panel (Potential pack pull, On order ↓, How the stock figure was reached ↓) opens it if it is minimised. A printed item page shows every panel in full.",
    ],
    numbers: "None. Every figure, list and export is exactly as before; only where Purchase history sits, and which panels are open, changes.",
    check: "Open WR16301.5S16 on a wide screen: Purchase history sits just above Stock outlook on the right, newest bill first. Press − on Why this risk score, then open another item: it is still minimised. Press Expand all: every panel opens.",
  },
  {
    version: "1.23.0",
    // The ship date: pushed on Wed 9 Dec 2026 NZ, the same day as 1.22, at Anthony's request.
    date: "2026-12-09",
    stage: "Stage 25: AutoBuild counts MYOB's recipe",
    title: "AutoBuild: buildable follows MYOB's own recipe",
    summary: "For items MYOB has a recipe for, buildable now counts only MYOB's recipe lines and lines Allied enter. A part that only some builds used is still shown, marked not counted, so it no longer holds a kit's buildable down.",
    numbersChanged: true,
    numbersShort: "Buildable rises on 10 kits that some builds made with a substitute part (BP24100G 2 → 131); 15 of the 18 parts builds swapped in lose 2–16 risk points.",
    changes: [
      "For an item on MYOB's Auto-Build list, the dashboard now counts MYOB's own recipe, plus any line Allied enter, and no longer adds the parts that only some builds used. Those parts were usually a substitute (another washer, another rod length), and because buildable is set by the scarcest part, one with little stock held the whole kit down.",
      "Those lines still show on the item page, faded, labelled \"Not counted · seen in 12 builds\", with a line saying why. On the AutoBuild page the Components column says how many there are (\"+1 not counted\").",
      "Kits MYOB has no recipe for (those known only from builds) count every line seen in builds, as before.",
      "A part that only some builds used beside MYOB's recipe says on its own page which kits' builds used it, and that it isn't counted there. The AutoBuild search no longer lists those kits for it, since the line doesn't count.",
      "Products & BOM: Recipe source no longer adds \"+ lines seen in builds\" on those kits, and the recipe import says a line seen in builds on an MYOB recipe would be added to it (it isn't counted now).",
    ],
    numbers: "Kits: buildable now rises on 10 kits that some builds made with a substitute part, for example BP24100G 2 → 131, BP24120G 2 → 309, NWK12G 0 → 285, DSSS100P 28 → 366 and SBKIT16450G 0 → 31; with sub-builds it rises on 29, including dressing sets whose packs are now buildable (DSG500P 0 → 58). On the 23 kits whose MYOB recipe has such a line, the component count falls by one to four. Products & BOM's Build each falls on 21 kits, as the substitute part is no longer costed in (DSSS150P $29.36 → $18.47). Build each is no longer marked partial on NWK12G and SBKIT16450G, and SBKIT16550G and SBKIT16650G have fewer sub-assemblies. On Products & BOM's kit availability, \"could have more built from free stock\" goes 277 → 279, \"read zero, but only because a part they need must be built first\" 87 → 104, and Most kits available counts 404 kits, not 392. Parts: the 18 parts some builds used beside MYOB's recipe (often a substitute) are now counted in fewer products (most still go into others, e.g. WR16343G 88 → 87), so their Used in count falls, and on 7 of them so does the potential pack pull from those kits; the risk score falls on 15 of them by 2 to 16 points (WR24503G 45 → 29), so they sit lower in lists sorted by risk, and the Demand understated tag clears on 6 (1THR16G's pull from packs 559.4 → 0 over 6 months). A part that only builds used beside MYOB's recipe says on its page which kits' builds used it. The Inventory export's Risk score and Flags columns show the same. The Order list has no risk column: 3 lines move a little lower in By item's default highest-risk-first order, and no quantity, supplier or total moves. Overview: Relationships falls by the 34 lines no longer counted (1,400 → 1,366), and under Components blocking assemblies 2THR16G blocks 11, not 12. Data & Sync: Recipes in use 1,400 → 1,366, and Components whose demand is understated 50 → 44. On hand, committed, demand, cover, minimums and every suggested quantity are unchanged.",
    check: "Open BP24100G: its components are MYOB's two lines, with WR24503G faded below them as not counted, and buildable reads about 131 rather than 2. The AutoBuild page and Products & BOM show the same figure.",
  },
  {
    version: "1.22.0",
    // The ship date: pushed on the morning of Wed 9 Dec 2026 NZ, at Anthony's request (planned for an evening window).
    date: "2026-12-09",
    stage: "Stage 24: AutoBuild visibility",
    title: "AutoBuild: MYOB's recipes, where the parts are, what each goes into",
    summary: "A new AutoBuild page lists every item on MYOB's Auto-Build list: how many one batch makes, how many the parts allow and where it is kept. Type a component's code to see every AutoBuild that uses it. Item pages show MYOB's recipe.",
    numbersChanged: false,
    changes: [
      "AutoBuild (new page, for everyone with Inventory): every item MYOB builds from a recipe, with how many one batch makes (\"Makes 11\"), its components and sub-assemblies, its free stock, how many the parts allow now and with sub-assemblies built first, whether it is made here or may also be bought complete, and its default location. Click a column to sort.",
      "Search it by an item's code or name, or type a component's full code: BN16100G lists every AutoBuild that uses it, directly or inside a sub-assembly, and says which way (\"uses BN16100G in BP16100G\").",
      "Two ticks add the kits MYOB has no recipe for: those known only from builds MYOB recorded, and those Allied entered on Products & BOM.",
      "A recipe that names a component missing from MYOB's item list is still listed, marked Incomplete recipe, with no buildable figure.",
      "Item pages: an AutoBuild (MYOB recipe) badge at the top, and MYOB's recipe in MYOB's own form above the components (\"Makes 11 · uses 1 × 3THR20G\"). Each component shows MYOB's quantity for one batch beside what the dashboard counts per item, to four decimals, and its default location with MYOB's quantity there.",
      "Where a component's default location holds less than one batch takes, a note says where its stock is: \"Default BC2: empty · BH5: 500. One MYOB batch takes 11. Check where the build will draw from.\"",
      "Every line says where it comes from: MYOB's recipe, a line MYOB's recipe doesn't list but builds used (\"seen in 4 builds\"), or a line Allied entered, with both quantities where Allied's replaces MYOB's. A component MYOB lists twice shows both of MYOB's quantities, and which one the dashboard counts.",
      "Used in on an item page has a switch to show every product the item ends up in, at every level, with the way there (\"in BP16100G, which is in DSG100100P\").",
      "Full structure on an item page now lists each part under the sub-assembly it belongs to (it could show a part under the line above it), with its default location.",
      "Products & BOM now says MYOB's AutoBuild recipe is where most recipes come from, and its last column, Recipe source, labels an item with an MYOB recipe AutoBuild (MYOB recipe) rather than Derived.",
      "Wherever a recipe line was labelled Derived with a percentage, it now says how many builds it was seen in (\"Seen in 4 builds\"), with the confidence on hover, the same words on every page.",
      "Buildable is described as built \"from free stock\" everywhere it said \"from parts on hand\": the figure has always counted free stock (on hand less committed).",
      "Products & BOM's recipe import says what each line will replace when saved: MYOB's quantity, or the quantity seen in builds.",
    ],
    numbers: "None. Free stock, buildable, demand, cover, suggestions and the exports are exactly as before. The AutoBuild page shows the same buildable figures as Products & BOM and the item pages for the same date; only a recipe naming an item missing from MYOB shows — instead (there are none today). Default locations are MYOB's own figures, as at the last sync, and feed no other figure.",
    check: "Open AutoBuild and type BN16100G: every AutoBuild using it is listed, with the way (\"uses BN16100G in BP16100G\"). Open one: the top of its components says what one MYOB batch makes and uses, and each component shows its default location.",
  },
  {
    version: "1.21.0",
    // The ship date: pushed on the evening of Sun 6 Dec 2026 NZ (plan §10: R2, by Fri 18 Dec 2026).
    date: "2026-12-06",
    stage: "Stage 23: Inventory by location",
    title: "Item pages and Inventory: see where the stock is, by location",
    summary: "Each item page now opens with where the stock is: MYOB's quantity at each location, the default picking location first, and where each open order picks from. A new Locations page shows what every location holds, and prints one location or a whole aisle.",
    numbersChanged: false,
    changes: [
      "Item pages open with on hand, committed (to which order, and from which location) and free stock, then Where it is: every location MYOB has the item at, with its quantity. The default (picking) location comes first and always shows, even when it is empty; the other locations follow, most stock first. Below zero shows in red; an inactive or unknown location is marked.",
      "Committed to open orders sits beside it: each open sale order with the location it picks from. Latest movements come next, each line with its location (\"Invoice 12345 · −50 · BC2\"); a stock move between locations shows as one entry with all its lines.",
      "If MYOB's locations don't add up to MYOB's on hand, the item page says so. If the dashboard's own on hand differs from what the locations add up to, it shows both figures and the last count, with a link to how the stock figure was reached.",
      "Inventory: a Location column (the default location, plus how many more), a location menu, and search by a location's code or name: searching BC4 lists everything linked to BC4 with its quantity there, beside the item's total.",
      "The few locations MYOB gives a name are shown by that name, with the code on hover: MYOB's code \"location\" is Primary Location, Q is Quarantine. Search takes either.",
      "Inventory: three location checks, with counts: default location empty while another holds stock (bring it down), stock but no default location, and below zero at a location.",
      "Locations (new page, for everyone with Inventory): every location in walking order with what it holds. Open one to see every item linked to it, including items whose default it is while it is empty. Print one location, or a whole aisle.",
      "Purchasing, By item: the same three location checks are in its filter menu, and its search also finds a location's code or name.",
    ],
    numbers: "None. On hand, committed, free stock, cover, risk, suggestions and the exports are exactly as before. The location figures are MYOB's own, as at the last sync, and feed no other figure.",
    check: "Inventory: search a location code such as AC3. Every item linked to it is listed, with its quantity there. Open one: the item page shows the same quantity under Where it is.",
  },
  {
    version: "1.20.0",
    // The ship date: pushed after midnight NZ on 2-3 Dec 2026 (planned for Tue 15 Dec).
    date: "2026-12-03",
    stage: "Stage 22: Sign in as yourself",
    title: "Everyone signs in as themselves, and sees only their own pages",
    summary: "The shared access key is replaced by personal sign-ins: staff use their name and a 4-digit code, admins an email and password. Each person sees the pages they've been given, and every change is recorded against whoever made it.",
    numbersChanged: false,
    changes: [
      "A sign-in screen replaces the access key. Staff type their name and a 4-digit code; admins sign in with an email and password, and can choose to stay signed in for 30 days on their own computer.",
      "Users (admins only): add a person, choose Staff or Warehouse, tick the pages they can open, reset a code, unlock or deactivate a login.",
      "Staff and warehouse logins open Inventory and item pages. Overview, Products & BOM, Suppliers and Purchasing stay with admins unless you tick them for someone. Stock counts, Data & Sync, Users and Activity are for admins only.",
      "Five wrong codes lock a login until an admin unlocks it on the Users page.",
      "On shared PCs: Switch user in the sidebar, and a login signs itself out after 15 minutes without activity unless an admin chose to stay signed in.",
      "Activity (admins only): every change with who made it, when, and the figure before and after. Sign-ins and changes to logins are listed too.",
    ],
    numbers: "None. Stock, cover, risk, suggested quantities, the Order list and the exports are exactly as before.",
    check: "Admins: open the dashboard and you are asked to sign in. Sign in, change a minimum, then open Activity: the change is listed with your name, the time and the old and new figure.",
  },
  {
    version: "1.19.0",
    // Set to the ship date. Ships after 1.18.0. Nothing here names a live
    // figure, so there is nothing to re-derive: off Render the app now refuses
    // a database that isn't this machine's, schedules no sync and ignores the
    // MYOB key (src/localGuard.ts); on Render (RENDER=true) nothing changes.
    date: "2026-11-27",
    stage: "Stage 21: Safeguards on development copies",
    title: "Behind the scenes: safeguards on our test copies of the dashboard",
    summary: "We added safeguards so the copies of the dashboard we test changes on don't reach the live dashboard or its connection to MYOB by accident. Nothing on screen changes: figures, the Order list and the exports stay exactly as they were.",
    numbersChanged: false,
    visible: false,
    changes: [
      "Safety work on our side; nothing on screen changes.",
    ],
    numbers: "None. Nothing you see changes: suggested quantities, risk, cover, the Order list and the exports are exactly as before.",
    check: "Nothing to check on screen. The footer reads Version 1.19.",
  },
  {
    version: "1.18.0",
    // Set to the ship date, and re-derive PWST15010T's figures from that
    // day's prod capture (/cart, its line under Universal Corrosion Coatings:
    // qty x lastCost). On 25 Nov 2026 prod read 243 x 25.34375 = 6,158.53 and
    // an identical local copy 243 x 25.33 = 6,155.19 (bill 00023195, 12 Oct
    // 2026: 408 at 25.33 on line 4, 120 at 25.34375 on line 6). 11
    // item/supplier pairs had two prices on their latest bill date; on prod
    // and the copy that day PWST15010T under UCC was the only one on the
    // Order list or in its Compare (all 11 in scripts/expected/1.18.0.json).
    // Item pages: the same 11 pairs in /items/:uid/suppliers history; only
    // B20140S16 (Bremick) and CTB12180S16 / CTB12220S16 (Jiaxing) are shown
    // there (not recorded on the item). On the copy all three already read
    // the 1.18 line; a sweep of all 728 items moved 4 hidden rows only.
    date: "2026-11-26",
    stage: "Stage 20: Last cost from one bill line, every time",
    title: "Purchasing and item pages: one last price, from the latest bill",
    summary: "When a supplier's latest bill had an item on two lines at different prices, Purchasing and the item page could show either price as the last price, and it could change after a sync. Both now always take the same line, so the figure stays put.",
    numbersChanged: true,
    numbersShort: "One item on the Order list: PWST15010T from Universal Corrosion Coatings is always $25.34 a roll; it could show $25.33. Its estimated cost and the totals follow.",
    changes: [
      "Purchasing's last cost (the unit cost marked \"last paid\" on the Order list, and the Unit cost in Compare) is what the supplier charged for the item on their latest bill. Sometimes that bill has the item on two lines at different prices. Until now the dashboard could take either line, and which one it took could change from one sync to the next: on 25 November the live dashboard showed $25.34 for PWST15010T and an exact copy of it showed $25.33.",
      "From this version it is always the same line: the latest bill date; on that day, a line that bought something before a line with a quantity of 0; then the later bill (the higher bill number); then the later line on that bill.",
      "The item page uses the same line. Under Suppliers for this product, the Last price in Suppliers who have actually billed this item could also show either price, and now always matches Purchasing's last cost for that supplier. The one difference stays as it was: if the latest bill line was free, the item page shows $0.00, while Purchasing, which needs a price to estimate with, uses the last line that had one.",
      "Where a supplier's latest bill had one price for the item, the last price is exactly as before. Nothing else on either page changes.",
    ],
    numbers: "One line on the Order list, as at 25 November 2026: PWST15010T (150mm x 10m petrolatum tape) from UNIVERSAL CORROSION COATINGS PTY. LTD. Its latest bill, 00023195 of 12 October 2026, has 408 rolls at $25.33 and, on a later line, 120 at $25.34375. Its last cost is now always $25.34, so for 243 rolls its estimated cost is $6,158.53 (shown as $6,159). When the dashboard took the other line it read $25.33 and $6,155.19, $3.34 less. Universal Corrosion Coatings' subtotal, the Order list total and the order sheet move with it by the same $3.34. Nine other items have two prices like this on a supplier's latest bill day (item 4 with two suppliers), but none of them is on the Order list or in Compare under that supplier today. If one comes onto it, it follows the same rule. On item pages, three of those show a Last price, and each now always reads the same line: CTB12180S16 from Jiaxing Goodway $2.00 (it could show $1.48, from a line of 0 bought), CTB12220S16 from Jiaxing Goodway $2.29 (it could show $1.65) and B20140S16 from Bremick $4.14 (the two lines differ by less than a cent).",
    check: "Open Purchasing and find PWST15010T under UNIVERSAL CORROSION COATINGS PTY. LTD: the unit cost reads $25.34, last paid, and the estimated cost $6,159 for 243 rolls. Open Compare on it: the Unit cost for Universal Corrosion Coatings reads $25.34. In MYOB, bill 00023195 has both lines; the dashboard uses the later one, 120 at $25.34375. Open item CTB12180S16: under Suppliers who have actually billed this item, Jiaxing Goodway's Last price reads $2.00. Both read the same after every sync.",
  },
  {
    version: "1.17.0",
    // Set to the ship date. The headlines and summaries of every earlier
    // release were written on 18 Oct 2026 from each entry's own notes and
    // fact-checked against them and FIX-PLAN Part 5 (one writer, three
    // checkers by slice, one plain-language reader, one editor).
    date: "2026-10-18",
    stage: "Stage 19: What's new, easier to read",
    title: "What's new: shorter updates, easier to read",
    summary: "Each update now opens with a headline and a sentence or two on what you'll notice, and says whether any figures change. The full detail is one click away, and updates since you last looked are marked New.",
    numbersChanged: false,
    changes: [
      "What's new is grouped by the day each update went live, newest first.",
      "Each update starts with a short headline and a sentence or two on what you'll notice. A green line says No figures change; an amber line says Figures change and gives the gist, with an example item.",
      "The full notes for each update (what's different, the figures and how to check) are under Full details and how to check.",
      "Updates you haven't seen yet are marked New, and the What's new link at the bottom of the left-hand menu shows New until you open it. This is remembered in your own browser, so each person sees their own.",
    ],
    numbers: "None. Only the What's new panel changes.",
    check: "Click What's new at the bottom of the left-hand menu. Updates are grouped by day, each with a headline, a short summary and a green or amber figures line. Click Full details and how to check on any update to open the rest. Close the panel and open it again: the New marks have gone.",
  },
  {
    version: "1.16.0",
    // Set to the ship date. The figures are production's on 17 Oct 2026 NZ
    // (GET only): /divergence onOrder lists exactly BN12150LTG 15,700 vs
    // MYOB 14,050, N24S16M 450 vs 225 and WR16301.5S16 190,000 vs 170,000,
    // and the differences are 00023248 (600 BN12150LTG) and 00023268 (1,050
    // BN12150LTG, 225 N24S16M, 20,000 WR16301.5S16), the two POs MYOB no
    // longer sends (1,377 held, 1,375 fetched). Re-derive them from the
    // ship-day capture; the bill and any sale orders are named by the first
    // 1.16 sync on Data & Sync, before anything is removed.
    date: "2026-10-18",
    stage: "Stage 18: Records deleted in MYOB leave the dashboard",
    title: "All screens: POs and orders deleted in MYOB now drop off",
    summary: "You asked why deleted PO 00023248 still counted as on order. Now a PO, bill, sales order, build or adjustment deleted in MYOB drops off once two syncs in a row can't find it. Data & Sync › Recent sync runs lists each one.",
    numbersChanged: true,
    numbersShort: "Committed falls on 4 items whose sales orders MYOB had invoiced. On order falls on 3, e.g. BN12150LTG 15,700 → 14,050. Cover and suggestions follow.",
    changes: [
      "You asked why PO 00023248 (Steel & Tube, 600 × BN12150LTG) still showed as on order after it was deleted in MYOB because the supplier couldn't supply. Until now the dashboard only ever added and updated what MYOB sent it: when something was deleted in MYOB, nothing told the dashboard, so it kept the PO as it last saw it, open with nothing received. From this version, every sync checks for records MYOB no longer has, and removes them.",
      "It covers purchase orders, bills, sales orders, builds and stock adjustments. A record goes only after two syncs in a row have not found it in MYOB, so one sync that comes back from MYOB incomplete can never remove anything. If a lot of records seem to be missing at once, nothing is removed and Data & Sync says so. Sales invoices are checked when you run a full sync.",
      "Data & Sync › Recent sync runs lists what each sync found: records missing from MYOB (\"removed if still missing next sync\") and records removed, by number. Items deleted in MYOB are listed there too, but kept on the dashboard.",
      "Sales orders are now read in full on every sync (about 2,500 orders), so a sales order deleted in MYOB stops counting as committed in the same way. Reading them in full also catches sales orders MYOB has invoiced since we last read them: MYOB doesn't mark an order as changed when it invoices it, so until now a few still counted as committed here after they were invoiced.",
    ],
    numbers: "Two kinds of change, both to MYOB's own figure. On the first sync after the update, committed is corrected where a sales order MYOB has since invoiced still counted here as open: on 18 Oct that is BN12150LTG 800 → 650, FG 2 → 0 (its suggested order 86 → about 84), DS 3 → 0 and BP 8 → 0. On the sync after that, On order falls where a PO was deleted in MYOB: BN12150LTG 15,700 → 14,050 (00023248, 600, and 00023268, 1,050), N24S16M 450 → 225 and WR16301.5S16 190,000 → 170,000 (00023268). Cover incl. on order falls with it (BN12150LTG 30.1 → 26.8 weeks, N24S16M 4.4 → 2.9, WR16301.5S16 35.3 → 31.9), and N24S16M's suggested order rises by 225, to about 3,097. One bill MYOB no longer has is removed at the same time: Data & Sync names it on the first sync.",
    check: "After the first sync, Data & Sync › Recent sync runs reads \"purchase_orders: 2 (00023248, 00023268) missing from MYOB, removed if still missing next sync\". After the next one it reads \"removed 2 (00023248, 00023268), deleted in MYOB\", and On order vs MYOB on the same page no longer lists BN12150LTG, N24S16M or WR16301.5S16. Open BN12150LTG: On order reads 14,050, and Incoming purchase orders no longer lists 00023248 or 00023268.",
  },
  {
    version: "1.15.0",
    // Set to the ship date. The counts below are from production as at
    // 17 Oct 2026 NZ (GET only): 2,807 of 3,105 items have no minimum set and
    // none has a minimum of exactly 0, so Min stock 0 is those 2,807 and Min
    // stock above 0 the other 298. Re-derive them from the ship-day capture:
    // `/items?filter=min_zero` and `filter=min_set` totals.
    date: "2026-10-18",
    stage: "Stage 17: Purchasing by item filters, minimum stock quick views",
    title: "Purchasing: filter By item the same way as Inventory",
    summary: "As you asked, By item now has Inventory's quick views, search and filters. Both screens also get Min stock 0 (or not set) and Min stock above 0 views. The totals at the top and the order sheets still cover the whole order list.",
    numbersChanged: false,
    changes: [
      "Purchasing › By item now has the same filters as Inventory, as Paul asked: the quick views, the search box, the filter list, supplier region, product type, finish and tag. They work exactly as they do on Inventory, because the dashboard picks the items with the same rules: filtering By item to, say, Needs attention from China shows every item on the order list that Inventory lists for Needs attention from China, and nothing else.",
      "The line above the table says how many of the order list's items are shown, for example \"61 of 128 items · needs attention, from China\". The figures at the top of the page (items to order, taken off, estimated cost) and the order sheets are still for the whole order list, whatever the filter.",
      "Two new quick views on both Inventory and Purchasing › By item: Min stock 0 lists every item whose minimum stock is 0 or not set (shown as — in the Min stock column), and Min stock above 0 lists every other item. Between them they hold every item. Both are also in the filter list, as Min stock 0 or not set and Min stock above 0.",
      "The filters are kept in the page address, as on Inventory, so a reload, Back or a bookmark opens the same list. Quick views that sort Inventory by stock value (Slow movers, Dead stock, From China) sort By item by risk, because By item has no stock value column.",
    ],
    numbers: "None. No stock figure, suggestion, minimum or order sheet changes. Filters only choose which rows are shown.",
    check: "On Inventory, click Min stock 0, then Min stock above 0: the two counts add up to all items. On Purchasing › By item, choose Needs attention and Region: China: the line above the table reads \"N of M items\", and every item shown is also on Inventory's Needs attention list from China. Type in the search box: the list narrows as you type, and the box keeps your cursor. Reload the page: the same filters are still chosen. Click Clear: every item on the order list is back.",
  },
  {
    version: "1.14.0",
    // Set to the ship date, and re-derive the figures named here from that
    // evening's prod capture: the Cover < 2 weeks tile against the low_cover
    // total it used to open (`/items?filter=low_cover` and `filter=cover_lt2`,
    // GET only), and the items whose Used in moves (every item whose
    // parentCountDeep exceeds its parentCount in items.json). The examples
    // are from the 26 Aug local copy, as at 14 Oct: the tile 303, the list it
    // opened 322; 79 items inside a sub-assembly show a bigger Used in, e.g.
    // BN1665G 2 -> 13 and N16S16M 18 -> 83.
    // (Stage 10 has not shipped; versions follow ship order, so Stage 15 is
    // 1.14.)
    date: "2026-10-14",
    stage: "Stage 15: Inventory small fixes",
    title: "Overview: each tile opens a list matching its count",
    summary: "Each Overview tile now opens Inventory with exactly the items it counts, clearing any old search or filter. Cover under 2 weeks no longer opens the under-4-weeks list. Used in on Inventory now counts sub-assemblies too.",
    numbersChanged: true,
    numbersShort: "Used in now counts sub-assemblies, e.g. BN1665G 2 → 13. Stock figures, suggestions and order sheets don't change.",
    changes: [
      "Each count on the Overview now opens a list of exactly that many items (and Excess stock value, exactly the items that make it up). Clicking Cover under 2 weeks used to open every item with less than 4 weeks of cover, a longer list than the number on the tile. It now opens a new filter, Cover under 2 weeks, which you can also choose on Inventory beside Cover under 4 weeks.",
      "Every Overview tile (Below min stock, Cover under 2 weeks, Suggested orders, Runs out before next delivery, Negative stock, Assembled products, Excess stock value) now opens Inventory fresh: only that tile's filter, with no search, region, product type, finish or tag left over from your last visit, sorted by risk. Before, a search or region you had set on Inventory stayed on, so the list could be shorter than the tile.",
      "On Inventory, the Used in column now shows every product an item ends up in, counting sub-assemblies, which is the number the column already sorted by. Before, it showed only the products that use the item directly, so the order looked wrong. For example, BN1665G read 2 and now reads 13: it goes into 2 products directly, and through those into 11 more. Hover over the number to see how many are direct.",
      "The line under the Inventory heading now says that on hand, committed, free stock and on order are worked out here from your MYOB transactions. It used to call them MYOB figures, which they haven't been since we started building them from your counts, bills, invoices, builds and orders.",
    ],
    numbers: "No stock figure, suggestion, minimum or order sheet changes. Two things read differently: the list behind Cover under 2 weeks on the Overview is now the items with under 2 weeks of cover, matching the tile (before, under 4 weeks), and Used in on Inventory now counts sub-assemblies, on items that sit inside one (for example BN1665G 2 → 13). Items used only directly read as before.",
    check: "Open Inventory, search for something and pick a region. Go to the Overview and click Cover under 2 weeks: the search box is empty, the region reads All regions, the filter reads Cover under 2 weeks, and the count above the list equals the number on the tile. Do the same with Suggested orders. On Inventory, sort by Used in: the numbers now run highest first; hover over BN1665G's to read \"2 directly, 11 more via sub-assemblies\".",
  },
  {
    version: "1.13.0",
    // Set to the ship date, and re-derive every item and figure named here
    // from that evening's prod capture: `stage-check qty <the 1.12 capture>`
    // lists every Order list line whose quantity moves, old -> new, and that
    // list goes to Allied before the deploy (RELEASING.md "Stage 14 deploy").
    // The worked example below is from the 26 Aug local copy, with a window
    // minimum, N24S16M's 107-day item lead and a Hobson pick set up there
    // through the real functions (N24S16M: 6-month minimum 1,725 at 107
    // days, 490.67 a month; Hobson measured at 24 days), because the 13 Oct
    // prod capture has no pick of N24S16M; replace it with a line from the
    // prod list. On the f2148b2 prod capture (14 Oct NZ) five lines sat under a
    // supplier other than the usual one (FG150P, FG100P and FG250P's split
    // part with Specialised Washers, TB12135S16 and item 11 with Jiaxing),
    // and Compare showed 103 of 398 options with a suggestion of their own.
    // (Stage 10 has not shipped; versions follow ship order, so Stage 14 is
    // 1.13.)
    date: "2026-10-14",
    stage: "Stage 14: Suggested qty follows the chosen supplier",
    title: "Purchasing: suggested qty follows the supplier you pick",
    summary: "As you asked, choose a supplier other than the usual one and the suggested quantity now uses that supplier's lead time, unless the minimum was set by hand. Typed quantities stay; Compare shows each supplier's suggestion.",
    numbersChanged: true,
    numbersShort: "No Order list line moved on the day. Choosing another supplier now recalculates Suggested, Order qty and cost, unless you typed the qty.",
    changes: [
      "You told us that when you pick a different supplier, the suggested quantity should match the supplier you pick. From this version it does. When an item is ordered from a supplier other than its usual one, its suggested quantity is worked out again on that supplier's own lead time: a supplier who delivers in 3 weeks needs less stock to cover the wait than one who takes 4 months.",
      "How it is worked out. The rule is the one you already know (8 weeks of demand, plus the stock that covers the wait, less free stock and on order), with only the wait changed. If the item has a minimum set from a period of use, the minimum is worked out again for that supplier's lead time: monthly use × lead days ÷ 30.44. If the minimum was typed by hand, it stays as it is, because it doesn't depend on any lead time. With no minimum, it is weekly demand × the supplier's lead time.",
      "A worked example from our test copy (your own figures will differ): N24S16M has a minimum of 1,725, set from 6 months of use (490.67 a month) and its own 107-day lead time, and SHANDONG TENGDA is its usual supplier. Ordered from HOBSON, whose orders take 24 days, the stock to cover the wait becomes 490.67 × 24 ÷ 30.44 = 387 (rounded up), and the suggestion becomes 1,023 instead of 2,361.",
      "A quantity you typed never changes. If you typed a number, it stays, and the suggestion for the new supplier is shown beside it. Choosing the usual supplier again brings back the usual suggestion. If a supplier's lead time isn't known, the usual suggestion stays, and Purchasing says so.",
      "After you choose a supplier on the row, the message says what happened, for example: \"Quantity is now 1,023, rebuilt on HOBSON ENGINEERING Co. PTY.LTD's 24-day lead time (was 2,361 on this item's own 107 days).\" Why this quantity names the lead time and the minimum the line's quantity is built on. Compare now shows each supplier's own suggested quantity under its estimated cost, so you can compare suppliers on their own lead times.",
    ],
    numbers: "Yes, on lines ordered from a supplier other than the item's usual one, where the quantity wasn't typed and the minimum wasn't set by hand: their suggested and order quantities, their estimated cost, that supplier's subtotal, the Order list total and the order sheet. We sent you the list of every line that changes, old and new, before this version went live. On a line where you typed the quantity, the quantity stays, but the suggested figure beside it becomes that supplier's. Lines with the usual supplier, typed quantities and every item's own suggestion on Inventory are exactly as before.",
    check: "Open Purchasing and find a line from the list we sent you: its Suggested and Order qty read the new figure, and Why this quantity names that supplier's lead time. Open Compare on any item with more than one supplier: under each Est cost is that supplier's own suggested quantity, and the usual supplier's is the one Inventory shows. Nothing to choose or undo.",
  },
  {
    version: "1.12.0",
    // Set to the ship date, and re-derive every item and figure named here
    // from that evening's prod capture with `stage-check leads` (RELEASING.md
    // "Stage 13 deploy"): it lists every line and option whose lead time
    // moves, old -> new. N24S16M under Tong Ming (107 -> 45, Allied's) is
    // from the 13 Oct prod capture, where Tong Ming, Anzor and Shandong
    // Tengda are on file for it (the plan's Hobson example is not); the
    // item leads and Tong Ming's figure may have changed by then. N24S16M has
    // a window minimum (2,349, 6 months, 107 d) on prod, as every item with an
    // item lead in the cart has, so the Why quoted is the minimum's form; read
    // it off N24S16M's drill-down on ship day. The check stays read-only:
    // N24S16M's Shandong line is Allied's saved choice, which a dropdown
    // round trip would delete (selectCartSupplier, usePreferredSupplier).
    // (Stage 10 has not shipped; versions follow ship order, so Stage 13 is
    // 1.12.)
    date: "2026-10-14",
    stage: "Stage 13: Lead time per supplier in Purchasing",
    title: "Purchasing: each supplier shows its own lead time",
    summary: "A lead time you set on an item now shows only under its usual supplier; other suppliers show their own. For example, N24S16M under TONG MING reads 45 days, not 107. Suggested quantities don't change yet.",
    numbersChanged: true,
    numbersShort: "Lead time shown under other suppliers moves, e.g. N24S16M under TONG MING 107 → 45 days. Quantities, costs and totals don't change.",
    changes: [
      "You told us that when you pick a different supplier, the suggested quantity should match whichever supplier you pick. That means a lead time you set on an item belongs to its usual supplier, not to every supplier. This version does the first part: Purchasing now shows each supplier's own lead time.",
      "Where you have set a lead time on an item (on the item page), that figure now shows only under the item's usual supplier. Under any other supplier, Purchasing shows that supplier's own lead time: your figure from the Suppliers page, or else the time their orders have actually taken. For example, N24S16M carries 107 days on the item, for its usual supplier SHANDONG TENGDA; under TONG MING it now reads Tong Ming's 45 days, where before it read 107 under every supplier.",
      "This shows in the Lead time column on By item, in each line's working on By supplier, in the supplier dropdown on the row, in Compare (including which supplier is marked fastest) and under an item's detail. A lead time set on the item now reads \"set on the item\" there, so it isn't mistaken for the supplier's own.",
      "Why this quantity, on a different supplier, now gives both: what the quantity is built on and that supplier's own lead time. For N24S16M with TONG MING, for example: \"Your minimum (2,349, from this item's own 107 days) sets the lead-time stock. TONG MING ENTERPRISES CO LTD's lead time is 45 days.\"",
      "The suggested quantity does not change in this version: it is still built on the item's usual supplier's lead time, or the one you set on the item, whichever supplier the line is with. Making the quantity follow the supplier you pick is the next version.",
    ],
    numbers: "None. Only the lead times shown against suppliers other than an item's usual one move, and only for items with a lead time set on the item. Suggested and order quantities, costs, totals, minimums, expected dates and the order sheets are exactly as before.",
    check: "Open Purchasing (By item) and find N24S16M. Open Compare on it: SHANDONG TENGDA reads 107 days, set on the item; TONG MING 45 days, set by Allied; ANZOR 1 day, from its orders, marked fastest. Before, all three read 107. Open its Supplier dropdown without choosing: TONG MING reads 45 d. Nothing to choose or put back: your choice of SHANDONG TENGDA on N24S16M stays as it is.",
  },
  {
    version: "1.11.0",
    // Set to the ship date, and re-derive every item and figure named here
    // (BN1665G's and KITST1230S's gaps, the Overview count) from that
    // evening's capture with `stage-check gap`: run-outs move every day,
    // BN1665G's has probably passed, and Allied are entering Promised Dates.
    // (Stage 10 has not shipped; versions follow ship order, so Stage 12 is
    // 1.11.)
    date: "2026-10-14",
    stage: "Stage 12: Stock gaps on screen",
    title: "All screens: see if stock runs out before the next delivery",
    summary: "See when free stock runs out before the next PO lands, and by about how much: a Stock gap tile on each item, a Gap before delivery column and an Overview tile. POs with no Promised Date are estimated; overdue ones aren't counted.",
    numbersChanged: false,
    changes: [
      "You asked us to \"show what gaps might exist between current stock levels, current demand, and incoming stock\". This version does. A gap is the stretch of time between free stock running out and the next delivery that brings it back: the days you would be short, and by about how much.",
      "How it is worked out: free stock today, used up at the weekly demand rate cover already uses, plus each purchase order on its expected date. That date is the Promised Date you enter on the PO in MYOB. A PO without one is placed on an estimate (the PO date plus that supplier's lead time), labelled as an estimate wherever it shows, so enter Promised Dates to replace them. A PO that is overdue, or late against its estimate, is not counted as arriving at all: we don't know when it will come, so a gap that is waiting on one shows its start and an end of \"unknown\".",
      "On an item page, a new Stock gap tile: for example \"27 Oct → 10 Dec\" in red with \"~1,056 short · estimate\", or \"From today\" with \"end unknown (PO 00022886 overdue)\". Otherwise it reads \"None before next delivery\" (with \"tight\" when the delivery lands less than two weeks before stock would run out), \"Nothing on order\", \"No demand\", or, for a kit made here, \"Follows its components\".",
      "Above Purchasing suggestion, a Stock outlook (today) panel draws free stock week by week to the next deliveries: the gap in red, each delivery as a marker (solid when promised, hollow when estimated). Overdue and late POs are listed beside it, not placed on it. Under it, one sentence in plain words, for example: \"Free stock (323) runs out about 27 Oct at 166.4 a week. The next delivery, 2,000 on PO 00023070 (HANOVA INTERNATIONAL LTD), is estimated for 10 Dec (raised 12 Aug + 120 days), about 6.3 weeks and ~1,056 units short.\" It also says when the measured lead time would bring that PO, that Cover incl. on order counts it as already here, and when an order placed today would land.",
      "On Inventory, a Gap before delivery column after Cover incl. on order (\"6.3w from 27 Oct\", \"from today, end unknown\", \"tight\", or — when there is none). Click it to sort, soonest first. Two new filters: Runs out before next delivery, and Incoming overdue or late. Opening an item's detail shows the same sentence.",
      "The Overview gains a tile, Runs out before next delivery, with the count; click it for the list.",
      "On Purchasing (By item), the same Gap before delivery column, sortable, and the sentence in each item's detail.",
      "Export this list (Inventory) gains eight columns at the end: Next delivery date, Next delivery qty, ETA basis, Gap start, Gap end, Gap days, Units short and Overdue qty. The existing columns are unchanged and in the same order. The order sheets are unchanged.",
      "Today only: at a past date these show \"—\" or \"today only\", because MYOB keeps no history of POs or their dates.",
    ],
    numbers: "None. A gap is a new reading of figures that already exist: suggested quantities, risk, cover, minimums, the Order list and the order sheets are exactly as before, and a gap adds no risk points.",
    check: "Open BN1665G: the Stock gap tile reads 27 Oct → 10 Dec, ~1,056 short · estimate, and the Stock outlook sentence matches it. Open KITST1230S: From today, end unknown (PO 00022886 overdue). On the Overview, click Runs out before next delivery: Inventory opens filtered to the same number of items. On Purchasing (By item), click Gap before delivery: the soonest run-outs come first.",
  },
  {
    version: "1.10.0",
    // Set to the ship date. Nothing here names a live figure, so there is
    // nothing to re-derive. (Stage 10, the daily PO record, has not shipped;
    // versions follow ship order, so Stage 11 is 1.10.)
    date: "2026-10-14",
    stage: "Stage 11: Stock gaps (groundwork)",
    title: "Behind the scenes: groundwork for stock gaps",
    summary: "We laid the groundwork for showing stock gaps. Nothing on screen changes: suggested quantities, risk, cover, the Order list and the exports stay exactly as they were.",
    numbersChanged: false,
    visible: false,
    changes: [
      "Groundwork for stock gaps; nothing on screen changes.",
    ],
    numbers: "None. Nothing you see changes: suggested quantities, risk, cover, the Order list and the exports are exactly as before.",
    check: "Nothing to check on screen. The footer reads Version 1.10.",
  },
  {
    version: "1.9.0",
    // Set to the ship date, and re-derive every PO named here (dates, days
    // overdue or late, which POs have a Promised Date) from that evening's
    // capture with `stage-check schedule`: the days move every day and
    // Allied are entering Promised Dates.
    date: "2026-10-14",
    stage: "Stage 9: Incoming POs with expected dates",
    title: "Item page: see when each incoming PO is expected",
    summary: "Each item now lists its incoming POs with an Expected date: the Promised Date you enter in MYOB, or a clearly marked estimate. Overdue and late POs come first. Data & Sync lists POs with no Promised Date: enter one in MYOB.",
    numbersChanged: false,
    changes: [
      "You asked whether an ETA on the purchase order could come through to the dashboard. It can: you'll enter it as the Promised Date on the PO in MYOB, and the dashboard picks it up at the next sync, within 6 hours. Until a PO has one, the dashboard estimates it, and says plainly that it is an estimate.",
      "On an item page, purchase orders now have their own panel, Incoming purchase orders: PO, supplier, the date it was raised, what is still to arrive, the Expected date, its basis and its status. The rows still add up to On order. Overdue and late POs are listed first, then the rest by date.",
      "Expected is the PO's Promised Date in MYOB (\"Promised in MYOB\"). Where there isn't one, it reads for example \"~10 Dec\" with \"ETA missing — estimated: raised 12 Aug + 120 days (HANOVA INTERNATIONAL LTD lead set by Allied)\": the PO date plus that supplier's lead time, your figure from the Suppliers page, or else the time their orders have actually taken (\"measured over 11 orders\"). Where your lead time and the measured one differ by more than two weeks, both dates are shown. A Promised Date earlier than the PO date is ignored, and the row says so.",
      "Status says \"Due in 19 days\", or, in red, \"Overdue 28 days: promised 15 Sep, nothing received\" when a promised date has passed and the stock hasn't arrived, or, in amber, \"Late against estimate by 13 days\" when an estimate has passed. An overdue PO stays on its date; it is never treated as if it had arrived. Under the table, on items with a promised PO: how Promised Dates have held up so far (a median of about 5 days late; 7 of 20 were more than 2 weeks late).",
      "The On order tile says what is next: \"next 1 Nov (promised)\", \"next ~10 Dec (est.)\" or \"1 PO overdue\". The same note, and a short list of the POs, appear when you open an item's detail on Inventory and on Purchasing.",
      "Open sale orders, in Commitments & incoming, now show the order date and the promised date in separate columns.",
      "On Data & Sync, Open purchase orders gains Expected, Basis and Status, and a line saying how many open POs have no Promised Date yet, for example \"13 of 16 open POs have no Promised Date — enter one in MYOB\". Those are marked No Promised Date, and a button shows only them: that is the list to work through in MYOB.",
      "One difference to know about: an expected date always uses the lead time of the supplier the PO was raised with. A lead time you set on an item itself is not used for it, because one PO arrives once, on one date. Purchasing still uses an item's own lead time for a new order, whichever supplier it goes to, as before.",
      "At a past date the panel is called Open purchase orders today and shows no expected dates: MYOB keeps no history of POs or their Promised Dates, so expected dates exist only for today.",
    ],
    numbers: "None. Expected dates feed no figure: On order, cover, suggested quantities, minimums, risk, the Order list and the order sheets are exactly as before.",
    check: "Open BP1675G: Incoming purchase orders shows PO 00023060 from HANOVA, 11,000 outstanding, Expected 1 Nov, Promised in MYOB, Due in 19 days; the total row = On order 11,000, and the On order tile says \"next 1 Nov (promised)\". On Data & Sync, Open purchase orders shows 00022886 (Tong Ming) as overdue since 15 Sep. Enter a Promised Date on one PO we agree on in MYOB: after the next sync (within 6 hours) its Expected date reads that date, marked Promised in MYOB.",
  },
  {
    version: "1.8.0",
    // Set to the ship date, and re-derive BN1665G's figures in `changes`
    // (suggested, minimum, its window and lead, Hanova's last cost) from
    // that evening's capture: they drift with every sync. The snapshot
    // pre_s8_<date> comes first (RELEASING.md, "Stage 8 deploy").
    date: "2026-10-14",
    stage: "Stage 8: Choose the supplier on the row",
    title: "Purchasing: choose the supplier right on the row",
    summary: "On By item, the Supplier column is now a dropdown of the suppliers on file, with lead times and last prices. Your pick is for this order only; the preferred supplier stays. The quantity doesn't change until you say it should.",
    numbersChanged: false,
    changes: [
      "On Purchasing (By item), you can now choose the supplier on the row, as you asked: the Supplier column is a dropdown of the suppliers on file for the item, preferred first, then MYOB primary, the supplier who has billed it most, the others tagged on the item page, and any you picked earlier. Each reads like \"HANOVA INTERNATIONAL LTD — preferred · 120 d · $0.42 last\": its role, lead time and what it last charged. It opens on the supplier the item is ordered from now. If you change it with the keyboard rather than the mouse, it asks you to confirm first.",
      "Choosing a different supplier is for this order only. It works exactly as Choose in Compare: the item moves to that supplier here, on By supplier and in the exported order sheets, and the Lead time and Est. cost columns show that supplier's figures. The preferred supplier doesn't change; you change that on the item page. As with any pick that differs from the preferred supplier, the row says \"your pick (preferred: HANOVA INTERNATIONAL LTD)\" with Use preferred and Keep buttons, and the item is listed under \"Earlier picks that differ from the preferred supplier\" until you press Keep.",
      "Choosing the preferred supplier again is the same as Use preferred: the pick is cleared, and a quantity you typed stays. For an item with no preferred supplier, choosing a supplier records it as Chosen, as Compare does.",
      "The order quantity doesn't change when you change the supplier, and a note at the bottom right says why. The suggestion is built on the item's usual supplier's lead time: for example \"Quantity stays 1,779. It is built from your minimum of 2,771, which was set from HANOVA INTERNATIONAL LTD's 120-day lead time over 6 months of use. Changing the supplier here doesn't change it.\" For a minimum you typed by hand it says so, and for an item with no minimum it names the usual supplier's lead time, or the lead time you set on the item itself, which applies whichever supplier it is ordered from. If you typed the quantity, it says the number you typed stays, and what the suggestion beside it is built on. Whether the quantity should follow the supplier you choose is one of our questions to you; until you say so, it doesn't.",
      "Split items aren't changed from the row: they read \"Split (2) — change in Compare\". An item with only one supplier on file shows that supplier and \"Add a supplier on the item page →\". An item you have ruled has no supplier reads \"No supplier (ruled)\".",
      "Why this quantity, under an item's detail, now names the lead time and minimum the quantity was actually built on, for example \"Your minimum (2,771, from HANOVA INTERNATIONAL LTD's 120 days) sets the lead-time stock.\" On a pick it also gives the picked supplier's own lead time. Before, it quoted the lead time of whichever supplier the line was on, even though the quantity wasn't built on it.",
      "Undo on a supplier you picked now keeps a quantity you typed: the item goes back to its usual supplier with your number, where before it went back to the suggested quantity.",
    ],
    numbers: "None. No suggested quantity, preferred supplier or total changes. Only the items you choose a different supplier for move, on this order only, exactly as choosing them in Compare always has.",
    check: "Open Purchasing (By item) and find an item we agree on. Its Supplier dropdown shows the preferred supplier. Choose another one: the note at the bottom right says the quantity stays the same and why; the row reads \"your pick (preferred: …)\" with Use preferred and Keep; By supplier shows the item under the new supplier with the same quantity. Choose the preferred supplier again: the pick is gone and the quantity is unchanged. Tell us which item you tried; we check the change log matches.",
  },
  {
    version: "1.7.0",
    // Set to the ship date. Nothing here depends on live figures: the check
    // below names no item, so there is nothing to re-derive.
    date: "2026-10-14",
    stage: "Stage 7: Purchasing sorting",
    title: "Purchasing: sort By item by any column",
    summary: "As you asked, click a column heading on By item to sort, as on Inventory; click again to reverse. Blanks always go last, and the sort stays when you reload or come back. Click \"back to highest risk first\" to reset it.",
    numbersChanged: false,
    changes: [
      "On Purchasing, the By item list now sorts the way Inventory does, as you asked. Click a column heading to sort by it; click it again to reverse. The column in use shows ▲ (lowest first) or ▼ (highest first), and a faint ↕ appears when you point at any other heading. Items with nothing to compare in that column, such as no demand (so no cover), no supplier or no lead time, always go to the bottom, whichever way you sort.",
      "The first click goes the most useful way. Item, Supplier, On hand, Free stock and both covers start lowest first (A first for Item and Supplier). Suggested, Order qty, Committed, On order, Weekly demand, Lead time and Est. cost start highest first. Every column that is also on Inventory starts the same way there. Items that tie are listed by item number.",
      "The line above the table says how the list is sorted, for example \"sorted by cover incl. on order, lowest first\". The list still opens highest risk first (the same risk score as Inventory), then by item number. There is no Risk column, so to go back to that order click \"back to highest risk first\" on that line.",
      "The sort is kept in the page address, for example …#/purchasing?sort=cover_incl&dir=asc. Reloading the page, a bookmark, or coming back to Purchasing with the Back button opens the list sorted the same way. Changing a quantity, taking an item off, or opening an item's detail keeps the sort too; only an item whose own figure changed moves, for example after a new quantity when sorted by Order qty or Est. cost.",
      "By supplier, the order sheet export and Inventory's sorting are unchanged. Inventory's filters and search are not on Purchasing yet; tell us if you want them.",
    ],
    numbers: "None. Sorting changes only the order of the rows: the same items, quantities and estimated total as before.",
    check: "Open Purchasing (By item). Click Cover incl. on order: the heading shows ▲, the line above the table reads \"sorted by cover incl. on order, lowest first\" and the shortest cover is at the top. Click it again: ▼, highest first. Click Supplier: A to Z, and the \"No known supplier\" items are at the bottom; click it again for Z to A, and they are still at the bottom. Reload the page: the same order. Click \"back to highest risk first\": the list is back as it opens. Sorting, reloading and going back never change the count or the total at the top.",
  },
  {
    version: "1.6.0",
    // Set to the ship date, and re-derive the BN1665G row in `check` from
    // that evening's capture: its figures drift with every sync. The
    // snapshot pre_s6_<date> comes first (RELEASING.md, "Stage 6 deploy").
    date: "2026-10-14",
    stage: "Stage 6: Purchasing by item",
    title: "Purchasing: new By item view of the order list",
    summary: "Purchasing now opens on By item: one row per item, with Suggested and Order qty beside On hand, Free stock, On order and both Cover columns. Change quantities here; By supplier is one click away for raising POs.",
    numbersChanged: false,
    changes: [
      "Purchasing now opens on the Order list by item, as you asked: one row per item, with the suggested quantity, the quantity on the order, and the item's current position beside it: on hand, committed, free stock, on order, weekly demand, cover excl. on order and cover incl. on order. The supplier, its lead time and the estimated cost are on the same row. Items most at risk come first (the same risk score as Inventory), then by item number.",
      "The top of the page says how many items are on the order, how many you have taken off, and the estimated cost: \"N items to order · M taken off · $X estimated\". The two counts add up to By supplier's \"items need an order\", and the cost is the total the order sheets add up to.",
      "The Supplier column says why the item is with that supplier: \"Hanova · preferred\" (set on the item page), \"· MYOB primary\", \"· from bills\" (the supplier who has billed it most) or \"· tagged\" (on the item page, not preferred). A supplier you picked earlier that isn't the preferred one reads \"Jiaxing · your pick (preferred: Hanova)\", with the same Use Hanova and Keep buttons as before. A split reads \"Split: Hanova 142 · Bremick 142\". Compare opens the same supplier comparison as before; for now that is where you choose a different supplier or split an item.",
      "Type in Order qty to change a quantity. It is saved exactly as on By supplier, shows there too, and is marked Edited. A split item's quantities are changed in Compare. An item below its minimum stock whose free stock plus what is already on order covers it shows 0, labelled \"covered by on order\". × takes an item off the order; Put back is in the Taken off list above the table, as before.",
      "Click an item code, or ▸, to open its detail under the row: the same panel as on Inventory, plus why this quantity, every supplier on file with its role, lead time and last cost, and a link to the full item page.",
      "By supplier stays one click away for raising POs: one card is still one purchase order. The order sheet export is unchanged. Start again, the kit note and the list of earlier picks work as before on both tabs.",
    ],
    numbers: "None. No figure on any page changes in this version. By item shows the same items, suppliers, quantities and total as By supplier.",
    check: "Open Purchasing: it opens on By item. Find BN1665G: suggested 1,779, on hand 333, committed 10, free stock 323, on order 2,000, 166.4 a week, cover excl. on order 1.9w, cover incl. on order 14w in red, lead time 120 d, supplier \"HANOVA INTERNATIONAL LTD · preferred\". Open By supplier: BN1665G is on the Hanova card with the same quantity, and the counts and total at the top agree. Type a new quantity for one item we agree on in By item and check it on By supplier, then tell us which item: we put it back exactly as it was. (Typing the suggested quantity back would leave it marked Edited and fixed at today's figure.)",
  },
  {
    version: "1.5.0",
    // Set to the ship date. Nothing visible changes apart from the past-date
    // note, so there is no live example to re-derive; only check that the
    // snapshot start date the note names still reads 21 Aug.
    date: "2026-10-14",
    stage: "Stage 5: Purchasing groundwork",
    title: "Purchasing: on a past date, see where the figures come from",
    summary: "Mostly groundwork: the Order list works exactly as before. Pick a past date and Purchasing now says whether Committed and On order come from that day's snapshot, or are understated because snapshots hadn't started.",
    numbersChanged: false,
    changes: [
      "Behind-the-scenes groundwork for the Order list by item, which comes in a later version. The Order list looks and works exactly as before: every quantity, supplier, button and total is unchanged, and so is the exported order sheet.",
      "One small visible change: when you pick a past date at the top of the page, the note on Purchasing now says where its figures come from, as the one on Inventory does. On a day with a stored daily snapshot, committed and on order are the figures recorded that day. On an earlier day they are understated, and the note says when the daily snapshots began.",
    ],
    numbers: "None. No figure on any page changes in this version.",
    check: "Open Purchasing: it is the same as before. Pick a past date, for example 24 Aug: the note at the top says committed and on order come from the snapshot stored that day. Pick 10 Aug: it says they are understated for that date and that daily snapshots began on 21 Aug.",
  },
  {
    version: "1.4.0",
    // Set to the ship date. Before shipping, run stage-check splits on that
    // evening's capture. If it finds no split items, keep `numbers` as it is:
    // no figure changes. If it finds any, replace its last sentence with how
    // many items are split and the header's before and after figures, and
    // send Allied the same before/after as a heads-up before the deploy.
    date: "2026-10-14",
    stage: "Stage 4: Order list total for split items",
    title: "Purchasing: order total counts split items in full",
    summary: "When you split an item between suppliers, the total at the top of the Order list now adds both parts, as the order sheets do, and shows one figure instead of a range. The kit note now counts kits, not lines.",
    numbersChanged: true,
    numbersShort: "Only the Order list total, for split items. FG250P was split on the day, so the range became one figure, about $2,100 to $2,500 higher.",
    changes: [
      "The total at the top of the Order list now counts a split item in full. When you split an item between suppliers, for example 142 from one and 142 from another, the total used to count only one of the two parts, and showed a range as if a choice were still to be made. It now adds the parts together, as the order sheets always have.",
      "The top of the Order list now shows a single figure, \"$X to order\", the same as the order sheets add up to.",
      "The note about kits now counts kits, not lines: \"2 kits are on order together with their own parts, or with a kit they go into\". A kit split between two suppliers used to count as two. The exported order sheet is unchanged and still says how many rows to check.",
    ],
    numbers: "Only the total at the top of the Order list, and only if you have split an item between suppliers; the kit count changes only where a kit marked as ordered with its parts has been split. Every line, every quantity, each supplier's subtotal, the suggestions and the exported sheet are unchanged. Example: an item split 142 / 142 at $1.00 each used to add $142 to each end of the total; it now adds $284. On your data there are no split items, so no figure changes; only the wording of the kit note does.",
    check: "Open Purchasing. If you have split an item, the figure at the top now equals the sum of the supplier totals below it. If the kit note shows, its number matches the kits marked in the list, each counted once.",
  },
  {
    version: "1.3.0",
    // Set to the ship date, and re-derive the live example from that
    // evening's capture: BN1665G's figures drift with every sync.
    date: "2026-10-14",
    stage: "Stage 3: Cover excl. / incl. on order",
    title: "Inventory: cover shown excl. and incl. on order",
    summary: "Cover now shows two ways: Cover excl. on order (free stock ÷ weekly demand, as before) and Cover incl. on order, which counts all stock on order as if it were here, even months away. It turns red below the item's lead time.",
    numbersChanged: false,
    changes: [
      "Cover is now shown two ways, as you asked. Cover excl. on order is the figure you already know: free stock ÷ weekly demand. Cover incl. on order also counts everything on order as if it had already arrived: (free stock + on order) ÷ weekly demand.",
      "On an item page, the Cover tile becomes two tiles, each with its working underneath (\"323 free ÷ 166.4/wk\"). Under Cover incl. on order is the lead time, in red as \"below 17.1w lead time\" when even counting what is on order the stock runs out before a new order could arrive.",
      "On Inventory, the Cover column is now called Cover excl. on order and keeps its red (under 2 weeks) and amber (under 4 weeks). A new Cover incl. on order column follows it: click it to sort lowest first. It is red only when it is below the item's lead time. The Incoming column is now called On order; it is the same figure.",
      "The tag that read cover_below_lead_time now reads Below lead time, and a new filter, Below lead time (even with on order), lists those items.",
      "Expanding a row on Inventory shows both covers, with the lead time beside the second. The row that read \"MYOB available (incl. on order)\" now reads \"Available (free stock + on order)\": it was always our own figure, not MYOB's.",
      "Cover incl. on order says nothing about when the stock arrives: a PO due in four months counts the same as one due tomorrow. So free-stock cover still decides what it decided before: the red and amber on the Cover excl. column, the low-cover risk points, the order of Reorder now and the Overview. Suggested orders are unchanged too: they count free stock and on order once each. Cover incl. on order is only ever compared with the lead time; below it the item is tagged Below lead time, which adds 30 risk points, as it did before.",
      "The weeks / months switch at the top of the page applies to both covers.",
      "Export this list gains one column at the end, Cover incl. on order (weeks). The existing columns are unchanged and in the same order.",
    ],
    numbers: "None. No existing figure changes; Cover incl. on order is a new figure. Example, BN1665G as at 13 Oct: Cover excl. on order 1.9w (323 free ÷ 166.4/wk), Cover incl. on order 14w (2,323 ÷ 166.4/wk), in red because Hanova's lead time is 17.1w. On the 26 Aug copy this version was tested on, the same item reads 8.5w and 26.5w (946 free and 2,946 ÷ 111.2/wk) against an 11.9w lead, so not red there.",
    check: "Open BN1665G: the two Cover tiles read 1.9w and 14w, and the second says below 17.1w lead time. On Inventory, choose the filter Below lead time (even with on order): every item listed carries the Below lead time tag. Click Cover incl. on order: lowest first.",
  },
  {
    version: "1.2.0",
    // The ship date, not the build date: historicalNotice reads it to say
    // which past days still carry the old On order. Set it on the day 1.2
    // deploys, with the figures below re-derived from that evening's capture.
    date: "2026-10-14",
    stage: "Stage 2: On order matches MYOB",
    title: "Inventory: On order now matches MYOB",
    summary: "POs that MYOB still shows as Open after they were billed and reversed no longer count as on order, so On order falls on six items and two suggested orders go up. Item pages list only POs with stock still to arrive.",
    numbersChanged: true,
    numbersShort: "On order falls on 6 items, e.g. WSBT450G 112,897 → 0, and suggested orders rise on 2 items.",
    changes: [
      "On order now matches MYOB. Some purchase orders MYOB still shows as Open are reversals of POs that were already billed, and until now we counted them as stock on order. They are no longer counted, so On order, and Available with it, drop on the six items listed below. Version 1.1 previewed exactly this change on Data & Sync as \"Proposed rule\".",
      "Suggested orders follow: SPW12G's suggestion goes up, and BN16110G gets one, because stock we thought was coming isn't. If you have typed a quantity on the Order list, it is kept.",
      "On an item page, Commitments & incoming lists only purchase orders with something still to arrive. Their column reads Outstanding (ordered minus received), and a total row underneath equals On order. Reversal documents no longer appear: BP1675G shows one PO, 00023060 for 11,000, instead of five. The list is no longer cut off at 20 rows.",
      "The Suppliers page and the Overview's region table count only real open POs: Hanova goes from 6 to 2 and Steelgal from 2 to 0. The open PO value doesn't change, because each reversal cancels out the PO it reverses.",
      "Kits that use these items may show fewer buildable including incoming.",
      "On Data & Sync, On order vs MYOB now lists only AFLSA390 and AFLSA490, which are known (a PO older than the data we hold).",
      "Past dates: days before this version that have a stored daily snapshot keep the On order recorded on the day, so they still include the reversals for these six items. History isn't rewritten. A page showing one of those days says so at the top. Earlier dates, with no snapshot, are already worked out under the new rule.",
    ],
    numbers: "As at 13 Oct, and re-checked on the day this version ships. On order (and Available): WSBT450G 112,897 → 0 (Available 115,237 → 2,340); WQ16806G 53,670 → 0 (56,063 → 2,393); BP1675G 34,600 → 11,000 (40,440 → 16,840); SPW12G 15,560 → 15,000 (17,495 → 16,935); BN16110G 5,285 → 2,000 (7,980 → 4,695); BP1690G 3,135 → 3,000 (3,775 → 3,640). Suggested order: SPW12G 3,004 → 3,564; BN16110G none → 1,305 (about NZ$673). BP1675G stays at none: its minimum of 6,648 is still covered. Overview: Suggested orders goes up by 1, and the region table's open POs fall by 6 in total (4 Hanova documents, 2 Steelgal), with the open PO value unchanged. Total on order across all items 1,077,370 → 883,223, and items with stock on order 92 → 90. On hand, committed, free stock, cover, risk and minimums don't change.",
    check: "In MYOB, WSBT450G shows 0 on order and BP1675G 11,000; the dashboard shows the same. Open BP1675G: Commitments & incoming shows one PO, 00023060, Outstanding 11,000, and the total row = On order 11,000. On Data & Sync, On order vs MYOB lists only AFLSA390 and AFLSA490.",
  },
  {
    version: "1.1.0",
    date: "2026-10-14",
    stage: "Stage 1: Safety checks",
    title: "Data & Sync: new checks of On order against MYOB",
    summary: "Data & Sync now lists every item where On order differs from MYOB's, and every PO MYOB shows as Open. The sync status at the bottom left turns amber if On order is below MYOB's. Changes to Lead time and Min stock are now logged.",
    numbersChanged: false,
    changes: [
      "Data & Sync has two new lists. \"On order vs MYOB\" shows every item where our On order differs from MYOB's, with a third figure, \"Proposed rule\", for what a coming update will show. \"Open purchase orders\" lists every PO MYOB shows as Open and says whether it is counted.",
      "Some POs MYOB still shows as Open are reversals of POs that were already billed. Today we count them as stock on order, so a few items show far more on order than is really coming. For example WSBT450G shows 112,897 on order where MYOB shows none. This version only lists them. The fix comes in a later update, announced before it ships.",
      "The sync status at the bottom left turns amber, with \"On order below MYOB\", if a sync finds an item whose On order is lower than MYOB's. That would mean stock that is coming isn't being shown. If it appears, check again after the next sync: a PO received while the sync was running can cause it once.",
      "Changes to lead times (on a supplier or an item) and to minimum stock are now recorded with the figure before and after. Nothing about how you make these changes is different.",
    ],
    numbers: "None. No figure on any page changes in this version.",
    check: "Open Data & Sync and scroll to On order vs MYOB. Each item's Proposed rule figure should match MYOB, apart from AFLSA390 and AFLSA490, which are marked as known (a PO older than the data we hold).",
  },
  {
    version: "1.0.0",
    date: "2026-10-14",
    stage: "Stage 0: Release plumbing",
    title: "All screens: see your version and What's new",
    summary: "The left-hand menu now shows your version and a What's new link to this list. If the dashboard is updated while it's open, a bar asks you to reload; until you do, that page won't save changes. It never reloads by itself.",
    numbersChanged: false,
    changes: [
      "The bottom of the left-hand menu now shows which version of the dashboard you are using, with a What's new link that opens this list.",
      "Every update from now on is listed here: its date, what changed, any figures that moved (with an example item), and how to check it.",
      "From this version on, if the dashboard is updated while you have it open, a bar appears across the top asking you to reload, and that page won't save changes until you do. It never reloads by itself, so nothing you are typing is lost.",
      "This once: please reload any dashboard page that was already open before this update. Pages opened earlier can't show the bar.",
    ],
    numbers: "None. No figure on any page changes in this version.",
    check: "Look at the bottom of the left-hand menu: it reads Version 1.0. Click What's new and this entry is at the top.",
  },
];

const main = document.getElementById("main");
const nav = document.getElementById("nav");
const syncDot = document.getElementById("sync-dot");
const syncChipText = document.getElementById("sync-chip-text");
// The sign-in screen (1.20) and the two forms it can show.
const gate = document.getElementById("gate");
const signInForm = document.getElementById("signin-form");
const passwordForm = document.getElementById("password-form");

/**
 * One glossary for the whole app. `short` powers hover tooltips on columns and
 * tags; `long` fills the help drawer and the Data & Sync definitions list, so
 * the wording can never drift between them.
 */
const TERMS = {
  kit_form: {
    label: "Sourced",
    short: "Whether Allied have ever actually bought this complete, or only ever made it here.",
    long: "Read from Allied's own purchase bills and nothing else. \"Made here\" means it has never been bought complete, so what it needs is a build sheet rather than a purchase order and it stays off the order list. \"Bought complete\" means it has appeared on a supplier's bill, so buying is a real option — and building may still be, which is why both costs are shown. MYOB's \"I buy this item\" checkbox is deliberately ignored: plenty of items carry it with no purchase behind it. Open an item to change it if the bills mislead.",
  },
  kit_available: {
    label: "Total available",
    short: "Complete kits on the shelf, plus how many more you could build from the parts' free stock.",
    long: "Two numbers added together: kits already made up and sitting on the shelf, and how many more the parts' free stock (on hand − committed, across all locations) would allow. Kits on the shelf get used first — whether the kit is sold on its own or goes into something bigger — so only what is left over pulls on parts. This total is never added up across products, because kits share parts: four of Allied's M12x40 kits draw on the same screws and nuts, so adding their buildable figures would count the same parts four times.",
  },
  build_vs_buy: {
    label: "Build vs buy",
    short: "What one unit costs made from parts, against what it costs bought complete.",
    long: "The parts cost is each component's average cost times how many go in. The two routes land within a few percent of each other and the cheaper one moves — a container landing on 25 August dropped the stainless parts cost by half and flipped four packs from cheaper-bought to cheaper-built in a day, so no verdict is stored and both figures are recomputed every time. Cost rarely settles it anyway: the buildable-now figure beside it is usually what decides, because the scarcest part sets the ceiling.",
  },
  free_stock: {
    label: "Free stock",
    short: "On hand minus committed — physical stock not already promised to a customer.",
    long: "On hand − committed. This is what cover, buildability and purchase suggestions use, so stock promised to a customer is never counted as if it were spare.",
  },
  myob_available: {
    label: 'MYOB "Available"',
    short: "MYOB's own figure — it already includes stock on order, so it counts stock that hasn't arrived.",
    long: "MYOB's item-master availability = on hand − committed + on order. Because it counts stock still on the water, the platform shows it as a fact but never uses it in analysis.",
  },
  committed: {
    label: "Committed",
    short: "Stock already promised to customers on open sales orders.",
    long: "Counted here from your own open sales orders, not read from MYOB — the two currently disagree on a handful of items, which the Divergence panel on Data & Sync lists and prices. Sorting by this shows what is most spoken for.",
  },
  incoming: {
    label: "On order",
    short: "Quantity still to arrive on open purchase orders (also called incoming).",
    long: "Also called incoming. Outstanding quantity on open purchase orders (ordered − received). A purchase order MYOB still shows as Open after it was billed and reversed is not counted, so this matches MYOB's own on-order figure. Subtracted once when suggesting an order.",
  },
  expected: {
    label: "Expected (when on order arrives)",
    short: "When a purchase order is expected: its Promised Date in MYOB, or an estimate where it has none.",
    long: "Worked out once per purchase order, never per line. Promised: the Promised Date on the PO in MYOB, when it is on or after the PO date (an earlier one is ignored and said so). Estimate (~date): where the PO has no Promised Date, the PO date plus that PO's supplier's lead time, Allied's figure on the Suppliers page or else the median measured from their orders; it is labelled \"ETA missing — estimated\", never as promised. A lead time set on an item is never used here: one purchase order arrives once. Overdue: the promised date has passed and stock is still to arrive. Late against estimate: the estimate has passed. No date: the supplier has no lead time at all. Nothing is calculated from these dates: On order, cover, suggestions and the Order list are exactly as they would be without them. Today only: MYOB keeps no history of Promised Dates, so at a past date the list shows today's open POs without dates. Enter a Promised Date on the PO in MYOB to replace an estimate; it is picked up by the next sync, within 6 hours.",
  },
  weekly_demand: {
    label: "Weekly demand",
    short: "Average units used per week — direct sales plus components consumed by builds.",
    long: "Units sold plus units used building other products, averaged per week over the period set at the top of the page (6 months by default) and up to the date set beside it. If an item did not move at all in that period but did earlier, we fall back to a longer period so it still gets a rate — those items are tagged \"slow mover\".",
  },
  cover: {
    label: "Cover excl. on order",
    short: "How long the free stock lasts at the current demand rate — in weeks, or months once there is a month or more of it. Stock on order is not counted.",
    long: "Free stock ÷ weekly demand. Stock on order is not counted, so this is how long the shelf lasts if nothing arrives; it is the cover the red and amber, the low-cover risk points, the order of Reorder now and the Overview work from. Suggested orders do not use a cover figure: they count free stock and on order once each. The toggle at the top of the page shows it in weeks or months (52 weeks to 12 months); the choice changes the label only, never the figure, and anything under a month is always shown in weeks so short cover is never rounded to zero months. Under 2 weeks is shown red, under 4 amber. Blank means no demand was recorded, so cover cannot be calculated.",
  },
  cover_incl: {
    label: "Cover incl. on order",
    short: "How long free stock plus everything on order lasts at the current demand rate. Red when it is below the lead time.",
    long: "Available (free stock + on order) ÷ weekly demand. Cover incl. on order counts everything on order as if it were already here; it says nothing about when it arrives, so a PO due in four months counts the same as one due tomorrow. That is why it is only ever compared with the lead time: below it, even counting everything on order, stock runs out before a new order could arrive, and the item is tagged Below lead time, which adds 30 points to its risk score. Nothing else is decided on it. The weeks / months toggle applies to it as to Cover excl. on order. Blank means no demand was recorded.",
  },
  gap: {
    label: "Gap before delivery",
    short: "When free stock runs out before the next delivery that brings it back, and for how long. Today only.",
    long: "Free stock today, used up at the weekly demand rate cover uses, plus each purchase order on its expected date: the Promised Date in MYOB, or where a PO has none an estimate (its PO date plus that supplier's lead time), always labelled as an estimate. The gap starts the day free stock would run out and ends on the delivery that brings it back above zero; it shows how long (in weeks), from when, and about how many units short at the worst point. A PO that is overdue, or late against its estimate, is never counted as arriving, so a gap waiting on one has an unknown end. Tight: no gap, but the next delivery lands less than two weeks before free stock would run out. Nothing is calculated from it: risk, suggested orders and both cover figures are as they would be without it. Cover incl. on order, by contrast, counts every PO as if it were already here, however far off. Today only: MYOB keeps no history of POs or their dates.",
  },
  risk: {
    label: "Risk score",
    short: "0–100 priority score. Click any item to see exactly which factors produced it.",
    long: "Adds points for low cover, being below its minimum stock level, how many finished products depend on the item, data-quality problems and weekly consumption value. Every contributing factor and its points are listed on the item page.",
  },
  min_stock: {
    label: "Minimum stock",
    short: "The least to keep on the shelf: average monthly consumption × lead time in months. Set under Purchasing › Minimum stock review.",
    long: "Allied's own minimum per item, and the only one the dashboard acts on — MYOB's minimum level is shown for reference but drives nothing. The rule is average monthly consumption over a chosen window (6, 12 or 18 months) × lead time in months: the stock needed to see out the wait for a replacement. Lead time is the figure Allied set on the item, else the one set on the supplier, else the median measured from their orders; it can be typed on the review page per item or for a whole filtered view, and a minimum set from a window is re-derived whenever it changes. Consumption counts direct sales and units used building other products, the same measure as weekly demand. Each item is set from one of the three windows or typed in by hand on the Minimum stock review page, and the figure stays put until it is applied again, so it can always be explained. Free stock below it raises the Below min tag, adds to the risk score, and puts the item on the order list; the order quantity then aims for the minimum plus the target cover.",
  },
  used_in: {
    label: "Used in",
    short: "How many finished products need this item, counting sub-assemblies.",
    long: "Counts products that depend on this item at any depth — a bolt inside a pack inside a dressing set counts for all of them.",
  },
  excess: {
    label: "Excess stock",
    short: "The value of stock you are holding beyond about six months of cover.",
    long: "Anything on the shelf beyond 26 weeks (about six months) of cover, valued at average cost. It only counts when the item genuinely sells and the excess is worth at least $250, so small overages are not flagged as problems. Where shortage risk asks what to order sooner, this asks what to stop ordering.",
  },
  potential: {
    label: "Potential pack pull",
    short: "Extra units this item would need if the packs that sold were rebuilt. Deliberately left out of every total.",
    long: "Packs and kits often sell out of finished stock built months ago. When a pack sells more than was built or bought in the same period, the shortfall came from that older stock — and replacing it would pull this component all over again. MYOB has recorded no movement for that, so the figure is an inference, shown on its own and never added to demand, cover, purchase suggestions or the risk score. Example: a pack sells 800, only 80 were built and none bought, so 720 packs were never replaced; at 2 of this item per pack, that is 1,440 units of demand nobody can see in the sales figures.",
  },
  supplier_source: {
    label: "Supplier source",
    short: "Whether the supplier was set by Allied, taken from MYOB, or inferred from purchase history.",
    long: "Allied-set (a preferred supplier recorded on the item) wins, then MYOB's primary supplier field, then the supplier who has billed the item most. About two thirds of items carry a supplier in MYOB itself; the rest are inferred from purchase history until someone records one.",
  },
  region: {
    label: "Region",
    short: "Platform label for where a supplier is — auto from their MYOB address country, or set by Allied.",
    long: "NZ / Australia / China / Overseas — other. Derived automatically from the supplier's MYOB address country and overridable on the Suppliers page. Marked ·auto when it came from the address rather than a person.",
  },
  bom_source: {
    label: "Recipe source",
    short: "Where each line of a product's recipe comes from: MYOB's recipe, Allied, or the builds MYOB recorded.",
    long: "MYOB's own recipe (its Bill of Materials: the items on MYOB's Auto-Build list) comes first. A line Allied enter on Products & BOM replaces MYOB's quantity for that part, or adds a part. Lines seen in the builds MYOB recorded are labelled \"Seen in N builds\": they are the whole recipe for a kit MYOB has no recipe for. For an item MYOB has a recipe for, a part some builds used that MYOB's recipe doesn't list is shown faded, \"Not counted · seen in N builds\", and is left out of buildable, Build each, Used in and the potential pack pull (the part's own demand still includes the builds that used it). Where an Allied line replaces one seen in builds, the quantity the builds showed stays visible, so disagreements are not hidden.",
  },
  buildable: {
    label: "Buildable now",
    short: "How many units could be made from free component stock.",
    long: "Two answers where a product contains sub-assemblies: from stock as it sits, and including building those sub-assemblies first. Neither counts stock still on order — the item page shows that as a separate \"once everything on order lands\" figure, so the two are never confused.",
  },
};

/*
 * Tag wording is written for the people reading it, not for the code that sets
 * it: say what is true of the item, then what it means for them. Anything that
 * needs a second clause to explain a threshold belongs in the help drawer, not
 * in a tooltip.
 */
const FLAG_HELP = {
  below_min: "There is less free stock than the minimum stock level set for this item under Purchasing › Minimum stock review.",
  negative_stock: "MYOB shows less than zero on the shelf, which cannot be true. Usually movements were entered out of order, or something was counted twice — worth checking before trusting any other figure for this item.",
  stock_no_cost: "There is stock on the shelf but MYOB has no cost for it, so this item's stock value shows as nothing. Whatever it is really worth is missing from every total.",
  inactive_with_stock: "Marked inactive in MYOB, but there is still stock on the shelf. Either it should be active again, or the stock needs using up or writing off.",
  no_supplier: "This item is being used, but nobody is recorded as supplying it — not in MYOB, not here, and it has never appeared on a bill. There is no one to order it from.",
  slow_mover: "Still selling, just not lately. Nothing has gone out recently, but it did move within the period you are looking at, so its rate is spread over that longer stretch rather than reading as nothing at all.",
  dead_stock: "There is stock on the shelf and none of it has moved in 12 months — not sold, not used building anything. Money sitting still. If you look back further than a year, anything that did move in that longer period counts as a slow mover instead.",
  understated_demand: "Packs holding this item sold without being rebuilt, so the demand and cover figures shown for it are lower than the real usage. Open the item to see which packs and how many units.",
  min_above_demand: "The minimum stock level set for this item is far higher than its current demand justifies, so it is being suggested for reorder while it already has too much on the shelf. Usually a figure set by hand, or from a window when it was selling faster. The minimum is what needs looking at, not the stock.",
  cover_below_lead_time: "Even counting everything on order, stock runs out before a new order could arrive.",
  kit_double_order: "This item and something it is made of are both on the order list. That can be right when Allied genuinely buy both, but it is also how one requirement gets bought twice. Needs a decision.",
};

const FLAG_LABELS = {
  below_min: ["Below min", "fail"],
  negative_stock: ["Negative stock", "fail"],
  stock_no_cost: ["No cost in MYOB", "warn"],
  inactive_with_stock: ["Inactive, still has stock", "warn"],
  no_supplier: ["No supplier", "warn"],
  slow_mover: ["Slow mover", "idle"],
  dead_stock: ["Dead stock", "fail"],
  understated_demand: ["Demand understated", "brand"],
  min_above_demand: ["Min stock too high", "warn"],
  kit_double_order: ["Kit + parts both ordered", "warn"],
  cover_below_lead_time: ["Below lead time", "fail"],
};

/*
 * Facet menu values, fetched once. Declared here rather than beside
 * loadFacetMenus() at the foot of the file: `let` bindings are hoisted but not
 * initialised, and the menus load during the first render, so a late
 * declaration put this in the temporal dead zone and the menus silently came
 * back empty.
 */
let facetCache = null;

const invState = {
  q: "", filter: "all", region: "", sort: "risk", dir: "", page: 1,
  // A location's uid (1.21): only items linked to it, with their quantity there.
  location: "",
  // Independent facets. Kept as separate fields, never combined into one
  // compound category — Allied already do that by hand in MYOB and the whole
  // point of P4 is to stop them having to.
  productType: "", productFinish: "", tag: "",
};

/** One-click answers to the questions staff actually ask. */
const INVENTORY_PRESETS = [
  { id: "attention", label: "Needs attention", state: { filter: "attention", sort: "risk", dir: "desc" } },
  { id: "reorder", label: "Reorder now", state: { filter: "suggested", sort: "cover", dir: "asc" } },
  { id: "slow", label: "Slow movers", state: { filter: "slow_mover", sort: "value", dir: "desc" } },
  { id: "dead", label: "Dead stock", state: { filter: "dead_stock", sort: "value", dir: "desc" } },
  { id: "committed", label: "Most committed", state: { filter: "committed", sort: "committed", dir: "desc" } },
  { id: "china", label: "From China", state: { region: "China", sort: "value", dir: "desc" } },
  // Allied's two (1.15): every item without a minimum stock above 0, and the rest.
  { id: "min_zero", label: "Min stock 0", state: { filter: "min_zero" },
    title: "Every item whose minimum stock is 0 or not set (shown as — in the Min stock column)" },
  { id: "min_set", label: "Min stock above 0", state: { filter: "min_set" },
    title: "Every item with a minimum stock above 0: all items except Min stock 0" },
];

/** The quick view buttons, shared by Inventory and Purchasing By item (1.15). */
function presetButtonsHtml(attr) {
  return INVENTORY_PRESETS.map(
    (p) => `<button class="chip-btn" ${attr}="${p.id}"${p.title ? ` title="${esc(p.title)}"` : ""}>${esc(p.label)}</button>`,
  ).join("");
}

/** The supplier region choices, shared by Inventory and Purchasing By item (1.15). */
const INVENTORY_REGIONS = [
  ["", "All regions"],
  ["NZ", "Region: NZ"],
  ["Australia", "Region: Australia"],
  ["China", "Region: China"],
  ["Overseas — other", "Region: Overseas — other"],
  ["none", "Region: unlabelled"],
];

const INVENTORY_FILTERS = [
  ["all", "All items"],
  ["attention", "Needs attention"],
  ["suggested", "Suggested orders"],
  ["below_min", "Below min stock"],
  ["min_zero", "Min stock 0 or not set"],
  ["min_set", "Min stock above 0"],
  ["cover_lt2", "Cover under 2 weeks"],
  ["low_cover", "Cover under 4 weeks (about a month)"],
  ["below_lead", "Below lead time (even with on order)"],
  ["gap", "Runs out before next delivery"],
  ["incoming_overdue", "Incoming overdue or late"],
  ["excess", "Excess stock"],
  ["slow_mover", "Slow movers (still selling, just slowly)"],
  ["dead_stock", "Dead stock (nothing in 12 months or more)"],
  ["committed", "Has committed stock"],
  ["components", "Used in assemblies"],
  ["parents", "Assembled products"],
  ["understated", "Demand understated by packs"],
  ["kit_double_order", "Kit + parts both ordered"],
  ["min_above_demand", "Min stock too high"],
  ["negative", "Negative stock"],
  ["stock_no_cost", "Stock with no cost"],
  ["no_supplier", "No supplier set"],
  ["inactive_stock", "Inactive with stock"],
  // The location checks (1.21, plan A2.5): MYOB's location figures.
  ["default_empty", "Default location empty, stock elsewhere"],
  ["no_default", "Stock but no default location"],
  ["negative_location", "Below zero at a location"],
];

/** The two minimum stock filters (1.15): a server before 1.15 lists everything for them. */
const MIN_ZERO_FILTERS = new Set(["min_zero", "min_set"]);

/** The filters that read today's PO schedule (1.11): empty at a past date. */
const GAP_FILTERS = new Set(["gap", "incoming_overdue"]);

const INVENTORY_SORTS = [
  ["risk", "Risk"],
  ["cover", "Cover excl. on order"],
  ["cover_incl", "Cover incl. on order"],
  ["gap", "Gap before delivery"],
  ["weekly", "Weekly demand"],
  ["committed", "Committed"],
  ["on_hand", "On hand"],
  ["available", "Free stock"],
  ["min_level", "Minimum stock"],
  ["incoming", "On order"],
  ["value", "Stock value"],
  ["excess", "Excess value"],
  ["potential", "Potential pack pull"],
  ["used_in", "Used in most products"],
  ["number", "Item number"],
  ["name", "Item name"],
];
/* ================= P7: kits and parts =================
 *
 * One item, two forms. A bolt pack is either bought complete or made here from
 * a bolt, a nut and two washers.
 *
 * There is no Kits page. An earlier version had one, and it listed the same 513
 * items as Products & BOM using the same buildable-now formula — so its two
 * useful columns moved there and the page went. What is left lives where the
 * question is actually asked: on the item, and on the product it belongs to.
 */
const KIT_FORM_LABEL = {
  made_here:   ["Made here", "ok"],
  buy_allowed: ["Bought complete", "brand"],
};

/** The two forms an item page offers, each with the line that says what it means. */
const KIT_FORM_CHOICES = [
  ["made_here", "Made here", "Built from parts. No purchase order is raised for it."],
  ["buy_allowed", "Bought complete", "A supplier sells it ready-made."],
];

function withheldReason(reason) {
  return {
    never_bought: "Allied have never bought this complete, so there is no purchase price to put on it — the quantity is reported as something to build instead",
  }[reason] ?? reason;
}

/*
 * Minimum stock review state. Declared up here with the other page state for
 * the same reason as facetCache above: the router runs at boot, before the
 * review code at the foot of the file has been reached.
 */
const MIN_WINDOWS = [6, 12, 18];

const minState = {
  window: Number(localStorage.getItem("afMinWindow")) || 12,
  q: "", productType: "", productFinish: "", region: "", tag: "",
  status: "all", sort: "burn", dir: "", page: 1,
};
if (!MIN_WINDOWS.includes(minState.window)) minState.window = 12;

/*
 * The one status filter on the review, shown as clickable count chips rather
 * than a dropdown: each chip both reports how many items are in that state
 * and narrows the list to them. An earlier version had a dropdown as well,
 * duplicating the chips with wordier labels, and the pairing read as two
 * different filters. Labels here feed the view summary and the bulk button.
 */
const MIN_STATUS_OPTIONS = [
  ["all", "all"],
  ["unset", "no minimum yet"],
  ["window", "minimum from a window"],
  ["manual", "minimum set by hand"],
  ["drift", "minimum out of date"],
  ["nolead", "no lead time"],
  ["stale", "minimum set, but not moving"],
];

/*
 * The Order list's view state (1.6). Declared up here, not with the Order
 * list code, because route() runs while this module is still loading: a
 * page opened on #/purchasing reaches renderPurchasing before a `let` further
 * down would exist.
 *   orderListView  which view is on screen: "items" (By item, the default) or
 *                  "suppliers" (By supplier). Every write redraws that one.
 *   orderItemOpen  By item drill-downs left open, re-opened after a redraw.
 *   orderItemRows  By item's rows on screen, by item uid.
 *   orderItemDetails  /items/:uid for a drill-down, by its URL, which carries
 *                  the as-at date and window, so changing either never shows
 *                  another date's figures.
 *   orderSort      By item's sort (1.7): a PURCHASING_SORTS key, and "asc",
 *                  "desc" or "" for that column's own first-click direction.
 *                  Read from the address by route(), as Inventory's is.
 */
let orderListView = "items";
const orderSort = { sort: "risk", dir: "" };
/*
 * By item's filter (1.15): Inventory's search, filter, region and facets, in
 * the address beside the sort. orderMatch is the server's answer for it
 * (/items/match): { url, uids: Set, total, filter } or { url, error }, null
 * when nothing is chosen. orderMatchSeq drops an answer a later choice has
 * overtaken.
 */
const orderFilter = { ...ORDER_FILTER_DEFAULTS };
let orderMatch = null;
let orderMatchSeq = 0;
const orderItemOpen = new Set();
let orderItemRows = new Map();
const orderItemDetails = new Map();
const prodState = { q: "", page: 1 };
// The AutoBuild page (1.22): search, the extra kinds ticked, and the column it is sorted by.
const abState = { q: "", include: [], sort: "item", dir: "asc" };
let abData = null;
let abSeq = 0;
const supState = { q: "" };

const REGION_TONE = { NZ: "ok", Australia: "warn", China: "brand" };

/** Supplier region chip. Region labels are platform data (auto from the MYOB
 * address country, or set by Allied staff), never MYOB fields. */
function regionChip(region, source) {
  if (!region) return "";
  const tone = REGION_TONE[region] ?? "idle";
  const title = source === "user" ? "Region set by Allied staff" : "Region derived from MYOB address country";
  const mark = source === "user" ? "" : " ·auto";
  return `<span class="badge ${tone}" title="${title}">${esc(region)}${mark}</span>`;
}
let syncPollTimer = null;

/*
 * Who is signed in (1.20). Declared up here with the other page state for the
 * same reason as facetCache above: route() and pollSyncChip() are called while
 * this module is still loading, and both look at `session` before anything
 * else.
 *   session      the body of GET /api/session while the page is open: the
 *                person, what their login includes (`can`) and their idle
 *                limit. Null until the server has said who is signed in, and
 *                again from the moment it says nobody is. While it is null
 *                nothing is drawn and nothing is asked of the server.
 *   csrfToken    sent with every write; the server ties it to this one
 *                session. Kept apart from `session` because an admin made to
 *                choose a password writes before the page is opened.
 *   gateShows    which part of the sign-in screen is up: "wait", "signin",
 *                "password" or "message"; "" when the page itself shows.
 *   signInKind   the form on the sign-in screen: "staff" (name and code) or
 *                "admin" (email and password).
 *   activity     the idle clock: when this tab last saw the person move
 *                (lastInputAt), when another tab last did (lastSharedAt), when
 *                that was last passed to the other tabs (lastStoredAt), when
 *                the status poll last got word to the server that someone was
 *                here (lastPollAt), and the one-second check (timer). Also
 *                what afSessionChange held when this tab asked who is signed
 *                in (changeSeen): the idle check goes by it to tell a page
 *                that slept through a change of person (checkIdle).
 */
let session = null;
let csrfToken = "";
let gateShows = "wait";
let signInKind = "staff";
const activity = { lastInputAt: 0, lastSharedAt: 0, lastStoredAt: 0, lastPollAt: 0, timer: null, changeSeen: null };

/** Whether the signed-in person's login includes a permission. Nobody signed in: no. */
function userCan(permission) {
  return session?.can?.[permission] === true;
}

/* ---------- helpers ---------- */

function esc(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function qty(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  return Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function money(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  return Number(v).toLocaleString(undefined, {
    style: "currency",
    currency: "NZD",
    maximumFractionDigits: 0,
  });
}

/** Unit prices need cents (and sub-cent for fasteners) — money() rounds to
 * whole dollars, which makes $0.35 and $1.22 both unreadable. */
function price(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  return n.toLocaleString(undefined, {
    style: "currency",
    currency: "NZD",
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(n) < 1 ? 4 : 2,
  });
}

function dateFmt(v) {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
}

function ago(v) {
  if (!v) return "never";
  const mins = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function riskPill(score) {
  const cls = score >= 50 ? "risk-high" : score >= 25 ? "risk-med" : "risk-low";
  return `<span class="risk-pill ${cls}">${score}</span>`;
}

function flagChips(flags) {
  if (!flags?.length) return "";
  return `<span class="chips">${flags
    .map((f) => {
      const [label, tone] = FLAG_LABELS[f] ?? [f, "idle"];
      const help = FLAG_HELP[f];
      return `<span class="badge ${tone}${help ? " has-help" : ""}"${
        help ? ` title="${esc(help)}"` : ""
      }>${esc(label)}</span>`;
    })
    .join("")}</span>`;
}

/** Column header carrying its definition on hover. */
function th(termKey, label, cls = "") {
  const t = TERMS[termKey];
  if (!t) return `<th class="${cls}">${esc(label ?? termKey)}</th>`;
  return `<th class="${cls}"><span class="term" title="${esc(t.short)}">${esc(label ?? t.label)}</span></th>`;
}

/**
 * Sortable column header. Clicking sorts by that column; clicking the column
 * already in use flips the direction. The definition stays available on hover.
 */
function sortTh(sortKey, termKey, label, cls = "") {
  const t = TERMS[termKey];
  const active = invState.sort === sortKey;
  const dir = active ? currentDir() : null;
  const arrow = active ? (dir === "asc" ? "▲" : "▼") : "";
  // A gap sorts by the day it starts (1.11), so its directions read as dates.
  const [low, high] = sortKey === "gap" ? ["soonest first", "latest first"] : ["lowest first", "highest first"];
  const tip = `${t ? `${t.short} · ` : ""}Click to sort${active ? (dir === "asc" ? ` ${high}` : ` ${low}`) : ""}`;
  return `<th class="${cls} sortable${active ? " sorted" : ""}"
    data-sort="${sortKey}" title="${esc(tip)}"
    aria-sort="${active ? (dir === "asc" ? "ascending" : "descending") : "none"}"
    ><span class="th-inner">${esc(label ?? t?.label ?? sortKey)}<span class="sort-arrow">${arrow}</span></span></th>`;
}

/*
 * `basis` is "window" | "long" | "none". It used to be "90d" | "365d", and this
 * function was still testing for "365d" after P3 renamed them — so the note
 * telling the reader that a cover figure came from the wider look-back, rather
 * than from the period they had selected, silently stopped appearing.
 */
function coverFmt(cover, basis) {
  if (cover == null) return '<span class="muted">no demand</span>';
  const suffix =
    basis === "long"
      ? ` <span title="${esc(DEMAND_BASIS_LABEL.long)}">(longer look-back)</span>`
      : "";
  const label = coverLabel(cover);
  if (cover < 2) return `<span class="badge fail">${label}${suffix}</span>`;
  if (cover < 4) return `<span class="badge warn">${label}${suffix}</span>`;
  return `${label}${suffix}`;
}

/*
 * Cover incl. on order (1.3), for a table cell or a panel row.
 *
 * Deliberately NOT coloured like coverFmt. Counting a PO due in four months as
 * if it were on the shelf, 3 weeks of it is no comfort and 30 may be none: the
 * figure means something only against the lead time, so it turns red exactly
 * where the server set cover_below_lead_time and nowhere else. The browser
 * never compares the two itself. A server before 1.3 sends no figure at all,
 * which reads "—", not "no demand".
 */
function coverInclFmt(i) {
  if (!("coverWeeksInclOnOrder" in i)) return '<span class="muted">—</span>';
  const weeks = i.coverWeeksInclOnOrder ?? null;
  if (weeks == null) return '<span class="muted">no demand</span>';
  if (!i.coverBelowLeadTime) return coverLabel(weeks);
  const lead = i.leadTimeWeeks != null ? ` ${coverLabel(i.leadTimeWeeks)}` : "";
  return `<span class="badge fail" title="${esc(`Below the${lead} lead time, even counting everything on order`)}">${coverLabel(weeks)}</span>`;
}

/*
 * The Gap before delivery cell (1.11), Inventory's and By item's alike:
 * gapCell (gaps.js) words the server's gap, this only draws it. Red for a
 * gap (its length and start, then about how many short), amber "tight",
 * and "—" for everything else with what it is on hover. `present` is false
 * against a server before 1.10, which sends no gap fields; at a past date
 * the server sends them null and the hover says "today only".
 */
function gapCellHtml(gap, status, present = true, position = false) {
  const c = gapCell(gap, status, {
    historical: isHistorical(),
    present,
    position,
    qty,
    weeks: coverLabel,
    today: windowState.asAt,
  });
  const title = c.title ? ` title="${esc(c.title)}"` : "";
  if (c.tone === "warn") return `<span class="badge warn"${title}>${esc(c.text)}</span>`;
  if (c.tone !== "fail") return `<span class="muted"${title}>${esc(c.text)}</span>`;
  return `<span class="gap-text"${title}>${esc(c.text)}</span>${c.sub ? `<span class="gap-sub">${esc(c.sub)}</span>` : ""}`;
}

/*
 * Cover is computed in weeks — the demand rate is weekly, and every threshold
 * (2w red, 4w amber, the 8w target, the 26w excess line) is set in weeks — but
 * Allied think in months. The unit is a display preference only: nothing is
 * recalculated, weeks are converted at 52 to 12 months, and it survives "Reset
 * to default" because it is a way of reading the figures, not a change to them.
 * Thresholds and sorting still compare the underlying weeks, so a red badge is
 * red in either unit.
 *
 * Under a month is always shown in weeks, even in months mode. A third of
 * Allied's items sit under four weeks of cover, and a column of "0mo" and
 * "0.2mo" says nothing where "1.3w" and "3.5w" do.
 */
const COVER_UNITS = {
  weeks: { suffix: "w", word: "weeks", perWeek: 1 },
  months: { suffix: "mo", word: "months", perWeek: 12 / 52 },
};
let coverUnit = localStorage.getItem("afCoverUnit") === "months" ? "months" : "weeks";

/** The unit a given weeks figure is shown in: months only once there is a month of it. */
function coverUnitFor(weeks) {
  return coverUnit === "months" && weeks * COVER_UNITS.months.perWeek >= 1 ? "months" : "weeks";
}
/** A weeks-of-cover figure as a bare number in its display unit: 8 → "8" or "1.8". */
function coverValue(weeks) {
  return String(Number((weeks * COVER_UNITS[coverUnitFor(weeks)].perWeek).toFixed(1)));
}
/** Compact form for tables and badges: "3.5w" / "1.8mo". "—" when there is no figure. */
function coverLabel(weeks) {
  return weeks == null ? "—" : `${coverValue(weeks)}${COVER_UNITS[coverUnitFor(weeks)].suffix}`;
}
/** Spelled-out form for prose: "2 weeks" / "1.8 months". */
function coverWords(weeks) {
  return `${coverValue(weeks)} ${coverUnitWord(weeks)}`;
}
function coverUnitWord(weeks) {
  return COVER_UNITS[coverUnitFor(weeks)].word;
}

/** Said in words, because "window" and "long" mean nothing to a reader. */
const DEMAND_BASIS_LABEL = {
  window: "rate measured over the period selected above",
  long: "nothing sold in the selected period, so the rate comes from the wider look-back",
  none: "no sales or build usage recorded at all",
};

const MOVEMENT_KIND = {
  sale: ["Sale", "fail"],
  purchase: ["Purchase", "ok"],
  build: ["Build", "brand"],
  adjustment: ["Adjustment", "warn"],
};

/** 12 trailing months of direct + component demand as stacked bar columns. */
/**
 * Monthly demand bars, anchored to the selected as-at date rather than to
 * today. Anchored to today, a historical view drew empty months for time that
 * had not happened yet and cut off the months that actually held the data.
 */
function demandBarsHtml(monthlyDemand, barHeight = 100, monthCount = 12) {
  const months = [];
  const [ay, am] = windowState.asAt.split("-").map(Number);
  for (let m = monthCount - 1; m >= 0; m--) {
    const date = new Date(ay, am - 1, 1);
    date.setMonth(date.getMonth() - m, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const row = (monthlyDemand || []).find((r) => String(r.month).slice(0, 7) === key);
    months.push({
      label: date.toLocaleDateString(undefined, { month: "narrow" }),
      direct: Number(row?.direct ?? 0),
      component: Number(row?.component ?? 0),
    });
  }
  const max = Math.max(1, ...months.map((m) => m.direct + m.component));
  return months
    .map((m) => {
      const dh = Math.round((m.direct / max) * barHeight);
      const ch = Math.round((m.component / max) * barHeight);
      return `<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end">
        <div class="bar-col" title="Direct ${m.direct.toFixed(0)} · Component ${m.component.toFixed(0)}">
          <div class="seg-comp" style="height:${ch}px"></div>
          <div class="seg-direct" style="height:${dh}px"></div>
        </div>
        <div class="bar-label">${m.label}</div>
      </div>`;
    })
    .join("");
}

/* ---------- data access ---------- */

/*
 * The sign-in and password forms post what a person typed. A 401 to one of
 * these is the server saying "that doesn't match", so it stays with the form
 * that sent it instead of being read as "nobody is signed in".
 */
const TYPED_SECRET_POSTS = new Set(["POST /api/session", "POST /api/session/password"]);

/*
 * Every request the dashboard makes goes through here.
 *
 * A write says which version of the page sent it (1.0). The server refuses a
 * write whose `x-ui-version` differs from its own (409), which closes the
 * up-to-a-minute gap between a deploy and the next poll raising the banner.
 * Once the banner is up the write is not even sent: the server it would reach
 * may be older than 1.0 and have no such check.
 *
 * Who is asking is the browser's session cookie (1.20), so nothing here
 * carries a key. A write also sends `x-csrf-token`, which the server ties to
 * that one session: a tab still showing the previous person after Switch user
 * cannot save as the next one. The access key 1.19 kept in this browser
 * (afDashboardKey) is neither read nor removed: after a rollback to 1.19 it
 * is what lets the page back in.
 *
 * A refusal is thrown as an Error carrying the answer's `status` and `body`,
 * and a `kind` when it is about the session rather than the request:
 *   "sign_in"     nobody is signed in: the sign-in screen is already up.
 *   "old_server"  a server older than 1.20 answered: the banner is already up.
 *   "reload"      the session changed under this tab: the Reload message is up.
 *   "password"    a password must be chosen first: that form is up.
 * A 403 for a page or an action the login doesn't include, like every other
 * refusal, is thrown in the server's own words for the caller to show.
 */
async function fetchJson(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  const method = (options.method || "GET").toUpperCase();
  if (method !== "GET") {
    if (releaseState.banner) throw new Error(releaseState.banner.refusal);
    headers["x-ui-version"] = UI_VERSION;
    if (csrfToken) headers["x-csrf-token"] = csrfToken;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;

  const refusal = (message, kind = null) =>
    Object.assign(new Error(message), { status: res.status, body: data, kind });
  const unauthorised = TYPED_SECRET_POSTS.has(`${method} ${url}`) ? null : unauthorisedKind(res.status, data, url);
  if (unauthorised === "sign_in") {
    showSignIn(data.reason);
    throw refusal(data.error || "Please sign in.", unauthorised);
  }
  if (unauthorised === "old_server") {
    olderServerAnswered();
    throw refusal(releaseState.banner.refusal, unauthorised);
  }
  if (res.status === 409 && data.release) {
    // The server's text always says "updated"; after a rollback the banner
    // says "changed back", and the alert should not contradict it.
    checkRelease(data.release);
    throw refusal(releaseState.banner?.refusal ?? data.error);
  }
  if (res.status === 403 && data.reload) {
    // Someone else has signed in on this browser since the page was drawn.
    const message = data.error || "Your session has changed. Reload the page.";
    showGateMessage(message);
    throw refusal(message, "reload");
  }
  if (res.status === 403 && data.passwordChangeRequired) {
    showPasswordForm(true, session?.user);
    throw refusal(data.error || "Choose your password to carry on.", "password");
  }
  throw refusal(data.error || `Request failed (${res.status})`);
}

/* ---------- signing in and out (1.20) ---------- */

/*
 * What this browser remembers between visits. Storage can be switched off (a
 * private window, a locked-down PC): a read then comes back empty and a write
 * is dropped, and the page carries on without the convenience.
 */
function readStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Nothing to remember in a browser that keeps nothing.
  }
}

function forgetStored(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing was kept, so there is nothing to forget.
  }
}

/** Show one part of the sign-in screen; "" takes it down and shows the page. */
function showGate(part) {
  gateShows = part;
  gate.hidden = part === "";
  document.getElementById("gate-wait").hidden = part !== "wait";
  signInForm.hidden = part !== "signin";
  passwordForm.hidden = part !== "password";
  document.getElementById("gate-message").hidden = part !== "message";
}

/** Fill or clear the red line on one of the two forms. */
function setGateError(id, text) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.hidden = !text;
}

/*
 * A refusal as a sentence. A request that never reached the server throws the
 * browser's own TypeError, whose wording ("Failed to fetch") tells the person
 * reading it nothing.
 */
function plainMessage(err) {
  return err instanceof TypeError ? "Can't reach the dashboard. Check the connection and try again." : err.message;
}

/*
 * Take the page off the screen: nobody is signed in, or this tab can no
 * longer speak for whoever is.
 *
 * The access-key box it replaces left the page as it was behind a see-through
 * backdrop, with any open drawer still working on top of it. On a shared PC
 * that page is the last person's, so everything of theirs goes: the page
 * itself, the drawers, the modal and any message still showing. Nothing is
 * drawn again in this tab until a sign-in reloads it.
 *
 * Out of sight is not enough. Closing the drawer or the modal only hides it,
 * and a tab can sit at the sign-in screen without reloading (the server ended
 * the session, or an idle sign-out could not reach it). So what they last
 * held is emptied too, with the name in the sidebar, the status chip's
 * tooltip and anything typed into Change password: none of it is left in the
 * page for the next person at the PC to find.
 */
function lockPage() {
  session = null;
  // Out of sight before anything else: whatever goes wrong below, the page is no longer showing.
  document.body.classList.add("signed-out");
  stopIdleWatch();
  main.innerHTML = "";
  closeDrawer();
  closeModal();
  for (const id of ["modal-body", "side-drawer-body"]) document.getElementById(id).innerHTML = "";
  for (const id of ["modal-title", "side-drawer-title", "side-user-name", "session-note-text"])
    document.getElementById(id).textContent = "";
  document.getElementById("sync-chip").title = "";
  passwordForm.reset();
  if (helpDrawer) helpDrawer.hidden = true;
  document.querySelector(".toast")?.remove();
  document.getElementById("session-note").hidden = true;
}

/* Why the sign-in screen is showing, when the reason is worth saying. */
const SIGNED_OUT_NOTE = {
  idle: "Signed out after 15 minutes without activity.",
  expired: "Your sign-in ran out. Sign in again to carry on.",
  ended: "This login was signed out. Sign in again to carry on.",
};

/*
 * The sign-in screen. `reason` is the server's: "idle", "expired" or "ended"
 * for a session it ended, "none" when there was no session at all.
 *
 * Shown once. Every request still in flight when a session ends comes back
 * 401, and each would otherwise put the cursor back in the name box while
 * someone was typing their code.
 */
function showSignIn(reason) {
  if (gateShows === "signin") return;
  lockPage();
  csrfToken = "";
  // The next person must not open on the date the last one was looking at.
  forgetStored("afAsAt");
  // A tab that signed itself out for idleness has cleared the cookie, so the
  // server says "none" after the reload; the browser remembers why instead.
  const note = SIGNED_OUT_NOTE[reason] ?? (readStored("afSignOutNote") === "idle" ? SIGNED_OUT_NOTE.idle : "");
  const noteEl = document.getElementById("signin-note");
  noteEl.textContent = note;
  noteEl.hidden = !note;
  // Every time the form is shown it starts empty. Some browsers put back
  // what was in a form before a reload, and the last admin's email, or their
  // "30 days" tick, must not be waiting there for the next person.
  signInForm.reset();
  document.getElementById("signin-remember").checked = false;
  // It opens on the form last signed in with on this browser, so an admin at
  // their own desk is not sent to "Admin sign-in" first every time. Only the
  // word "staff" or "admin" is kept, never who it was.
  setSignInKind(readStored("afSignInKind"));
  showGate("signin");
  document.getElementById(signInKind === "admin" ? "signin-email" : "signin-name").focus();
}

function setSignInKind(kind) {
  signInKind = kind === "admin" ? "admin" : "staff";
  const admin = signInKind === "admin";
  document.getElementById("signin-staff").hidden = admin;
  document.getElementById("signin-admin").hidden = !admin;
  document.getElementById("signin-title").textContent = admin ? "Admin sign-in" : "Sign in";
  document.getElementById("signin-no-login").hidden = admin;
  document.getElementById("signin-kind").textContent = admin ? "Sign in with a name and code" : "Admin sign-in";
  setGateError("signin-error", "");
}

/*
 * Something a sign-in cannot fix, with a Reload button: the dashboard was
 * updated or changed back, another person signed in on this browser, or the
 * dashboard could not be reached. The page comes off the screen for all of
 * them: either there is no page yet, or it is no longer this tab's to show.
 */
function showGateMessage(text) {
  document.getElementById("gate-message-text").textContent = text;
  if (gateShows === "message") return;
  lockPage();
  showGate("message");
  document.getElementById("gate-reload").focus();
}

/*
 * "Choose your password". Forced when an admin signs in with a password
 * someone else set (a new login, a reset, or the one in the server settings):
 * the server answers nothing else until it is changed, so the form stands in
 * for the page and its way out is Switch user. From Change password in the
 * sidebar it is the same form over the open page, with Cancel.
 */
function showPasswordForm(forced, user) {
  if (gateShows === "password") return;
  if (forced) lockPage();
  passwordForm.reset();
  passwordForm.dataset.forced = forced ? "1" : "";
  document.getElementById("password-email").value = user?.email ?? "";
  document.getElementById("password-lede").textContent = forced
    ? "Your password was set for you. Choose your own before you carry on; only you should know it."
    : "Type the password you sign in with now, then the new one twice.";
  document.getElementById("password-leave").textContent = forced ? "Switch user" : "Cancel";
  setGateError("password-error", "");
  showGate("password");
  document.getElementById("password-current").focus();
}

/*
 * Why the server refused a sign-in or a new password, said where it belongs.
 *
 * A page that is out of date gets the message with a Reload button, not a
 * red line under the boxes: typing the code again would never work. So does a
 * 401 from a server older than 1.20. That one cannot be told from "that
 * doesn't match" by the answer itself, so the session route is asked: only an
 * older server answers it without `needsSignIn` (session.js).
 */
async function showFormRefusal(err, errorId) {
  // fetchJson has already put the Reload message up.
  if (gateShows === "message") return;
  if (err.body?.reload) return showGateMessage(err.message);
  if (releaseState.banner) return showGateMessage(releaseState.banner.text);
  if (err.status === 401 && (await serverIsOlder())) return showGateMessage(releaseState.banner.text);
  setGateError(errorId, plainMessage(err));
  // "Try again in N minutes" goes stale on a screen left open: take it down
  // once the wait is over.
  const wait = Number(err.body?.retryAfterSeconds);
  if (wait > 0) {
    const el = document.getElementById(errorId);
    const shown = el.textContent;
    setTimeout(() => {
      if (el.textContent === shown) setGateError(errorId, "");
    }, wait * 1000);
  }
}

/*
 * True when the server answering is older than 1.20; fetchJson raises the
 * banner as it finds out.
 *
 * Marked `x-idle`, like a status poll with nobody at the desk: this runs after
 * a refused sign-in, and must not count as activity for a session still on
 * this browser. After an idle sign-out the server never heard of, that
 * session is the last person's, and each mistyped code would otherwise keep
 * it alive.
 */
async function serverIsOlder() {
  try {
    await fetchJson("/api/session", { headers: { "x-idle": "1" } });
  } catch (err) {
    return err.kind === "old_server";
  }
  return false;
}

document.getElementById("gate-reload")?.addEventListener("click", () => location.reload());

document.getElementById("signin-kind")?.addEventListener("click", () => {
  setSignInKind(signInKind === "admin" ? "staff" : "admin");
  document.getElementById(signInKind === "admin" ? "signin-email" : "signin-name").focus();
});

// Only digits go in the code box. It shows dots, so a stray letter would
// otherwise be a wrong code nobody could see.
document.getElementById("signin-code")?.addEventListener("input", (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4);
});

// Enter in the first box moves on to the second while that one is empty,
// instead of sending half a sign-in.
for (const [first, second] of [["signin-name", "signin-code"], ["signin-email", "signin-password"]]) {
  document.getElementById(first)?.addEventListener("keydown", (e) => {
    const next = document.getElementById(second);
    if (e.key !== "Enter" || next.value) return;
    e.preventDefault();
    next.focus();
  });
}

signInForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const value = (id) => document.getElementById(id).value;
  const fields = {
    name: value("signin-name"),
    code: value("signin-code"),
    email: value("signin-email"),
    password: value("signin-password"),
  };
  const problem = signInProblem(signInKind, fields);
  if (problem) {
    setGateError("signin-error", problem.message);
    document.getElementById(`signin-${problem.field}`).focus();
    return;
  }
  // A page out of step with the dashboard would have its sign-in refused.
  if (releaseState.banner) {
    showGateMessage(releaseState.banner.text);
    return;
  }
  const button = document.getElementById("signin-submit");
  button.disabled = true;
  button.textContent = "Signing in…";
  setGateError("signin-error", "");
  try {
    const body = await fetchJson("/api/session", {
      method: "POST",
      body: JSON.stringify(
        signInKind === "admin"
          ? {
              kind: "admin",
              email: fields.email.trim(),
              password: fields.password,
              remember: document.getElementById("signin-remember").checked,
            }
          : { kind: "staff", name: fields.name.trim(), code: fields.code },
      ),
    });
    signedIn(body);
  } catch (err) {
    button.disabled = false;
    button.textContent = "Sign in";
    // A code or password that didn't match is typed again from scratch: it
    // shows only as dots, so there is nothing to correct. Any other refusal
    // (busy, no connection) keeps what was typed for another go.
    const secret = document.getElementById(signInKind === "admin" ? "signin-password" : "signin-code");
    if (err.status === 401) secret.value = "";
    await showFormRefusal(err, "signin-error");
    if (gateShows === "signin") secret.focus();
  }
});

passwordForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const current = document.getElementById("password-current").value;
  const next = document.getElementById("password-next").value;
  const repeat = document.getElementById("password-repeat").value;
  const problem = !current
    ? ["password-current", "Type your current password."]
    : next.length < 12
      ? ["password-next", "Use at least 12 characters for the new password."]
      : next !== repeat
        ? ["password-repeat", "The two new passwords don't match. Type the new one again."]
        : null;
  if (problem) {
    setGateError("password-error", problem[1]);
    document.getElementById(problem[0]).focus();
    return;
  }
  const forced = passwordForm.dataset.forced === "1";
  const button = document.getElementById("password-submit");
  button.disabled = true;
  setGateError("password-error", "");
  try {
    await fetchJson("/api/session/password", { method: "POST", body: JSON.stringify({ current, next }) });
  } catch (err) {
    button.disabled = false;
    await showFormRefusal(err, "password-error");
    return;
  }
  button.disabled = false;
  // Forced: the page was never opened, here or in any other tab, so all of
  // them start again now that the server will answer.
  if (forced) return sessionChanged();
  passwordForm.reset();
  showGate("");
  showToast("Your password is changed. Anywhere else this login was signed in has been signed out.");
});

document.getElementById("password-leave")?.addEventListener("click", (e) => {
  if (passwordForm.dataset.forced === "1") switchUser(e.currentTarget);
  else {
    passwordForm.reset();
    showGate("");
  }
});

document.getElementById("switch-user")?.addEventListener("click", (e) => switchUser(e.currentTarget));
document.getElementById("change-password")?.addEventListener("click", () => showPasswordForm(false, session?.user));
document.getElementById("session-note-close")?.addEventListener("click", () => {
  document.getElementById("session-note").hidden = true;
});

/*
 * A sign-in worked. The page is not drawn from here: this tab, and every
 * other tab open on the dashboard, starts again from nothing (sessionChanged),
 * so no figure, drawer or cached list from before can sit under the new name.
 *
 * On a shared PC the person signing in is often not the last one. Then the
 * view settings the last person left (the window, the cover unit, the
 * minimum review's window) go too. The same person signing back in keeps
 * them, and so does the first person to sign in on a browser that has no
 * record of anyone: that is everybody's first sign-in after sign-ins arrived,
 * and what the browser had saved until then is theirs.
 *
 * The address is not touched here. Whether this tab keeps it is decided
 * after the reload, by whose page the tab last showed (keepOwnAddress), not
 * by who last signed in on the browser: a link opened in a new tab is the
 * link of whoever signs in to open it.
 */
function signedIn(body) {
  const id = String(body?.user?.id ?? "");
  const last = readStored("afLastUser");
  if (last !== null && id !== last) {
    for (const key of ["afWindowMonths", "afCoverUnit", "afMinWindow"]) forgetStored(key);
  }
  writeStored("afLastUser", id);
  // Which form to open the sign-in screen on next time (showSignIn).
  writeStored("afSignInKind", signInKind);
  forgetStored("afSignOutNote");
  try {
    // Read once after the reload, to say what happened while they were away.
    sessionStorage.setItem("afJustSignedIn", "1");
    // Only this answer says how many wrong codes the sign-in just took off
    // the count; the page drawn after the reload is not told again.
    const forgiven = Math.floor(Number(body?.forgivenCodes));
    if (Number.isFinite(forgiven) && forgiven > 0) sessionStorage.setItem("afForgivenCodes", forgiven);
    else sessionStorage.removeItem("afForgivenCodes");
  } catch {
    // Without it the wrong-codes note is skipped; the Users page still shows the count.
  }
  sessionChanged();
}

/** The person on this browser changed: every tab reloads, this one first. */
function sessionChanged() {
  writeStored("afSessionChange", Date.now());
  location.reload();
}

/*
 * End the session on the server. True when this browser no longer holds one.
 *
 * Sent directly, not through fetchJson: the reload banner holds back every
 * other write, but a sign-out must always go (the server never refuses one
 * for coming from an older page). A 401 or 403 means the session this tab
 * knew is already over or has been replaced; the reload that follows shows
 * who, if anyone, is signed in now.
 *
 * Given up on after eight seconds. A PC just woken, or a connection that has
 * stalled, can leave a request unanswered for minutes, and whoever is waiting
 * on this (a person who pressed Switch user, or a page already locked for
 * idleness) needs an answer sooner than that. Giving up counts as "not
 * ended": the caller says so, or locks the page regardless.
 */
const SIGN_OUT_WAIT_MS = 8000;

async function endSession(reason) {
  const limit = new AbortController();
  const giveUp = setTimeout(() => limit.abort(), SIGN_OUT_WAIT_MS);
  try {
    const res = await fetch(`/api/session?reason=${reason}`, {
      method: "DELETE",
      headers: { "x-ui-version": UI_VERSION, ...(csrfToken ? { "x-csrf-token": csrfToken } : {}) },
      signal: limit.signal,
    });
    return res.ok || res.status === 401 || res.status === 403;
  } catch {
    return false;
  } finally {
    clearTimeout(giveUp);
  }
}

/** Switch user: sign this person out everywhere on this browser and go back to the sign-in screen. */
async function switchUser(button) {
  if (button) button.disabled = true;
  if (!(await endSession("switch"))) {
    if (button) button.disabled = false;
    sayStillSignedIn();
    return;
  }
  forgetStored("afAsAt");
  forgetStored("afSignOutNote");
  sessionChanged();
}

/*
 * Switch user could not reach the server. Said plainly, because someone
 * walking away from a shared PC must know they are still signed in, and said
 * in the page, not in a dialog. While a browser's own alert is up nothing
 * else in the page runs, the idle clock included: the answer can come eight
 * seconds after the press, to someone who has already left, and the page
 * would then stay on screen behind the dialog for as long as nobody pressed
 * OK. In the page, the idle sign-out still takes it down at the limit.
 *
 * With the page open it goes in the bar above it, ahead of a note still
 * showing there (wrong codes tried on this login), and the bar is brought
 * into view. On the forced Choose-your-password form there is no page, so it
 * is that form's red line. Change password from the sidebar puts the same
 * form over the open page, and the keyboard can still reach Switch user
 * behind it: then it is said in both, since the bar cannot be seen until the
 * form is closed. If the page was locked while the request was out, whatever
 * locked it has already said why, and nothing is added.
 */
function sayStillSignedIn() {
  const text = "You are still signed in: the dashboard couldn't be reached. Check the connection and try Switch user again.";
  if (gateShows === "password") setGateError("password-error", text);
  if (!session) return;
  const bar = document.getElementById("session-note");
  const line = document.getElementById("session-note-text");
  const showing = bar.hidden ? "" : line.textContent;
  if (!showing.includes(text)) line.textContent = showing ? `${text} ${showing}` : text;
  bar.hidden = false;
  bar.scrollIntoView({ block: "nearest" });
}

/*
 * Idle sign-out (A1.4): a login left alone for its idle limit signs itself
 * out, so a shared PC does not stay open under the last person's name. The
 * sign-in screen says why (afSignOutNote, read by showSignIn).
 *
 * The page comes off the screen first, and only then is the server told.
 * The other way round, a sign-out request that got no answer (a PC just
 * woken, the Wi-Fi not back yet) left the last person's page up, with the
 * warning gone and nothing left running that would ever take it down.
 * lockPage keeps the write token, so the request still goes as theirs.
 *
 * If the server cannot be told, the page stays locked all the same. The
 * server ends an idle session by its own clock a minute later, and nothing
 * this tab sends from the sign-in screen keeps it alive. If the tab is
 * reloaded while that session still answers, startSession finishes the
 * sign-out instead of opening the page: the note stored here is how it knows.
 */
async function idleSignOut() {
  lockPage();
  showGate("wait");
  writeStored("afSignOutNote", "idle");
  const ended = await endSession("idle");
  if (!ended) {
    showSignIn("idle");
    return;
  }
  forgetStored("afAsAt");
  sessionChanged();
}

/* The person is here: a mouse, a key, a touch or a scroll, anywhere on the page. */
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];

function noteActivity() {
  const now = Date.now();
  activity.lastInputAt = now;
  // The other tabs share one idle clock with this one. Told at most every
  // five seconds: a mouse crossing the page fires hundreds of these.
  if (now - activity.lastStoredAt < 5000) return;
  activity.lastStoredAt = now;
  writeStored("afLastInput", now);
}

/*
 * Start the idle clock for the session just opened. Opening the page counts
 * as activity, and whatever afLastInput held from before this load is
 * written over here: only what this tab or another reports from now on
 * counts (the storage listener below, and checkIdle's own look).
 *
 * The activity listeners run for every session, since the status poll tells
 * the server whether anyone has touched the page (pollSyncChip). The
 * one-second check runs only for a session with an idle limit.
 */
function startIdleWatch() {
  const now = Date.now();
  Object.assign(activity, { lastInputAt: now, lastSharedAt: 0, lastStoredAt: now, lastPollAt: 0 });
  writeStored("afLastInput", now);
  for (const type of ACTIVITY_EVENTS) window.addEventListener(type, noteActivity, { capture: true, passive: true });
  if (session.idleSeconds != null) activity.timer = setInterval(checkIdle, 1000);
}

function stopIdleWatch() {
  clearInterval(activity.timer);
  activity.timer = null;
  for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, noteActivity, { capture: true });
  document.getElementById("idle-banner").hidden = true;
}

/*
 * What the other tabs have seen is read from storage here as well as heard
 * through the storage listener. A tab the browser put to sleep can wake and
 * run this before the events it missed are delivered: going by those alone,
 * it would sign out someone who has been working in another tab all along.
 *
 * The same goes for a change of person. Every sign-in and sign-out on this
 * browser writes afSessionChange, and a tab that hears it reloads. One that
 * slept through it still holds the session it opened with, which is over:
 * left to run, it would count that session's idle time, leave the idle note
 * and so have every tab sign out whoever is signed in now (an admin who had
 * since signed in for 30 days, for one). So before anything else the stored
 * value is compared with the one this page opened under (startSession). If
 * it has moved, the page is no longer this tab's to judge: it comes off the
 * screen and the tab starts again, as it would have on hearing the event.
 */
function checkIdle() {
  if (!session) return;
  if (readStored("afSessionChange") !== activity.changeSeen) {
    lockPage();
    showGate("wait");
    location.reload();
    return;
  }
  const stored = Number(readStored("afLastInput")) || 0;
  const last = Math.max(activity.lastInputAt, activity.lastSharedAt, stored);
  const state = idleState(Date.now(), last, session.idleSeconds);
  document.getElementById("idle-banner").hidden = !state.warn;
  if (state.signOut) idleSignOut();
}

window.addEventListener("storage", (e) => {
  // Someone signed in or out in another tab: this page is no longer theirs to look at.
  // Off the screen before the reload is asked for, as on pageshow: the reload's answer may be slow.
  if (e.key === "afSessionChange") {
    lockPage();
    showGate("wait");
    location.reload();
    return;
  }
  if (e.key === "afLastInput") activity.lastSharedAt = Math.max(activity.lastSharedAt, Number(e.newValue) || 0);
});

// A tab in the background has its one-second check slowed or stopped. The
// moment it is brought to the front it checks, so a page past its idle limit
// is not left showing until the next tick comes round.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkIdle();
});

// Going Back to the dashboard from another page, a browser may put this page
// on screen exactly as it was left, without loading it. It heard nothing while
// it was away, so whoever is signed in now, that picture is from before.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  // Off the screen before the reload is asked for: the reload's answer may be slow.
  lockPage();
  showGate("wait");
  location.reload();
});

/*
 * Said once, straight after signing in: wrong codes tried on this login.
 *
 * Two kinds. Ones still on the count were typed on another computer. Ones
 * typed on this computer in the ten minutes before signing in are taken off
 * the count by the right code, as the person's own slips, and the server says
 * how many (`forgivenCodes`, in the answer to the sign-in only, carried across
 * the reload by signedIn). On a shared PC those may have been a colleague
 * guessing, so the person is told about them too.
 */
function showWrongCodesNote() {
  let justSignedIn = false;
  let forgiven = 0;
  try {
    justSignedIn = sessionStorage.getItem("afJustSignedIn") === "1";
    forgiven = Math.floor(Number(sessionStorage.getItem("afForgivenCodes")));
    sessionStorage.removeItem("afJustSignedIn");
    sessionStorage.removeItem("afForgivenCodes");
  } catch {
    // No session storage: the note is skipped.
  }
  if (!justSignedIn) return;
  const said = [];
  const n = Number(session.wrongCodes) || 0;
  if (n > 0)
    said.push(`${n} wrong code${n === 1 ? " has" : "s have"} been tried on your login from another computer, or on this one more than ten minutes ago. If that wasn't you, tell an admin.`);
  if (Number.isFinite(forgiven) && forgiven > 0)
    said.push(
      `${forgiven} wrong code${forgiven === 1 ? " was" : "s were"} typed for your login on this computer just before you signed in. If that wasn't you, tell an admin.`,
    );
  if (!said.length) return;
  document.getElementById("session-note-text").textContent = said.join(" ");
  document.getElementById("session-note").hidden = false;
}

/*
 * A tab's address belongs to whoever's page the tab last drew. When someone
 * else signs in, every open tab reloads where it stood, the one the form was
 * sent from included: on a counter PC, the last person's list with their
 * search and filters, under the new person's name. So each tab keeps the id
 * of the login it last opened for (afTabUser, which lasts as long as the
 * tab), and opening for a different one starts from that person's own
 * landing page. A tab that has opened for nobody yet keeps its address,
 * whoever was last on this browser: that is a bookmark, or a link someone
 * was sent. This is the only place a sign-in drops an address.
 */
function keepOwnAddress(id) {
  try {
    const last = sessionStorage.getItem("afTabUser");
    if (last !== null && last !== id) history.replaceState({}, "", location.pathname);
    sessionStorage.setItem("afTabUser", id);
  } catch {
    // No session storage: the address stays as it is.
  }
}

/* Draw the page for the person who is signed in: their links, their name, their landing page. */
function openPage(body) {
  session = body;
  csrfToken = body.csrf;
  keepOwnAddress(String(body.user.id));
  for (const a of nav.querySelectorAll("a")) a.hidden = !navVisible(a.dataset.route, session.can);
  document.getElementById("console-link").hidden = !userCan("admin");
  document.getElementById("side-user-name").textContent = session.user.name;
  document.getElementById("change-password").hidden = !userCan("admin");
  document.getElementById("side-user").hidden = false;
  document.body.classList.remove("signed-out");
  showGate("");
  startIdleWatch();
  showWrongCodesNote();
  route();
  pollSyncChip();
}

/*
 * Find out who is signed in, then show the sign-in screen or the page (1.20).
 *
 * Called once at boot. Until it has an answer route() and pollSyncChip()
 * return at once, so no figure is fetched for someone who has not signed in
 * and no page is drawn for the wrong person.
 *
 * Called again by the minute tick while the "changed back" banner an older
 * server caused is up (olderServerAnswered): a 200 or a "please sign in" can
 * only come from 1.20, and takes that banner down.
 *
 * One case opens nothing although someone is signed in. This browser signed
 * its last person out for idleness (afSignOutNote says so until the next
 * sign-in), but the server could not be reached, so the cookie and the
 * session lasted a little longer: a reload in that time would open their
 * page for whoever is at the PC now. The question is then asked marked
 * `x-idle`, so that asking does not itself keep the session alive, and a
 * session that still answers is signed out here before the sign-in screen
 * is shown.
 *
 * What afSessionChange holds is kept from before the question is asked
 * (activity.changeSeen): whoever the answer names was signed in then, and
 * checkIdle takes any later change as the end of this page.
 */
async function startSession() {
  const afterIdle = !session && readStored("afSignOutNote") === "idle";
  if (!session) activity.changeSeen = readStored("afSessionChange");
  let body;
  try {
    body = await fetchJson("/api/session", afterIdle ? { headers: { "x-idle": "1" } } : {});
  } catch (err) {
    // "sign_in": fetchJson has put the sign-in screen up, and only 1.20 says that.
    if (err.kind === "sign_in") olderServerGone();
    // Before the page has opened there is nowhere else to say what went wrong.
    else if (!session) showGateMessage(err.kind === "old_server" ? releaseState.banner.text : plainMessage(err));
    return;
  }
  olderServerGone();
  // The page was already open: this was only the check after an older server answered.
  if (session) return;
  // A 200 that is not the session (something between the browser and the
  // dashboard answering in its place) must not leave the Loading line up for ever.
  if (!body.user || !body.can) {
    showGateMessage("The dashboard didn't answer as expected. Reload the page.");
    return;
  }
  // Read again: someone may have signed in from another tab while this was asking.
  if (afterIdle && readStored("afSignOutNote") === "idle") {
    csrfToken = body.csrf;
    await endSession("idle");
    showSignIn("idle");
    return;
  }
  if (body.mustChangePassword) {
    csrfToken = body.csrf;
    showPasswordForm(true, body.user);
    return;
  }
  openPage(body);
}

/* ---------- help drawer ---------- */

const helpDrawer = document.getElementById("help-drawer");

/*
 * What's new (1.17): one card per release, grouped by the day it shipped. The
 * card leads with a plain headline, a short summary and whether any figure
 * changed; the full notes (what's different, the figures, how to check) and
 * the internal stage reference fold away under "Full details". Releases this
 * browser hasn't shown What's new for are marked New (whats-new.js).
 */
function releaseEntryHtml(r, isNew = false) {
  const changes = Array.isArray(r.changes) ? r.changes : [r.changes].filter(Boolean);
  const fig = figuresLine(r);
  return `<article class="release-card${r.withdrawn ? " withdrawn" : ""}${r.visible === false ? " quiet" : ""}">
    <div class="release-head">
      <h4 class="release-title">${esc(releaseTitle(r))}</h4>
      ${isNew ? '<span class="badge brand">New</span>' : ""}
      ${r.withdrawn ? `<span class="badge idle">withdrawn in ${esc(displayVersion(r.withdrawn))}</span>` : ""}
    </div>
    ${r.summary ? `<p class="release-summary">${esc(r.summary)}</p>` : ""}
    ${
      fig
        ? `<p class="release-figures ${fig.tone}"><span class="release-dot" aria-hidden="true"></span><strong>${esc(fig.label)}</strong>${
            fig.text ? `: ${esc(fig.text)}` : ""
          }</p>`
        : ""
    }
    <details class="release-more"${r.summary ? "" : " open"}>
      <summary>Full details and how to check</summary>
      ${changes.length ? `<h5>What's different</h5><ul>${changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
      ${r.numbers ? `<h5>Figures</h5><p>${esc(r.numbers)}</p>` : ""}
      ${r.check ? `<h5>How to check</h5><p>${esc(r.check)}</p>` : ""}
      <p class="release-ref">Version ${esc(displayVersion(r.version))} · ${esc(r.stage)}</p>
    </details>
  </article>`;
}

/** What's new, grouped by the day each release shipped; `fresh` are the versions marked New. */
function whatsNewHtml(fresh) {
  return releaseDays(RELEASES)
    .map(
      (day) => `<section class="release-day">
        <h4 class="release-day-head">${esc(day.label)}<span> · ${day.releases.length} update${day.releases.length === 1 ? "" : "s"}</span></h4>
        ${day.releases.map((r) => releaseEntryHtml(r, fresh.has(r.version))).join("")}
      </section>`,
    )
    .join("");
}

/*
 * The last version this browser showed What's new for, so the footer can say
 * there is something new and the panel can mark it. Browser storage only: it
 * is a convenience for one person, and a private window simply sees no marks.
 */
const WHATS_NEW_SEEN = "afWhatsNewSeen";
function whatsNewSeen() {
  try {
    return localStorage.getItem(WHATS_NEW_SEEN);
  } catch {
    return null;
  }
}
function markWhatsNewSeen() {
  try {
    localStorage.setItem(WHATS_NEW_SEEN, RELEASES[0]?.version ?? "");
  } catch {
    // Nothing to remember in a browser that keeps nothing.
  }
  renderVersionFooter();
}

function renderHelp() {
  const body = document.getElementById("help-body");
  if (!body || body.dataset.filled) return;
  body.innerHTML = `
    <h3 class="sub-h" id="whats-new">What's new</h3>
    <p class="release-intro">The latest changes to your dashboard, newest first. Each update says in a line or two
    what you'll notice and whether any figures change. Open "Full details and how to check" for the rest.</p>
    <div class="release-list">${whatsNewHtml(newVersions(RELEASES, whatsNewSeen()))}</div>
    <h3 class="sub-h">What the terms mean</h3>
    <dl class="glossary">
      ${Object.values(TERMS)
        .map((t) => `<dt>${esc(t.label)}</dt><dd>${esc(t.long)}</dd>`)
        .join("")}
    </dl>
    <h3 class="sub-h">Tags you'll see on items</h3>
    <dl class="glossary">
      ${Object.entries(FLAG_HELP)
        .map(
          ([key, help]) =>
            `<dt><span class="badge ${(FLAG_LABELS[key] ?? ["", "idle"])[1]}">${esc(
              (FLAG_LABELS[key] ?? [key])[0],
            )}</span></dt><dd>${esc(help)}</dd>`,
        )
        .join("")}
    </dl>
    <h3 class="sub-h">Slow mover or dead stock?</h3>
    <p class="drawer-note">They sound alike but they are different questions. A slow mover is still selling.
    Dead stock has stopped.</p>
    <table class="compare">
      <tbody>
        <tr><th></th><th><span class="badge idle">Slow mover</span></th><th><span class="badge fail">Dead stock</span></th></tr>
        <tr><td>The test</td><td>Nothing lately, but it did move inside the period you are looking at</td><td>Nothing at all in 12 months, and there is stock on the shelf</td></tr>
        <tr><td>Is it selling?</td><td>Yes &mdash; slowly</td><td>No</td></tr>
        <tr><td>What it means</td><td>Order it, just less often</td><td>Money sitting still</td></tr>
        <tr><td>What to do</td><td>Nothing urgent &mdash; watch it</td><td>Use it up, clear it, or write it off</td></tr>
      </tbody>
    </table>
    <p class="drawer-note">The two lists never overlap, so an item is in one or the other, never both.
    Dead stock is judged over a year at minimum &mdash; a narrow view never makes an ordinary item look dead.
    Look back <em>further</em> than a year and the longer period is used instead, so anything that moved inside
    it counts as a slow mover: an item last sold 14 months ago is dead stock on a 6-month view, and a slow
    mover once you look back 18.</p>
    <p class="drawer-note">Hover any column heading or tag for the same explanation without opening this panel.</p>`;
  body.dataset.filled = "1";
}

document.getElementById("help-open")?.addEventListener("click", () => {
  renderHelp();
  helpDrawer.hidden = false;
  markWhatsNewSeen();
});

/** Open the help drawer at What's new, from the footer link. */
function openWhatsNew() {
  renderHelp();
  helpDrawer.hidden = false;
  document.getElementById("whats-new")?.scrollIntoView({ block: "start" });
  markWhatsNewSeen();
}

/* ---------- release: footer and reload banner (1.0) ---------- */

/*
 * What the polls have told this tab about the server's release. `firstCommit`
 * is the build of the first poll that reported this tab's own version, so it
 * is the build this JS came from. A poll that lands on the old instance during
 * a deploy cutover reports another version and must not set it, or the tab
 * would later see "its" version on a different commit and ask for a reload
 * it doesn't need. `olderServer` is set while the banner is up because a
 * server older than 1.20 answered (olderServerAnswered).
 */
const releaseState = { seenRelease: false, firstCommit: null, banner: null, olderServer: false };

function renderVersionFooter() {
  const el = document.getElementById("side-version");
  if (!el) return;
  const unseen = hasUnseen(RELEASES, whatsNewSeen());
  el.innerHTML = `Version ${esc(displayVersion(UI_VERSION))} · ${esc(releaseState.firstCommit ?? "—")} ·
    <button class="side-link help-btn" id="whats-new-open" type="button">What's new</button>${
      unseen ? ' <span class="badge brand whats-new-flag" title="Updates since you last looked at What\'s new">New</span>' : ""
    }`;
  document.getElementById("whats-new-open")?.addEventListener("click", openWhatsNew);
}

/** Compare one reported release with this tab, and raise or clear the banner. */
function checkRelease(release) {
  if (release?.version) releaseState.seenRelease = true;
  if (release?.version === UI_VERSION && releaseState.firstCommit == null && release.commit) {
    releaseState.firstCommit = release.commit;
    renderVersionFooter();
  }
  // Only 1.20 or later reaches here with an answer; what it reports decides the banner now.
  releaseState.olderServer = false;
  releaseState.banner = releaseBanner(release, {
    version: UI_VERSION,
    known: RELEASES.map((r) => r.version),
    firstCommit: releaseState.firstCommit,
    seenRelease: releaseState.seenRelease,
  });
  paintReleaseBanner();
}

/** Show or hide the reload banner to match releaseState.banner. */
function paintReleaseBanner() {
  const bar = document.getElementById("release-banner");
  if (!bar) return;
  bar.hidden = !releaseState.banner;
  const text = document.getElementById("release-banner-text");
  if (text) text.textContent = releaseState.banner?.text ?? "";
}

/*
 * A server older than 1.20 answered (session.js, "old_server"): the dashboard
 * was rolled back, or this request landed on the old instance while a deploy
 * was cutting over. That server wants the access key and knows nothing of
 * sign-ins, so the sign-in screen would be a dead end. The "changed back"
 * banner goes up instead, exactly as if a poll had reported the rollback, and
 * with it up no write is sent. startSession() asks again each minute and
 * takes it down when 1.20 answers.
 */
function olderServerAnswered() {
  releaseState.olderServer = true;
  // No release reported, after one was: releaseBanner's "changed back" case.
  releaseState.banner = releaseBanner(null, { seenRelease: true });
  paintReleaseBanner();
}

function olderServerGone() {
  if (!releaseState.olderServer) return;
  releaseState.olderServer = false;
  releaseState.banner = null;
  paintReleaseBanner();
}

document.getElementById("release-reload")?.addEventListener("click", () => location.reload());
renderVersionFooter();
document.getElementById("help-close")?.addEventListener("click", () => {
  helpDrawer.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && helpDrawer && !helpDrawer.hidden) helpDrawer.hidden = true;
});

/* ---------- sync chip ---------- */

/*
 * On order below MYOB (1.1). The end of every sync records the items whose On
 * order reads lower than MYOB's — stock that is coming but hidden — in that
 * run's stats. The chip reads the newest successful run. A run from before
 * 1.1 has no such field and a server before 1.1 never writes it; both read as
 * nothing to report. A check that failed is recorded as
 * on_order_below_myob_error instead, and must not read as all clear.
 */
function lastSuccessfulRun(status) {
  return (status.recentRuns || []).find((r) => r.status === "success");
}

function onOrderBelowMyob(status) {
  const items = lastSuccessfulRun(status)?.stats?.on_order_below_myob;
  return Array.isArray(items) ? items : [];
}

function onOrderCheckError(status) {
  return lastSuccessfulRun(status)?.stats?.on_order_below_myob_error ?? null;
}

async function pollSyncChip() {
  if (!session) return;
  try {
    // The poll runs whether or not anyone is at the desk. `x-idle` tells the
    // server so when nobody has touched the page since the last one, and the
    // server then does not count it as activity: otherwise an open tab would
    // keep its own session alive for ever.
    //
    // "Touched" takes in what another tab on this browser reported
    // (afLastInput, as checkIdle reads it). The Connection console reports
    // there too and has no poll of its own: an admin at work in it would
    // otherwise be signed out by the server while this tab, behind it, went
    // on saying nobody was here. A time later than this clock's own is not
    // news of anyone (the clock was put back, or the value is not a time
    // this dashboard wrote) and is left out, so it cannot hold a session open.
    const sentAt = Date.now();
    const elsewhere = Math.max(activity.lastSharedAt, Number(readStored("afLastInput")) || 0);
    const lastInput = Math.max(activity.lastInputAt, elsewhere <= sentAt ? elsewhere : 0);
    const quiet = lastInput <= activity.lastPollAt;
    const status = await fetchJson("/api/insights/sync/status", quiet ? { headers: { "x-idle": "1" } } : {});
    // Only now has the server heard that someone is here. Counted when the
    // poll was sent, one that failed would use the news up: the next would
    // say "nobody here", and the server would sign out a person the page
    // had just told they could stay.
    if (!quiet) activity.lastPollAt = Math.max(activity.lastPollAt, sentAt);
    checkRelease(status.release);
    const newest = (status.entities || [])
      .map((e) => e.last_synced_at)
      .filter(Boolean)
      .sort()
      .pop();
    const below = onOrderBelowMyob(status);
    const checkError = onOrderCheckError(status);
    // Why the check failed is for admins, like the Data & Sync page it is
    // shown on. Anyone else is told only that it did not run (the server
    // sends them the word "failed" in place of the error).
    const admin = userCan("admin");
    const chip = document.getElementById("sync-chip");
    if (chip)
      chip.title = below.length
        ? `On order below MYOB: ${below.join(", ")}`
        : checkError && admin
          ? `On order check failed: ${checkError}`
          : "";
    if (status.running) {
      syncDot.className = "dot busy";
      syncChipText.textContent = "Sync running…";
      clearTimeout(syncPollTimer);
      syncPollTimer = setTimeout(pollSyncChip, 4000);
    } else if (!newest) {
      syncDot.className = "dot warn";
      syncChipText.textContent = "No data synced yet";
    } else if (below.length) {
      syncDot.className = "dot warn";
      syncChipText.textContent = `On order below MYOB on ${below.length} item${below.length === 1 ? "" : "s"} — check again after the next sync`;
    } else if (checkError) {
      syncDot.className = "dot warn";
      syncChipText.textContent = admin ? "On order check did not run — see Data & Sync" : "On order check did not run";
    } else {
      const hours = (Date.now() - new Date(newest).getTime()) / 3600000;
      syncDot.className = hours > 26 ? "dot warn" : "dot ok";
      syncChipText.textContent = `Data synced ${ago(newest)}`;
    }
  } catch {
    syncDot.className = "dot warn";
    syncChipText.textContent = "Data status unavailable";
  }
}

async function startSync(mode, button) {
  if (button) button.disabled = true;
  try {
    await fetchJson("/api/insights/sync/run", {
      method: "POST",
      body: JSON.stringify({ mode }),
    });
    pollSyncChip();
    setTimeout(() => {
      if (location.hash.includes("data")) route();
    }, 1500);
  } catch (err) {
    alert(err.message);
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- router ---------- */

let suppressRoute = false;

/** Inventory view state lives in the URL so a list can be bookmarked or sent
 * to a colleague and open exactly as it was. */
function applyInventoryQuery(queryString) {
  const p = new URLSearchParams(queryString);
  if (!queryString) return;
  invState.q = p.get("q") ?? "";
  invState.filter = p.get("filter") ?? "all";
  invState.region = p.get("region") ?? "";
  invState.location = p.get("location") ?? "";
  invState.sort = p.get("sort") ?? "risk";
  invState.dir = p.get("dir") ?? "";
  invState.productType = p.get("productType") ?? "";
  invState.productFinish = p.get("productFinish") ?? "";
  invState.tag = p.get("tag") ?? "";
  invState.page = Number(p.get("page")) || 1;
}

function inventoryHash() {
  return inventoryHashFor(invState);
}

/** Update the address bar without re-rendering the whole page. */
function syncInventoryUrl() {
  const next = inventoryHash();
  if (location.hash === next) return;
  suppressRoute = true;
  history.replaceState({}, "", next);
  setTimeout(() => (suppressRoute = false), 0);
}

/*
 * By item's sort in the address (1.7), on Inventory's rules: an address with
 * a query sets it (an unknown key gives the default order), one without keeps
 * the sort already on screen, as Inventory's nav link does, and every redraw
 * writes it back with replaceState so the history entry, a reload and a
 * bookmark all carry it. By supplier and the minimum stock review have no
 * sort here and are untouched.
 */
function isOrderByItemRoute(view, arg) {
  return view === "purchasing" && arg !== "suppliers" && arg !== "minimums";
}

function applyOrderSortQuery(queryString) {
  if (!queryString) return;
  Object.assign(orderSort, parseOrderSort(queryString));
  // The filter too (1.15), on the same rule: a query sets the whole view.
  Object.assign(orderFilter, parseOrderFilter(queryString));
}

function syncOrderSortUrl() {
  const [path] = location.hash.replace(/^#\//, "").split("?");
  const [view, arg] = path.split("/");
  if (!isOrderByItemRoute(view, arg)) return;
  const qs = orderViewQuery(orderSort, orderFilter);
  const next = `#/purchasing${qs ? `?${qs}` : ""}`;
  if (location.hash === next) return;
  suppressRoute = true;
  history.replaceState({}, "", next);
  setTimeout(() => (suppressRoute = false), 0);
}

/*
 * What a person sees in place of a page their login doesn't include (1.20):
 * one plain sentence and the way to a page they do have. No request is made
 * for it. The server would refuse the page's data anyway; this is so a typed
 * or bookmarked address reads as "not yours" and not as an error. An address
 * that is no page at all gets the same notice.
 */
function noPageHtml() {
  const landing = landingRoute(session.can);
  if (landing === "none") return '<div class="notice">No pages are turned on for your login yet. Ask an admin.</div>';
  const label = nav.querySelector(`a[data-route="${landing}"]`)?.textContent ?? "your page";
  return `<div class="notice">Your login doesn't include this page.
    <a href="#/${landing}">Go to ${esc(label)}</a></div>`;
}

/** What the Users and Activity pages (users.js, activity.js) are given to work with. */
function adminPageDeps() {
  return { fetchJson, esc, session, toast: showToast, openModal, closeModal };
}

function route() {
  // Nothing is drawn or fetched until the server has said who is signed in (startSession).
  if (!session) return;
  // A bare address opens the person's own landing page: Overview for an
  // admin, as it always was; for anyone else the first page they have.
  const raw = location.hash.replace(/^#\//, "") || landingRoute(session.can);
  const [path, query] = raw.split("?");
  const [view, arg] = path.split("/");
  for (const a of nav.querySelectorAll("a")) {
    a.classList.toggle("active", a.dataset.route === view);
  }
  const views = {
    overview: renderOverview,
    inventory: renderInventory,
    item: () => renderItem(arg),
    // 1.21: MYOB's locations, one location (#/locations/<uid>), or an aisle to print.
    locations: () => renderLocations(arg ?? "", query),
    // 1.22: MYOB's AutoBuilds, searched by item or by a component's code (#/autobuild?q=N12S16).
    autobuild: () => renderAutobuild(query),
    products: renderProducts,
    suppliers: renderSuppliers,
    purchasing: () => renderPurchasing(arg),
    counts: renderCounts,
    data: renderData,
    users: async () => renderUsersPage(main, adminPageDeps()),
    activity: async () => renderActivityPage(main, adminPageDeps()),
  };
  const bar = document.getElementById("controls");
  if (!viewAllowed(view, session.can) || !views[view]) {
    if (bar) bar.hidden = true;
    main.innerHTML = noPageHtml();
    return;
  }
  if (view === "inventory") applyInventoryQuery(query);
  if (isOrderByItemRoute(view, arg)) applyOrderSortQuery(query);
  // The minimum stock review has its own 6/12/18-month choice and always
  // reads to today, so the shared controls would only contradict it.
  const ownsWindow = view === "purchasing" && arg === "minimums";
  if (bar) bar.hidden = !VIEWS_USING_WINDOW.has(view) || ownsWindow;
  views[view]().catch((err) => {
    // The sign-in screen has taken the page over: there is nobody to tell.
    if (!session) return;
    // Only an admin can open Data & Sync, so only an admin is pointed at it.
    main.innerHTML = `<div class="notice fail">${esc(err.message)}</div>${
      userCan("admin")
        ? `
      <p class="muted">If no data has been synced yet, open <a href="#/data">Data &amp; Sync</a> and run a full sync.</p>`
        : ""
    }`;
  });
}

window.addEventListener("hashchange", () => {
  if (suppressRoute) return;
  route();
});

function itemLink(uid, label) {
  return `<a href="#/item/${esc(uid)}">${esc(label)}</a>`;
}


/* ================= P3: as-at date and rolling window =================
 *
 * Two controls, kept deliberately distinct. `asAt` selects a moment — what was
 * physically on the shelf that day. `windowMonths` selects a period — what sold
 * over it. The client's month-end process asks the first question; their demand
 * analysis asks the second. Presenting them as one date range produces figures
 * that reconcile to nothing.
 *
 * Default window is 6 months: Allied had been using 12, which flattens their
 * spiky demand profile.
 */
/*
 * Views whose figures answer to the two controls. The bar is shown on exactly
 * these — if a page reads the controls its readers must be able to see and
 * change them, and if it ignores them the bar must not imply otherwise.
 */
const VIEWS_USING_WINDOW = new Set([
  "overview",
  "inventory",
  "item",
  "purchasing",
  "products",
  "suppliers",
  // 1.22: free stock and buildable are at the selected date, as on Products & BOM.
  "autobuild",
]);

/*
 * Dates here are calendar dates, not instants, so they must be formatted from
 * local parts. `toISOString()` converts to UTC first, which in New Zealand
 * (UTC+12/+13) rolls the date back a day — "last month end" came out as 30 July
 * instead of 31, and "today" would be yesterday for half of each morning.
 */
function isoLocal(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/*
 * Allied's today, not the reader's.
 *
 * This decides the default as-at date and whether the historical banner shows,
 * and it used the browser's own zone — so anyone opening the dashboard from
 * outside New Zealand landed on a different date from the one the server
 * defaults to, and was told they were looking at a custom historical view when
 * they were not. BUSINESS_TIMEZONE on the server is Pacific/Auckland; this is
 * the same decision made in the browser.
 */
const BUSINESS_TIME_ZONE = "Pacific/Auckland";

function todayLocal() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: BUSINESS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    // A browser without that zone database still gets a usable date.
    return isoLocal(new Date());
  }
}

function lastMonthEnd() {
  const d = new Date();
  return isoLocal(new Date(d.getFullYear(), d.getMonth(), 0));
}

/*
 * Resting state of the two controls: stock as at today, demand over the last
 * 6 months. Anything else is a deliberate choice by the reader, and every view
 * that obeys the controls says so on screen while it is in force.
 *
 * Must match DEFAULT_WINDOW_MONTHS in src/insights/queries.ts — the server
 * applies its own default to requests that omit the parameter, so a mismatch
 * would leave the bar claiming one period while the figures used another.
 */
const WINDOW_DEFAULTS = { windowMonths: 6 };

const windowState = {
  asAt: localStorage.getItem("afAsAt") || todayLocal(),
  windowMonths:
    Number(localStorage.getItem("afWindowMonths")) || WINDOW_DEFAULTS.windowMonths,
};

/** True when both controls sit at their defaults. */
function windowIsDefault() {
  return !isHistorical() && windowState.windowMonths === WINDOW_DEFAULTS.windowMonths;
}

/** Append the two controls to any endpoint that respects them. */
function withWindow(url) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}asAt=${encodeURIComponent(windowState.asAt)}&windowMonths=${windowState.windowMonths}`;
}

/** True when the selected date is not today — used to warn on stale-looking views. */
function isHistorical() {
  return windowState.asAt !== todayLocal();
}

function windowLabel() {
  const m = windowState.windowMonths;
  return m === 12 ? "12 months" : `${m} months`;
}

function initWindowControls() {
  const bar = document.getElementById("controls");
  const asAt = document.getElementById("ctl-asat");
  const win = document.getElementById("ctl-window");
  const today = todayLocal();

  asAt.value = windowState.asAt;
  asAt.max = today;
  win.value = String(windowState.windowMonths);

  asAt.addEventListener("change", () => {
    windowState.asAt = asAt.value || today;
    localStorage.setItem("afAsAt", windowState.asAt);
    renderControlState();
    route();
  });
  win.addEventListener("change", () => {
    windowState.windowMonths = Number(win.value);
    localStorage.setItem("afWindowMonths", String(windowState.windowMonths));
    renderControlState();
    route();
  });
  const unitBtns = [...document.querySelectorAll("#ctl-cover-unit .seg-btn")];
  const paintUnit = () =>
    unitBtns.forEach((b) => {
      const on = b.dataset.unit === coverUnit;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
  paintUnit();
  unitBtns.forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.unit === coverUnit) return;
      coverUnit = b.dataset.unit === "months" ? "months" : "weeks";
      localStorage.setItem("afCoverUnit", coverUnit);
      paintUnit();
      route();
    }),
  );
  document.getElementById("ctl-monthend").addEventListener("click", () => {
    asAt.value = lastMonthEnd();
    asAt.dispatchEvent(new Event("change"));
  });
  document.getElementById("ctl-reset").addEventListener("click", resetWindow);
  renderControlState();
  bar.hidden = false;
}

/** Put both controls back to today / 6 months and re-render. */
function resetWindow() {
  const today = todayLocal();
  const months = String(WINDOW_DEFAULTS.windowMonths);
  const asAt = document.getElementById("ctl-asat");
  const win = document.getElementById("ctl-window");
  if (asAt) asAt.value = today;
  if (win) win.value = months;
  windowState.asAt = today;
  windowState.windowMonths = WINDOW_DEFAULTS.windowMonths;
  localStorage.setItem("afAsAt", today);
  localStorage.setItem("afWindowMonths", months);
  renderControlState();
  route();
}

/**
 * The standing statement of what the controls are set to. Kept in the control
 * bar itself rather than in each page, so it is in the same place whichever
 * view is open, and always visible while a non-default setting is in force.
 */
function renderControlState() {
  const el = document.getElementById("ctl-state");
  if (!el) return;
  if (windowIsDefault()) {
    el.className = "controls-state";
    el.innerHTML = `<span class="badge idle">Default</span> Every figure on this page is stock
      <strong>as at today</strong> and sales over the <strong>last
      ${WINDOW_DEFAULTS.windowMonths} months</strong>.`;
    return;
  }
  el.className = "controls-state changed";
  el.innerHTML = `<span class="badge brand">Custom view</span> Every figure on this page &mdash; stock,
    demand, cover, buildability, suggestions &mdash; is
    <strong>as at ${dateFmt(windowState.asAt)}</strong> over the
    <strong>last ${windowLabel()}</strong>.
    <button class="linkish" id="ctl-state-reset" type="button">Back to today &middot;
    ${WINDOW_DEFAULTS.windowMonths} months</button>`;
  el.querySelector("#ctl-state-reset")?.addEventListener("click", resetWindow);
}

/** Banner shown on every view whose numbers are not "as at today". */
/** Download URL for the as-at position. A plain link, like the other exports: the session cookie goes with it. */
function exportPositionUrl() {
  return `/api/insights/positions.csv?asAt=${encodeURIComponent(windowState.asAt)}`;
}

/**
 * Shown only when the numbers need a caveat.
 *
 * On hand reconstructs cleanly from the ledger at any date. Committed and on
 * order do not: MYOB records an order's status now, never when it changed, and
 * overwrites received quantities in place, so for a date with no stored
 * snapshot we can only count what is still open today — which understates both.
 * The warning appears on exactly those dates and disappears once a snapshot
 * covers them, so it will stop showing on month-ends from the first full month
 * onward.
 *
 * The provenance is mixed, and saying so is the point. This notice used to
 * claim the whole position came "from the snapshot stored that day" whenever
 * one existed — while the figures were in fact all recomputed, and the
 * understatement warning was suppressed on precisely the dates where the number
 * was wrong. Now the snapshot really is read, and the notice names which parts
 * came from where.
 */
function historicalNotice(d) {
  if (!isHistorical()) return "";
  // Provenance is only claimed where the caller knows it. A view that does not
  // report the snapshot flag says nothing rather than guessing.
  const known = d && typeof d.hasSnapshot === "boolean";
  const stored = known && d.hasSnapshot;

  const provenance = !known
    ? ""
    : stored
      ? ` On hand is reconstructed from the anchored ledger; committed, on order and average cost come from
         the snapshot stored that day.`
      : ` On hand is reconstructed from the anchored ledger.`;

  const gaps =
    known && !stored
      ? ` <strong>Committed and on order are understated for this date</strong> — they count only orders still
         open today, because MYOB records an order's status now and never when it changed. Daily snapshots
         ${d.snapshotsFrom ? `began on ${dateFmt(d.snapshotsFrom)}` : "have not started yet"}; from then on
         both are exact. Average cost is today's, so the valuation is an approximation.`
      : "";

  // 1.2 corrected On order from its ship day on; closed days keep what was
  // recorded then. Said only where this view reports reading a stored
  // snapshot: without one (or without the flag — Products, Suppliers) On
  // order is recomputed under the corrected rule (on the 26 Aug copy the
  // 10 Aug Order list shows SPW12G with 0 incoming, 560 under 1.1). The Order
  // list reports the flag from 1.5, so on a snapshot day it says this too.
  const onOrderFix = RELEASES.find((r) => r.version === "1.2.0")?.date ?? null;
  const beforeFix =
    onOrderFix && windowState.asAt < onOrderFix && stored
      ? ` On order on days before 1.2 (released ${dateFmt(`${onOrderFix}T12:00:00`)}) included MYOB reversal
         documents for six items; see What's new.`
      : "";

  return `<div class="notice warn">Showing the stock position <strong>as at ${dateFmt(windowState.asAt)}</strong>.
    Sales and demand cover the ${windowLabel()} up to that date.${provenance}${gaps}${beforeFix}</div>`;
}

/* ---------- overview ---------- */

async function renderOverview() {
  main.innerHTML = '<p class="loading">Loading overview…</p>';
  const data = await fetchJson(withWindow("/api/insights/overview"));
  const k = data.kpis;

  if (!k.totalSkus) {
    // Only an admin may start a sync (1.20): nobody else is shown a button the server would refuse.
    const maySync = userCan("admin");
    main.innerHTML = `
      <div class="page-head"><div><h1>Overview</h1></div></div>
      <div class="notice warn">No MYOB data synced yet. ${
        maySync
          ? `Run the first full sync to load Allied's
      items, sales, purchases, builds and adjustments into the dashboard database.`
          : "An admin needs to run the first full sync before there is anything to show here."
      }</div>
      ${maySync ? '<button class="btn primary" id="first-sync">Run first full sync</button>' : ""}`;
    document.getElementById("first-sync")?.addEventListener("click", (e) =>
      startSync("full", e.currentTarget),
    );
    return;
  }

  const rel = Object.fromEntries((data.relationships || []).map((r) => [r.source, r.count]));

  main.innerHTML = `
    ${historicalNotice(data)}
    <div class="page-head">
      <div>
        <h1>Overview</h1>
        <p class="page-sub">Stock position and analysis computed here from Allied's own documents ·
        MYOB shown alongside for comparison · target cover ${coverWords(data.targetCoverWeeks)}</p>
      </div>
      <div class="head-actions">
        <a class="btn" id="export-position" href="${exportPositionUrl()}"
           title="Every stocked item as at the selected date, with the reference point each figure was measured from">
          Export stock position (${dateFmt(windowState.asAt)})
        </a>
      </div>
    </div>

    <div class="kpis">
      <div class="kpi"><span class="k-label">SKUs</span><span class="k-value">${qty(k.totalSkus)}</span></div>
      <div class="kpi"><span class="k-label">Stock value</span><span class="k-value">${money(k.stockValue)}</span></div>
      <div class="kpi link ${k.belowMin ? "alert" : ""}" data-filter="below_min"
           title="${k.minStockSet ? `Free stock under the minimum, out of ${qty(k.minStockSet)} items with a minimum set` : "No minimum stock levels have been set yet — see Purchasing › Minimum stock review"}">
        <span class="k-label">Below min stock</span><span class="k-value">${qty(k.belowMin)}</span>
        ${k.minStockSet ? "" : '<span class="k-note">none set yet</span>'}
      </div>
      <div class="kpi link ${k.coverUnder2w ? "warn" : ""}" data-filter="cover_lt2"><span class="k-label">Cover &lt; ${coverWords(2)}</span><span class="k-value">${qty(k.coverUnder2w)}</span></div>
      <div class="kpi link" data-filter="suggested"><span class="k-label">Suggested orders</span><span class="k-value">${qty(k.suggestedOrders)}</span></div>
      ${
        // 1.11. Null (a past date, gaps switched off) or missing (a server
        // before 1.10): no tile, rather than a 0 that reads "none run out".
        k.runsOutBeforeNextDelivery == null
          ? ""
          : `<div class="kpi link ${k.runsOutBeforeNextDelivery ? "alert" : ""}" data-filter="gap"
               title="${esc(TERMS.gap.short)} Click for the list.">
               <span class="k-label">Runs out before next delivery</span><span class="k-value">${qty(k.runsOutBeforeNextDelivery)}</span>
             </div>`
      }
      <div class="kpi link ${k.negativeStock ? "alert" : ""}" data-filter="negative"><span class="k-label">Negative stock</span><span class="k-value">${qty(k.negativeStock)}</span></div>
      <div class="kpi link" data-filter="parents"><span class="k-label">Assembled products</span><span class="k-value">${qty(k.trackedParents)}</span></div>
      <div class="kpi link" data-filter="excess" title="Stock beyond ${coverWords(data.excessCoverWeeks)} of cover, where it is worth something"><span class="k-label">Excess stock value</span><span class="k-value">${money(k.excessValue)}</span></div>
      <div class="kpi"><span class="k-label">Relationships</span><span class="k-value">${qty(Object.values(rel).reduce((a, b) => a + b, 0))}</span></div>
    </div>

    <div class="two-col">
      <section class="panel">
        <h2>Needs attention</h2>
        <p class="hint">Ranked by risk: cover vs demand, minimum stock levels, dependency breadth, data quality. Click for evidence.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Risk</th><th>Item</th><th class="num">Free stock</th><th>Cover excl. on order</th><th>Why</th></tr></thead>
          <tbody>
            ${data.attention
              .map(
                (i) => `<tr class="rowlink" data-uid="${esc(i.uid)}">
                  <td>${riskPill(i.risk.score)}</td>
                  <td><strong>${esc(i.number ?? "—")}</strong><br /><span class="muted">${esc(i.name ?? "")}</span></td>
                  <td class="num">${qty(i.qtyFreeStock)}</td>
                  <td>${coverFmt(i.coverWeeks, i.demand.basis)}</td>
                  <td>${flagChips(i.flags)}</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table></div>
      </section>

      <section class="panel">
        <h2>Components blocking assemblies</h2>
        <p class="hint">Components with less free stock (on hand − committed) than one build requires, ranked by how many
        finished products they block — counting products that depend on them through sub-assemblies too.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Component</th><th class="num">Free stock</th><th class="num">Blocks</th></tr></thead>
          <tbody>
            ${
              data.constraints.length
                ? data.constraints
                    .map(
                      (c) => `<tr class="rowlink" data-uid="${esc(c.uid)}">
                        <td><strong>${esc(c.number ?? "—")}</strong><br /><span class="muted">${esc(c.name ?? "")}</span></td>
                        <td class="num">${qty(c.stock_free)}</td>
                        <td class="num">${qty(c.blocked_parents)}${c.max_depth > 1 ? '<br /><span class="muted" style="font-size:0.62rem">incl. via sub-assy</span>' : ""}</td>
                      </tr>`,
                    )
                    .join("")
                : '<tr><td colspan="3" class="muted">No blocked assemblies found.</td></tr>'
            }
          </tbody>
        </table></div>
      </section>
    </div>

    <section class="panel">
      <h2>Largest stock adjustments — last 30 days</h2>
      <p class="hint">Write-offs, stocktake corrections and reversals ranked by value. These are MYOB movements that
      change stock without a sale, purchase or build, so they are worth a second look when a number looks wrong.
      Each row is one adjustment document netted across its lines for that item, so a move between locations that
      gives the stock straight back does not appear as a write-off.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Item</th><th>Doc</th><th>Date</th><th class="num">Qty ±</th><th class="num">Value</th><th>Memo</th></tr></thead>
        <tbody>
          ${
            (data.adjustments || []).length
              ? data.adjustments
                  .map(
                    (a) => `<tr class="rowlink" data-uid="${esc(a.uid)}">
                      <td><strong>${esc(a.item_number ?? "—")}</strong><br /><span class="muted">${esc((a.item_name ?? "").slice(0, 40))}</span></td>
                      <td>${esc(a.number ?? "—")}</td>
                      <td>${dateFmt(a.date)}</td>
                      <td class="num ${a.qty < 0 ? "neg" : ""}">${a.qty > 0 ? "+" : ""}${qty(a.qty)}${
                        a.lines > 1
                          ? `<br /><span class="muted" style="font-size:0.62rem">net of ${qty(a.lines)} lines</span>`
                          : ""
                      }</td>
                      <td class="num">${money(a.value)}</td>
                      <td class="muted">${esc((a.doc_memo ?? a.line_memo ?? "").slice(0, 40))}</td>
                    </tr>`,
                  )
                  .join("")
              : '<tr><td colspan="6" class="muted">No stock adjustments in the last 30 days.</td></tr>'
          }
        </tbody>
      </table></div>
    </section>

    <section class="panel">
      <h2>Supply by supplier region</h2>
      <p class="hint">Region labels are platform data: auto from the supplier's MYOB address country, or set by
      Allied on the <a href="#/suppliers">Suppliers</a> page. Stock value groups items by supplier
      (MYOB primary where set, otherwise inferred from purchase history); incoming groups open purchase
      orders by the ordering supplier.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Region</th><th class="num">SKUs</th><th class="num">Stock value</th><th class="num">% of value</th><th class="num">Open PO value</th><th class="num">Open POs</th></tr></thead>
        <tbody>
          ${(() => {
            const totalValue = (data.regions || []).reduce((s, r) => s + r.stockValue, 0) || 1;
            return (data.regions || [])
              .map(
                (r) => `<tr>
                  <td><span class="badge ${REGION_TONE[r.region] ?? "idle"}">${esc(r.region)}</span></td>
                  <td class="num">${qty(r.skus)}</td>
                  <td class="num">${money(r.stockValue)}</td>
                  <td class="num">${((r.stockValue / totalValue) * 100).toFixed(1)}%</td>
                  <td class="num">${money(r.openPoValue)}</td>
                  <td class="num">${qty(r.openPoOrders)}</td>
                </tr>`,
              )
              .join("");
          })()}
        </tbody>
      </table></div>
    </section>`;

  main.querySelectorAll("tr.rowlink").forEach((tr) =>
    tr.addEventListener("click", () => (location.hash = `#/item/${tr.dataset.uid}`)),
  );
  /*
   * A tile opens its own list and nothing else (1.14): the tile's filter,
   * no search, region, facet or tag, and the default sort, so the list total
   * is the number on the tile. It used to set only the filter and keep what
   * the last visit to Inventory left, so "Suggested orders" (133 on the
   * 26 Aug copy) opened 36 after a search for "bolt" from China. The address
   * carries the filter, so Back and a reload show the same list.
   */
  main.querySelectorAll(".kpi.link").forEach((el) =>
    el.addEventListener("click", () => {
      Object.assign(invState, overviewTileState(el.dataset.filter));
      location.hash = overviewTileHash(el.dataset.filter);
    }),
  );
}

/* ---------- inventory ---------- */

async function renderInventory() {
  main.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Inventory</h1>
        <p class="page-sub">All synced SKUs with demand, cover and risk. On hand, committed, free stock and on order are platform figures built from MYOB transactions.</p>
      </div>
    </div>
    <div class="presets">
      <span class="presets-label">Quick views</span>
      ${presetButtonsHtml("data-preset")}
      <button class="chip-btn clear" id="inv-clear">Clear</button>
    </div>
    <div class="presets loc-checks" id="inv-loc-checks" hidden>
      <span class="presets-label" title="MYOB's location figures, as at the last sync">Location checks</span>
      ${LOCATION_CHECKS.map(
        (c) => `<button class="chip-btn" data-loc-check="${c.key}" title="${esc(c.title)}">${esc(c.label)} <span class="chip-count"></span></button>`,
      ).join("")}
    </div>
    <div class="toolbar">
      <input type="search" id="inv-q" placeholder="Search number, name, supplier, location…" value="${esc(invState.q)}" />
      <select id="inv-filter" aria-label="Filter">
        ${INVENTORY_FILTERS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}
      </select>
      <select id="inv-region" aria-label="Supplier region">
        ${INVENTORY_REGIONS.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}
      </select>
      <select id="inv-location" aria-label="Location"><option value="">All locations</option></select>
      <select id="inv-type" aria-label="Product type"><option value="">All product types</option></select>
      <select id="inv-finish" aria-label="Product finish"><option value="">All finishes</option></select>
      <select id="inv-tag" aria-label="Tag"><option value="">All tags</option></select>
    </div>
    <div id="inv-facet-note" class="hint" hidden></div>
    <div id="inv-table"><p class="loading">Loading items…</p></div>`;

  // Export what is on screen — the filtered view is the one they built.
  // Admins only (1.20): the server gives items.csv to nobody else.
  const head = main.querySelector(".page-head");
  if (head && userCan("admin")) {
    const actions = head.querySelector(".head-actions") ?? (() => {
      const el = document.createElement("div");
      el.className = "head-actions";
      head.appendChild(el);
      return el;
    })();
    const a = document.createElement("a");
    a.className = "btn";
    a.id = "inv-export";
    a.download = "";
    a.textContent = "Export this list";
    a.title = "Every item currently shown, with the filters applied";
    a.href = inventoryCsvUrl();
    actions.appendChild(a);
  }

  const q = document.getElementById("inv-q");
  const filter = document.getElementById("inv-filter");
  const region = document.getElementById("inv-region");
  filter.value = invState.filter;
  region.value = invState.region;
  loadFacetMenus();
  loadLocationMenu();

  main.querySelectorAll("[data-preset]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const preset = INVENTORY_PRESETS.find((p) => p.id === btn.dataset.preset);
      if (!preset) return;
      // A preset sets only what it names; anything else returns to default.
      Object.assign(invState, { q: "", filter: "all", region: "", location: "", sort: "risk", dir: "", page: 1 }, preset.state);
      renderInventory();
    }),
  );
  document.getElementById("inv-clear").addEventListener("click", () => {
    Object.assign(invState, { q: "", filter: "all", region: "", location: "", sort: "risk", dir: "", page: 1 });
    renderInventory();
  });
  let debounce;
  q.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      invState.q = q.value;
      invState.page = 1;
      loadInventoryTable();
    }, 300);
  });
  filter.addEventListener("change", () => {
    invState.filter = filter.value;
    invState.page = 1;
    loadInventoryTable();
  });
  region.addEventListener("change", () => {
    invState.region = region.value;
    invState.page = 1;
    loadInventoryTable();
  });
  document.getElementById("inv-location").addEventListener("change", (e) => {
    invState.location = e.currentTarget.value;
    invState.page = 1;
    loadInventoryTable();
  });
  // The location checks (1.21): each opens Inventory on its filter, as a quick view does.
  main.querySelectorAll("[data-loc-check]").forEach((btn) =>
    btn.addEventListener("click", () => {
      // Everything else back to its default, as an Overview tile does, so the list is exactly the chip's count.
      Object.assign(invState, overviewTileState(btn.dataset.locCheck));
      renderInventory();
    }),
  );
  await loadInventoryTable();
}

/*
 * MYOB's locations, fetched once a page (1.21): the Inventory location menu
 * and the Locations page read the same list, in walking order. Not kept past
 * a reload: the figures are as at the last sync.
 */
let locationListCache = null;

async function locationList() {
  if (!locationListCache || Date.now() - locationListCache.at > 60_000) {
    const data = await fetchJson("/api/insights/locations");
    locationListCache = { at: Date.now(), data };
  }
  return locationListCache.data;
}

/** The Inventory location menu, grouped by aisle. A server before 1.21 has no list: the menu stays hidden. */
async function loadLocationMenu() {
  const select = document.getElementById("inv-location");
  if (!select) return;
  try {
    const data = await locationList();
    const groups = new Map();
    for (const loc of data.locations) {
      if (!groups.has(loc.aisle)) groups.set(loc.aisle, []);
      groups.get(loc.aisle).push(loc);
    }
    select.innerHTML = `<option value="">All locations</option>${[...groups]
      .map(
        ([aisle, locs]) => `<optgroup label="${esc(aisle === "Other" ? "Other locations" : `Aisle ${aisle}`)}">${locs
          .map((l) => `<option value="${esc(l.uid)}">${esc(locationLabel(l))}${l.items ? ` (${qty(l.items)})` : ""}</option>`)
          .join("")}</optgroup>`,
      )
      .join("")}`;
    // A location in the address that the list lacks still shows as chosen.
    if (invState.location && !data.locations.some((l) => l.uid === invState.location)) {
      select.insertAdjacentHTML("beforeend", `<option value="${esc(invState.location)}">Unknown location</option>`);
    }
    select.value = invState.location;
  } catch {
    select.hidden = true;
  }
}

/** Items on the current inventory page, for instant row expansion. */
let invItems = new Map();
/** What the page calls the location the table is filtered to (its code, or its MYOB name), as the server echoed it (1.21). */
let invLocationName = null;
let invTargetCover = null;
let invLastDir = "desc";
/** /items/:uid for Inventory's expand panel, by its dated URL (withWindow). */
const itemDetailCache = new Map();

function currentDir() {
  return invState.dir || invLastDir;
}

/** Plain-English description of the list currently on screen. */
function activeViewSummary(total, filterIgnored = false) {
  const bits = [];
  const filterLabel = filterIgnored
    ? null
    : INVENTORY_FILTERS.find(([v]) => v === invState.filter)?.[1];
  if (invState.filter && invState.filter !== "all" && filterLabel) bits.push(filterLabel.toLowerCase());
  if (invState.region)
    bits.push(invState.region === "none" ? "unlabelled region" : `from ${invState.region}`);
  if (invState.location && invLocationName) bits.push(`at ${invLocationName}`);
  if (invState.q) bits.push(`matching “${invState.q}”`);
  const sortLabel = INVENTORY_SORTS.find(([v]) => v === invState.sort)?.[1] ?? "risk";
  // A gap sorts by the day it starts (1.11), so it reads as dates do.
  const dirWord =
    invState.sort === "gap"
      ? currentDir() === "asc" ? "soonest first" : "latest first"
      : currentDir() === "asc" ? "lowest first" : "highest first";
  return `${qty(total)} ${bits.length ? bits.join(", ") : "items"} · sorted by ${sortLabel.toLowerCase()}, ${dirWord}`;
}

async function loadInventoryTable() {
  const container = document.getElementById("inv-table");
  if (!container) return;
  container.innerHTML = '<p class="loading">Loading items…</p>';
  const params = new URLSearchParams({
    q: invState.q,
    filter: invState.filter,
    region: invState.region,
    sort: invState.sort,
    page: String(invState.page),
  });
  if (invState.dir) params.set("dir", invState.dir);
  if (invState.productType) params.set("productType", invState.productType);
  if (invState.productFinish) params.set("productFinish", invState.productFinish);
  if (invState.tag) params.set("tag", invState.tag);
  if (invState.location) params.set("location", invState.location);
  const data = await fetchJson(withWindow(`/api/insights/items?${params}`));
  invItems = new Map(data.items.map((i) => [i.uid, i]));
  // MYOB's location figures (1.21). A server before 1.21 sends none: no
  // Location column, no checks, and a location filter it ignored is said so.
  const hasLocations = data.locationChecks != null;
  // A 1.21 server that could not read MYOB's location figures says so with null.
  const locationsFailed = "locationChecks" in data && data.locationChecks == null;
  invLocationName = data.location?.code ? locationShortName(data.location) : null;
  const atLocation = hasLocations ? (data.location?.uid ? data.location : data.searchLocation) : null;
  showLocationChecks(data);
  invTargetCover = data.targetCoverWeeks ?? null;
  invLastDir = data.dir ?? "desc";
  // A server that does not know the requested sort (cover_incl on 1.2) falls
  // back to risk and says so in data.sort; follow it, so the arrow and the
  // summary describe the order actually on screen.
  if (data.sort && data.sort !== invState.sort) {
    invState.sort = data.sort;
    invState.dir = "";
  }
  // Likewise a filter it does not know (below_lead on 1.2) lists everything.
  // No echo of the filter comes back, so the tell is a 1.2 item shape.
  const filterIgnored =
    (invState.filter === "below_lead" &&
      data.items.length > 0 &&
      !("coverWeeksInclOnOrder" in data.items[0])) ||
    // The gap filters (1.11) on a server before 1.10, which has no gap fields.
    (GAP_FILTERS.has(invState.filter) && data.items.length > 0 && !hasGapFields(data.items[0])) ||
    // cover_lt2 (1.14) on a server before 1.14: no item shape tells, so 1.14
    // echoes the filter it applied and anything earlier sends none. A guess
    // from the page missed a Cover-sorted list, whose first page is all under
    // 2 weeks even unfiltered.
    (invState.filter === "cover_lt2" && data.filter !== "cover_lt2") ||
    // min_zero / min_set (1.15) on a server before 1.15, which echoes "all".
    (MIN_ZERO_FILTERS.has(invState.filter) && data.filter !== invState.filter) ||
    // The location checks (1.21) on a server before 1.21, which echoes "all".
    (LOCATION_CHECK_FILTERS.has(invState.filter) && data.filter !== invState.filter);
  // A location the server didn't apply (before 1.21) lists everything: say so.
  const locationIgnored = Boolean(invState.location) && data.location?.uid !== invState.location;

  syncInventoryUrl();
  // Built once in renderInventory, so it went stale on every filter, sort or
  // page change made here and exported the previous view.
  const exportLink = document.getElementById("inv-export");
  if (exportLink) exportLink.href = inventoryCsvUrl();

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  // One list, so the empty row and the expand row (which counts these
  // headers) always span the whole table. Both were typed by hand, as 13 and
  // 12, so the expand row stopped one column short of a 13-column table.
  const headers = [
    '<th class="caret-h"></th>',
    sortTh("risk", "risk", "Risk"),
    sortTh("number", null, "Item"),
    ...(hasLocations
      ? ['<th title="The default (picking) location in MYOB, and how many other locations the item is linked to">Location</th>']
      : []),
    ...(atLocation
      ? [`<th class="num src-myob-h" title="MYOB's quantity at ${esc(atLocation.code ? locationHover(atLocation) : "this location")}, as at the last sync: a MYOB location figure, beside the item's total under On hand">At ${esc(atLocation.code ? locationShortName(atLocation) : "location")}</th>`]
      : []),
    sortTh("on_hand", null, "On hand", "num"),
    sortTh("committed", "committed", "Committed", "num"),
    sortTh("available", "free_stock", "Free stock", "num"),
    sortTh("min_level", "min_stock", "Min stock", "num"),
    sortTh("incoming", "incoming", "On order", "num"),
    sortTh("weekly", "weekly_demand", "Weekly demand", "num wrap-h"),
    sortTh("cover", "cover", "Cover excl. on order", "wrap-h"),
    sortTh("cover_incl", "cover_incl", "Cover incl. on order", "wrap-h"),
    sortTh("gap", "gap", "Gap before delivery", "wrap-h"),
    sortTh("value", null, "Stock value", "num"),
    sortTh("used_in", "used_in", "Used in", "num"),
    "<th>Tags</th>",
  ];
  container.innerHTML = `
    ${historicalNotice(data)}
    <p class="view-summary">${esc(activeViewSummary(data.total, filterIgnored))}</p>
    ${
      locationIgnored
        ? '<div class="notice warn">This server can\'t filter by location yet, so every location is listed.</div>'
        : ""
    }
    ${
      locationsFailed
        ? '<div class="notice warn">MYOB\'s location figures could not be read just now, so locations, the location menu and the location checks are left out. Reload to try again.</div>'
        : ""
    }
    ${hasLocations ? locationsAsAtHintHtml(data, atLocation) : ""}
    ${data.searchLocation && !invState.location ? searchLocationNoteHtml(data.searchLocation) : ""}
    <div class="table-wrap"><table>
      <thead><tr>${headers.join("")}</tr></thead>
      <tbody>
        ${
          data.items.length
            ? data.items
                .map(
                  (i) => `<tr class="rowlink inv-row" data-uid="${esc(i.uid)}">
                    <td class="caret">▸</td>
                    <td>${riskPill(i.risk.score)}</td>
                    <td><a href="#/item/${esc(i.uid)}"><strong>${esc(i.number ?? "—")}</strong></a><br /><span class="muted">${esc((i.name ?? "").slice(0, 60))}</span></td>
                    ${hasLocations ? `<td>${locationCellHtml(i.locationSummary)}</td>` : ""}
                    ${atLocation ? atLocationTdHtml(i.locationSummary?.at) : ""}
                    <td class="num">${qty(i.qtyOnHand)}</td>
                    <td class="num">${qty(i.qtyCommitted)}</td>
                    <td class="num"><strong>${qty(i.qtyFreeStock)}</strong></td>
                    <td class="num">${minStockCell(i)}</td>
                    <td class="num">${qty(i.incomingQty)}</td>
                    <td class="num">${i.demand.weekly ? i.demand.weekly.toFixed(1) : "—"}</td>
                    <td>${coverFmt(i.coverWeeks, i.demand.basis)}</td>
                    <td>${coverInclFmt(i)}</td>
                    <td class="gap-cell">${gapCellHtml(i.gap ?? null, i.gapStatus ?? null, hasGapFields(i), i.qtyFreeStock != null)}</td>
                    <td class="num">${money(i.currentValue)}</td>
                    <td class="num" title="${esc(usedInTitle(i))}">${usedInCount(i) || "—"}</td>
                    <td>${flagChips(i.flags)}</td>
                  </tr>`,
                )
                .join("")
            : `<tr><td colspan="${headers.length}" class="muted">No items match this view.${
                GAP_FILTERS.has(invState.filter) && isHistorical()
                  ? " Gaps and overdue POs are worked out for today only: MYOB keeps no history of open POs or their dates."
                  : ""
              } <button class="linkish" id="inv-empty-clear">Clear filters</button></td></tr>`
        }
      </tbody>
    </table></div>
    <div class="pager">
      <button class="btn small" id="prev" ${data.page <= 1 ? "disabled" : ""}>&larr; Prev</button>
      <span>Page ${data.page} of ${pages} · ${qty(data.total)} items · click a row to expand</span>
      <button class="btn small" id="next" ${data.page >= pages ? "disabled" : ""}>Next &rarr;</button>
    </div>`;

  container.querySelector("#inv-empty-clear")?.addEventListener("click", () => {
    Object.assign(invState, { q: "", filter: "all", region: "", location: "", sort: "risk", dir: "", page: 1 });
    renderInventory();
  });

  // Click a column to sort by it; click the active column to flip direction.
  container.querySelectorAll("th.sortable").forEach((header) =>
    header.addEventListener("click", () => {
      const key = header.dataset.sort;
      if (invState.sort === key) {
        invState.dir = currentDir() === "desc" ? "asc" : "desc";
      } else {
        invState.sort = key;
        invState.dir = ""; // start in this column's most useful direction
      }
      invState.page = 1;
      loadInventoryTable();
    }),
  );

  container.querySelectorAll("tr.inv-row").forEach((tr) =>
    tr.addEventListener("click", (e) => {
      if (e.target.closest("a")) return; // item-number link still navigates
      toggleExpandRow(tr, invItems, headers.length, { targetCoverWeeks: invTargetCover });
    }),
  );
  container.querySelector("#prev")?.addEventListener("click", () => {
    invState.page -= 1;
    loadInventoryTable();
  });
  container.querySelector("#next")?.addEventListener("click", () => {
    invState.page += 1;
    loadInventoryTable();
  });
  container.querySelector("[data-only-location]")?.addEventListener("click", (e) => {
    Object.assign(invState, { q: "", location: e.currentTarget.dataset.onlyLocation, page: 1 });
    renderInventory();
  });
}

/* ---------- 1.21: locations in the Inventory table ---------- */

/** The Location cell: the default location, plus "+N more", every location on hover. */
function locationCellHtml(summary) {
  const cell = locationCellModel(summary, qty);
  if (!cell) return '<span class="muted">—</span>';
  if (!cell.main) return `<span class="muted" title="${esc(cell.title)}">none</span>`;
  return `<span class="loc-code${cell.noDefault ? " no-default" : ""}" title="${esc(cell.title)}">${esc(cell.main)}</span>${
    cell.more > 0 ? ` <span class="muted">+${cell.more} more</span>` : ""
  }${cell.noDefault ? '<br /><span class="badge warn" title="MYOB holds this item at a location but no default location is set">no default</span>' : ""}`;
}

/** The "At BC4" cell: MYOB's quantity at the location filtered to, or searched by. */
function atLocationTdHtml(at) {
  const cell = atLocationCell(at, qty);
  return `<td class="num ${cell.tone}" title="${esc(cell.title)}">${esc(cell.text)}${
    cell.note ? `<br /><span class="muted">${esc(cell.note)}</span>` : ""
  }</td>`;
}

/** A search that is a location's code (or its MYOB name) also lists what is linked to it: say so, with the way to that list alone. */
function searchLocationNoteHtml(loc) {
  const name = locationShortName(loc);
  const what = name !== loc.code
    ? `${esc(name)} (MYOB code “${esc(loc.code)}”) is a location`
    : `${esc(loc.code)} is a location`;
  return `<p class="hint">${what}: the items linked to it are listed with their quantity there, beside anything else that matches.
    <button type="button" class="linkish" data-only-location="${esc(loc.uid)}">Show only ${esc(name)}</button></p>`;
}

/**
 * When MYOB's location figures were read, said on screen (plan A2.7), and that
 * they are today's at a past date: MYOB keeps no location history.
 */
function locationsAsAtHintHtml(data, atLocation) {
  const when = data.locationsAsOf;
  const what = atLocation ? `Location and At ${esc(atLocation.code ? locationShortName(atLocation) : "location")}` : "Location";
  return `<p class="hint loc-asat">${what}: MYOB location figures, ${esc(asAtWords(when))}${
    isHistorical() ? `, today's: MYOB keeps no location history, so they are not ${esc(dateFmt(windowState.asAt))}'s, and nor are the location checks` : ""
  }.</p>`;
}

/** The location check chips (1.21): counts over every item, from the server. Hidden before 1.21. */
function showLocationChecks(data) {
  const bar = document.getElementById("inv-loc-checks");
  if (!bar) return;
  const counts = data.locationChecks;
  bar.hidden = !counts;
  if (!counts) return;
  for (const btn of bar.querySelectorAll("[data-loc-check]")) {
    const key = btn.dataset.locCheck;
    btn.querySelector(".chip-count").textContent = qty(counts[key] ?? 0);
    btn.classList.toggle("on", invState.filter === key);
  }
  const label = bar.querySelector(".presets-label");
  if (label && data.locationsAsOf) label.title = `MYOB's location figures, as at ${nzDateTime(data.locationsAsOf)}`;
}

/*
 * The minimum stock level and how it was reached, in words. One helper, so the
 * inventory column, the expanded row, the item page and the cart all describe
 * the same figure the same way.
 */
function minStockBasis(m) {
  if (!m) return "";
  return m.basis === "manual"
    ? `Set by hand${m.setAt ? ` on ${dateFmt(m.setAt)}` : ""}`
    : `${m.windowMonths}-month consumption × lead time${m.setAt ? `, set ${dateFmt(m.setAt)}` : ""}`;
}

/** Read-only on the inventory list — it is changed under Purchasing. */
function minStockCell(i) {
  if (i.minLevel == null)
    return '<span class="muted" title="No minimum stock level set — see Purchasing › Minimum stock review">—</span>';
  const below = i.flags.includes("below_min");
  return `<span class="${below ? "min-below" : ""}" title="${esc(minStockBasis(i.minStock))}${below ? " · free stock is below it" : ""}">${qty(i.minLevel)}</span>`;
}

/** The lead-time stock line of a purchase rationale: the applied minimum, or the live term. */
function leadStockLine(r) {
  if (r.leadStockSource === "minimum")
    return `+ minimum stock ${qty(r.minLevel)}`;
  return r.leadTimeWeeks
    ? `+ ${qty(r.leadStock)} to last the ${r.leadTimeWeeks}w lead time (no minimum set)`
    : "+ no lead-time stock (lead time not measured, no minimum set)";
}

/*
 * Open or close the inline panel under a list row.
 *
 * The caller says where the row's item comes from (anything with get(uid): a
 * Map of the rows on screen), how many columns the panel spans (its header
 * count, so the panel is always full width) and the context the panel quotes
 * (the target cover). It used to read Inventory's own globals for all three,
 * so no other list could use it; the Order list's by-item view (1.6) will
 * pass its own. Inventory passes invItems, its header count (15 from 1.11) and its
 * target cover, which is what this read before, so it opens exactly as it did.
 * By item (1.6) passes the one item it fetched, its own header count (16 from 1.11),
 * the "Why this quantity" and suppliers section (ctx.extraHtml) and the item
 * detail it already holds (ctx.detail), so the demand chart isn't fetched twice.
 */
function toggleExpandRow(tr, lookup, colspan, ctx = {}) {
  const next = tr.nextElementSibling;
  if (next?.classList.contains("expand-row")) {
    next.remove();
    tr.classList.remove("expanded");
    tr.querySelector(".caret").textContent = "▸";
    return;
  }
  const item = lookup?.get(tr.dataset.uid);
  if (!item) return;
  const cols = colspan || tr.closest("table")?.tHead?.rows[0]?.cells.length || tr.cells.length;
  tr.insertAdjacentHTML(
    "afterend",
    `<tr class="expand-row"><td colspan="${cols}">${expandPanelHtml(item, ctx)}</td></tr>`,
  );
  tr.classList.add("expanded");
  tr.querySelector(".caret").textContent = "▾";
  loadExpandExtras(item.uid, tr.nextElementSibling.querySelector(".expand-extra"), ctx.detail ?? null);
}

/**
 * Scroll an element into view, smoothly where the browser honours it. Some
 * embedded webviews ignore `behavior: "smooth"` entirely, and a jump control
 * that silently does nothing is worse than an abrupt one — so if nothing has
 * moved shortly after, fall back to an instant jump.
 */
function scrollIntoViewSafely(el, block = "start") {
  if (!el) return;
  const before = window.scrollY;
  const offset = block === "center" ? window.innerHeight / 3 : 12;
  const target = Math.max(el.getBoundingClientRect().top + before - offset, 0);
  el.scrollIntoView({ behavior: "smooth", block });
  setTimeout(() => {
    const moved = Math.abs(window.scrollY - before) > 2;
    if (!moved && Math.abs(target - before) > 2) window.scrollTo(0, target);
  }, 300);
}

/* ---------- pack pull (inferred demand) ---------- */

/**
 * Everything the pack-pull explanation needs, derived once. The inventory
 * expand panel and the item page both render from this so the number, the
 * wording and the percentage can never disagree between the two views.
 */
function packPull(i) {
  const p = i.potential;
  if (!p || !(p.qtyWindow > 0)) return null;
  const measuredWeekly = i.demand.weekly || 0;
  return {
    units: p.qtyWindow,
    weekly: p.weekly,
    parentCount: p.parentCount,
    months: i.demand.windowMonths,
    measuredWeekly,
    // Null when the item has no measured demand at all — a percentage on top
    // of zero says nothing, and that case needs different words anyway.
    upliftPct: measuredWeekly > 0 ? Math.round((p.weekly / measuredWeekly) * 100) : null,
  };
}

/** The single plain-English sentence that explains the figure. */
function packPullSentence(pp) {
  const one = pp.parentCount === 1;
  const packs = `${pp.parentCount} pack${one ? "" : "s"}`;
  const them = one ? "it" : "them";
  if (pp.upliftPct == null)
    return `${packs} containing this item sold without being rebuilt. Replacing ${them} would need about
      <strong>${qty(pp.units)} units</strong> of this item &mdash; and because nothing else moved, its demand
      and cover currently read as if it were never used at all.`;
  // Past a few hundred percent the figure stops reading as a percentage and
  // starts reading as a typo, so say it as a multiple instead.
  const size =
    pp.upliftPct >= 300
      ? `<strong>${Math.round(pp.weekly / pp.measuredWeekly)}&times; the ${pp.measuredWeekly.toFixed(1)} a week
         measured here</strong>`
      : `roughly <strong>${pp.upliftPct}% on top</strong> of the ${pp.measuredWeekly.toFixed(1)} a week
         measured here`;
  return `${packs} containing this item sold without being rebuilt. Replacing ${them} would need about
    <strong>${qty(pp.units)} more units</strong> over the last ${pp.months} months
    (~${pp.weekly.toFixed(1)} a week) &mdash; ${size}.`;
}

/** Measured vs potential weekly demand, to size the gap at a glance. */
function packPullBar(pp) {
  const total = pp.measuredWeekly + pp.weekly;
  if (!(total > 0)) return "";
  const measuredPct = Math.round((pp.measuredWeekly / total) * 100);
  return `
    <div class="pp-bar" role="img"
         aria-label="Measured ${pp.measuredWeekly.toFixed(1)} per week, potential pack pull ${pp.weekly.toFixed(1)} per week">
      <span class="pp-seg measured" style="width:${measuredPct}%"></span>
      <span class="pp-seg potential" style="width:${100 - measuredPct}%"></span>
    </div>
    <p class="pp-legend">
      <span><i class="pp-key measured"></i>Measured demand ${pp.measuredWeekly.toFixed(1)}/wk</span>
      <span><i class="pp-key potential"></i>Potential pack pull +${pp.weekly.toFixed(1)}/wk</span>
    </p>`;
}

/**
 * The compact version for the inventory expand panel. A bare "+3,073" row read
 * as another demand figure staff should act on, which is the one thing this
 * number must never be taken for — so it is boxed, labelled as not counted,
 * and says in words what it would mean.
 */
function packPullCallout(i) {
  const pp = packPull(i);
  if (!pp) return "";
  return `
    <div class="pp-callout">
      <p class="pp-head">
        <span class="term" title="${esc(TERMS.potential.short)}">Potential pack pull</span>
        <span class="pp-figure">+${qty(pp.units)}</span>
        <span class="badge brand">Not counted above</span>
      </p>
      <p class="pp-body">${packPullSentence(pp)}</p>
      <p class="pp-body muted">Open the item to see which packs and the sold &minus; built &minus; bought working.</p>
    </div>`;
}

/**
 * The full explanation on the item page. Ordered the way a person asks the
 * question: what it means, how big it is next to real demand, then the
 * per-pack arithmetic. The column headings carry the operators (− − = ×) so
 * the table reads as the sum it is rather than six unrelated numbers.
 */
function packPullPanel(i, parents) {
  const pp = packPull(i);
  if (!pp) return "";
  const months = i.demand.windowMonths;
  return `
    <section class="panel" id="pack-pull">
      <h2>Demand hiding in packs <span class="badge brand">not counted anywhere else</span></h2>

      <div class="pp-callout lead">
        <p class="pp-head">
          <span class="pp-figure big">+${qty(pp.units)}</span>
          <span class="muted">units of potential pull over ${months} months</span>
        </p>
        <p class="pp-body">${packPullSentence(pp)}</p>
        ${packPullBar(pp)}
      </div>

      <p class="hint">MYOB never recorded these movements &mdash; the packs left the door out of stock built
      earlier &mdash; so this figure is worked out, not observed. It is shown on its own and is
      <strong>never</strong> added to weekly demand, cover, purchase suggestions or the risk score. Treat it as
      a prompt to check whether these packs are due to be rebuilt, not as stock to order.</p>

      <h3 class="sub-h">Where it comes from</h3>
      <p class="hint">For each pack: what sold, minus what was built, minus what was bought in, leaves the packs
      that were never replaced. Multiply by how many of this item each pack takes.</p>
      <div class="table-wrap"><table class="pp-table">
        <thead><tr>
          <th>Pack that sold</th>
          <th class="num" title="Units of the pack invoiced in the window">Sold ${months}m</th>
          <th class="num" title="Units of the pack made by MYOB build transactions in the window">&minus; Built</th>
          <th class="num" title="Units of the pack bought in ready-made from a supplier">&minus; Bought</th>
          <th class="num" title="Packs that sold but were never replaced — these came from stock built earlier">= Never replaced</th>
          <th class="num" title="How many of this item one pack takes">&times; Per pack</th>
          <th class="num" title="Units of this item that rebuilding those packs would pull">= Potential pull</th>
        </tr></thead>
        <tbody>
          ${parents
            .map(
              (p) => `<tr>
                <td>${itemLink(p.uid, p.number ?? "—")}<br /><span class="muted">${esc((p.name ?? "").slice(0, 40))}</span></td>
                <td class="num">${qty(p.sold_window)}</td>
                <td class="num">${qty(p.built_window)}</td>
                <td class="num">${qty(p.bought_window)}</td>
                <td class="num">${qty(p.unexplained_units)}</td>
                <td class="num">${qty(p.qty_per)}</td>
                <td class="num"><strong>+${qty(p.potential_qty)}</strong></td>
              </tr>`,
            )
            .join("")}
        </tbody>
        <tfoot><tr>
          <td colspan="6">Total potential pull</td>
          <td class="num"><strong>+${qty(pp.units)}</strong></td>
        </tr></tfoot>
      </table></div>
    </section>`;
}

function kvRow(label, value, cls = "") {
  return `<div class="kv ${cls}"><span>${label}</span><span>${value}</span></div>`;
}

/**
 * Inline detail panel, rendered instantly from the items-list payload.
 * `ctx.targetCoverWeeks` is the target the cover row quotes; the caller
 * passes it (1.5) rather than this reading Inventory's. `ctx.extraHtml` is a
 * section the caller adds under the three columns (By item's "Why this
 * quantity" and suppliers on file, 1.6); Inventory passes none.
 */
function expandPanelHtml(i, ctx = {}) {
  const targetCover = ctx.targetCoverWeeks ?? null;
  const s = i.suggestion;
  const stockValue =
    i.currentValue != null
      ? i.currentValue
      : i.averageCost != null && i.qtyOnHand != null
        ? i.averageCost * i.qtyOnHand
        : null;

  const position = `
    <h3>Position</h3>
    ${kvRow("On hand", `${qty(i.qtyOnHand)}${derivationNote(i)}`)}
    ${kvRow("Committed", `${qty(i.qtyCommitted)}${committedNote(i)}`)}
    ${kvRow("Free stock (on hand − committed)", `<strong>${qty(i.qtyFreeStock)}</strong>`)}
    ${kvRow("On order (open POs)", `${qty(i.incomingQty)} <span class="expand-next">${ctx.detail ? nextDeliveryHtml(ctx.detail, "next-note") : ""}</span>`)}
    ${kvRow("Available (free stock + on order)", qty(i.qtyAvailable))}
    ${kvRow(
      "Minimum stock",
      i.minLevel == null
        ? '<span class="muted">not set</span>'
        : `${qty(i.minLevel)} <span class="muted">(${esc(minStockBasis(i.minStock))})</span>`,
    )}
    ${i.myobMinLevel ? kvRow("MYOB min level (reference only)", qty(i.myobMinLevel), "muted-row") : ""}
    ${kvRow("Avg cost", money(i.averageCost))}
    ${kvRow("Stock value", money(stockValue))}
    ${
      i.excess
        ? kvRow(
            "Excess beyond target cover",
            `<span class="potential-val">${qty(i.excess.units)} units · ${money(i.excess.value)}</span>`,
          )
        : ""
    }`;

  const demand = `
    <h3>Demand &amp; cover</h3>
    ${kvRow("Weekly demand", `${i.demand.weekly ? i.demand.weekly.toFixed(1) : "0"} <span class="muted">(${i.demand.basis === "none" ? "no activity" : i.demand.basis + " basis"})</span>`)}
    ${kvRow(`Cover excl. on order${targetCover ? ` (target ${coverLabel(targetCover)})` : ""}`, coverFmt(i.coverWeeks, i.demand.basis))}
    ${kvRow(`Cover incl. on order${i.leadTimeWeeks ? ` (lead ${coverLabel(i.leadTimeWeeks)})` : ""}`, coverInclFmt(i))}
    ${kvRow(`Direct sales · last ${i.demand.windowMonths}m / ${i.demand.longMonths}m`, `${qty(i.demand.directWindow)} / ${qty(i.demand.directLong)}`)}
    ${kvRow(`Via builds · last ${i.demand.windowMonths}m / ${i.demand.longMonths}m`, `${qty(i.demand.componentWindow)} / ${qty(i.demand.componentLong)}`)}
    ${packPullCallout(i)}
    ${kvRow(
      "Used in finished products",
      i.parentCountDeep > i.parentCount
        ? `${i.parentCountDeep} <span class="muted">(${i.parentCount} direct + via sub-assemblies)</span>`
        : i.parentCount || "—",
    )}
    ${kvRow("Components (if assembled)", i.componentCount || "—")}`;

  const action = `
    <h3>Why &amp; action</h3>
    <p class="expand-risk">${riskPill(i.risk.score)} ${flagChips(i.flags)}</p>
    ${
      i.risk.factors.length
        ? `<ul class="expand-factors">${i.risk.factors
            .map((f) => `<li>${esc(f.label)} <span class="muted">(+${f.points})</span></li>`)
            .join("")}</ul>`
        : '<p class="muted">No risk factors triggered.</p>'
    }
    ${
      s
        ? `<div class="explain">
            <strong>${
              ctx.suggestionOwner
                ? `With its usual supplier (${esc(ctx.suggestionOwner)}): ~${qty(s.qty)} units.`
                : `Suggest ordering ~${qty(s.qty)} units.`
            }</strong>
            <ul>
              <li>${s.rationale.weeklyDemand}/wk × ${s.rationale.targetCoverWeeks}w target ${leadStockLine(s.rationale)}</li>
              <li>less free stock ${qty(s.rationale.freeStock)} and incoming ${qty(s.rationale.incoming)}</li>
              ${s.rationale.reorderMultiple ? `<li>rounded to reorder multiple of ${qty(s.rationale.reorderMultiple)}</li>` : ""}
            </ul>
          </div>`
        : ""
    }
    ${kvRow(
      "Supplier",
      `${regionChip(i.supplierRegion, i.supplierRegionSource)} ${esc(i.supplierName ?? "—")}
       ${supplierSourceBadge(i.supplierSource)}${
         i.supplierCount > 1
           ? ` <span class="muted">+${i.supplierCount - 1} alternate</span>`
           : ""
       }`,
    )}
    ${i.supplierItemNumber ? kvRow("Supplier item no", esc(i.supplierItemNumber)) : ""}`;

  return `
    <div class="expand-panel">
      <div class="expand-grid">
        <div>${position}</div>
        <div>${demand}</div>
        <div>${action}</div>
      </div>
      ${ctx.extraHtml ? `<div class="expand-order">${ctx.extraHtml}</div>` : ""}
      <div class="expand-extra"><p class="loading">Loading 12-month demand and recent movements…</p></div>
      <p class="expand-foot"><a href="#/item/${esc(i.uid)}">Open full item page &rarr;</a></p>
    </div>`;
}

/**
 * Lazily add the demand chart + latest movements from the item detail API.
 * A caller already holding the detail for the dates on screen passes it
 * (`known`, By item in 1.6) and nothing is fetched.
 */
async function loadExpandExtras(uid, el, known = null) {
  if (!el) return;
  try {
    // Keyed by the dated URL, like orderItemDetails: a detail fetched at a
    // past date carries no ETAs (1.9) and must not stand in for today's.
    const url = withWindow(`/api/insights/items/${encodeURIComponent(uid)}`);
    let detail = known ?? itemDetailCache.get(url);
    if (!detail) {
      detail = await fetchJson(url);
      itemDetailCache.set(url, detail);
    }
    const moves = (detail.movements || []).slice(0, 5);
    // 1.21: whole documents, each line with its location, never half a move.
    const groups = Array.isArray(detail.movementGroups) ? previewGroups(detail.movementGroups, 5) : null;
    // 1.9: the next delivery beside On order, and the incoming list below.
    const next = el.closest(".expand-panel")?.querySelector(".expand-next");
    if (next && !next.innerHTML.trim()) next.innerHTML = nextDeliveryHtml(detail, "next-note");
    el.innerHTML = `
      <div class="expand-extra-grid">
        <div>
          <h3>Demand — ${detail.chartMonths ?? 12} months to ${dateFmt(windowState.asAt)}</h3>
          <div class="bars small">${demandBarsHtml(detail.monthlyDemand, 48, detail.chartMonths ?? 12)}</div>
        </div>
        <div>
          <h3>Latest movements (MYOB evidence)</h3>
          ${
            groups
              ? groups.length
                ? `<div class="table-wrap"><table>${groups.map((g) => movementGroupRowsHtml(g, { compact: true })).join("")}</table></div>`
                : '<p class="muted">No movements in the synced window.</p>'
              : moves.length
              ? `<div class="table-wrap"><table>
                  <tbody>${moves
                    .map((m) => {
                      const [label, tone] = MOVEMENT_KIND[m.kind] ?? [m.kind, "idle"];
                      return `<tr>
                        <td><span class="badge ${tone}">${esc(label)}</span></td>
                        <td>${esc(m.doc ?? "—")}</td>
                        <td>${dateFmt(m.date)}</td>
                        <td class="num">${m.delta > 0 ? "+" : ""}${qty(m.delta)}</td>
                        <td class="muted">${esc((m.counterparty ?? m.description ?? "").slice(0, 40))}</td>
                      </tr>`;
                    })
                    .join("")}</tbody>
                </table></div>`
              : '<p class="muted">No movements in the synced window.</p>'
          }
        </div>
      </div>
      ${expandGapHtml(detail)}
      ${incomingCompactHtml(detail)}`;
  } catch (err) {
    el.innerHTML = `<p class="muted">Could not load activity: ${esc(err.message)}</p>`;
  }
}


/* ---------- derivation: show the working behind every position number ---------- */

const ANCHOR_LABEL = {
  opening_balance: "opening balance",
  // Present whenever the reader picks a date before the conversion balance.
  // Missing, this rendered the raw column value — "opening_balance_rolled_back"
  // — into a sentence shown to warehouse staff.
  opening_balance_rolled_back: "opening balance, worked backwards",
  myob_adjustment: "stocktake recorded in MYOB",
  manual: "count entered by Allied",
  csv_import: "count imported by Allied",
};

/**
 * How this on-hand figure was reached: the anchor it started from, and the
 * movements applied since. The client is auditing these numbers against their
 * own spreadsheets, so an unexplained figure is one they will not act on.
 */
function derivationNote(i) {
  if (!i.anchorDate) return "";
  const src = ANCHOR_LABEL[i.anchorSource] ?? i.anchorSource;
  const moves = i.movementsSinceAnchor ?? 0;
  const sign = moves > 0 ? "+" : "";
  const detail =
    `${qty(i.anchorQty)} at the ${src} on ${dateFmt(i.anchorDate)}` +
    (moves ? `, ${sign}${qty(moves)} from movements since` : ", no movements since");
  const diverged =
    i.divergence != null && Math.abs(i.divergence) > 0.001
      ? ` <span class="badge warn" title="MYOB says ${qty(i.myobOnHand)}">MYOB differs by ${qty(i.divergence)}</span>`
      : "";
  return ` <span class="muted" title="${esc(detail)}">·&nbsp;why?</span>${diverged}`;
}

/** Committed is our own sum of open sale orders, and it often beats MYOB's. */
function committedNote(i) {
  const mine = i.qtyCommitted ?? 0;
  const theirs = i.myobCommitted ?? 0;
  if (Math.abs(mine - theirs) < 0.001) return "";
  return ` <span class="badge warn" title="Counted from open sale orders. MYOB reports ${qty(theirs)}, which would read as ${theirs < mine ? "free-to-sell stock that is already promised" : "stock withheld that is actually available"}.">MYOB says ${qty(theirs)}</span>`;
}

/* ---------- item detail ---------- */

function sourceBadge(source, confidence, buildCount, shadowedQty, shadowedBuilds) {
  if (source === "user") {
    // A user row supersedes any derived observation for the same pair. Show
    // the disagreement rather than hiding it.
    // 1.22: worded as the recipe panel words it (one label per concept).
    const note =
      shadowedQty != null
        ? `<br /><span class="muted" title="MYOB builds observed a different quantity">replaces ${qty(shadowedQty)} seen in builds${
            shadowedBuilds ? ` (${shadowedBuilds} build${shadowedBuilds === 1 ? "" : "s"})` : ""
          }</span>`
        : "";
    return `<span class="badge brand">Allied-entered</span>${note}`;
  }
  if (source === "myob") {
    // MYOB's own Bill of Materials — the product's stated recipe, and the only
    // source that covers pre-packed kits, which never produce a build.
    return `<span class="badge ok" title="MYOB's own Bill of Materials for this product">MYOB recipe</span>`;
  }
  // 1.22: "Seen in N builds", as the recipe panel and the AutoBuild page say it; the confidence stays on hover.
  const pct = Math.round((confidence ?? 0) * 100);
  const n = Number(buildCount ?? 0);
  return `<span class="badge idle" title="Known from ${n} MYOB build transaction${n === 1 ? "" : "s"}. Confidence ${pct}%: it grows with each build that agrees.">Seen in ${n} build${n === 1 ? "" : "s"}</span>`;
}

/** Buildability: from stock as it sits, and including building sub-assemblies. */
function buildabilityHtml(b) {
  if (!b) return "";
  const line = (label, r, note) => {
    if (!r) return "";
    const constraint = r.constraint
      ? ` — first limited by ${itemLink(r.constraint.uid, r.constraint.number ?? "—")}`
      : "";
    return `<li><strong>${label}: ${qty(r.maxUnits)} unit(s)</strong>${constraint}<br /><span class="muted">${note}</span></li>`;
  };
  if (!b.multiLevel) {
    return `<p class="hint">Buildable now from free component stock:
      <strong>${b.asIs == null ? "unknown" : qty(b.asIs.maxUnits)} unit(s)</strong>${
        b.asIs?.constraint
          ? ` — first limited by ${itemLink(b.asIs.constraint.uid, b.asIs.constraint.number ?? "—")}`
          : ""
      }</p>`;
  }
  const unlocked = (b.withSubBuilds?.maxUnits ?? 0) - (b.asIs?.maxUnits ?? 0);
  return `<div class="explain">
      <strong>Buildable now — two answers, because this product contains sub-assemblies:</strong>
      <ul>
        ${line("From stock as it sits", b.asIs, "Counts sub-assemblies only as finished units already on the shelf.")}
        ${line("Including building sub-assemblies first", b.withSubBuilds, "Adds what each sub-assembly could be made from, using its own components.")}
      </ul>
      ${
        unlocked > 0
          ? `Doing the sub-assembly work first unlocks <strong>${qty(unlocked)} more unit(s)</strong>.`
          : "Building sub-assemblies first would not unlock any more units."
      }
      <br /><span class="muted">Both use free stock (on hand &minus; committed) and ignore incoming purchase orders.
      A base part needed by two branches is only spent once, so the second figure is what could
      actually be made, not a ceiling.</span>
    </div>`;
}

/*
 * The purchase-order rows of "Commitments & incoming" (1.2).
 *
 * Each row shows what is still to arrive on that line, and the rows add up to
 * On order: the server sends only lines that count, from the same rule On
 * order uses. Before 1.2 the list showed what was ordered on every line of
 * every document MYOB calls Open, reversals included, so BP1675G listed five
 * rows (34,600) against one PO, 00023060, with 11,000 coming. A server before
 * 1.2 sends no `outstanding`: its rows keep the old "Qty" heading and get no
 * total, because they don't add up to On order.
 *
 * The list is today's even at a past date, so the total says so there.
 */
function incomingRows(incoming) {
  if (!incoming?.length) return "";
  const hasOutstanding = incoming.some((o) => o.outstanding != null);
  const total = incoming.reduce((a, o) => a + (Number(o.outstanding ?? o.qty) || 0), 0);
  return `<tr class="po-subhead"><th>Purchase orders</th><th>PO</th><th>Date</th>
      <th class="num">${hasOutstanding ? "Outstanding" : "Qty"}</th><th>Supplier</th></tr>
    ${incoming
      .map(
        (o) => `<tr><td><span class="badge ok">PO open</span></td><td>${esc(o.number ?? "—")}</td>
        <td>${dateFmt(o.promised_date ?? o.date)}</td>
        <td class="num"${o.outstanding != null && o.qty != null
          ? ` title="Ordered ${qty(o.qty)}, received ${qty(o.received_qty ?? 0)}"`
          : ""}>${qty(o.outstanding ?? o.qty)}</td>
        <td class="muted">${esc(o.supplier_name ?? "")}</td></tr>`,
      )
      .join("")}
    ${hasOutstanding
      ? `<tr class="po-total"><td colspan="3">${isHistorical()
          ? "Still to arrive today (this list is today's, not the selected date's)"
          : "= On order"}</td><td class="num"><strong>${qty(total)}</strong></td><td></td></tr>`
      : ""}`;
}

/*
 * Commitments & incoming. From 1.9 the purchase orders have their own panel
 * (incomingScheduleHtml), so this lists the open sale orders, with the order
 * date and the promised date in separate columns: one "Date" column used to
 * show the promised date where there was one and the order date otherwise,
 * with nothing to say which. Against a server before 1.9 (no
 * incomingSchedule) it is 1.2's table, purchase orders included.
 */
function commitmentsHtml(d) {
  if (!Array.isArray(d.incomingSchedule)) {
    return `
        <section class="panel">
          <h2>Commitments &amp; incoming</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>Type</th><th>Doc</th><th>Date</th><th class="num">Qty</th><th>With</th></tr></thead>
            <tbody>
              ${d.commitments
                .map(
                  (c) => `<tr><td><span class="badge fail">SO open</span></td><td>${esc(c.number ?? "—")}</td>
                  <td>${dateFmt(c.promised_date ?? c.date)}</td><td class="num">${qty(c.qty)}</td>
                  <td class="muted">${esc(c.customer_name ?? "")}</td></tr>`,
                )
                .join("")}
              ${incomingRows(d.incoming)}
              ${
                !d.commitments.length && !d.incoming.length
                  ? '<tr><td colspan="5" class="muted">No open sales orders or purchase orders.</td></tr>'
                  : ""
              }
            </tbody>
          </table></div>
        </section>`;
  }
  // Same test as incomingScheduleHtml, so the link names the heading it scrolls to.
  const poPanel = isHistorical() || d.incomingSummary == null ? "Open purchase orders today" : "Incoming purchase orders";
  return `
        <section class="panel">
          <h2>Commitments &amp; incoming</h2>
          <p class="hint">Open sale orders. Purchase orders on the way are under
            <button type="button" class="linkish" data-scroll-to="item-incoming">${poPanel} &uarr;</button></p>
          <div class="table-wrap"><table>
            <thead><tr><th>Type</th><th>Doc</th><th>Ordered</th><th>Promised</th><th class="num">Qty</th><th>With</th></tr></thead>
            <tbody>
              ${
                d.commitments.length
                  ? d.commitments
                      .map(
                        (c) => `<tr><td><span class="badge fail">SO open</span></td><td>${esc(c.number ?? "—")}</td>
                        <td>${dateFmt(c.date)}</td><td>${c.promised_date ? dateFmt(c.promised_date) : '<span class="muted">—</span>'}</td>
                        <td class="num">${qty(c.qty)}</td><td class="muted">${esc(c.customer_name ?? "")}</td></tr>`,
                      )
                      .join("")
                  : '<tr><td colspan="6" class="muted">No open sales orders.</td></tr>'
              }
            </tbody>
          </table></div>
        </section>`;
}

/*
 * When the stock on order is expected (1.9): the item page's "Incoming
 * purchase orders" panel, which takes the purchase-order rows out of
 * Commitments & incoming.
 *
 * One row per open PO line with something still to arrive, as 1.2's rows
 * were, in the server's order: overdue and late first, then by date, then
 * the undated. The server works out every date and status (incoming.ts:
 * the Promised Date, else the PO date + that PO's supplier's lead time,
 * labelled as an estimate); public/incoming.js words them. The rows still
 * add up to On order, so the total row says "= On order". How Promised
 * Dates have held up is said once, under the table and on the promised rows'
 * hover, not on every row.
 *
 * At a past date the server sends the lines as facts only: MYOB keeps no
 * history of open POs or their Promised Dates, so the panel is titled "Open
 * purchase orders today" and shows no expected date. A server before 1.9
 * sends no incomingSchedule, and the page draws 1.2's rows instead.
 */
function incomingScheduleHtml(d) {
  const rows = d.incomingSchedule ?? [];
  const today = d.incomingScheduleDate ?? null;
  const past = isHistorical() || d.incomingSummary == null;
  const total = rows.reduce((a, r) => a + (Number(r.outstanding) || 0), 0);
  const linesTip = (r) => ` title="Ordered ${qty(r.ordered)}, received ${qty(r.received ?? 0)}"`;
  if (past) {
    return `
      <section class="panel" id="item-incoming">
        <h2>Open purchase orders today</h2>
        <p class="hint">MYOB keeps no PO history; expected dates exist only for today. These are the
        purchase orders open now, whatever date is chosen at the top of the page.${
          d.sourcesAsAt ? ` MYOB purchase orders, ${esc(asAtWords(d.sourcesAsAt.onOrder))}.` : ""
        }</p>
        ${
          rows.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>PO</th><th>Supplier</th><th>Raised</th><th class="num">Outstanding</th></tr></thead>
                <tbody>${rows
                  .map(
                    (r) => `<tr><td><strong>${esc(r.number ?? "—")}</strong></td><td>${esc(r.supplier ?? "—")}</td>
                      <td class="nowrap">${shortDateCell(r.raised, today)}</td><td class="num"${linesTip(r)}>${qty(r.outstanding)}</td></tr>`,
                  )
                  .join("")}
                  <tr class="po-total"><td colspan="3">Still to arrive today (this list is today's, not the selected date's)</td>
                    <td class="num"><strong>${qty(total)}</strong></td></tr>
                </tbody>
              </table></div>`
            : '<p class="muted">No purchase orders open today.</p>'
        }
      </section>`;
  }
  const history = promisedHistoryText(d.incomingSummary?.promisedHistory);
  const anyPromised = rows.some((r) => r.etaBasis === "promised");
  return `
    <section class="panel" id="item-incoming">
      <h2>Incoming purchase orders</h2>
      ${d.sourcesAsAt ? `<p class="hint">MYOB purchase orders, ${esc(asAtWords(d.sourcesAsAt.onOrder))}.</p>` : ""}
      ${
        rows.length
          ? `<div class="table-wrap"><table class="incoming-table">
              <thead><tr><th>PO</th><th>Supplier</th><th>Raised</th><th class="num">Outstanding</th>
                <th title="${esc(TERMS.expected.short)}">Expected</th><th>Basis</th><th>Status</th></tr></thead>
              <tbody>${rows
                .map((r) => {
                  const st = statusModel(r, today, qty);
                  return `<tr>
                    <td><strong>${esc(r.number ?? "—")}</strong></td>
                    <td>${esc(r.supplier ?? "—")}</td>
                    <td class="nowrap">${shortDateCell(r.raised, today)}</td>
                    <td class="num"${linesTip(r)}>${qty(r.outstanding)}</td>
                    <td class="nowrap">${esc(expectedText(r, today))}</td>
                    <td class="incoming-basis"${r.etaBasis === "promised" && history ? ` title="${esc(history)}"` : ""}>${esc(basisText(r, today))}</td>
                    <td>${statusCell(st)}</td>
                  </tr>`;
                })
                .join("")}
                <tr class="po-total"><td colspan="3">= On order</td><td class="num"><strong>${qty(total)}</strong></td><td colspan="3"></td></tr>
              </tbody>
            </table></div>
            ${anyPromised && history ? `<p class="hint muted">Promised in MYOB: ${esc(history.charAt(0).toLowerCase() + history.slice(1))}</p>` : ""}
            <p class="hint">${esc(PROMISED_FOOTNOTE)}</p>`
          : '<p class="muted">Nothing on order.</p>'
      }
    </section>`;
}

function shortDateCell(iso, today) {
  return iso ? esc(shortDate(iso, today)) : "—";
}

/** A status as the panels show it: overdue and late as badges, the rest as text. */
function statusCell(st) {
  if (st.tone === "fail" || st.tone === "warn") return `<span class="badge ${st.tone}">${esc(st.text)}</span>`;
  return st.tone === "idle" ? `<span class="muted">${esc(st.text)}</span>` : esc(st.text);
}

/** The On order tile's and the expand panel's note: "next ~10 Dec (est.)", "1 PO overdue". */
function nextDeliveryHtml(d, cls = "f-note") {
  if (isHistorical()) return "";
  const note = nextDeliveryNote(d?.incomingSummary ?? null, d?.incomingScheduleDate ?? null);
  return note ? `<span class="${cls}${note.tone ? ` ${note.tone}` : ""}">${esc(note.text)}</span>` : "";
}

/*
 * The gap sentence (1.11) in the expand panel, Inventory's and Purchasing's
 * drill-down alike, from the item detail it already loads: the same words
 * as the item page's Stock outlook. Nothing at a past date or against a
 * server before 1.10.
 */
function expandGapHtml(d) {
  const i = d?.item;
  if (!i || isHistorical() || !hasGapFields(i)) return "";
  const sentence = gapSentence(i, d, { qty, weeks: coverLabel, words: coverWords });
  if (!sentence) return "";
  const tone = i.gapStatus === "gap" || i.gapStatus === "gap_open" ? " gap-text" : "";
  return `<p class="expand-gap"><strong class="${tone.trim()}">Stock gap:</strong> ${esc(sentence)}</p>`;
}

/*
 * The compact list the expand panel adds under its demand chart and
 * movements (Inventory, and Purchasing's drill-down), from the item detail
 * it already loads: PO, supplier, outstanding, expected and status, with the
 * basis on hover. Nothing at a past date or against a server before 1.9.
 */
function incomingCompactHtml(d) {
  const rows = d?.incomingSchedule ?? null;
  if (!rows?.length || isHistorical() || d.incomingSummary == null) return "";
  const today = d.incomingScheduleDate ?? null;
  return `
    <div class="expand-incoming">
      <h3>Incoming purchase orders</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>PO</th><th>Supplier</th><th class="num">Outstanding</th><th>Expected</th><th>Status</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr>
              <td>${esc(r.number ?? "—")}</td>
              <td class="muted">${esc((r.supplier ?? "—").slice(0, 32))}</td>
              <td class="num">${qty(r.outstanding)}</td>
              <td class="nowrap" title="${esc(basisText(r, today))}">${esc(expectedText(r, today))}</td>
              <td>${statusCell(statusModel(r, today, qty))}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>
      <p class="hint">${esc(PROMISED_FOOTNOTE)}</p>
    </div>`;
}

/*
 * The two cover tiles of the item page (1.3), each with its working on the
 * line underneath, so the figure can be checked by hand: excl. on order is
 * free stock ÷ weekly, incl. on order is Available (free stock + on order) ÷
 * weekly. The second also states the lead time, which is the only thing it is
 * ever compared with, red where the server flagged it as below. Both follow
 * the weeks / months toggle through coverLabel. Against a server before 1.3
 * the second tile reads "—" with no working.
 */
function coverTilesHtml(i) {
  // The divisor keeps three significant figures below 10/wk: at 1 dp 3THR24G
  // (188 free, 0.038/wk) read "÷ 0.0/wk" under 4904.8w. The numerator is
  // floored at 0 as the figure is, with the negative position beside it:
  // DSG150NP's -2 free shows 0w, not -0.5w.
  const w = i.demand.weekly;
  const weekly = w ? `${w >= 10 ? w.toFixed(1) : String(Number(w.toPrecision(3)))}/wk` : null;
  const over = (x) => (x != null && x < 0 ? `0 (${qty(x)})` : qty(x));
  const incl = i.coverWeeksInclOnOrder ?? null;
  const lead = i.leadTimeWeeks ?? null;
  const leadNote =
    incl == null
      ? ""
      : i.coverBelowLeadTime
        ? `<span class="f-note fail">below ${lead != null ? `${coverLabel(lead)} ` : ""}lead time</span>`
        : lead != null
          ? `<span class="f-note">lead time ${coverLabel(lead)}</span>`
          : "";
  return `
      <div class="fact src-platform" title="${esc(TERMS.cover.short)}">
        <span class="f-label">Cover excl. on order</span>
        <span class="f-value">${coverLabel(i.coverWeeks)}</span>
        ${i.coverWeeks != null && weekly ? `<span class="f-note">${over(i.qtyFreeStock)} free ÷ ${weekly}</span>` : ""}
      </div>
      <div class="fact src-platform" title="${esc(TERMS.cover_incl.short)}">
        <span class="f-label">Cover incl. on order</span>
        <span class="f-value">${coverLabel(incl)}</span>
        ${incl != null && weekly ? `<span class="f-note">${over(i.qtyAvailable)} ÷ ${weekly}</span>` : ""}
        ${leadNote}
      </div>`;
}

/*
 * The item page's Stock gap tile (1.11), beside the two covers it answers:
 * Cover incl. on order counts every PO as if it were here, this says
 * whether free stock lasts until one actually lands. gapTile (gaps.js)
 * words it; red for a gap, amber note for tight. A server before 1.10 draws
 * no tile at all; at a past date it reads "—", today only.
 */
function gapTileHtml(i, d) {
  if (!hasGapFields(i)) return "";
  const t = gapTile(i, {
    historical: isHistorical(),
    rows: d?.incomingSchedule ?? null,
    qty,
    weeks: coverLabel,
    today: d?.incomingScheduleDate ?? null,
  });
  return `
      <div class="fact src-platform" title="${esc(`${TERMS.gap.short}${t.title ? ` ${t.title}` : ""}`)}">
        <span class="f-label">Stock gap</span>
        <span class="f-value${t.tone === "fail" ? " gap-value" : ""}">${esc(t.value)}</span>
        ${t.note ? `<span class="f-note${t.tone === "warn" ? " warn" : t.tone === "fail" ? " fail" : ""}">${esc(t.note)}</span>` : ""}
      </div>`;
}

/*
 * "Stock outlook (today)" (1.11), above Purchasing suggestion: free stock
 * week by week to the projection's horizon, drawn from the server's own
 * series (gap.weeks, projection.ts), never re-projected here. Bars in the
 * demand chart's idiom: above the line while there is stock, below it, red,
 * when short; the gap is a red band behind its weeks. A delivery is a
 * marker over its week, solid when promised, hollow when estimated. Overdue,
 * late and undated POs are listed beside the strip, not placed on it: we
 * don't know when they will come. The sentence underneath (gapSentence)
 * says the same in words. At a past date the panel says it is today only;
 * a server before 1.10 gets no panel.
 */
function outlookPanelHtml(i, d) {
  if (!hasGapFields(i)) return "";
  if (isHistorical())
    return `<section class="panel" id="item-outlook">
        <h2>Stock outlook (today)</h2>
        <p class="muted">Today only: the outlook is worked out from today's purchase orders and their dates, and MYOB keeps no history of either.</p>
      </section>`;
  const fmt = { qty, weeks: coverLabel, words: coverWords };
  const sentence = gapSentence(i, d, fmt);
  const m = outlookModel(i, d, fmt);
  if (!sentence && !m) return "";
  // One column says nothing a sentence doesn't: an open gap whose POs are all
  // off the timeline ends its series on the run-out day (B16100S16, 13 Oct:
  // three days, one week). The POs beside it are still listed.
  const strip = m && m.weeks.length > 1 ? outlookStripHtml(m) : "";
  const off = m?.off?.length
    ? `<div class="outlook-off">
        <h3>Not on the timeline</h3>
        <ul>${m.off
          .map(
            (p) => `<li><strong>${esc(p.number ?? "—")}</strong> ${qty(p.qty)}
              <span class="${p.status === "overdue" ? "gap-text" : "muted"}">${esc(p.text)}</span>
              ${p.supplier ? `<br /><span class="muted">${esc(p.supplier)}</span>` : ""}</li>`,
          )
          .join("")}</ul>
        <p class="hint">Not counted as arriving until it has a date again.</p>
      </div>`
    : "";
  return `
        <section class="panel" id="item-outlook">
          <h2>Stock outlook (today)</h2>
          ${strip || off ? `<div class="outlook${strip && off ? " with-off" : ""}">${strip ? `<div class="outlook-main">${strip}</div>` : ""}${off}</div>` : ""}
          ${sentence ? `<p class="outlook-sentence">${esc(sentence)}</p>` : ""}
          ${
            strip
              ? `<p class="hint">Projected free stock, a week per bar (its lowest point; in a week a delivery lands, also what is
            there after it), at the weekly demand rate cover uses, with each PO on its Promised Date in MYOB (or its
            labelled estimate where it has none).${m.gapScale ? " Drawn to the scale of today's free stock, so a delivery's bar may be cut off at the top." : ""}
            The dashed line, where it fits, is the minimum, for reference.
            <span class="outlook-key"><span class="mk solid"></span>promised <span class="mk hollow"></span>estimate
            <span class="sw-gap"></span>gap</span></p>`
              : ""
          }
        </section>`;
}

/** The strip itself, from outlookModel: one column per week, the zero line between above and below. */
function outlookStripHtml(m) {
  const H = 90;
  // The minimum is a reference line only (the gap's threshold is zero), but
  // it is drawn to scale, so the scale reaches it.
  // With a gap the scale stays on free stock (outlookModel), so a minimum
  // above it is left off rather than squashing the shortfall again.
  const min = m.minLevel != null && m.minLevel > 0 && (!m.gapScale || m.minLevel <= m.top) ? m.minLevel : null;
  const top = Math.max(m.top, min ?? 0);
  const span = top - m.bottom || 1;
  const up = Math.round((top / span) * H);
  const down = H - up;
  const px = (v) => Math.max(Math.round((Math.abs(v) / span) * H), v === 0 ? 0 : 1);
  // A label every week up to six weeks, then every second or fourth, so 26
  // weeks of "13 Oct" don't overprint each other.
  const every = m.weeks.length > 13 ? 4 : m.weeks.length > 6 ? 2 : 1;
  const minLine = min
    ? `<div class="ol-min" style="top:${14 + up - px(min)}px" title="${esc(`Minimum stock ${qty(min)} (a reference only: a gap is free stock below zero)`)}"></div>`
    : "";
  return `
    <div class="outlook-strip" style="--up:${up}px;--down:${down}px">
      ${minLine}
      ${m.weeks
        .map((w, k) => {
          // Below the line, the week's lowest point when it is short. Above
          // it, the lowest point too, or in a week a delivery lands, what is
          // there once it has: so the week 00023070 lands shows both the
          // shortfall before it and the stock after.
          const down = Math.min(w.low, 0);
          const raw = Math.max(w.arrivals.length ? w.close : w.low, 0);
          const upv = Math.min(raw, top);
          const marks = w.arrivals
            .map((a) => `<span class="mk ${a.solid ? "solid" : "hollow"}" title="${esc(`${qty(a.qty)} on ${a.number ?? "a PO"}${a.supplier ? ` (${a.supplier})` : ""}, ${a.solid ? "promised" : "estimated"} ${shortDate(a.eta, windowState.asAt)}`)}"></span>`)
            .join("");
          return `<div class="ol-col${w.inGap ? " in-gap" : ""}" title="${esc(w.title)}">
            <div class="ol-marks">${marks}</div>
            <div class="ol-up">${upv > 0 ? `<div class="ol-bar${raw > top ? " clipped" : ""}" style="height:${px(upv)}px"></div>` : ""}</div>
            <div class="ol-down">${down < 0 ? `<div class="ol-bar short" style="height:${px(down)}px"></div>` : ""}</div>
            <div class="bar-label">${k % every === 0 ? esc(w.label) : "&nbsp;"}</div>
          </div>`;
        })
        .join("")}
    </div>`;
}

/* ---------- 1.21: the Locations page (plan A2.4) ----------
 *
 * Every active MYOB location in walking order (aisle, then a natural sort of
 * the code, until Allied confirm theirs), with what each holds; open one to
 * see every item linked to it, and print one location or one aisle. MYOB
 * location figures, as at the last sync: no date or window applies, so the
 * control bar is hidden here. Names and notes are MYOB's; Allied edit them in
 * MYOB.
 */

const locState = { q: "", stockedOnly: false };

async function renderLocations(arg, query) {
  const params = new URLSearchParams(query ?? "");
  // Decoded here, not in route(), so a mangled address is a notice, not an uncaught error.
  if (arg) return renderLocationItems({ location: decodeURIComponent(arg) });
  if (params.get("aisle")) return renderLocationItems({ aisle: params.get("aisle") });
  locState.q = params.get("q") ?? locState.q;
  main.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Locations</h1>
        <p class="page-sub">MYOB's locations in walking order, with what each one holds. Open a location to see
        every item linked to it, or print a location or an aisle. Names and notes come from MYOB: edit them there.</p>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="loc-q" placeholder="Search code, name, notes…" value="${esc(locState.q)}" />
      <label class="check-inline"><input type="checkbox" id="loc-stocked" ${locState.stockedOnly ? "checked" : ""} /> Only locations with items</label>
    </div>
    <div id="loc-table"><p class="loading">Loading locations…</p></div>`;
  const q = document.getElementById("loc-q");
  let debounce;
  q.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      locState.q = q.value;
      drawLocationsTable();
    }, 200);
  });
  document.getElementById("loc-stocked").addEventListener("change", (e) => {
    locState.stockedOnly = e.currentTarget.checked;
    drawLocationsTable();
  });
  await drawLocationsTable();
}

async function drawLocationsTable() {
  const container = document.getElementById("loc-table");
  if (!container) return;
  const data = await locationList();
  const shown = data.locations.filter((l) => locationMatches(l, locState.q) && (!locState.stockedOnly || l.items > 0));
  const byAisle = new Map();
  for (const l of shown) {
    if (!byAisle.has(l.aisle)) byAisle.set(l.aisle, []);
    byAisle.get(l.aisle).push(l);
  }
  const flags = (l) =>
    [
      l.known === false ? '<span class="badge warn" title="An item names this location, but MYOB\'s location list doesn\'t hold it">Unknown location</span>' : "",
      l.active === false ? '<span class="badge warn">Inactive</span>' : "",
      l.emptyDefaults ? `<span class="badge idle" title="Items whose default (picking) location this is, with nothing here">${qty(l.emptyDefaults)} default${l.emptyDefaults === 1 ? "" : "s"} empty</span>` : "",
      l.negative ? `<span class="badge fail">${qty(l.negative)} below zero</span>` : "",
    ].join(" ");
  container.innerHTML = `
    <p class="view-summary">${qty(shown.length)} of ${qty(data.total)} locations · MYOB location figures, ${esc(asAtWords(data.asOf))}</p>
    ${
      shown.length
        ? `<div class="table-wrap"><table class="loc-list">
            <thead><tr><th>Location</th><th>Name</th><th>Notes</th><th class="num">Items</th><th class="num">Holding stock</th><th class="num">Units</th><th class="num" title="Items whose default (picking) location this is">Default for</th><th></th></tr></thead>
            ${[...byAisle]
              .map(
                ([aisle, locs]) => `<tbody>
                  <tr class="aisle-head"><th colspan="7">${esc(aisle === "Other" ? "Other locations" : `Aisle ${aisle}`)} <span class="muted">· ${qty(locs.length)} location${locs.length === 1 ? "" : "s"}</span></th>
                    <th class="num"><a class="btn small" href="${locationsHashFor({ aisle })}">${aisle === "Other" ? "List" : `List aisle ${esc(aisle)}`}</a></th></tr>
                  ${locs
                    .map(
                      (l) => `<tr class="rowlink" data-loc="${esc(l.uid)}">
                        <td><a href="${locationsHashFor({ location: l.uid })}"><strong>${esc(l.code)}</strong></a></td>
                        <td>${esc(l.name ?? "")}</td>
                        <td class="muted">${esc(l.notes ?? "")}</td>
                        <td class="num">${l.items ? qty(l.items) : '<span class="muted">0</span>'}</td>
                        <td class="num">${qty(l.stocked)}</td>
                        <td class="num${l.units < 0 ? " neg" : ""}">${qty(l.units)}</td>
                        <td class="num">${qty(l.defaults)}</td>
                        <td>${flags(l)}</td>
                      </tr>`,
                    )
                    .join("")}
                </tbody>`,
              )
              .join("")}
          </table></div>`
        : '<p class="muted">No location matches.</p>'
    }`;
  container.querySelectorAll("tr[data-loc]").forEach((tr) =>
    tr.addEventListener("click", (e) => {
      if (e.target.closest("a")) return;
      location.hash = locationsHashFor({ location: tr.dataset.loc });
    }),
  );
}

/** One location's items, or every location in an aisle: the screen and its printout. */
async function renderLocationItems(which) {
  main.innerHTML = '<p class="loading">Loading…</p>';
  const params = new URLSearchParams(which.location ? { location: which.location } : { aisle: which.aisle });
  let data;
  try {
    data = await fetchJson(`/api/insights/locations/items?${params}`);
  } catch (err) {
    main.innerHTML = `<p class="crumbs"><a href="#/locations">&larr; Locations</a></p><div class="notice warn">${esc(err.message)}</div>`;
    return;
  }
  const single = Boolean(which.location);
  const first = data.groups[0]?.location;
  // A location MYOB names is headed by its name, with its code beside it ("Primary Location", MYOB code
  // "location"); a shelf by its code. The printout says "Location AC3", or the name and code.
  const named = single && first && locationHover(first) !== locationShortName(first);
  const title = single ? locationShortName(first) : which.aisle === "Other" ? "Other locations" : `Aisle ${which.aisle}`;
  const printTitle = single ? (named ? locationHover(first) : `Location ${title}`) : title;
  const printedAt = nzDateTime(new Date().toISOString());
  main.innerHTML = `
    <div class="print-only print-head">
      <strong>Allied Fastenings · ${esc(printTitle)}</strong>
      <span>Printed <span data-printed-at>${esc(printedAt)}</span> · MYOB location figures ${esc(asAtWords(data.asOf))}</span>
    </div>
    <div class="page-head">
      <div>
        <p class="crumbs"><a href="#/locations">&larr; Locations</a></p>
        <h1>${esc(single ? title : `${title}: every location`)}</h1>
        <p class="page-sub">${
          single
            ? `${named ? `MYOB code: ${esc(first.code)} · ` : ""}${esc(first.notes ?? "")}${first.notes ? " · " : ""}${qty(first.items)} item${first.items === 1 ? "" : "s"} linked, ${qty(first.stocked)} holding stock, ${qty(first.units)} units`
            : `${qty(data.groups.length)} locations, in walking order`
        } · MYOB location figures, ${esc(asAtWords(data.asOf))}</p>
      </div>
      <div class="head-actions">
        <button class="btn" id="loc-print" type="button">Print this list</button>
        ${single && first.aisle !== "Other" ? `<a class="btn" href="${locationsHashFor({ aisle: first.aisle })}">Aisle ${esc(first.aisle)}</a>` : ""}
      </div>
    </div>
    ${data.groups.map((g) => locationGroupHtml(g, single)).join("")}`;
  document.getElementById("loc-print").addEventListener("click", () => window.print());
}

// A printout says when it was printed, however it was printed (the button or the browser's own Print).
window.addEventListener("beforeprint", () => {
  const at = document.querySelector("[data-printed-at]");
  if (at) at.textContent = nzDateTime(new Date().toISOString());
});

/** One location's linked items: what is here, what should be (its default), and where else each item is. */
function locationGroupHtml(g, single) {
  const loc = g.location;
  const head = single
    ? ""
    : `<h2 class="loc-group-head"><a href="${locationsHashFor({ location: loc.uid })}">${esc(locationShortName(loc))}</a>
        <span class="muted">${locationHover(loc) !== locationShortName(loc) ? `· MYOB code: ${esc(loc.code)} ` : ""}· ${qty(loc.items)} item${loc.items === 1 ? "" : "s"}${loc.notes ? ` · ${esc(loc.notes)}` : ""}</span></h2>`;
  const badges = (it) =>
    [
      it.isDefault ? '<span class="badge brand" title="This is the item\'s default (picking) location">Default here</span>' : "",
      it.isReceiveDefault ? '<span class="badge idle">Receive default</span>' : "",
      it.isActive === false ? '<span class="badge warn">Inactive item</span>' : "",
    ].join(" ");
  return `<section class="panel loc-group">
    ${head}
    ${
      g.items.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th>Item</th><th class="num">Qty here</th><th></th><th>Also at</th></tr></thead>
            <tbody>${g.items
              .map((it) => {
                const q = locationItemQty(it, qty);
                return `<tr>
                  <td><a href="#/item/${esc(it.uid)}"><strong>${esc(it.number ?? "—")}</strong></a><br /><span class="muted">${esc((it.name ?? "").slice(0, 70))}</span></td>
                  <td class="num ${q.tone}">${esc(q.text)}${q.note ? `<br /><span class="muted">${esc(q.note)}</span>` : ""}</td>
                  <td>${badges(it)}</td>
                  <td class="loc-elsewhere">${
                    it.elsewhere.length
                      ? it.elsewhere
                          .map((e) => `<span${e.qty != null && e.qty < 0 ? ' class="neg"' : ""} title="${esc(locationEntryText(e, qty, { hover: true }))}">${esc(locationEntryText(e, qty))}</span>`)
                          .join("<br />")
                      : '<span class="muted">nowhere else</span>'
                  }</td>
                </tr>`;
              })
              .join("")}</tbody>
          </table></div>`
        : '<p class="muted">No items are linked to this location.</p>'
    }
  </section>`;
}

/* ---------- 1.22: AutoBuild (plan Part B: B1, B3, B5) ---------- */

/** Keep the address in step with the search and filter, so Back and a bookmark land on the same list. */
function syncAutobuildUrl() {
  if (!location.hash.startsWith("#/autobuild")) return;
  const next = autobuildHashFor(abState);
  if (location.hash === next) return;
  suppressRoute = true;
  history.replaceState({}, "", next);
  setTimeout(() => (suppressRoute = false), 0);
}

/**
 * The AutoBuild page (plan B1): every item on MYOB's Auto-Build list, with the
 * kits seen only in builds and Allied-entered kits a tick away. Read only:
 * no edit controls and no import, which stay on Products & BOM.
 */
async function renderAutobuild(query) {
  Object.assign(abState, parseAutobuildQuery(query));
  abData = null;
  main.innerHTML = `
    ${historicalNotice()}
    <div class="page-head">
      <div>
        <h1>AutoBuild</h1>
        <p class="page-sub">Items MYOB builds from a recipe (MYOB's Auto-Build list): how many one batch makes, how many the
        components' free stock allows, where each item is kept, and what it is made of. Open one for its recipe, with where each
        component is kept. Type a component's full code to list every AutoBuild that uses it. Read only: nothing here builds
        anything in MYOB or changes a recipe.</p>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="ab-q" placeholder="Item code or name, or a component's full code…" value="${esc(abState.q)}" />
      ${AUTOBUILD_EXTRA_KINDS.map(
        (k) => `<label class="check-inline" title="${esc(k.title)}"><input type="checkbox" data-ab-kind="${esc(k.key)}"
          ${abState.include.includes(k.key) ? "checked" : ""} /> ${esc(k.tick)}
          <span class="muted" data-ab-count="${esc(k.key)}"></span></label>`,
      ).join("")}
    </div>
    <div id="ab-table"><p class="loading">Loading AutoBuilds…</p></div>`;
  const q = document.getElementById("ab-q");
  let debounce;
  q.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      abState.q = q.value;
      syncAutobuildUrl();
      loadAutobuildTable();
    }, 300);
  });
  main.querySelectorAll("[data-ab-kind]").forEach((box) =>
    box.addEventListener("change", () => {
      abState.include = [...main.querySelectorAll("[data-ab-kind]:checked")].map((b) => b.dataset.abKind);
      syncAutobuildUrl();
      loadAutobuildTable();
    }),
  );
  await loadAutobuildTable();
}

async function loadAutobuildTable() {
  const container = document.getElementById("ab-table");
  if (!container) return;
  // Only the newest request draws: an older answer arriving late never replaces a newer search.
  const seq = ++abSeq;
  const params = new URLSearchParams();
  if (abState.q.trim()) params.set("q", abState.q.trim());
  if (abState.include.length) params.set("include", abState.include.join(","));
  container.classList.add("ab-loading");
  let data;
  try {
    data = await fetchJson(withWindow(`/api/insights/autobuild${params.toString() ? `?${params}` : ""}`));
  } catch (err) {
    // Only the newest request speaks, and a failure says so in place of the list, never behind an old one.
    if (seq !== abSeq || !document.getElementById("ab-table")) return;
    container.classList.remove("ab-loading");
    abData = null;
    container.innerHTML = `<div class="notice fail">The AutoBuild list could not be loaded: ${esc(err.message)}</div>`;
    return;
  }
  if (seq !== abSeq || !document.getElementById("ab-table")) return;
  container.classList.remove("ab-loading");
  abData = data;
  drawAutobuildTable();
}

/** Sortable header for the AutoBuild table: click to sort, click again to flip. */
function abSortTh(key, label, cls = "", tip = "") {
  const active = abState.sort === key;
  const arrow = active ? (abState.dir === "asc" ? "▲" : "▼") : "";
  return `<th class="${cls} sortable${active ? " sorted" : ""}" data-ab-sort="${esc(key)}"
    title="${esc(`${tip ? `${tip} · ` : ""}Click to sort`)}"
    aria-sort="${active ? (abState.dir === "asc" ? "ascending" : "descending") : "none"}"
    ><span class="th-inner">${label}<span class="sort-arrow">${arrow}</span></span></th>`;
}

/** The buying policy in use (kit_form), worded as on Products & BOM, with Allied's override marked. */
function policyCellHtml(policy) {
  if (!policy) return '<span class="muted">—</span>';
  const [label, tone] = KIT_FORM_LABEL[policy.form] ?? ["—", "idle"];
  return `<span class="badge ${tone}">${esc(label)}</span>${
    policy.overridden ? ' <span class="badge idle" title="Set by Allied, overriding what the bills say">set</span>' : ""
  }`;
}

function drawAutobuildTable() {
  const container = document.getElementById("ab-table");
  const data = abData;
  if (!container || !data) return;
  for (const k of AUTOBUILD_EXTRA_KINDS) {
    const el = main.querySelector(`[data-ab-count="${k.key}"]`);
    if (el) el.textContent = `(${qty(data.counts?.[k.key] ?? 0)})`;
  }
  const rows = sortAutobuildRows(data.rows, abState.sort, abState.dir);
  const comp = data.component;
  const when = isHistorical() ? `as at ${dateFmt(data.window?.asAt)}` : "today";
  const kindsShown = includedKindsText(data.include) ? ` ${includedKindsText(data.include)}` : "";
  const listed = data.q || data.include.length > 1
    ? `${qty(rows.length)} ${rows.length === 1 ? "item" : "items"}${data.q ? ` matching &ldquo;${esc(data.q)}&rdquo;` : ""}${kindsShown} · `
    : "";
  const summary = `${listed}${qty(data.counts?.myob ?? 0)} items on MYOB's Auto-Build list · free stock and buildable ${esc(when)} ·
    default locations are MYOB location figures, ${esc(asAtWords(data.locationsAsOf))}${isHistorical() ? " (today's: MYOB keeps no location history)" : ""}`;
  const unticked = untickedKindsText(data.include, data.counts);
  const uses = comp ? comp.direct + comp.through : 0;
  // Rows a component search lists because their own code or name holds the text ("4" is also in many codes).
  const byText = comp ? rows.filter((r) => r.match?.by !== "component").length : 0;
  const byTextNote = byText
    ? byText === 1
      ? ` The ${uses ? "other " : ""}item below matches &ldquo;${esc(data.q)}&rdquo; in its code, name or description.`
      : ` The ${uses ? "other " : ""}${qty(byText)} items below match &ldquo;${esc(data.q)}&rdquo; in their code, name or description.`
    : "";
  const compNote = comp
    ? `<p class="hint ab-component"><strong>${esc(comp.number ?? "")}</strong> ${esc(comp.name ?? "")}${
        comp.known === false ? " (not in MYOB's item list)" : ""
      }: ${
        comp.inAnyRecipe === false
          ? "it isn't in any recipe the dashboard counts, so no AutoBuild uses it. If builds used it beside MYOB's recipe, its page says which."
          : uses === 0
          ? `no AutoBuild listed uses it (sub-assemblies followed up to ${qty(data.maxDepth)} levels).${unticked ? ` ${esc(unticked)}` : ""}`
          : `used in ${qty(uses)} of the items listed${
              comp.through === 0
                ? comp.direct === 1 ? ", directly" : ", all directly"
                : comp.direct === 0
                  ? `, all through a sub-assembly`
                  : `, ${qty(comp.direct)} directly and ${qty(comp.through)} through a sub-assembly`
            } (sub-assemblies followed up to ${qty(data.maxDepth)} levels).`
      }${byTextNote}${comp.known === false ? "" : ` <a href="#/item/${esc(comp.uid)}">Open ${esc(comp.number ?? "it")}</a>`}</p>`
    : "";
  const badges = (r) =>
    [
      r.kind !== "myob" ? `<span class="badge idle">${esc(RECIPE_KIND_LABEL[r.kind] ?? r.kind)}</span>` : "",
      r.incomplete
        ? `<span class="badge warn" title="A line of its recipe names a component missing from MYOB's item list, so no buildable figure is given">Incomplete recipe</span>`
        : "",
      r.isActive === false ? '<span class="badge warn">Inactive in MYOB</span>' : "",
      r.flags?.inactive ? `<span class="badge warn" title="Components inactive in MYOB">${qty(r.flags.inactive)} component${r.flags.inactive === 1 ? "" : "s"} inactive</span>` : "",
      r.flags?.notStocked ? `<span class="badge idle" title="Components that are not stocked items in MYOB">${qty(r.flags.notStocked)} not stocked</span>` : "",
    ]
      .filter(Boolean)
      .join(" ");
  const deepCellAb = (r) => {
    if (r.incomplete || r.buildableDeep == null) return `<span class="muted" title="${r.incomplete ? "Incomplete recipe: no figure" : "No figure"}">—</span>`;
    return r.buildableDeep > (r.buildable ?? 0)
      ? `<strong class="deep-v" title="Building its sub-assemblies first allows more">${qty(r.buildableDeep)}</strong>`
      : `<span class="muted" title="The same as buildable now">${qty(r.buildableDeep)}</span>`;
  };
  // A recognised component that nothing listed uses is already said above the list; no second message.
  const empty = data.q
    ? comp
      ? ""
      : `No AutoBuild matches &ldquo;${esc(data.q)}&rdquo;.${unticked ? ` ${esc(unticked)}` : ""} To list every AutoBuild that uses a component, type its full code.`
    : "No items with a recipe of this kind.";
  container.innerHTML = `
    <p class="view-summary">${summary}</p>
    ${compNote}
    ${
      rows.length
        ? `<div class="table-wrap"><table class="ab-list">
            <thead><tr>
              ${abSortTh("item", "Item")}
              ${abSortTh("makes", "Makes", "num", "How many one MYOB batch makes (MYOB's Quantity to build)")}
              ${abSortTh("components", "Components", "num", "Lines in the dashboard's recipe")}
              ${abSortTh("sub", "Sub-assemblies", "num", "Components that have a recipe of their own")}
              ${abSortTh("free", "Free stock", "num", "On hand − committed, of the item itself")}
              ${abSortTh("buildable", "Buildable now", "num", "How many the components' free stock allows, as they sit: free stock across all locations, using the dashboard's recipe")}
              ${abSortTh("deep", "With sub-builds", "num", "Counting sub-assemblies that could be built from their own components first, from free stock across all locations")}
              ${abSortTh("policy", esc(TERMS.kit_form.label), "", TERMS.kit_form.short)}
              ${abSortTh("location", "Default location", "", "The item's default location in MYOB; hover for every location and MYOB's quantity there")}
            </tr></thead>
            <tbody>${rows
              .map((r) => {
                const how = componentMatchText(r.match, comp?.number);
                return `<tr class="rowlink" data-uid="${esc(r.uid)}">
                  <td><a href="#/item/${esc(r.uid)}"><strong>${esc(r.number ?? "—")}</strong></a> ${badges(r)}
                    <br /><span class="muted">${esc((r.name ?? "").slice(0, 60))}</span>${how ? `<br /><span class="ab-how">${esc(how)}</span>` : ""}</td>
                  <td class="num">${r.makes == null ? '<span class="muted">—</span>' : esc(recipeQty(r.makes))}</td>
                  <td class="num">${qty(r.components)}${
                    r.extraLines ? `<br /><span class="muted" title="Lines the dashboard counts that MYOB's recipe doesn't list">${qty(r.extraLines)} not in MYOB's</span>` : ""
                  }${
                    r.seenLines ? `<br /><span class="muted" title="Lines seen in builds that MYOB's recipe doesn't list: shown on the item page, not counted">+${qty(r.seenLines)} not counted</span>` : ""
                  }</td>
                  <td class="num">${r.subAssemblies ? qty(r.subAssemblies) : '<span class="muted">0</span>'}</td>
                  <td class="num${r.freeStock != null && r.freeStock < 0 ? " neg" : ""}">${qty(r.freeStock)}</td>
                  <td class="num">${r.incomplete || r.buildable == null ? `<span class="muted" title="${r.incomplete ? "Incomplete recipe: no figure" : "No figure"}">—</span>` : esc(buildableText(r.buildable, r, qty))}</td>
                  <td class="num">${deepCellAb(r)}</td>
                  <td class="nowrap">${policyCellHtml(r.policy)}</td>
                  <td>${componentLocationHtml(r.location, { unavailable: data.locationsAsOf == null && r.location == null })}</td>
                </tr>`;
              })
              .join("")}</tbody>
          </table></div>
          <p class="hint">Buildable is worked out from the components' free stock across all locations, using the dashboard's recipe.
          It is per item and never added up across items: kits that share a component draw on the same stock. Each figure is
          the one Products &amp; BOM and the item's page show for the same date.</p>`
        : empty ? `<p class="muted">${empty}</p>` : ""
    }`;
  container.querySelectorAll("th[data-ab-sort]").forEach((th) =>
    th.addEventListener("click", () => {
      const key = th.dataset.abSort;
      if (abState.sort === key) abState.dir = abState.dir === "asc" ? "desc" : "asc";
      else {
        abState.sort = key;
        abState.dir = AUTOBUILD_SORTS[key]?.dir ?? "asc";
      }
      drawAutobuildTable();
    }),
  );
  container.querySelectorAll("tr.rowlink").forEach((tr) =>
    tr.addEventListener("click", (e) => {
      if (e.target.closest("a")) return;
      location.hash = `#/item/${tr.dataset.uid}`;
    }),
  );
}

/* ---------- 1.21: where the stock is, on the item page (plan A2.1, A2.2, A2.6, A2.7) ---------- */

/** "as at 5 Dec 2026, 5:45 pm" in NZ time, for a source's last read from MYOB. */
function asAtWords(iso) {
  return iso ? `as at ${nzDateTime(iso)}` : "as at the last sync";
}

/**
 * The top of the item page, before anything else: on hand, committed (to which
 * orders, and the location each picks from) and free, then where the stock is
 * and the open orders holding it. Drawn only by a server that sends locations.
 */
function stockAndLocationsHtml(d) {
  if (d.locations === undefined || !d.openOrders) return "";
  return `
    ${stockSentenceHtml(d)}
    <div class="two-col stock-locations">
      <div>${itemLocationsPanelHtml(d)}</div>
      <div>${openOrdersPanelHtml(d)}</div>
    </div>`;
}

/** "1,000 on hand · 500 committed to order 12345 (from BC2) · free 500". */
function stockSentenceHtml(d) {
  const i = d.item;
  const o = d.openOrders;
  let committed = `<strong>${qty(i.qtyCommitted)}</strong> committed`;
  if (!isHistorical() && o.orders === 1 && o.rows.length) {
    // Each location once, as the page calls it, with its MYOB code on hover when that is a name.
    const froms = new Map(o.rows.map((r) => [lineLocationText(r.location), r.location]));
    const fromHtml = [...froms]
      .map(([text, loc]) => {
        const hover = loc?.code ? locationHover(loc) : text;
        return hover !== text ? `<span title="${esc(hover)}">${esc(text)}</span>` : esc(text);
      })
      .join(", ");
    const only = [...froms.keys()];
    committed += ` to order ${esc(o.rows[0].number ?? "—")} (${only.length === 1 && only[0] === "location not recorded" ? "location not recorded" : `from ${fromHtml}`})`;
  } else if (!isHistorical() && o.orders > 1) {
    committed += ` to ${qty(o.orders)} open orders`;
  }
  return `<p class="stock-sentence"><strong>${qty(i.qtyOnHand)}</strong> on hand · ${committed} · free <strong>${qty(i.qtyFreeStock)}</strong></p>`;
}

function itemLocationsPanelHtml(d) {
  const L = d.locations;
  if (L === null) {
    return `<section class="panel" id="item-locations"><h2>Where it is</h2>
      <p class="muted">MYOB's location figures could not be read just now. Reload to try again.</p></section>`;
  }
  const status = locationStatusText(L.status, Boolean(L.defaultUid));
  const listed = L.rows.filter((r) => r.listed).length;
  const rows = L.rows
    .map(
      (r) => `<tr>
        <td><a href="${locationsHashFor({ location: r.uid })}"><strong>${esc(locationShortName(r))}</strong></a>${
          locationHover(r) !== locationShortName(r) ? `<br /><span class="muted">MYOB code: ${esc(r.code)}</span>` : ""
        }</td>
        <td class="num${r.qty != null && r.qty < 0 ? " neg" : ""}">${
          r.qty == null ? '<span class="muted" title="MYOB lists no locations for this item">not known</span>' : qty(r.qty)
        }</td>
        <td>${locationBadges(r)
          .map(([label, tone, title]) => `<span class="badge ${tone}" title="${esc(title)}">${esc(label)}</span>`)
          .join(" ")}</td>
      </tr>`,
    )
    .join("");
  const recon = reconcileLines(L.reconcile, qty, dateFmt)
    .map(
      (line) => `<div class="notice ${line.tone} loc-recon">${esc(line.text)}${
        line.linkToLedger
          ? ` <button type="button" class="linkish" data-scroll-to="item-ledger">How the stock figure was reached &darr;</button>`
          : ""
      }</div>`,
    )
    .join("");
  return `<section class="panel" id="item-locations">
    <h2>Where it is</h2>
    <p class="hint">MYOB location figures, ${esc(asAtWords(L.asOf))}.${
      isHistorical() ? ` Today's: MYOB keeps no location history, so these are not ${esc(dateFmt(windowState.asAt))}'s.` : ""
    } Default first, then the most stock.</p>
    ${status ? `<p class="${L.status === "missing" ? "notice warn" : "muted"}">${esc(status)}</p>` : ""}
    ${
      L.status === "rows" && !L.defaultUid
        ? '<p class="notice warn">No default set: MYOB has stock of this item but no default (picking) location. Set one on the item in MYOB.</p>'
        : ""
    }
    ${
      L.rows.length
        ? `<div class="table-wrap"><table class="loc-table">
            <thead><tr><th>Location</th><th class="num">Qty</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
            ${listed > 1 && L.total != null ? `<tfoot><tr><td>Locations add up to</td><td class="num"><strong>${qty(L.total)}</strong></td><td></td></tr></tfoot>` : ""}
          </table></div>`
        : ""
    }
    ${recon}
  </section>`;
}

/** The open sale orders holding the committed stock, each with the location it picks from. */
function openOrdersPanelHtml(d) {
  const o = d.openOrders;
  const today = isHistorical() ? "Open sale orders today" : "Committed to open orders";
  const more = o.lines > o.rows.length
    ? `<p class="hint">The newest ${qty(o.rows.length)} of ${qty(o.lines)} open lines; all ${qty(o.orders)} orders together hold ${qty(o.qty)}.</p>`
    : "";
  return `<section class="panel" id="item-orders">
    <h2>${today}</h2>
    <p class="hint">MYOB sale orders, ${esc(asAtWords(d.sourcesAsAt?.openOrders))}.${
      isHistorical() ? " MYOB keeps no order history: these are the orders open now, whatever date is chosen." : ""
    } From = the location the order line picks from.
      <button type="button" class="linkish" data-scroll-to="item-incoming">On order &darr;</button></p>
    <div class="table-wrap"><table>
      <thead><tr><th>Order</th><th>Ordered</th><th>Promised</th><th>Customer</th><th class="num">Qty</th><th>From</th></tr></thead>
      <tbody>${
        o.rows.length
          ? o.rows
              .map(
                (r) => `<tr><td><strong>${esc(r.number ?? "—")}</strong></td><td>${dateFmt(r.date)}</td>
                  <td>${r.promisedDate ? dateFmt(r.promisedDate) : '<span class="muted">—</span>'}</td>
                  <td class="muted">${esc(r.customer ?? "")}</td><td class="num">${qty(r.qty)}</td>
                  <td>${locationLinkHtml(r.location)}</td></tr>`,
              )
              .join("")
          : '<tr><td colspan="6" class="muted">No open sale orders.</td></tr>'
      }</tbody>
    </table></div>
    ${more}
  </section>`;
}

/** A line's location, linked to its Locations page: its code, or its MYOB name with the code on hover; or why there is none. */
function locationLinkHtml(loc) {
  return loc?.code
    ? `<a href="${locationsHashFor({ location: loc.uid })}" title="${esc(locationHover(loc))}">${esc(lineLocationText(loc))}</a>`
    : `<span class="muted">${esc(lineLocationText(loc))}</span>`;
}

/** One document's movements: one row, or a group with a row per line (a split move shows whole). */
function movementGroupRowsHtml(g, { compact = false } = {}) {
  const [label, tone] = MOVEMENT_KIND[g.kind] ?? [g.kind, "idle"];
  const sign = (n) => `${n > 0 ? "+" : ""}${qty(n)}`;
  const locCell = locationLinkHtml;
  const memo = (text) => esc(compact ? String(text ?? "").slice(0, 40) : (text ?? ""));
  if (g.lines.length === 1) {
    const l = g.lines[0];
    return `<tbody class="move-group"><tr>
      <td><span class="badge ${tone}">${esc(label)}</span></td>
      <td>${esc(g.doc ?? "—")}</td>
      <td>${dateFmt(g.date)}</td>
      <td class="num">${sign(l.delta)}</td>
      <td>${locCell(l.location)}</td>
      <td class="muted">${memo(g.counterparty ?? l.description)}</td>
    </tr></tbody>`;
  }
  // The server's move names codes; say them as the lines do (Primary Location for "location").
  const names = new Map(g.lines.filter((l) => l.location?.code).map((l) => [l.location.code, lineLocationText(l.location)]));
  const move = moveText(g.move, (code) => names.get(code) ?? code);
  return `<tbody class="move-group multi">
    <tr class="move-head">
      <td><span class="badge ${tone}">${esc(label)}</span></td>
      <td>${esc(g.doc ?? "—")}</td>
      <td>${dateFmt(g.date)}</td>
      <td class="num"><strong>${sign(g.net)}</strong></td>
      <td${move && moveText(g.move) !== move ? ` title="${esc(`MYOB codes: ${moveText(g.move).replace(/^Moved /, "")}`)}"` : ""}>${
        move ? `<strong>${esc(move)}</strong>` : `<span class="muted">${g.lines.length} lines</span>`
      }</td>
      <td class="muted">${memo(g.counterparty)}</td>
    </tr>
    ${g.lines
      .map(
        (l) => `<tr class="move-line"><td></td><td></td><td></td>
          <td class="num${l.delta < 0 ? " neg" : ""}">${sign(l.delta)}</td>
          <td>${locCell(l.location)}</td>
          <td class="muted">${memo(l.description)}</td></tr>`,
      )
      .join("")}
  </tbody>`;
}

function movementGroupsPanelHtml(d) {
  const groups = d.movementGroups;
  const lines = groups.reduce((n, g) => n + g.lines.length, 0);
  return `<section class="panel" id="item-movements">
    <h2>Latest movements (MYOB evidence)</h2>
    <p class="hint">MYOB documents, ${esc(asAtWords(d.sourcesAsAt?.movements))}, each line with the location MYOB recorded on it.
      A document with several lines (a stock move) shows all of them.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Type</th><th>Doc</th><th>Date</th><th class="num">Qty ±</th><th>Location</th><th>With / memo</th></tr></thead>
      ${groups.length ? groups.map((g) => movementGroupRowsHtml(g)).join("") : '<tbody><tr><td colspan="6" class="muted">No movements in the synced window.</td></tr></tbody>'}
    </table></div>
    ${
      d.movementDocuments > groups.length
        ? `<p class="hint">The newest ${qty(groups.length)} of ${qty(d.movementDocuments)} documents (${qty(lines)} lines), whole documents only.</p>`
        : ""
    }
  </section>`;
}

/* ---------- 1.22: the recipe and "Used in" on the item page (plan B2, B4) ---------- */

/** The "AutoBuild (MYOB recipe)" badge at the top of an item page (plan B2(a)), opening it on the AutoBuild page. */
function autobuildBadgeHtml(d) {
  if (d.recipe?.kind !== "myob") return "";
  const title = "MYOB has a recipe for this item: it is on MYOB's Auto-Build list";
  return viewAllowed("autobuild", session?.can)
    ? `<a class="badge ok" href="${esc(autobuildHashFor({ q: d.item?.number ?? "" }))}" title="${esc(`${title}. Open it on the AutoBuild page`)}">${esc(RECIPE_KIND_LABEL.myob)}</a>`
    : `<span class="badge ok" title="${esc(title)}">${esc(RECIPE_KIND_LABEL.myob)}</span>`;
}

/** The full structure under the components, as before 1.22: every level, quantities multiplied down. */
function fullStructureHtml(d, i, fmt = qty, locations = null) {
  if (!d.buildability?.multiLevel) return "";
  // 1.22 (plan B2): every level's components with their default location, when the server sends them.
  const where = locations && typeof locations === "object";
  return `<h3 class="sub-h">Full structure (${d.buildability.maxDepth} levels)</h3>
     <p class="hint">Quantities are per one ${esc(i.number ?? "unit")}, multiplied down through each level.</p>
     <div class="table-wrap"><table>
       <thead><tr><th>Component</th><th class="num">Qty per parent</th><th class="num">Qty per ${esc(i.number ?? "unit")}</th><th class="num">Free stock</th>${where ? "<th>Default location</th>" : ""}</tr></thead>
       <tbody>${structureInOrder(d.componentTree)
         .map(
           (t) => `<tr>
             <td style="padding-left:${0.5 + (t.depth - 1) * 1.1}rem">
               ${t.depth > 1 ? '<span class="muted">└ </span>' : ""}${itemLink(t.component_uid, t.number ?? "—")}
               ${t.has_children ? '<span class="badge idle">sub-assembly</span>' : ""}
               <br /><span class="muted" style="padding-left:${t.depth > 1 ? 1 : 0}rem">${esc((t.name ?? "").slice(0, 38))}</span>
             </td>
             <td class="num">${esc(fmt(t.qty_per))}</td>
             <td class="num"><strong>${esc(fmt(t.qty_total))}</strong></td>
             <td class="num">${qty(t.stock_free)}</td>
             ${where ? `<td>${componentLocationHtml(locations[t.component_uid] ?? null)}</td>` : ""}
           </tr>`,
         )
         .join("")}</tbody>
     </table></div>`;
}

/** The components panel as it was before 1.22: drawn when the server sends no recipe (an older server, or a read that failed). */
function componentsPanelBodyHtml(d, i) {
  if (!d.components.length) return '<p class="muted">No component relationships observed for this item.</p>';
  return `${buildabilityHtml(d.buildability)}
    <div class="table-wrap"><table>
    <thead><tr><th>Component</th><th class="num">Qty per</th><th class="num">Free stock</th><th class="num">Builds</th><th>Source</th></tr></thead>
    <tbody>${d.components
      .map(
        (c) => `<tr>
          <td>${itemLink(c.uid, `${c.number ?? "—"}`)}<br /><span class="muted">${esc((c.name ?? "").slice(0, 40))}</span></td>
          <td class="num">${qty(c.qty_per)}</td>
          <td class="num">${qty(c.stock_free)}</td>
          <td class="num">${c.qty_per > 0 ? qty(Math.floor(Math.max(c.stock_free ?? 0, 0) / c.qty_per)) : "—"}</td>
          <td>${sourceBadge(c.source, c.confidence, c.build_count, c.shadowed_derived_qty, c.shadowed_build_count)}</td>
        </tr>`,
      )
      .join("")}</tbody>
  </table></div>
  ${fullStructureHtml(d, i)}`;
}

/** A component's location cell: its default location and MYOB's quantity there, how many more, by A2's rules. */
function componentLocationHtml(location, why = {}) {
  const m = componentLocationModel(location, qty, why);
  return `<span class="loc-code${m.noDefault ? " no-default" : ""}${m.tone === "neg" ? " neg" : ""}${m.tone === "muted" ? " muted" : ""}" title="${esc(m.title)}">${esc(m.main)}</span>${
    m.more > 0 ? ` <span class="muted">+${m.more} more</span>` : ""
  }${m.noDefault && m.main !== "—" && m.main !== "none" && m.main !== "location data missing" ? '<br /><span class="badge warn" title="MYOB holds this item at a location but no default location is set">no default</span>' : ""}`;
}

/**
 * The recipe, line by line (plan B2, B4): MYOB's form at the top ("Makes 11 ·
 * uses 1 × 3THR20G"), then every line with MYOB's quantity for one batch, what
 * the dashboard uses per item, free stock, where the component is kept and
 * where the line comes from. Lines MYOB's recipe doesn't list are labelled and
 * none is hidden. From 1.23, on an item MYOB has a recipe for, lines seen in
 * builds that MYOB doesn't list (r.notCountedLines) are shown faded and not
 * counted; Allied-entered lines still count.
 */
function recipePanelHtml(d, i) {
  const r = d.recipe;
  const myob = r.kind === "myob";
  const head = myob
    ? `<p class="recipe-head"><span class="badge ok">${esc(RECIPE_KIND_LABEL.myob)}</span> <strong>${esc(myobFormText(r.makes, r.lines))}</strong></p>`
    : `<p class="recipe-head"><span class="badge idle">${esc(RECIPE_KIND_LABEL[r.kind] ?? r.kind)}</span> Not on MYOB's Auto-Build list: ${
        r.kind === "allied" ? "Allied entered what it is made of." : "what it is made of comes from builds MYOB recorded."
      }</p>`;
  const notes = [];
  if (r.incomplete)
    notes.push(`<div class="notice warn">MYOB's recipe names a component that isn't in MYOB's item list (marked below).
      The buildable figures can't count that line, so don't rely on them until the recipe is fixed in MYOB.</div>`);
  if (myob && r.seenNotCounted) {
    // 1.23: the one line that explains the change (a number-moving release adds no more).
    notes.push(`<p class="hint recipe-blend">${
      r.seenNotCounted === 1 ? "1 line seen in builds that MYOB's recipe doesn't list is" : `${qty(r.seenNotCounted)} lines seen in builds that MYOB's recipe doesn't list are`
    } shown faded below. For an item MYOB has a recipe for, the dashboard counts only MYOB's recipe (and lines Allied enter), so ${
      r.seenNotCounted === 1 ? "it doesn't" : "they don't"
    } hold the buildable figures down.</p>`);
  }
  if (myob && (r.extraLines || r.alliedOverrides)) {
    const parts = [];
    if (r.extraLines) parts.push(`${r.extraLines} line${r.extraLines === 1 ? "" : "s"} MYOB's recipe doesn't list`);
    if (r.alliedOverrides) parts.push(`${r.alliedOverrides} MYOB quantit${r.alliedOverrides === 1 ? "y" : "ies"} replaced by an Allied-entered row`);
    const one = (r.extraLines || 0) + (r.alliedOverrides || 0) === 1;
    notes.push(`<p class="hint recipe-blend">The dashboard's recipe for this item isn't only MYOB's: ${esc(parts.join(", and "))}.
      ${one ? "It is labelled below, and it counts" : "They are labelled below, and they count"} in the dashboard's buildable figures like MYOB's lines do.</p>`);
  }
  const cols = myob ? 7 : 6;
  // 1.23: the lines shown but not counted come after the recipe's own, faded.
  const allLines = [...r.lines, ...(Array.isArray(r.notCountedLines) ? r.notCountedLines : [])];
  const rows = allLines
    .map((l) => {
      const src = lineSource(l, r.kind);
      const flags = componentFlagWords(l.flags)
        .map((w) => `<span class="badge warn">${esc(w)}</span>`)
        .join(" ");
      const name = l.flags.includes("missing")
        ? `<strong>${esc(l.number ?? "—")}</strong>`
        : itemLink(l.componentUid, l.number ?? "—");
      const notesRow = [repeatText(l), batchNoteText(l, recipeQty)].filter(Boolean);
      const cls = [l.counts ? "" : "recipe-uncounted", notesRow.length ? "has-note" : ""].filter(Boolean).join(" ");
      return `<tr${cls ? ` class="${cls}"` : ""}>
          <td>${name}${l.subComponents ? ' <span class="badge idle">sub-assembly</span>' : ""}${flags ? ` ${flags}` : ""}
            <br /><span class="muted">${esc((l.name ?? "").slice(0, 40))}</span></td>
          ${myob ? `<td class="num">${l.inMyob ? `${esc(recipeQty(l.myobQty))}${l.myobQtys.length > 1 ? ` <span class="badge warn" title="${esc(repeatText(l))}">listed ${l.myobQtys.length}×</span>` : ""}` : '<span class="muted">—</span>'}</td>` : ""}
          <td class="num">${
            l.qtyPer == null
              ? l.seenQtyPer != null
                ? `<span class="muted" title="Seen in builds; not counted">${esc(recipeQty(l.seenQtyPer))}</span>`
                : '<span class="muted" title="Not in the dashboard\'s recipe, so not counted">—</span>'
              : l.counts
                ? esc(recipeQty(l.qtyPer))
                : `<span class="muted" title="${l.flags.includes("missing") ? "Not counted: the component isn't in MYOB's item list" : "Not counted: the quantity is 0"}">${esc(recipeQty(l.qtyPer))}</span>`
          }</td>
          <td class="num${l.freeStock != null && l.freeStock < 0 ? " neg" : ""}">${qty(l.freeStock)}</td>
          <td class="num">${l.builds == null ? '<span class="muted">—</span>' : qty(l.builds)}</td>
          <td>${componentLocationHtml(l.location, { missing: l.flags.includes("missing"), unavailable: r.locationsRead === false })}</td>
          <td><span class="badge ${esc(src.tone)}" title="${esc(src.title)}">${esc(src.label)}</span></td>
        </tr>${
          notesRow.length
            ? `<tr class="recipe-note"><td colspan="${cols}"><span class="muted">${notesRow.map((n) => esc(n)).join("<br />")}</span></td></tr>`
            : ""
        }`;
    })
    .join("");
  const uncounted = allLines.filter((l) => !l.counts).length;
  return `${head}
    ${notes.join("")}
    ${
      r.incomplete
        ? '<p class="hint">Buildable: <strong>—</strong> (incomplete recipe), as on the AutoBuild page.</p>'
        : `${buildabilityHtml(d.buildability)}
    <p class="hint">Buildable is worked out from free stock across all locations, using the dashboard's recipe (${uncounted ? "the lines below that aren't faded" : "every line below"}).</p>`
    }
    <div class="table-wrap"><table class="recipe-table">
      <thead><tr>
        <th>Component</th>
        ${myob ? `<th class="num" title="MYOB's quantity for one batch, as MYOB's recipe states it">MYOB recipe<br /><span class="muted">per batch of ${esc(recipeQty(r.makes))}</span></th>` : ""}
        <th class="num" title="What the dashboard counts for one ${esc(i.number ?? "item")}">Per item</th>
        <th class="num">Free stock</th>
        <th class="num" title="How many the component's free stock alone allows">Builds</th>
        <th title="The component's default location and MYOB's quantity there; hover for every location">Default location</th>
        <th>Source</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">${
      uncounted
        ? `Every line above that isn't faded counts in the dashboard's buildable figures, and in the potential pack pull a component's page shows; a faded line doesn't (hover over its quantity or source to see why).`
        : "Every line above counts in the dashboard's buildable figures, and in the potential pack pull a component's page shows."
    }
      A component's demand comes from the builds MYOB records, not from this recipe.
      ${
        r.locationsRead === false
          ? "MYOB's location figures could not be read just now."
          : `Locations are MYOB location figures, ${esc(asAtWords(r.locationsAsOf))}${isHistorical() ? " (today's: MYOB keeps no location history)" : ""}.`
      }</p>
    ${fullStructureHtml(d, i, recipeQty, r.structureLocations ?? null)}`;
}

/**
 * 1.23: the AutoBuilds whose builds used this item though MYOB's recipe for them
 * doesn't list it. Those lines are shown faded on the kits' pages and not counted,
 * so Used in doesn't list the kits; this says where the item was seen instead.
 */
function seenNotCountedHtml(d) {
  const list = Array.isArray(d.seenNotCountedIn) ? d.seenNotCountedIn : [];
  if (!list.length) return "";
  const links = list.map(
    (p) => `${itemLink(p.uid, p.number ?? "—")} <span class="muted">(${qty(p.buildCount)} build${p.buildCount === 1 ? "" : "s"})</span>`,
  );
  const named = links.length === 1 ? links[0] : `${links.slice(0, -1).join(", ")} and ${links[links.length - 1]}`;
  return `<p class="hint used-in-seen">Builds of ${named} also used this item, but ${
    list.length === 1 ? "MYOB's recipe for that kit doesn't" : "MYOB's recipes for those kits don't"
  } list it, so it isn't counted there: it shows faded, as not counted, on ${list.length === 1 ? "its page" : "their pages"}.</p>`;
}

/**
 * "Used in" as before, plus (1.22, plan B2(e)) a switch to every product the
 * item ends up in, at every level up to six, each with the way there.
 */
function usedInPanelHtml(d) {
  const seen = seenNotCountedHtml(d);
  const direct = d.whereUsed.length
    ? `<div class="table-wrap"><table>
      <thead><tr><th>Product</th><th class="num">Qty per</th><th class="num">Product free stock</th><th>Source</th></tr></thead>
      <tbody>${d.whereUsed
        .map(
          (p) => `<tr>
            <td>${itemLink(p.uid, `${p.number ?? "—"}`)}<br /><span class="muted">${esc((p.name ?? "").slice(0, 40))}</span>
              ${p.used_higher ? '<br /><span class="badge idle">also a component</span>' : ""}</td>
            <td class="num">${esc(recipeQty(p.qty_per))}</td>
            <td class="num">${qty(p.stock_free)}</td>
            <td>${sourceBadge(p.source, p.confidence, p.build_count)}</td>
          </tr>`,
        )
        .join("")}</tbody>
    </table></div>`
    : seen
      ? '<p class="muted">Not in any counted recipe.</p>'
      : '<p class="muted">Not used in any tracked finished product.</p>';
  const all = Array.isArray(d.usedInAll) ? d.usedInAll : [];
  const deeper = all.filter((a) => a.depth > 1).length;
  if (!deeper) return `<section class="panel" id="item-used-in"><h2>Used in (finished products)</h2>${direct}${seen}</section>`;
  const levels = Math.max(...all.map((a) => a.depth));
  return `<section class="panel" id="item-used-in">
    <h2>Used in (finished products)</h2>
    <label class="check-inline used-in-switch"><input type="checkbox" id="used-in-levels" />
      Show all levels: ${qty(all.length)} products, ${qty(deeper)} of them through a sub-assembly (up to ${levels} levels up)</label>
    <div id="used-in-direct">${direct}</div>
    <div id="used-in-all" hidden>
      <div class="table-wrap"><table>
        <thead><tr><th>Product</th><th>How</th><th class="num">Levels up</th></tr></thead>
        <tbody>${all
          .map(
            (a) => `<tr>
              <td>${itemLink(a.uid, a.number ?? "—")}${a.autobuild ? ` <span class="badge ok" title="MYOB has a recipe for it: it is on MYOB's Auto-Build list">${esc(RECIPE_KIND_LABEL.myob)}</span>` : ""}${
                a.isActive === false ? ' <span class="badge warn">Inactive in MYOB</span>' : ""
              }<br /><span class="muted">${esc((a.name ?? "").slice(0, 40))}</span></td>
              <td>${esc(usedInPathText(a))}</td>
              <td class="num">${qty(a.depth)}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>
      <p class="hint">Each product once, by its shortest way there, up to six levels.</p>
    </div>
    ${seen}
  </section>`;
}

function wireUsedInLevels() {
  const box = document.getElementById("used-in-levels");
  if (!box) return;
  box.addEventListener("change", () => {
    document.getElementById("used-in-direct").hidden = box.checked;
    document.getElementById("used-in-all").hidden = !box.checked;
  });
}

async function renderItem(uid) {
  main.innerHTML = '<p class="loading">Loading item…</p>';
  const d = await fetchJson(withWindow(`/api/insights/items/${encodeURIComponent(uid)}`));
  const i = d.item;
  const s = i.suggestion;

  main.innerHTML = `
    ${historicalNotice(d)}
    <div class="item-head">
      <div class="item-head-bar">
        <p class="crumbs"><a href="#/inventory">&larr; Inventory</a></p>
        <div class="item-panels-all no-print">
          <button type="button" class="btn small" id="item-panels-min" title="Fold every panel down to its heading, on every item">Minimise all</button>
          <button type="button" class="btn small" id="item-panels-open" title="Open every panel">Expand all</button>
        </div>
      </div>
      <h1 class="item-title">${esc(i.number ?? "—")} · ${esc(i.name ?? "")}</h1>
      <p class="page-sub">${esc(i.description ?? "")}</p>
      <p class="page-sub">
        ${riskPill(i.risk.score)} ${flagChips(i.flags)}
        ${i.isActive === false ? '<span class="badge warn">Inactive in MYOB</span>' : ""}
        ${autobuildBadgeHtml(d)}
      </p>
    </div>

    <!--
      Source badges, corrected 26 Aug 2026. On hand, committed, on order and
      available were all badged "MYOB fact" — the four figures P1 and P2 moved
      onto our own ledger, and the four the build-failing boundary guard exists
      to keep away from MYOB's columns. Free stock was badged as ours while the
      on-hand figure it is derived from was badged as theirs, on the same strip.
      Only the average cost is genuinely MYOB's; the minimum stock level is Allied's own, set under
      Purchasing, and MYOB's minimum is shown beside it for reference only.

      "Open PO incoming" is gone with them: it was the same number as "On order"
      computed a second way, which is exactly how the two came to disagree on
      historical dates.
    -->
    <div class="fact-grid">
      <div class="fact src-platform"><span class="f-label">On hand</span><span class="f-value">${qty(i.qtyOnHand)}</span></div>
      <div class="fact src-platform"><span class="f-label">Committed</span><span class="f-value">${qty(i.qtyCommitted)}</span></div>
      <div class="fact src-platform"><span class="f-label">Free stock</span><span class="f-value">${qty(i.qtyFreeStock)}</span></div>
      <div class="fact src-platform"><span class="f-label">On order</span><span class="f-value">${qty(i.qtyOnOrder)}</span>${nextDeliveryHtml(d)}</div>
      <div class="fact src-platform"><span class="f-label">Available</span><span class="f-value">${qty(i.qtyAvailable)}</span></div>
      <div class="fact src-platform"><span class="f-label">Weekly demand</span><span class="f-value">${i.demand.weekly ? i.demand.weekly.toFixed(1) : "0"}</span></div>
      ${coverTilesHtml(i)}
      ${gapTileHtml(i, d)}
      <div class="fact src-platform" title="${esc(i.minLevel == null ? "No minimum stock level set" : minStockBasis(i.minStock))}">
        <span class="f-label">Min stock</span>
        <span class="f-value">${i.minLevel == null ? '<span class="muted">—</span>' : qty(i.minLevel)}</span>
        <span class="f-note">${
          i.minLevel == null
            ? userCan("purchasing")
              ? '<a href="#/purchasing/minimums">set under Purchasing &rarr;</a>'
              : "none set"
            : esc(i.minStock?.basis === "manual" ? "set by hand" : `${i.minStock?.windowMonths}-month × lead time`)
        }</span>
      </div>
      ${i.myobMinLevel ? `<div class="fact src-myob" title="MYOB's minimum level is shown for reference and no longer drives any alert or order"><span class="f-label">MYOB min level</span><span class="f-value">${qty(i.myobMinLevel)}</span><span class="f-note">reference only</span></div>` : ""}
      <div class="fact src-myob"><span class="f-label">Avg cost</span><span class="f-value">${money(i.averageCost)}</span></div>
      <div class="fact src-platform" title="${i.parentCountDeep > i.parentCount ? `${i.parentCount} directly, ${i.parentCountDeep - i.parentCount} more via sub-assemblies` : "Direct parents"}"><span class="f-label">Used in products</span><span class="f-value">${i.parentCountDeep || i.parentCount}${i.parentCountDeep > i.parentCount ? `<span class="muted" style="font-size:0.7rem"> (${i.parentCount} direct)</span>` : ""}</span></div>
      ${
        i.potential.qtyWindow > 0
          ? `<button type="button" class="fact src-inferred fact-link" data-scroll-to="pack-pull"
                title="${esc(TERMS.potential.short)}">
               <span class="f-label">Potential pack pull</span>
               <span class="f-value">+${qty(i.potential.qtyWindow)}</span>
               <span class="f-note">not in demand or cover &mdash; see why &darr;</span>
             </button>`
          : ""
      }
    </div>
    <p class="src-legend"><span class="sw myob"></span>MYOB fact &nbsp; <span class="sw platform"></span>Platform analysis
      ${i.potential.qtyWindow > 0 ? '&nbsp; <span class="sw inferred"></span>Inferred (not a MYOB movement)' : ""}
      (synced ${ago(i.syncedAt)}) · MYOB "Available" includes stock on order; free stock = on hand − committed</p>

    ${stockAndLocationsHtml(d)}

    ${Array.isArray(d.incomingSchedule) ? incomingScheduleHtml(d) : ""}

    <div class="two-col" style="margin-top:1.1rem">
      <div>
        ${Array.isArray(d.movementGroups) ? movementGroupsPanelHtml(d) : ""}

        <section class="panel" id="item-demand">
          <h2>Demand — ${d.chartMonths ?? 12} months to ${dateFmt(windowState.asAt)}</h2>
          <p class="hint">Dark = direct sales (invoice lines). Orange = consumed by builds of finished products. These are separate MYOB movements — never double counted.</p>
          <div class="bars">${demandBarsHtml(d.monthlyDemand, 100, d.chartMonths ?? 12)}</div>
          <p class="hint" style="margin-top:0.6rem">
            Last ${i.demand.windowMonths} months: ${qty(i.demand.directWindow)} direct + ${qty(i.demand.componentWindow)} via builds ·
            Last ${i.demand.longMonths} months: ${qty(i.demand.directLong)} direct + ${qty(i.demand.componentLong)} via builds ·
            ${DEMAND_BASIS_LABEL[i.demand.basis] ?? ""}
          </p>
        </section>

        ${
          (d.potentialParents || []).length
            ? packPullPanel(i, d.potentialParents)
            : ""
        }

        ${Array.isArray(d.movementGroups) ? "" : `<section class="panel">
          <h2>Recent movements (MYOB evidence)</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>Type</th><th>Doc</th><th>Date</th><th class="num">Qty ±</th><th>With / memo</th></tr></thead>
            <tbody>
              ${
                d.movements.length
                  ? d.movements
                      .map((m) => {
                        const [label, tone] = MOVEMENT_KIND[m.kind] ?? [m.kind, "idle"];
                        return `<tr>
                          <td><span class="badge ${tone}">${esc(label)}</span></td>
                          <td>${esc(m.doc ?? "—")}</td>
                          <td>${dateFmt(m.date)}</td>
                          <td class="num">${m.delta > 0 ? "+" : ""}${qty(m.delta)}</td>
                          <td class="muted">${esc(m.counterparty ?? m.description ?? "")}</td>
                        </tr>`;
                      })
                      .join("")
                  : '<tr><td colspan="5" class="muted">No movements in the synced window.</td></tr>'
              }
            </tbody>
          </table></div>
        </section>`}

        ${purchasesOnTop(d.purchases) ? "" : purchaseHistoryPanelHtml(d)}
      </div>

      <div>
        ${purchasesOnTop(d.purchases) ? purchaseHistoryPanelHtml(d) : ""}

        ${outlookPanelHtml(i, d)}

        ${
          s
            ? `<section class="panel" id="item-suggestion">
                <h2>Purchasing suggestion</h2>
                <div class="explain">
                  <strong>Order ~${qty(s.qty)} units.</strong>
                  <ul>
                    <li>Weekly demand ${s.rationale.weeklyDemand} (${s.rationale.demandBasis} basis)</li>
                    <li>Target cover ${s.rationale.targetCoverWeeks} weeks ${leadStockLine(s.rationale)}</li>
                    <li>Less free stock ${qty(s.rationale.freeStock)} and incoming ${qty(s.rationale.incoming)}</li>
                    ${s.rationale.reorderMultiple ? `<li>Rounded to MYOB reorder multiple of ${qty(s.rationale.reorderMultiple)}</li>` : ""}
                  </ul>
                  ${
                    i.excess
                      ? `<p style="margin:0.5rem 0 0"><strong>Note:</strong> this item also holds
                         ${money(i.excess.value)} of stock beyond target cover. The order is suggested only because
                         the minimum stock level (${qty(i.minLevel)}, ${esc(minStockBasis(i.minStock)).toLowerCase()})
                         sits well above what current demand justifies
                         (${i.demand.weekly.toFixed(1)}/week, ${coverLabel(i.coverWeeks)} cover) — worth
                         ${
                           userCan("purchasing")
                             ? `<a href="#/purchasing/minimums?q=${encodeURIComponent(i.number ?? "")}">reviewing the minimum</a>`
                             : "reviewing the minimum"
                         }
                         itself before ordering.</p>`
                      : ""
                  }
                  Decision support only — nothing is sent to MYOB.
                </div>
              </section>`
            : ""
        }

        <section class="panel" id="item-risk">
          <h2>Why this risk score</h2>
          ${
            i.risk.factors.length
              ? `<ul style="margin:0;padding-left:1.1rem">${i.risk.factors
                  .map((f) => `<li>${esc(f.label)} <span class="muted">(+${f.points})</span></li>`)
                  .join("")}</ul>`
              : '<p class="muted">No risk factors triggered.</p>'
          }
        </section>

        <section class="panel" id="item-components">
          <h2>Components (this product uses)</h2>
          ${d.recipe ? recipePanelHtml(d, i) : componentsPanelBodyHtml(d, i)}
        </section>

        ${usedInPanelHtml(d)}

        <section class="panel" id="item-tags">
          <h2>Tags</h2>
          <p class="hint">Allied's own labels — "slow movers", "from China", "needs attention".
          Many per item, filterable from the Inventory page, and never written to MYOB.
          Tags are how a product gets reclassified without inventing a new item code.</p>
          <div id="item-tag-list"></div>
          ${
            userCan("tags")
              ? `<div class="form-row">
            <input type="text" id="item-tag-new" placeholder="Add a tag…" maxlength="60" />
            <button class="btn" id="item-tag-add" type="button">Add</button>
          </div>`
              : ""
          }
        </section>

        <section class="panel" id="item-ledger">
          <h2>How this stock figure was reached</h2>
          <p class="loading">Loading the trail…</p>
        </section>

        <section class="panel" id="item-suppliers">
          <h2>Suppliers for this product</h2>
          <p class="loading">Loading suppliers…</p>
        </section>

        <!-- P7. Rendered only when the item is a kit, sits inside one, or had a
             suggestion changed by a kit rule — which is the same condition the
             server uses to attach the kit facts at all. -->
        <section class="panel" id="item-kit" hidden>
          <h2>Kit &amp; parts</h2>
          <div id="item-kit-body"></div>
        </section>

        ${d.openOrders ? "" : commitmentsHtml(d)}
      </div>
    </div>`;

  // Hash links would be swallowed by the router, so in-page jumps scroll by hand.
  // A jump to a minimised panel opens it first, for this visit only: it stays
  // minimised on the next item, as the person chose.
  main.querySelectorAll("[data-scroll-to]").forEach((el) =>
    el.addEventListener("click", () => {
      const target = document.getElementById(el.dataset.scrollTo);
      if (target?.classList.contains("is-min")) setPanelMinimised(target, false);
      scrollIntoViewSafely(target);
    }),
  );

  wireItemPanels();
  wireUsedInLevels();
  renderItemTags(uid, d.item.tags ?? []);
  loadItemLedger(uid);
  loadItemSuppliers(uid);
  renderItemKit(uid, d.item);
}

/**
 * Purchase history: MYOB's latest bills for the item. Its own panel since 1.24,
 * drawn at the top of the right-hand column when the item has bills, at the
 * foot of the left-hand column when it has none (purchasesOnTop).
 */
function purchaseHistoryPanelHtml(d) {
  return `<section class="panel" id="item-purchases">
          <h2>Purchase history</h2>
          ${d.sourcesAsAt ? `<p class="hint">MYOB bills, ${esc(asAtWords(d.sourcesAsAt.purchases))}.</p>` : ""}
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Supplier</th><th class="num">Qty</th><th class="num">Unit cost</th></tr></thead>
            <tbody>
              ${
                d.purchases.length
                  ? d.purchases
                      .map(
                        (p) => `<tr><td>${dateFmt(p.date)}</td><td>${esc(p.supplier_name ?? "—")}</td>
                        <td class="num">${qty(p.qty)}</td><td class="num">${price(p.unit_price)}</td></tr>`,
                      )
                      .join("")
                  : '<tr><td colspan="4" class="muted">No bills for this item in the synced window.</td></tr>'
              }
            </tbody>
          </table></div>
        </section>`;
}

/* ---------- 1.24: minimise and expand the item page's panels ---------- */

/** This person's minimised panels, as remembered in this browser (item-panels.js). */
function minimisedPanels() {
  return readMinimised(readStored(minimisedStoreName(session?.user?.id)));
}

function rememberMinimised(ids) {
  const name = minimisedStoreName(session?.user?.id);
  const text = minimisedText(ids);
  if (text == null) forgetStored(name);
  else writeStored(name, text);
}

/** The item page's panels that can be minimised, as drawn now. */
function itemPanelSections() {
  return ITEM_PANELS.map((id) => main.querySelector(`section.panel#${id}`)).filter(Boolean);
}

/** Minimise or open one panel on screen, its button following. Remembering it is the caller's. */
function setPanelMinimised(section, minimised) {
  section.classList.toggle("is-min", minimised);
  syncMinimiseButton(section);
}

/**
 * The −/+ button beside a panel's heading (top right of the panel), named for
 * the panel. It sits next to the heading, not in it, so a screen reader names
 * the heading once and a heading with a badge wraps as before. Added again
 * whenever a panel redraws itself.
 */
function syncMinimiseButton(section) {
  const head = section.querySelector(":scope > h2");
  if (!head) return;
  let btn = section.querySelector(":scope > .panel-min-btn");
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "panel-min-btn no-print";
    btn.setAttribute("aria-controls", section.id);
    head.after(btn);
  }
  // The heading's own words, without a badge beside them ("Demand hiding in packs").
  const title = [...head.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const minimised = section.classList.contains("is-min");
  const label = minimiseButtonLabel(title, minimised);
  btn.textContent = minimised ? "+" : "−";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-expanded", String(!minimised));
}

/**
 * Minimise and expand (1.24, Allied's feedback of 9 Dec 2026): a −/+ button on
 * each panel's heading (the heading itself can be clicked too), and Minimise
 * all / Expand all at the top of the page. Remembered per person in this
 * browser, so a panel someone never uses stays minimised on every item.
 *
 * The state is a class on the section, never `hidden` (the Kit panel and Used
 * in's switch use that): the stock trail and Suppliers replace their whole
 * panel, heading and button included, when they load and after every save.
 * The section outlives that, so a minimised panel stays minimised; the
 * observer puts its button back.
 */
function wireItemPanels() {
  const remembered = minimisedPanels();
  for (const section of itemPanelSections()) {
    section.classList.add("can-min");
    setPanelMinimised(section, remembered.has(section.id));
    new MutationObserver(() => syncMinimiseButton(section)).observe(section, { childList: true });
    section.addEventListener("click", (e) => {
      // Its own button, or its own heading (not a link, field or other button in it).
      const btn = e.target.closest(".panel-min-btn");
      const head = e.target.closest("h2");
      if (btn ? btn.parentElement !== section : !head || head.parentElement !== section) return;
      if (!btn && e.target.closest("a, input, select, textarea, label, button")) return;
      const minimised = !section.classList.contains("is-min");
      setPanelMinimised(section, minimised);
      rememberMinimised(withPanel(minimisedPanels(), section.id, minimised));
    });
  }
  for (const [id, minimised] of [
    ["item-panels-min", true],
    ["item-panels-open", false],
  ]) {
    document.getElementById(id)?.addEventListener("click", () => {
      for (const section of itemPanelSections()) setPanelMinimised(section, minimised);
      rememberMinimised(everyPanel(minimised));
    });
  }
}

/**
 * The kit panel on an item page.
 *
 * Answers in whichever direction applies, because 56 items on Allied's file are
 * both a kit and a part of something else: what form this is sourced in, how
 * many of it are sitting inside other stock, and what a kit rule did to its
 * order. Silent when the item has no kit relationship at all.
 */
/**
 * Kits and parts, on the item page.
 *
 * Answers the question Allied actually ask — how many of this kit can we field
 * — and, only where there is a real purchase price to compare against, whether
 * buying beats building.
 */
async function renderItemKit(uid, item) {
  const panel = document.getElementById("item-kit");
  const body = document.getElementById("item-kit-body");
  const k = item?.kit;
  if (!panel || !body || !k) return;
  panel.hidden = false;
  body.innerHTML = '<p class="loading">Loading…</p>';

  let d;
  try {
    d = await fetchJson(withWindow(`/api/insights/kits/${encodeURIComponent(uid)}`));
  } catch (err) {
    body.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    return;
  }
  body.dataset.uid = uid;
  drawItemKit(body, d);
}

/**
 * Rendered separately from the fetch so changing how an item is sourced can
 * redraw just this panel. Reloading the whole item page for a two-state toggle
 * threw the reader back to the top of a long screen for no reason.
 */
function drawItemKit(body, d) {
  // Clear the saving state here rather than at the call site, so every path
  // that redraws the panel also re-enables it. Doing it only on the error path
  // left the panel dimmed and unclickable after a successful save.
  body.classList.remove("is-saving");
  const k = d.item.kit;
  const buildTotal = d.components.reduce((sum, c) => sum + (c.lineCost ?? 0), 0);
  const plan = d.planQty ?? 0;
  const shortLines = d.components.filter((c) => c.shortAfterIncoming > 0);
  const out = [];

  /*
   * Availability first, because it is the question. Kits on hand are complete
   * kits — bought or built earlier, it makes no difference once they are on the
   * shelf — and buildable is what the scarcest component allows on top.
   */
  out.push(`
    <div class="avail">
      <div class="avail-cell">
        <span class="avail-v">${qty(k.kitsOnHand)}</span>
        <span class="avail-k">complete kits on the shelf</span>
      </div>
      <span class="avail-op">+</span>
      <div class="avail-cell">
        <span class="avail-v">${qty(k.buildableNow)}</span>
        <span class="avail-k">more you could build from free stock</span>
      </div>
      <span class="avail-op">=</span>
      <div class="avail-cell is-total">
        <span class="avail-v">${qty(k.totalAvailable)}</span>
        <span class="avail-k">total you could supply today</span>
      </div>
    </div>
    <p class="hint">Kits on the shelf get used first — whether this is sold on its own or goes into
    something bigger — so only what is left over pulls on parts.</p>
    ${
      k.buildableDeep > k.buildableNow
        ? `<div class="avail-deep">
             <strong>${qty(k.totalAvailableDeep)} if you build the sub-assemblies first.</strong>
             ${
               k.buildableNow === 0
                 ? `The figure above reads ${qty(k.totalAvailable)} because ${
                     k.subAssemblyCount === 1
                       ? "a part it needs is out of stock — but that part is made here too"
                       : "parts it needs are out of stock — but those parts are made here too"
                   }, and there is enough free stock to make ${qty(k.buildableDeep)}.`
                 : `Counting every layer down to raw components, not just the sub-assemblies
                    sitting on the shelf.`
             }
             ${k.buildDepth} level${k.buildDepth === 1 ? "" : "s"} of assembly, so this is
             work to schedule rather than stock you already hold.</div>`
        : ""
    }`);

  /*
   * The cost comparison, and only where there is something real to compare.
   *
   * 500 of the 513 recipe parents have never been bought complete. MYOB still
   * carries an average_cost for them, but it is the cost of having built them,
   * so presenting it as "buy it complete" invented an option that does not
   * exist and priced a NZ$34,692 order against it.
   */
  if (d.components.length && k.buyPrice != null) {
    const cheaper = buildTotal > 0 && buildTotal < k.buyPrice ? "build" : "buy";
    out.push(`
      <h3>Buy it complete, or make it here</h3>
      <div class="kit-choice">
        <div class="kit-option ${cheaper === "buy" ? "chosen" : ""}">
          <h4>Buy it complete</h4>
          <p class="kit-price">${price(k.buyPrice)} <span class="muted">each</span></p>
          <p class="kit-note">What Allied have actually paid, across ${d.form.boughtBills}
            bill${d.form.boughtBills === 1 ? "" : "s"}${d.form.lastBought ? `, last on ${dateFmt(d.form.lastBought)}` : ""}.
            ${k.lastSupplier ? `From ${esc(k.lastSupplier)}.` : ""}</p>
        </div>
        <div class="kit-option ${cheaper === "build" ? "chosen" : ""}">
          <h4>Make it here</h4>
          <p class="kit-price">${buildTotal ? price(buildTotal) : "—"} <span class="muted">each in parts</span></p>
          <p class="kit-note">${d.form.builtLines ? `Built ${qty(d.form.builtQty)} across ${qty(d.form.builtLines)} builds. ` : ""}
            ${k.buildCostComplete ? "" : "<strong>Some parts have no cost in MYOB</strong>, so this is understated."}</p>
        </div>
      </div>
      <p class="hint">Both figures are worked out fresh every time you look. Parts costs move when a
      container lands, so the cheaper route today may not be the cheaper route next month.</p>`);
  } else if (d.components.length) {
    out.push(`
      <h3>What it costs to make</h3>
      <p class="kit-price">${buildTotal ? price(buildTotal) : "—"} <span class="muted">each in parts</span></p>
      <p class="hint"><strong>Allied have never bought this complete</strong>, so there is no purchase
      price to compare it against. MYOB carries an average cost for it, but that is what it cost to
      <em>build</em>, not what a supplier would charge.</p>`);
  }

  if (plan > 0) {
    out.push(`<div class="notice">
      Demand needs <strong>${qty(plan)}</strong> more than you can supply today.
      ${k.buyPrice == null
        ? "This is a quantity to build — there is no purchase price on file for it."
        : `That is ${money(plan * k.buyPrice)} bought complete, or ${money(plan * buildTotal)} in parts.`}
      ${shortLines.length ? `${shortLines.length} part${shortLines.length === 1 ? " is" : "s are"} short even after what is on order.` : ""}
    </div>`);
  }
  if (k.doubleOrder) {
    out.push(`<div class="notice warn">This kit and something it is made of are both on the order list.
      That can be right when Allied genuinely buy both — but it is also how one requirement gets bought twice.</div>`);
  }

  if (d.components.length) {
    out.push(`<h3>What it is made of</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Part</th><th class="num">Per kit</th><th class="num">Cost each</th>
          <th class="num">Free stock</th>${th("incoming", "Incoming", "num")}
          ${plan ? `<th class="num">Needed for ${qty(plan)}</th><th class="num">Short</th>` : ""}</tr></thead>
        <tbody>${d.components.map((c) => `<tr>
          <td>${itemLink(c.uid, c.number ?? c.uid)} <span class="muted">${esc((c.name ?? "").slice(0, 26))}</span></td>
          <td class="num">${qty(c.qtyPer)}</td>
          <td class="num">${c.lineCost ? price(c.lineCost) : '<span class="muted">no cost</span>'}</td>
          <td class="num">${qty(c.freeStock)}</td>
          <td class="num">${c.incomingQty > 0 ? qty(c.incomingQty) : '<span class="muted">—</span>'}</td>
          ${plan ? `<td class="num">${qty(c.needed)}</td>
            <td class="num ${c.shortAfterIncoming > 0 ? "bad" : ""}">${
              c.short > 0
                ? c.shortAfterIncoming > 0 ? qty(c.short) : '<span class="muted" title="Covered by stock already on order">on order</span>'
                : "—"
            }</td>` : ""}
        </tr>`).join("")}</tbody>
      </table></div>`);
  }

  if (d.usedIn.length) {
    out.push(`<h3>Goes into</h3>
      <ul class="plain">${d.usedIn.slice(0, 10).map((u) => `<li>${itemLink(u.uid, u.number ?? u.uid)} <span class="muted">×${qty(u.qtyPer)}</span></li>`).join("")}</ul>
      ${d.usedIn.length > 10 ? `<p class="hint">…and ${d.usedIn.length - 10} more.</p>` : ""}`);
  }

  if (d.form) {
    const bills = d.form.boughtBills;
    out.push(`<h3>How this is sourced</h3>
      <p class="hint">${
        d.form.overridden
          ? `Set by hand${d.form.decidedBy ? ` (${esc(d.form.decidedBy)})` : ""}. Allied's own purchase bills say <strong>${(KIT_FORM_LABEL[d.form.derivedForm] ?? [""])[0].toLowerCase()}</strong>.`
          : bills
            ? `Taken from Allied's own purchase bills — bought complete on ${bills} bill${bills === 1 ? "" : "s"}.`
            : `Taken from Allied's own purchase bills — never bought complete in two years.`
      }</p>
      ${
        // Changing it is an item edit (1.20). Without that permission the
        // current form is shown as a label: the lit button was the only place
        // it was ever stated.
        userCan("item_edits")
          ? `<div class="kit-forms">
        ${KIT_FORM_CHOICES.map(([v, lab, note]) => `
          <button class="btn kit-form-btn ${d.form.form === v ? "primary" : ""}" data-form="${v}">
            ${lab}<span class="muted">${note}</span>
          </button>`).join("")}
        ${d.form.overridden ? '<button class="btn small" data-form="">Use what the bills say</button>' : ""}
      </div>
      <p class="hint" id="kit-form-result"></p>`
          : KIT_FORM_CHOICES.filter(([v]) => v === d.form.form)
              .map(([v, lab, note]) => `<p><span class="badge ${(KIT_FORM_LABEL[v] ?? ["", "idle"])[1]}">${lab}</span> <span class="muted">${note}</span></p>`)
              .join("")
      }`);
  }

  body.innerHTML = out.join("");
  wireKitForm(body);
}

/**
 * Saving a sourcing change updates this panel alone.
 *
 * The buttons disable and the panel dims while the server recomputes, so the
 * change is visibly in progress without the page jumping — the whole screen
 * reloading for one toggle was jarring enough that people avoided using it.
 */
function wireKitForm(body) {
  const uid = body.dataset.uid;
  for (const btn of body.querySelectorAll("[data-form]")) {
    btn.addEventListener("click", async () => {
      const form = btn.dataset.form;
      const result = document.getElementById("kit-form-result");
      body.querySelectorAll("[data-form]").forEach((b) => (b.disabled = true));
      body.classList.add("is-saving");
      result.textContent = form ? "Saving…" : "Restoring…";
      try {
        await fetchJson(`/api/insights/kits/${encodeURIComponent(uid)}/form`, {
          method: form ? "POST" : "DELETE",
          ...(form ? { body: JSON.stringify({ form }) } : {}),
        });
        result.textContent = "Recalculating…";
        const fresh = await fetchJson(withWindow(`/api/insights/kits/${encodeURIComponent(uid)}`));
        drawItemKit(body, fresh);
      } catch (err) {
        body.classList.remove("is-saving");
        body.querySelectorAll("[data-form]").forEach((b) => (b.disabled = false));
        result.textContent = err.message;
      }
    });
  }
}

/* ---------- item suppliers (view / edit, multiple per product) ---------- */

function supplierSourceBadge(source) {
  if (source === "allied") return '<span class="badge brand">Allied-set</span>';
  if (source === "myob") return '<span class="badge idle">MYOB primary</span>';
  if (source === "inferred")
    return '<span class="badge warn" title="No supplier recorded — taken from who has billed this item most">Inferred from purchases</span>';
  return '<span class="badge fail">None</span>';
}

async function loadItemSuppliers(uid) {
  const panel = document.getElementById("item-suppliers");
  if (!panel) return;
  try {
    const d = await fetchJson(`/api/insights/items/${encodeURIComponent(uid)}/suppliers`);
    const canAdd = d.history.filter((h) => !h.already_assigned);
    // Changing an item's suppliers is an item edit (1.20). Without that
    // permission the panel is the same list with nothing to press: no
    // reference box, no Make preferred, Remove, No supplier, Undo or Add, and
    // the supplier picker (and its /supplier-options request) is left out.
    // Read on every draw: the panel redraws itself after each save.
    const mayEdit = userCan("item_edits");

    const ruled = Boolean(d.item.ruled_no_supplier);
    // Read by the Undo confirm, which names what is being lifted and what returns.
    panel.dataset.ruledAt = d.item.no_supplier_set_at ? dateFmt(d.item.no_supplier_set_at) : "";
    panel.dataset.ruledReason = d.item.no_supplier_reason ?? "";
    panel.dataset.priorPreferred = d.item.prior_preferred_name ?? "";
    panel.innerHTML = `
      <h2>Suppliers for this product</h2>
      <p class="hint">Allied's own supplier list for this item — stored in this platform, never written to MYOB.
      A product can have several suppliers; the one marked <strong>preferred</strong> is the one the Order list
      orders it from, and is used for region reporting and lead times.</p>

      ${
        ruled
          ? `<div class="notice warn isup-ruled">
               <strong>Allied have marked this item as having no supplier</strong>${
                 d.item.no_supplier_set_at ? ` (${dateFmt(d.item.no_supplier_set_at)})` : ""
               }${d.item.no_supplier_reason ? ` — ${esc(d.item.no_supplier_reason)}` : ""}.
               It sits under "No known supplier" on the Order list, and MYOB's supplier and purchase history
               are ignored for it.${d.assigned.length ? " The suppliers below are kept on file but not used." : ""}
               ${
                 mayEdit
                   ? `${d.item.prior_preferred_name ? ` Undo makes <strong>${esc(d.item.prior_preferred_name)}</strong> preferred again.` : ""}
               <button class="btn small" id="isup-unrule" type="button">Undo</button>`
                   : ""
               }
             </div>`
          : ""
      }

      ${
        d.assigned.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Supplier</th><th>Region</th><th>Their item no</th><th>Preferred</th>${mayEdit ? "<th></th>" : ""}</tr></thead>
              <tbody>${d.assigned
                .map(
                  (a) => `<tr data-supplier="${esc(a.supplier_uid)}">
                    <td><strong>${esc(a.supplier_name ?? "—")}</strong>
                      ${a.is_active === false ? '<span class="badge warn">Inactive</span>' : ""}
                      ${a.notes ? `<br /><span class="muted">${esc(a.notes)}</span>` : ""}</td>
                    <td>${regionChip(a.region, a.region_source) || '<span class="muted">—</span>'}</td>
                    <td>${
                      mayEdit
                        ? `<input class="isup-ref" type="text" placeholder="—" value="${esc(a.supplier_item_number ?? "")}" />`
                        : a.supplier_item_number
                          ? esc(a.supplier_item_number)
                          : '<span class="muted">—</span>'
                    }</td>
                    <td>${
                      a.is_preferred
                        ? '<span class="badge ok">Preferred</span>'
                        : mayEdit
                          ? '<button class="btn small isup-prefer">Make preferred</button>'
                          : ""
                    }</td>
                    ${mayEdit ? '<td><button class="btn small isup-remove" title="Remove this supplier from the item">Remove</button></td>' : ""}
                  </tr>`,
                )
                .join("")}</tbody>
            </table></div>`
          : `<p class="muted">No suppliers recorded yet. ${
              d.item.primary_supplier_name
                ? `MYOB names <strong>${esc(d.item.primary_supplier_name)}</strong> as primary.`
                : "MYOB has no primary supplier for this item."
            }</p>`
      }

      ${
        ruled || !mayEdit
          ? ""
          : `<p class="hint isup-none-row">Nobody supplies this item?
               <button class="btn small" id="isup-rule-none" type="button">No supplier</button>
               Use this rather than removing suppliers: removing them brings back the supplier MYOB names,
               or whoever billed the item last.</p>`
      }

      ${
        mayEdit
          ? `<h3 class="sub-h">Add a supplier</h3>
      <div class="toolbar">
        <input type="search" id="isup-search" placeholder="Type to find a supplier…" autocomplete="off" />
        <label class="isup-check"><input type="checkbox" id="isup-preferred" /> add as preferred</label>
        <span class="muted" id="isup-msg"></span>
      </div>
      <div class="picker" id="isup-list"><p class="loading">Loading suppliers…</p></div>`
          : ""
      }

      ${
        canAdd.length
          ? `<h3 class="sub-h">Suppliers who have actually billed this item</h3>
             <p class="hint">From MYOB purchase history — evidence of who really supplies it.${mayEdit ? " Add with one click." : ""}</p>
             <div class="table-wrap"><table>
               <thead><tr><th>Supplier</th><th>Region</th><th class="num">Bills</th><th class="num">Qty</th><th class="num">Last price</th><th>Last bill</th>${mayEdit ? "<th></th>" : ""}</tr></thead>
               <tbody>${canAdd
                 .map(
                   (h) => `<tr>
                     <td>${esc(h.supplier_name ?? "—")}</td>
                     <td>${regionChip(h.region, h.region_source) || '<span class="muted">—</span>'}</td>
                     <td class="num">${qty(h.bills)}</td>
                     <td class="num">${qty(h.qty)}</td>
                     <td class="num">${price(h.last_unit_price)}</td>
                     <td>${dateFmt(h.last_date)}</td>
                     ${mayEdit ? `<td><button class="btn small isup-quick" data-supplier="${esc(h.supplier_uid)}">Add</button></td>` : ""}
                   </tr>`,
                 )
                 .join("")}</tbody>
             </table></div>`
          : ""
      }`;

    if (mayEdit) wireItemSupplierPanel(uid, panel);
  } catch (err) {
    panel.innerHTML = `<h2>Suppliers for this product</h2>
      <p class="muted">Could not load suppliers: ${esc(err.message)}</p>`;
  }
}

function wireItemSupplierPanel(uid, panel) {
  const base = `/api/insights/items/${encodeURIComponent(uid)}/suppliers`;
  const msg = panel.querySelector("#isup-msg");
  const save = async (body) => {
    await fetchJson(base, { method: "POST", body: JSON.stringify(body) });
    await loadItemSuppliers(uid);
  };

  panel.querySelectorAll("tr[data-supplier]").forEach((tr) => {
    const supplierUid = tr.dataset.supplier;
    tr.querySelector(".isup-prefer")?.addEventListener("click", () =>
      save({ supplierUid, isPreferred: true }).catch((e) => alert(e.message)),
    );
    tr.querySelector(".isup-ref")?.addEventListener("change", (e) =>
      save({ supplierUid, supplierItemNumber: e.target.value }).catch((e2) => alert(e2.message)),
    );
    tr.querySelector(".isup-remove")?.addEventListener("click", async () => {
      if (!confirm("Remove this supplier from the product? Allied data only — MYOB is untouched.")) return;
      try {
        await fetchJson(`${base}?supplierUid=${encodeURIComponent(supplierUid)}`, { method: "DELETE" });
        await loadItemSuppliers(uid);
      } catch (e) {
        alert(e.message);
      }
    });
  });

  panel.querySelectorAll(".isup-quick").forEach((btn) =>
    btn.addEventListener("click", () =>
      save({ supplierUid: btn.dataset.supplier }).catch((e) => alert(e.message)),
    ),
  );

  /*
   * "add as preferred" unticked means "add as an alternate", not "this is not
   * the preferred supplier": sending false demoted the current preferred
   * supplier whenever someone re-picked it from the list.
   */
  wireSupplierPicker(panel, (supplierUid) =>
    save({
      supplierUid,
      ...(panel.querySelector("#isup-preferred").checked ? { isPreferred: true } : {}),
    }).catch((e) => (msg.textContent = e.message)),
  );

  // Allied's "nobody supplies this", and its undo. Both are logged and reversible.
  const ruling = async (ruled) => {
    await fetchJson(`/api/insights/items/${encodeURIComponent(uid)}/no-supplier`, {
      method: "POST",
      body: JSON.stringify({ ruled }),
    });
    await loadItemSuppliers(uid);
  };
  panel.querySelector("#isup-rule-none")?.addEventListener("click", () => {
    if (
      !confirm(
        "Mark this item as having no supplier?\n\nIts preferred supplier is unmarked but kept on file, and the " +
          "item moves to \"No known supplier\" on the Order list. Undo is on this panel.",
      )
    )
      return;
    ruling(true).catch((e) => alert(e.message));
  });
  panel.querySelector("#isup-unrule")?.addEventListener("click", () => {
    const item = panel.dataset;
    if (
      !confirm(
        `Lift the "no supplier" ruling${item.ruledAt ? ` made ${item.ruledAt}` : ""}${item.ruledReason ? ` (${item.ruledReason})` : ""}?\n\n` +
          (item.priorPreferred
            ? `${item.priorPreferred} becomes the preferred supplier again.`
            : "With no preferred supplier, the item falls back to the supplier MYOB names, or whoever billed it last."),
      )
    )
      return;
    ruling(false).catch((e) => alert(e.message));
  });
}

/**
 * Type-ahead supplier picker. The full list is fetched once and filtered in
 * the browser as the user types; an empty box lists every supplier, so it
 * works as a browse-and-click as well as a search.
 */
let supplierCache = null;

async function wireSupplierPicker(panel, onPick) {
  const search = panel.querySelector("#isup-search");
  const list = panel.querySelector("#isup-list");
  if (!search || !list) return;

  const render = (term) => {
    const q = term.trim().toLowerCase();
    const rows = (supplierCache ?? []).filter((s) =>
      !q ? true : `${s.name ?? ""} ${s.display_id ?? ""} ${s.region ?? ""}`.toLowerCase().includes(q),
    );
    list.innerHTML = rows.length
      ? rows
          .map(
            (s) => `<button class="picker-row" data-uid="${esc(s.uid)}">
              <span class="picker-name">${esc(s.name ?? "—")}${
                s.is_active === false ? ' <span class="badge warn">Inactive</span>' : ""
              }</span>
              <span class="picker-meta">${
                s.region ? esc(s.region) : '<span class="muted">no region</span>'
              }</span>
            </button>`,
          )
          .join("")
      : `<p class="muted picker-empty">No supplier matches “${esc(term)}”.</p>`;
    list.querySelectorAll(".picker-row").forEach((btn) =>
      btn.addEventListener("click", () => onPick(btn.dataset.uid)),
    );
  };

  try {
    if (!supplierCache) {
      const r = await fetchJson("/api/insights/supplier-options");
      supplierCache = r.suppliers;
    }
    render(search.value);
    search.addEventListener("input", () => render(search.value));
  } catch (err) {
    list.innerHTML = `<p class="muted">Could not load suppliers: ${esc(err.message)}</p>`;
  }
}

/* ---------- products & BOM ---------- */

async function renderProducts() {
  main.innerHTML = `
    ${historicalNotice()}
    <div class="page-head">
      <div>
        <h1>Products &amp; BOM</h1>
        <p class="page-sub">Finished products and what they are made of. The recipe is MYOB's own AutoBuild recipe (its Bill of
        Materials) where MYOB has one (a part some builds used that it doesn't list is shown, not counted); otherwise it
        comes from the builds MYOB recorded, or Allied staff entered it.
        Where each line comes from is always shown. Staff see MYOB's AutoBuilds, read only, on the AutoBuild page.</p>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="prod-q" placeholder="Search products…" value="${esc(prodState.q)}" />
    </div>
    <div id="prod-table"><p class="loading">Loading products…</p></div>

    <section class="panel">
      <h2>Add relationships (Allied-defined)</h2>
      <p class="hint">Stored in this platform only — <strong>never written to MYOB</strong>. Paste rows from a
      spreadsheet as <code>parent number, component number, qty per parent</code> (one per line; tabs or commas).
      Nothing is saved until you review the check below and confirm.</p>
      <textarea id="bom-paste" rows="5" placeholder="BP1665S16, B1665S16, 1&#10;BP1665S16, N16S16, 1&#10;BP1665S16, WR16506G, 2"></textarea>
      <div class="toolbar" style="margin-top:0.6rem">
        <button class="btn" id="bom-check">Check rows</button>
        <button class="btn primary" id="bom-commit" disabled>Confirm import</button>
        <span class="muted" id="bom-msg"></span>
      </div>
      <div id="bom-preview"></div>
    </section>

    <section class="panel" id="kit-avail"><p class="loading">Loading…</p></section>

    <section class="panel">
      <h2>Products with no known composition <span class="badge idle">blind spot</span></h2>
      <p class="hint" id="blind-hint">Loading…</p>
      <div id="blind-table"></div>
    </section>`;

  const q = document.getElementById("prod-q");
  let debounce;
  q.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      prodState.q = q.value;
      prodState.page = 1;
      loadProductsTable();
    }, 300);
  });

  document.getElementById("bom-check").addEventListener("click", () => runBomImport(false));
  document.getElementById("bom-commit").addEventListener("click", () => runBomImport(true));
  document.getElementById("bom-paste").addEventListener("input", () => {
    // Any edit invalidates the previous check.
    document.getElementById("bom-commit").disabled = true;
  });

  await Promise.all([loadProductsTable(), loadBlindspots(), loadKitAvailability()]);
}

/**
 * Jump from an empty search straight into recording the missing recipe, with
 * the parent number already filled in so the only thing left to type is what
 * the item is made of.
 */
function startBomEntry(number) {
  const box = document.getElementById("bom-paste");
  if (!box) return;
  const starter = `${number}, COMPONENT-NUMBER, 1`;
  box.value = box.value.trim() ? `${box.value.replace(/\s+$/, "")}\n${starter}` : starter;
  document.getElementById("bom-commit").disabled = true;
  document.getElementById("bom-msg").textContent =
    `Replace COMPONENT-NUMBER with what ${number} is made of, one line per component, then check the rows.`;
  scrollIntoViewSafely(box, "center");
  box.focus();
  // Select the placeholder so typing the real component number replaces it.
  const at = box.value.lastIndexOf("COMPONENT-NUMBER");
  if (at >= 0) box.setSelectionRange(at, at + "COMPONENT-NUMBER".length);
}

/** parent, component, qty — one per line, comma or tab separated. */
function parseBomPaste(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(parent|#)/i.test(line))
    .map((line) => {
      const parts = line.split(/[\t,;]+/).map((p) => p.trim());
      return { parent: parts[0] ?? "", component: parts[1] ?? "", qtyPer: Number(parts[2]) };
    });
}

async function runBomImport(commit) {
  const msg = document.getElementById("bom-msg");
  const preview = document.getElementById("bom-preview");
  const commitBtn = document.getElementById("bom-commit");
  const rows = parseBomPaste(document.getElementById("bom-paste").value);
  msg.textContent = "";

  if (!rows.length) {
    preview.innerHTML = '<p class="muted">Nothing to check — paste some rows first.</p>';
    return;
  }
  if (commit && !confirm(`Save ${rows.length} relationship row(s) to the Allied platform? MYOB is not touched.`))
    return;

  try {
    const result = await fetchJson("/api/insights/bom/import", {
      method: "POST",
      body: JSON.stringify({ rows, commit }),
    });

    const actionLabel = { new: "New", update: "Update", override_myob: "Replaces MYOB's quantity", override_derived: "Replaces a line seen in builds" };
    preview.innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>#</th><th>Parent</th><th>Component</th><th class="num">Qty per</th><th>Result</th></tr></thead>
        <tbody>
          ${result.rows
            .map(
              (r) => `<tr>
                <td class="muted">${r.idx + 1}</td>
                <td>${esc(r.parent)}${r.parentName ? `<br /><span class="muted">${esc(r.parentName.slice(0, 32))}</span>` : ""}</td>
                <td>${esc(r.component)}${r.componentName ? `<br /><span class="muted">${esc(r.componentName.slice(0, 32))}</span>` : ""}</td>
                <td class="num">${Number.isFinite(r.qtyPer) ? qty(r.qtyPer) : "—"}</td>
                <td>${
                  r.status === "ok"
                    ? `<span class="badge ${r.action === "override_derived" || r.action === "override_myob" ? "warn" : "ok"}">${actionLabel[r.action] ?? "OK"}</span> <span class="muted">${esc(r.detail)}</span>`
                    : `<span class="badge fail">Rejected</span> <span class="muted">${esc(r.detail)}</span>`
                }</td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table></div>`;

    if (commit) {
      msg.textContent = `Saved ${result.applied} row(s). ${result.errorCount} rejected.`;
      commitBtn.disabled = true;
      await Promise.all([loadProductsTable(), loadBlindspots(), loadKitAvailability()]);
    } else {
      msg.textContent = `${result.okCount} row(s) ready, ${result.errorCount} rejected. Nothing saved yet.`;
      commitBtn.disabled = result.okCount === 0;
    }
  } catch (err) {
    msg.textContent = err.message;
    commitBtn.disabled = true;
  }
}

async function loadBlindspots() {
  const hint = document.getElementById("blind-hint");
  const table = document.getElementById("blind-table");
  if (!hint || !table) return;
  try {
    const data = await fetchJson(withWindow("/api/insights/bom/blindspots"));
    const w = data.window;
    hint.innerHTML = `${qty(data.total)} product(s) look assembled but have no known composition, so their
      components show no pack-driven pull and no buildability. Ranked by sales over the selected
      ${w.windowMonths}-month window — adding the top rows above closes the most valuable gaps first.
      <span class="muted">Heuristic: ${esc(data.heuristic)}</span>`;
    table.innerHTML = data.items.length
      ? `<div class="table-wrap"><table>
          <thead><tr><th>Product</th><th class="num">Sold ${w.windowMonths}m</th><th class="num">Sold ${w.longMonths}m</th><th class="num">Free stock</th></tr></thead>
          <tbody>${data.items
            .slice(0, 25)
            .map(
              (b) => `<tr class="rowlink" data-uid="${esc(b.uid)}">
                <td><strong>${esc(b.number ?? "—")}</strong><br /><span class="muted">${esc((b.name ?? "").slice(0, 60))}</span></td>
                <td class="num">${qty(b.sold_window)}</td>
                <td class="num">${qty(b.sold_long)}</td>
                <td class="num">${qty(b.stock_free)}</td>
              </tr>`,
            )
            .join("")}</tbody>
        </table></div>`
      : '<p class="muted">No obvious gaps — every product that looks assembled has a known composition.</p>';
    table.querySelectorAll("tr.rowlink").forEach((tr) =>
      tr.addEventListener("click", () => (location.hash = `#/item/${tr.dataset.uid}`)),
    );
  } catch (err) {
    hint.textContent = `Could not load blind spots: ${err.message}`;
  }
}

/**
 * What an empty products table means. This page lists only items with a known
 * composition (~500 of 3,100), so a search for a real item number comes back
 * empty and reads like a typo. Name the item, say why it is absent, and offer
 * the one action that fixes it.
 */
function productsEmptyState(data) {
  const q = prodState.q.trim();
  if (!q)
    return '<span class="muted">No assembled products observed yet. Relationships appear after builds sync, or add them manually below.</span>';

  const matches = data.noRecipeMatches ?? [];
  if (!matches.length)
    return `<span class="muted">No product matches &ldquo;${esc(q)}&rdquo;, and no inventory item matches it either &mdash; check the number.</span>`;

  return `
    <div class="empty-state">
      <p><strong>No recipe on file.</strong> This page lists only items with a known composition, so
      ${matches.length === 1 ? "this item does not appear" : "these items do not appear"} here even though
      ${matches.length === 1 ? "it exists" : "they exist"} in inventory.</p>
      <ul class="empty-matches">
        ${matches
          .map(
            (m) => `<li>
              <a href="#/item/${esc(m.uid)}"><strong>${esc(m.number ?? "—")}</strong></a>
              <span class="muted">${esc((m.name ?? "").slice(0, 60))}</span>
              ${m.is_active === false ? '<span class="badge idle">Inactive</span>' : ""}
              ${
                m.used_in_count > 0
                  ? `<span class="badge brand">Used as a component in ${qty(m.used_in_count)} product(s)</span>`
                  : '<span class="badge idle">Not used as a component either</span>'
              }
              <button class="btn small" data-add-bom="${esc(m.number ?? "")}">Add a recipe</button>
            </li>`,
          )
          .join("")}
      </ul>
      <p class="muted">A recipe is only needed if the item is <em>assembled</em>. A bought-in part with no
      components is correctly absent &mdash; its stock and demand still show on the Inventory page.</p>
    </div>`;
}

/*
 * P7 on Products & BOM.
 *
 * "Sourced" is derived from Allied's own purchase bills — bought complete at
 * least once, or never. The two cost columns sit beside each other with neither
 * marked as the winner, because the cheaper route moves: a container landing on
 * 25 Aug flipped four of nine stainless packs from cheaper-bought to
 * cheaper-built in a day.
 */
function productSourcedCell(p) {
  const [label, tone] = KIT_FORM_LABEL[p.kit_form] ?? ["—", "idle"];
  return `<span class="badge ${tone}">${label}</span>${
    p.kit_overridden ? ' <span class="badge idle" title="Set by Allied, overriding what the bills say">set</span>' : ""
  }`;
}

/*
 * Where a product's recipe comes from (1.22). An MYOB recipe used to read
 * "Derived · 100%+" here, because its lines carry full confidence; it now says
 * MYOB recipe, as the item page and the AutoBuild page do. A server from
 * before 1.22 sends no has_myob_rows, and the cell reads as it did.
 */
function productRecipeSourceCell(p) {
  if (p.has_myob_rows) {
    const extra = [p.has_user_rows ? "Allied-entered rows" : "", p.has_derived_rows ? "lines seen in builds" : ""].filter(Boolean);
    return `<span class="badge ok" title="MYOB's own recipe (its Bill of Materials): the item is on MYOB's Auto-Build list">${esc(RECIPE_KIND_LABEL.myob)}</span>${
      extra.length ? `<br /><span class="muted" title="Lines MYOB's recipe doesn't list, or Allied's quantity in place of MYOB's">+ ${esc(extra.join(" and "))}</span>` : ""
    }`;
  }
  // A server from before 1.22 sends no has_myob_rows: the old words, as it drew them.
  if (p.has_myob_rows === undefined) {
    return p.has_user_rows
      ? '<span class="badge brand">Includes user rows</span>'
      : `<span class="badge idle">Derived · ${Math.round((p.min_confidence ?? 0) * 100)}%+</span>`;
  }
  return p.has_user_rows
    ? `<span class="badge brand">${esc(RECIPE_KIND_LABEL.allied)}</span>`
    : `<span class="badge idle" title="Confidence ${Math.round((p.min_confidence ?? 0) * 100)}% or more: it grows with each build that agrees">${esc(RECIPE_KIND_LABEL.builds)}</span>`;
}

function productBuildCostCell(p) {
  if (!p.build_cost) return '<span class="muted">—</span>';
  // "Cheaper" is only meaningful against a real price from a real bill.
  const cheaper = p.buy_price > 0 && p.build_cost < p.buy_price;
  return `${price(p.build_cost)}${
    p.build_cost_complete
      ? cheaper ? '<br /><span class="badge ok">cheaper</span>' : ""
      : '<br /><span class="muted" title="Some parts have no cost in MYOB, so this is understated">partial</span>'
  }`;
}

/**
 * Kit availability, on the page that lists the recipes.
 *
 * The brief asks for stock of kits, stock of the components behind them, and
 * the two together. That is the arithmetic at the top. It deliberately does not
 * add pack contents into component stock: a kit bought from a supplier is never
 * broken open, so its bolts cannot fill a loose bolt order, and counting them
 * in both places is the double-count the brief warns about.
 */
/*
 * The "with sub-builds" cell.
 *
 * Only worth showing when it differs — repeating the same number in two columns
 * teaches the reader to ignore both. Where it does differ it is the interesting
 * figure, so it is marked rather than left to be spotted.
 */
function deepCell(r) {
  const deep = r.totalAvailableDeep;
  if (deep == null || deep <= r.totalAvailable) return '<span class="muted">&mdash;</span>';
  return `<strong class="deep-v">${qty(deep)}</strong>`;
}

async function loadKitAvailability() {
  const el = document.getElementById("kit-avail");
  if (!el) return;
  try {
    const d = await fetchJson(withWindow("/api/insights/kits/availability"));
    const s = d.summary ?? {};
    el.innerHTML = `
      <h2>How many kits could we supply?</h2>
      <div class="figure-strip">
        <div class="fs-cell"><span class="fs-v">${qty(s.kitsOnHand)}</span>
          <span class="fs-k">complete kits on the shelf, across ${qty(s.kitsWithRecipe)} kit products</span></div>
        <div class="fs-cell"><span class="fs-v">${qty(s.kitsWithBuildable)}</span>
          <span class="fs-k">of those could have more built from free stock</span></div>
        <div class="fs-cell"><span class="fs-v">${qty(s.kitsBlockedBySubAssembly ?? 0)}</span>
          <span class="fs-k">read zero, but only because a part they need must be built first</span></div>
        <div class="fs-cell"><span class="fs-v">${qty(s.boughtFromSupplier)}</span>
          <span class="fs-k">are bought complete from a supplier</span></div>
      </div>
      <p class="hint"><strong>Counted once.</strong> A kit bought from a supplier is never broken
      open — it sells as the kit it arrived as — so its contents are not added into the stock of the
      parts inside it. Kits are counted as kits and parts as parts.</p>
      <p class="hint"><strong>Two columns, because there are two answers.</strong>
      "Buildable from parts" is one build, using sub-assemblies exactly as they sit on the shelf.
      "With sub-builds" follows every layer down to raw components — so a kit whose bolt packs are
      empty still counts, provided the bolts, nuts and washers to make those packs are there. Shared
      parts are only spent once on the way down.</p>
      <p class="hint">Open any kit to see what it could supply: <strong>on the shelf + buildable from
      parts</strong>. That total is not added up across products here, because kits share parts —
      four of Allied's M12&times;40 kits draw on the same screws and nuts, so adding their buildable
      figures together would count the same parts four times.
      ${s.doubleOrders ? ` <strong>${qty(s.doubleOrders)}</strong> ${s.doubleOrders === 1 ? "kit has" : "kits have"} both the kit and its own parts on order —
        <a href="#/inventory?filter=kit_double_order">review</a>.` : ""}</p>

      <h3>Bought complete from a supplier <span class="badge brand">${qty(d.purchasedCount)}</span></h3>
      <p class="hint">Found by looking at what Allied have actually been billed for, not by any
      setting in MYOB. These are the items where buying ready-made is a real option.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Kit</th><th>Supplier</th><th class="num">Last bought</th>
          <th class="num">Paid each</th><th class="num">Parts cost</th>
          <th class="num">On shelf</th><th class="num">Buildable</th><th class="num">Total</th>
          <th class="num">With sub-builds</th></tr></thead>
        <tbody>${d.purchased.map((r) => `<tr class="rowlink" data-uid="${esc(r.uid)}">
          <td>${esc(r.number ?? "")} <span class="muted">${esc((r.name ?? "").slice(0, 26))}</span></td>
          <td class="muted">${esc((r.lastSupplier ?? "").slice(0, 22))}</td>
          <td class="num muted">${r.lastBought ? dateFmt(r.lastBought) : "—"}</td>
          <td class="num">${r.buyPrice ? price(r.buyPrice) : "—"}</td>
          <td class="num">${r.buildCost ? price(r.buildCost) : '<span class="muted">—</span>'}</td>
          <td class="num">${qty(r.kitsOnHand)}</td>
          <td class="num">${qty(r.buildableNow)}</td>
          <td class="num strong">${qty(r.totalAvailable)}</td>
          <td class="num">${deepCell(r)}</td>
        </tr>`).join("")}</tbody>
      </table></div>

      ${
        (d.blockedBySubAssemblyTotal ?? 0) > 0
          ? `<h3>Reads zero, but could be built <span class="badge idle">${qty(d.blockedBySubAssemblyTotal)}</span></h3>
      <p class="hint">Nothing more can be built from parts as they sit, because a part these need is
      itself out of stock. That part is made here too, and there is enough underneath it to reach the
      figure on the right. Worth checking before any of these is quoted as unavailable or ordered in.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Kit</th><th class="num">On shelf</th><th class="num">Buildable in one step</th>
          <th class="num">With sub-builds</th><th class="num">Layers</th></tr></thead>
        <tbody>${d.blockedBySubAssembly.map((r) => `<tr class="rowlink" data-uid="${esc(r.uid)}">
          <td>${esc(r.number ?? "")} <span class="muted">${esc((r.name ?? "").slice(0, 30))}</span></td>
          <td class="num">${qty(r.kitsOnHand)}</td>
          <td class="num">${qty(r.buildableNow)}</td>
          <td class="num"><strong class="deep-v">${qty(r.totalAvailableDeep)}</strong></td>
          <td class="num muted">${qty(r.buildDepth ?? 0)}</td>
        </tr>`).join("")}</tbody>
      </table></div>`
          : ""
      }

      <h3>Most kits available${d.rowsTotal > d.rows.length ? ` <span class="badge idle">top ${qty(d.rows.length)} of ${qty(d.rowsTotal)}</span>` : ""}</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Kit</th><th>Sourced</th><th class="num">On shelf</th>
          <th class="num">Buildable from parts</th>${th("kit_available", "Total available", "num")}
          <th class="num">With sub-builds</th></tr></thead>
        <tbody>${d.rows.map((r) => `<tr class="rowlink" data-uid="${esc(r.uid)}">
          <td>${esc(r.number ?? "")} <span class="muted">${esc((r.name ?? "").slice(0, 30))}</span></td>
          <td>${r.boughtFromSupplier ? '<span class="badge brand">Bought complete</span>' : '<span class="badge ok">Made here</span>'}</td>
          <td class="num">${qty(r.kitsOnHand)}</td>
          <td class="num">${qty(r.buildableNow)}</td>
          <td class="num strong">${qty(r.totalAvailable)}</td>
          <td class="num">${deepCell(r)}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
    el.querySelectorAll("tr.rowlink").forEach((tr) =>
      tr.addEventListener("click", () => (location.hash = `#/item/${tr.dataset.uid}`)),
    );
  } catch (err) {
    el.innerHTML = `<h2>How many kits could we supply?</h2><p class="muted">${esc(err.message)}</p>`;
  }
}

async function loadProductsTable() {
  const container = document.getElementById("prod-table");
  if (!container) return;
  container.innerHTML = '<p class="loading">Loading products…</p>';
  const params = new URLSearchParams({ q: prodState.q, page: String(prodState.page) });
  const data = await fetchJson(withWindow(`/api/insights/products?${params}`));
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  container.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr>
        <th>Product</th>${th("kit_form", "Sourced")}<th class="num">Components</th>
        <th class="num">Free stock</th><th class="num">Sold ${data.window.windowMonths}m</th>
        <th class="num">Buildable</th>${th("kit_available", "Total available", "num")}
        ${th("build_vs_buy", "Buy each", "num")}<th class="num">Build each</th>
        <th>Recipe source</th>
      </tr></thead>
      <tbody>
        ${
          data.parents.length
            ? data.parents
                .map(
                  (p) => `<tr class="rowlink" data-uid="${esc(p.parent_uid)}">
                    <td><strong>${esc(p.number ?? "—")}</strong><br /><span class="muted">${esc((p.name ?? "").slice(0, 60))}</span></td>
                    <td class="nowrap">${productSourcedCell(p)}</td>
                    <td class="num">${qty(p.component_count)}</td>
                    <td class="num">${qty(p.stock_free)}</td>
                    <td class="num">${qty(p.sold_window)}</td>
                    <td class="num">${p.buildable == null ? "&mdash;" : qty(p.buildable)}${
                      (p.buildable_deep ?? 0) > (p.buildable ?? 0)
                        ? ` <span class="deep-v" title="With sub-assemblies built first">(${qty(p.buildable_deep)})</span>`
                        : ""
                    }</td>
                    <td class="num strong">${qty(Math.max(p.stock_free ?? 0, 0) + Math.max(p.buildable ?? 0, 0))}${
                      (p.buildable_deep ?? 0) > (p.buildable ?? 0)
                        ? ` <span class="deep-v" title="With sub-assemblies built first">(${qty(Math.max(p.stock_free ?? 0, 0) + Math.max(p.buildable_deep ?? 0, 0))})</span>`
                        : ""
                    }</td>
                    <td class="num">${p.buy_price ? price(p.buy_price) : '<span class="muted" title="Never bought complete, so there is no purchase price">—</span>'}</td>
                    <td class="num">${productBuildCostCell(p)}</td>
                    <td>${productRecipeSourceCell(p)}</td>
                  </tr>`,
                )
                .join("")
            : `<tr><td colspan="10">${productsEmptyState(data)}</td></tr>`
        }
      </tbody>
    </table></div>
    <div class="pager">
      <button class="btn small" id="prod-prev" ${data.page <= 1 ? "disabled" : ""}>&larr; Prev</button>
      <span>Page ${data.page} of ${pages} · ${qty(data.total)} products</span>
      <button class="btn small" id="prod-next" ${data.page >= pages ? "disabled" : ""}>Next &rarr;</button>
    </div>`;

  container.querySelectorAll("tr.rowlink").forEach((tr) =>
    tr.addEventListener("click", () => (location.hash = `#/item/${tr.dataset.uid}`)),
  );
  container.querySelectorAll("[data-add-bom]").forEach((btn) =>
    btn.addEventListener("click", () => startBomEntry(btn.dataset.addBom)),
  );
  container.querySelector("#prod-prev")?.addEventListener("click", () => {
    prodState.page -= 1;
    loadProductsTable();
  });
  container.querySelector("#prod-next")?.addEventListener("click", () => {
    prodState.page += 1;
    loadProductsTable();
  });
}

/* ---------- suppliers ---------- */

async function renderSuppliers() {
  main.innerHTML = `
    ${historicalNotice()}
    <div class="page-head">
      <div>
        <h1>Suppliers</h1>
        <p class="page-sub">MYOB supplier facts with Allied-managed labels: region, lead time, notes.
        Labels live in this platform only — never written to MYOB — and drive the region split on
        Overview, Inventory and Purchasing.</p>
      </div>
      <!-- Sibling of the title block, not a child of it: .page-head is a
           space-between row, so nesting this inside the first child left the
           export button stranded under the subtitle on this page alone. -->
      <div class="head-actions">
        <a class="btn" href="${suppliersCsvUrl()}" download>Export suppliers</a>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="sup-q" placeholder="Search name, city, country, region…" value="${esc(supState.q)}" />
    </div>
    <div id="sup-table"><p class="loading">Loading suppliers…</p></div>`;

  const q = document.getElementById("sup-q");
  let debounce;
  q.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      supState.q = q.value;
      loadSuppliersTable();
    }, 300);
  });

  await loadSuppliersTable();
}

async function saveSupplierMeta(uid, patch, statusEl) {
  try {
    await fetchJson("/api/insights/suppliers/meta", {
      method: "POST",
      body: JSON.stringify({ supplierUid: uid, ...patch }),
    });
    if (statusEl) {
      statusEl.textContent = "saved";
      setTimeout(() => (statusEl.textContent = ""), 1500);
    }
  } catch (err) {
    alert(`Could not save: ${err.message}`);
  }
}

async function loadSuppliersTable() {
  const container = document.getElementById("sup-table");
  if (!container) return;
  container.innerHTML = '<p class="loading">Loading suppliers…</p>';
  const params = new URLSearchParams({ q: supState.q });
  const data = await fetchJson(withWindow(`/api/insights/suppliers?${params}`));

  const regionOptions = (s) =>
    [
      `<option value="">Auto: ${esc(autoLabel(s))}</option>`,
      ...data.regions.map(
        (r) => `<option value="${esc(r)}" ${s.region_override === r ? "selected" : ""}>${esc(r)}</option>`,
      ),
    ].join("");

  function autoLabel(s) {
    return s.auto_region ? `${s.auto_region}${s.country ? ` (${s.country})` : ""}` : "unlabelled";
  }

  container.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr>
        <th>Supplier</th><th>Region (Allied label)</th><th class="num">Items</th>
        <th class="num">Bought ${data.window.windowMonths}m</th><th class="num">Open PO value</th>
        <th>Lead time</th><th>Notes</th><th></th>
      </tr></thead>
      <tbody>
        ${
          data.suppliers.length
            ? data.suppliers
                .map(
                  (s) => `<tr data-uid="${esc(s.uid)}">
                    <td>
                      <strong>${esc(s.name ?? "—")}</strong>
                      ${s.is_active === false ? '<span class="badge warn">Inactive</span>' : ""}
                      <br /><span class="muted">${esc([s.city, s.country].filter(Boolean).join(", ") || "No address country in MYOB")}</span>
                    </td>
                    <td>
                      ${regionChip(s.region, s.region_source)}
                      <select class="sup-region">${regionOptions(s)}</select>
                    </td>
                    <td class="num" title="Items supplied: MYOB primary supplier or inferred from purchase history${s.primary_items ? ` (${s.primary_items} set as MYOB primary)` : ""}">${qty(s.supplied_items)}</td>
                    <td class="num">${money(s.purchase_value_window)}<br /><span class="muted">${qty(s.bills_window)} bill(s)</span></td>
                    <td class="num">${money(s.open_po_value)}<br /><span class="muted">${qty(s.open_po_count)} open</span></td>
                    <td>
                      <input class="sup-lead" type="number" min="1" max="365" step="1"
                        placeholder="${s.promised_days != null ? `~${Math.round(s.promised_days)}d promised` : "—"}"
                        value="${s.lead_time_days ?? ""}" title="Allied-set lead time in days${
                          s.promised_days != null
                            ? `. Placeholder = median promised lead from ${s.lead_po_count} PO(s)`
                            : ""
                        }" />
                    </td>
                    <td><input class="sup-notes" type="text" maxlength="500" placeholder="Notes…" value="${esc(s.notes ?? "")}" /></td>
                    <td class="muted sup-status"></td>
                  </tr>`,
                )
                .join("")
            : '<tr><td colspan="8" class="muted">No suppliers synced yet.</td></tr>'
        }
      </tbody>
    </table></div>
    <p class="hint">${qty(data.total)} suppliers · region auto-labels come from the MYOB address country — pick a region to
    override, or "Auto" to fall back. Lead time placeholder shows the median promised lead from MYOB purchase orders;
    typing a value records Allied's own figure.</p>`;

  container.querySelectorAll("tr[data-uid]").forEach((tr) => {
    const uid = tr.dataset.uid;
    const status = tr.querySelector(".sup-status");
    tr.querySelector(".sup-region")?.addEventListener("change", async (e) => {
      await saveSupplierMeta(uid, { region: e.target.value }, status);
      loadSuppliersTable();
    });
    tr.querySelector(".sup-lead")?.addEventListener("change", (e) => {
      const v = e.target.value.trim();
      saveSupplierMeta(uid, { leadTimeDays: v === "" ? null : Number(v) }, status);
    });
    tr.querySelector(".sup-notes")?.addEventListener("change", (e) => {
      saveSupplierMeta(uid, { notes: e.target.value }, status);
    });
  });
}

/* ---------- purchasing ---------- */

/*
 * Two different faults, and the banner used to detect only one of them.
 *
 * `stale_items` compares each item against the newest item read, so it catches
 * a sync that died halfway through. It cannot catch a sync that never started:
 * with the scheduler stopped, every item is equally old, nothing is "stale"
 * relative to anything else, and the page reported a green "quantities are
 * current" against data last refreshed ten hours earlier.
 *
 * The refresh runs on a timer inside the app process, which resets on every
 * restart and deploy and leaves no record when it fails to fire — so the age of
 * the last completed run has to be checked on its own.
 */
function freshnessNotice(f, runs, settings) {
  if (!f) return "";
  const stale = Number(f.stale_items ?? 0);
  const asOf = f.oldest_quantities_as_of;

  const intervalHours = Number(settings?.syncIntervalHours ?? 0);
  const lastOk = (runs ?? []).find((r) => r.status === "success" && r.finished_at);
  const hoursSince = lastOk
    ? (Date.now() - new Date(lastOk.finished_at).getTime()) / 3_600_000
    : null;
  // 1.5 intervals: one missed run is a restart, two is something to look at.
  const overdue =
    intervalHours > 0 && hoursSince != null && hoursSince > intervalHours * 1.5;

  const overdueNotice = overdue
    ? `<div class="notice warn">
        <strong>No refresh has completed for ${Math.round(hoursSince)} hours</strong>, against a
        schedule of every ${intervalHours}. Anything entered in MYOB since then is not here yet.
        The figures below are accurate as at the last refresh, not as at now.
        Press <strong>Incremental sync</strong> above to pull it in now, and if it keeps
        falling behind, the scheduled refresh needs looking at.
      </div>`
    : "";

  if (stale > 0) {
    return `<div class="notice fail">
      <strong>${qty(stale)} of ${qty(f.inventoried_items)} stocked items did not refresh in the last sync.</strong>
      Their on-hand, committed and available figures are stale, and everything derived from them
      (cover, valuation, purchasing suggestions) is wrong for those items.
      This is a sync fault, not a data condition — run a full sync, and if it persists it needs investigating.
      ${asOf ? `Oldest quantities were read ${ago(asOf)}.` : ""}
    </div>${overdueNotice}`;
  }
  if (overdue) return overdueNotice;
  return `<div class="notice ok">Stock quantities are current — all ${qty(f.inventoried_items)} stocked items
    were re-read from MYOB in the last sync${f.newest_quantities_as_of ? ` (${ago(f.newest_quantities_as_of)})` : ""}.</div>`;
}

/**
 * Items where the platform disagrees with MYOB, priced by what the gap is worth.
 * Committed and on-hand are separated because they diverge for different
 * reasons: committed the moment MYOB miscounts open orders, on hand only once a
 * real count lands or the movement ledger parts company with MYOB's.
 */
async function loadDivergence() {
  const el = document.getElementById("divergence-panel");
  if (!el) return;
  try {
    const d = await fetchJson("/api/insights/divergence");
    renderOnOrderCheck(d);
    const body = el.querySelector(".loading");
    if (!d.items.length) {
      body.outerHTML = '<p class="muted">Nothing differs — every figure reconciles to MYOB today.</p>';
      return;
    }
    body.outerHTML = `
      <div class="kpis">
        <div class="kpi"><span class="k-label">Committed differs</span><span class="k-value">${qty(d.committedDiverging)}</span></div>
        <div class="kpi"><span class="k-label">Value at stake</span><span class="k-value">${money(d.committedValueAtRisk)}</span></div>
        <div class="kpi"><span class="k-label">On hand differs</span><span class="k-value">${qty(d.onHandDiverging)}</span></div>
        <div class="kpi"><span class="k-label">Stock value differs</span><span class="k-value">${qty(d.valueDiverging)}</span></div>
        <div class="kpi"><span class="k-label">Value difference</span><span class="k-value">${money(d.valueDifference)}</span></div>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Item</th><th class="num">Our committed</th><th class="num">MYOB</th>
          <th class="num">Our on hand</th><th class="num">MYOB</th>
          <th class="num">Our value</th><th class="num">MYOB</th><th>Anchored to</th></tr></thead>
        <tbody>${d.items.slice(0, 40).map((r) => `<tr>
          <td><strong>${esc(r.number ?? "—")}</strong><br /><span class="muted">${esc(r.name ?? "")}</span></td>
          <td class="num">${qty(r.committed)}</td>
          <td class="num ${Math.abs(r.committed_divergence ?? 0) > 0.001 ? "alert" : ""}">${qty(r.myob_committed)}</td>
          <td class="num">${qty(r.on_hand)}</td>
          <td class="num ${Math.abs(r.divergence ?? 0) > 0.001 ? "alert" : ""}">${qty(r.myob_on_hand)}</td>
          <td class="num">${money(r.our_stock_value)}</td>
          <td class="num ${Math.abs(r.value_divergence ?? 0) > 0.5 ? "alert" : ""}">${money(r.myob_stock_value)}</td>
          <td class="muted">${esc(ANCHOR_LABEL[r.anchor_source] ?? r.anchor_source ?? "—")}<br />${r.anchor_date ? dateFmt(r.anchor_date) : ""}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      ${d.items.length > 40 ? `<p class="hint">Showing the 40 largest of ${qty(d.items.length)}.</p>` : ""}`;
  } catch (err) {
    for (const panel of [el, document.getElementById("on-order-panel"), document.getElementById("open-docs-panel")]) {
      const body = panel?.querySelector(".loading");
      if (body) body.outerHTML = `<p class="muted">Could not load divergence: ${esc(err.message)}</p>`;
    }
  }
}

/*
 * On order vs MYOB, and the open purchase orders behind it (1.1).
 *
 * In 1.1 a preview: our On order counted every line of every purchase order
 * MYOB calls Open, including the reversal documents MYOB leaves open when a
 * billed PO is reversed — 194,147 phantom units on the 26 Aug copy, 112,897
 * of them on WSBT450G — and "Proposed rule" showed what the fix would give.
 * From 1.2 that rule is On order (`onOrder.ruleLive`), so the list is the
 * standing check that it still reproduces MYOB, and the documents list says
 * what each one adds now. Against a 1.1 server (a rollback) the 1.1 columns
 * come back. Fields are read with `?? null`: a server before 1.1 has none.
 */
const OPEN_DOC_REASON = {
  counted: "Counted",
  negative_total: "Not counted: negative total (a reversal)",
  billed: "Not counted: reversal of a billed PO (a bill with this number exists)",
};

/* positionParity sample fields, in the words the dashboard uses elsewhere. */
const PARITY_FIELD = {
  onHand: "On hand",
  committed: "Committed",
  onOrder: "On order",
  missing: "not in the item list's calculation",
};

function renderOnOrderCheck(d) {
  const onOrderEl = document.getElementById("on-order-panel")?.querySelector(".loading");
  const docsEl = document.getElementById("open-docs-panel")?.querySelector(".loading");
  const onOrder = d.onOrder ?? null;
  const docs = d.openDocs ?? null;
  const parity = d.positionParity ?? null;
  const notYet = '<p class="muted">— Not available from this server yet. Reload the page after the next update.</p>';

  // The explanations are chosen by the same switch as the tables, so a 1.2 tab
  // left open against a 1.1 server (rollback) never describes columns that are
  // not on screen.
  const ruleLive = onOrder?.ruleLive === true;
  const onOrderHint = ruleLive
    ? `<p class="hint">MYOB leaves some purchase orders Open after they have been billed and reversed. Since
      version 1.2 On order skips those (a document with a negative total, or one with a bill of the same
      number from the same supplier), which brings it into line with MYOB's own figure. This list is the
      check that it stays that way: it should show only items marked known. Any other item here has a
      purchase order MYOB counts differently, and is worth a look.</p>`
    : `<p class="hint">Our On order counts every line of every purchase order MYOB calls Open. MYOB leaves
      some of those open after a PO has been billed and reversed, so stock that is not coming gets counted.
      <strong>Proposed rule</strong> is what On order will show once a coming update fixes that: it skips
      documents with a negative total and documents already billed. Nothing here changes any figure yet.</p>`;
  const docsHint = ruleLive
    ? `<p class="hint">Every purchase order MYOB shows as Open, and whether On order counts it.
      <strong>Adds to On order today</strong> is what the document contributes to On order now.
      <strong>Still to receive on its lines</strong> is what its lines say: ordered minus received, with
      negative-quantity lines left out and received capped at what was ordered. The two are the same on a
      counted document; a document that is not counted adds nothing, whatever its lines say.</p>`
    : `<p class="hint">Every purchase order MYOB shows as Open, and whether the proposed rule counts it.
      <strong>Adds to On order today</strong> is what the document contributes to On order now: ordered
      minus received on every line, as MYOB records them. <strong>Outstanding (proposed rule)</strong> is
      the same with negative-quantity lines left out and received capped at what was ordered. A document
      that is not counted adds nothing to On order under the proposed rule, whatever its lines say.</p>`;
  if (onOrderEl) {
    const rows = onOrder?.rows ?? null;
    const parityLine =
      parity == null
        ? ""
        : parity.mismatches === 0
          ? '<p class="hint"><span class="badge ok">Position check</span> The two calculations of today\'s position (the item list\'s and the month-end export\'s) agree on every item.</p>'
          : `<div class="notice warn"><strong>Position check: ${qty(parity.mismatches)} ${parity.mismatches === 1 ? "item differs" : "items differ"}</strong>
              between the item list's calculation and the month-end export's.
              ${(parity.sample ?? []).map((x) => `${esc(x.number ?? "—")} ${esc(PARITY_FIELD[x.field] ?? x.field)}: ${qty(x.owned)} vs ${qty(x.view)}`).join(" · ")}</div>`;
    onOrderEl.outerHTML = rows == null
      ? notYet
      : onOrderHint + (!rows.length
        ? `<p class="muted">Nothing differs — On order matches MYOB on every item.</p>${parityLine}`
        : ruleLive
          ? `<p class="hint">${qty(rows.length)} ${rows.length === 1 ? "item differs" : "items differ"};
            ${qty(rows.filter((r) => r.known).length)} ${rows.filter((r) => r.known).length === 1 ? "is" : "are"} a known difference.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Item</th><th class="num">Ours</th><th class="num">MYOB</th><th></th></tr></thead>
            <tbody>${rows.map((r) => `<tr>
              <td><strong>${esc(r.number ?? "—")}</strong><br /><span class="muted">${esc(r.name ?? "")}</span></td>
              <td class="num">${qty(r.ours)}</td>
              <td class="num">${qty(r.myob)}</td>
              <td>${r.known
                ? `<span class="badge idle">known: ${esc(r.known)}</span>`
                : '<span class="badge fail">Differs from MYOB — check its purchase orders</span>'}</td>
            </tr>`).join("")}</tbody>
          </table></div>${parityLine}`
          : `<p class="hint">${qty(rows.length)} ${rows.length === 1 ? "item differs" : "items differ"}.
          The proposed rule matches MYOB on ${qty(rows.filter((r) => r.proposedMatchesMyob).length)};
          ${qty(rows.filter((r) => r.known).length)} ${rows.filter((r) => r.known).length === 1 ? "is" : "are"} a known difference.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Item</th><th class="num">Ours</th><th class="num">MYOB</th><th class="num">Proposed rule</th><th></th></tr></thead>
          <tbody>${rows.map((r) => `<tr>
            <td><strong>${esc(r.number ?? "—")}</strong><br /><span class="muted">${esc(r.name ?? "")}</span></td>
            <td class="num">${qty(r.ours)}</td>
            <td class="num">${qty(r.myob)}</td>
            <td class="num">${qty(r.proposed)}</td>
            <td>${r.known
              ? `<span class="badge idle">known: ${esc(r.known)}</span>`
              : r.proposedMatchesMyob
                ? '<span class="badge ok">Proposed = MYOB</span>'
                : '<span class="badge fail">Proposed differs from MYOB</span>'}</td>
          </tr>`).join("")}</tbody>
        </table></div>${parityLine}`);
  }

  if (docsEl) {
    if (docs == null) {
      docsEl.outerHTML = notYet;
    } else if (!docs.length) {
      docsEl.outerHTML = `${docsHint}<p class="muted">No purchase orders are open in MYOB.</p>`;
    } else {
      const counted = docs.filter((x) => x.counted).length;
      // 1.9: when each counted PO is expected, and which have no Promised
      // Date for Allied to fill in. A server before 1.9 sends no `expected`,
      // and the table is 1.2's.
      const gaps = promisedDateGaps(docs);
      const today = todayLocal();
      const etaCells = (x) => {
        if (!x.expected) return '<td class="muted">—</td><td></td><td></td>';
        const e = { ...x.expected, supplier: x.supplier, raised: x.date };
        const undated = e.etaBasis !== "promised";
        return `<td class="nowrap">${esc(expectedText(e, today))}${
          undated ? '<br /><span class="badge warn">No Promised Date</span>' : ""
        }</td>
          <td class="incoming-basis">${esc(basisText(e, today))}</td>
          <td>${statusCell(statusModel(e, today, qty))}</td>`;
      };
      docsEl.outerHTML = `${docsHint}<p class="hint">${qty(docs.length)} open in MYOB: ${qty(counted)} counted,
        ${qty(docs.length - counted)} not counted${ruleLive ? "" : " under the proposed rule"}.</p>
        ${
          gaps && gaps.total
            ? `<p class="hint"><strong>${esc(promisedDateGapsText(gaps))}</strong>
                ${gaps.missing ? "Until then each is estimated from its PO date and its supplier's lead time. " : ""}${esc(PROMISED_FOOTNOTE)}</p>
              ${gaps.missing ? `<p class="open-docs-filter"><button type="button" class="chip-btn" id="open-docs-undated" aria-pressed="false">No Promised Date only (${qty(gaps.missing)})</button></p>` : ""}`
            : ""
        }
        <div class="table-wrap"><table class="incoming-table" id="open-docs-table">
          <thead><tr><th>PO</th><th>Supplier</th><th>Date</th><th class="num">Total</th>
            <th class="num">Adds to On order today</th>
            <th class="num">${ruleLive ? "Still to receive on its lines" : "Outstanding (proposed rule)"}</th><th>Counted</th>
            ${gaps ? `<th title="${esc(TERMS.expected.short)}">Expected</th><th>Basis</th><th>Status</th>` : ""}</tr></thead>
          <tbody>${docs.map((x) => `<tr${x.expected && x.expected.etaBasis !== "promised" ? ' data-undated="1"' : ""}>
            <td><strong>${esc(x.number ?? "—")}</strong></td>
            <td>${esc(x.supplier ?? "—")}</td>
            <td>${x.date ? dateFmt(`${x.date}T12:00:00`) : "—"}</td>
            <td class="num">${money(x.total)}</td>
            <td class="num">${x.outstandingToday == null ? "—" : qty(x.outstandingToday)}</td>
            <td class="num">${qty(x.outstanding)}</td>
            <td><span class="badge ${x.counted ? "ok" : "warn"}">${x.counted ? "Yes" : "No"}</span>
              ${x.counted ? "" : `<span class="muted">${esc((OPEN_DOC_REASON[x.reason] ?? x.reason ?? "").replace(/^Not counted: /, ""))}</span>`}</td>
            ${gaps ? etaCells(x) : ""}
          </tr>`).join("")}</tbody>
        </table></div>`;
      // The filter only hides rows: the counts above stay the whole list's.
      const chip = document.getElementById("open-docs-undated");
      chip?.addEventListener("click", () => {
        const on = chip.getAttribute("aria-pressed") !== "true";
        chip.setAttribute("aria-pressed", String(on));
        chip.classList.toggle("active", on);
        document.querySelectorAll("#open-docs-table tbody tr").forEach((tr) => {
          tr.hidden = on && !tr.dataset.undated;
        });
      });
    }
  }
}

async function renderData() {
  main.innerHTML = '<p class="loading">Loading data status…</p>';
  const d = await fetchJson("/api/insights/data");
  const syncStatus = await fetchJson("/api/insights/sync/status");

  const entityLabel = {
    items: "Inventory items",
    locations: "Locations",
    suppliers: "Suppliers",
    sale_invoices: "Sales invoices (item lines)",
    sale_orders: "Sales orders",
    purchase_bills: "Purchase bills",
    purchase_orders: "Purchase orders",
    builds: "Inventory builds",
    adjustments: "Inventory adjustments",
  };

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Data &amp; Sync</h1>
        <p class="page-sub">What has been mirrored from MYOB, how fresh it is, and where the evidence is weak.</p>
      </div>
      <div class="head-actions">
        <button class="btn" id="sync-inc" ${syncStatus.running ? "disabled" : ""}>Incremental sync</button>
        <button class="btn primary" id="sync-full" ${syncStatus.running ? "disabled" : ""}>Full sync</button>
      </div>
    </div>

    ${syncStatus.running ? '<div class="notice warn">A sync is currently running — data below refreshes as it completes.</div>' : ""}
    ${freshnessNotice(d.freshness, d.recentRuns, d.settings)}

    <div class="two-col">
      <section class="panel">
        <h2>Synced entities</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Entity</th><th class="num">Rows</th><th>Last synced</th></tr></thead>
          <tbody>
            ${(d.entities || [])
              .map(
                (e) => `<tr>
                  <td>${esc(entityLabel[e.entity] ?? e.entity)}</td>
                  <td class="num">${qty(e.row_count)}</td>
                  <td>${e.last_synced_at ? `${ago(e.last_synced_at)}` : '<span class="badge warn">never</span>'}</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table></div>
        <p class="hint" style="margin-top:0.6rem">Transaction history from ${esc(d.settings.syncSince ?? `${d.settings.syncWindowDays} days ago`)} ·
        stock quantities re-read in full every sync, never filtered by MYOB's LastModified.</p>
        <p class="hint">Recipes in use: <strong>${qty(d.counts?.bom_effective)}</strong> across
        ${qty(d.counts?.bom_parents)} products. Where each came from (Allied-entered first, then MYOB's
        recipe, then lines seen in builds, which count only for kits MYOB has no recipe for) — on file: MYOB ${qty(d.counts?.bom_myob)} · seen in builds
        ${qty(d.counts?.bom_derived)} · Allied-entered ${qty(d.counts?.bom_user)}.</p>
      </section>

      <section class="panel">
        <h2>Data quality flags</h2>
        <div class="table-wrap"><table>
          <tbody>
            <tr><td>Negative stock (needs investigation in MYOB)</td><td class="num">${qty(d.dataQuality.negativeStock)}</td></tr>
            <tr><td>Stock on hand with zero average cost</td><td class="num">${qty(d.dataQuality.stockNoCost)}</td></tr>
            <tr><td>Inactive items still holding stock</td><td class="num">${qty(d.dataQuality.inactiveWithStock)}</td></tr>
            <tr><td>Items with demand but no known supplier (no MYOB primary, no purchase history)</td><td class="num">${qty(d.dataQuality.demandNoSupplier)}</td></tr>
            <tr><td>Components whose demand is understated by packs sold but not rebuilt</td><td class="num">${qty(d.dataQuality.understatedDemand)}</td></tr>
          </tbody>
        </table></div>
      </section>
    </div>

    <section class="panel" id="divergence-panel">
      <h2>Where our figures differ from MYOB</h2>
      <p class="hint">On hand and committed are computed here from Allied's own documents —
      counts, bills, invoices, builds, adjustments and open sale orders — not read from MYOB.
      Anything listed below is a real disagreement worth understanding, not a rounding artefact.</p>
      <p class="loading">Loading divergence…</p>
    </section>

    <section class="panel" id="on-order-panel">
      <h2>On order vs MYOB</h2>
      <p class="loading">Loading…</p>
    </section>

    <section class="panel" id="open-docs-panel">
      <h2>Open purchase orders</h2>
      <p class="loading">Loading…</p>
    </section>

    <section class="panel">
      <h2>Recent sync runs</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Started</th><th>Mode</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>
          ${
            (d.recentRuns || []).length
              ? d.recentRuns
                  .map(
                    (r) => `<tr>
                      <td>${dateFmt(r.started_at)} ${new Date(r.started_at).toLocaleTimeString()}</td>
                      <td>${esc(r.mode)}</td>
                      <td><span class="badge ${r.status === "success" ? "ok" : r.status === "running" ? "brand" : "fail"}">${esc(r.status)}</span></td>
                      <td class="muted">${esc(r.error ?? summariseStats(r.stats))}</td>
                    </tr>`,
                  )
                  .join("")
              : '<tr><td colspan="4" class="muted">No syncs yet — run the first full sync above.</td></tr>'
          }
        </tbody>
      </table></div>
    </section>

    <section class="panel">
      <h2>Definitions &amp; known limitations</h2>
      <dl class="glossary">
        <dt>Position quantities (on hand, committed, on order, available)</dt>
        <dd>Platform figures built from MYOB's own transactions: on hand is the last stock count
        (or the opening balance) plus every movement since; committed comes from open sale orders;
        on order is what is still to arrive on open purchase orders, leaving out the reversal
        documents MYOB keeps open; available is free stock plus on order. MYOB's own quantities
        are kept alongside so any difference shows on this page.
        Every stocked item is re-read from MYOB on every sync: MYOB does not update an item's
        LastModified when stock moves, so fetching only "changed" items would quietly serve
        month-old quantities. Note: MYOB's "available" includes stock on order (verified against
        Allied's file: available = on hand − committed + on order), so it counts stock that has
        not arrived yet.</dd>
        <dt>Dates and time zone</dt>
        <dd>Every date shown — the as-at date, count dates, snapshot dates and the rolling window —
        is a <strong>New Zealand calendar date</strong>, matching MYOB and Allied's own month-end.
        The server and database run in UTC, which is 12–13 hours behind, so dates are converted
        rather than taken from the server clock. Without that conversion a position captured at
        6am on the 20th would have been filed under the 19th.</dd>
        <dt>Stock value</dt>
        <dd>Our on hand × the item's average cost from MYOB, which is Allied's standing valuation
        policy and what their month-end reporting uses. It is calculated here rather than read from
        MYOB's stored value, for two reasons: on hand is our figure, so reading MYOB's value would
        price our quantity at theirs; and MYOB's stored value is not always right — SW101616G4 holds
        180 units at $1.87 and is recorded as $3.36 instead of $336.00. Last buy price is never used.</dd>
        <dt>Free stock</dt>
        <dd>On hand − committed: physical stock not promised to a customer. This is what cover,
        buildability and purchasing suggestions use, so incoming purchase orders are only ever
        counted once (as "incoming").</dd>
        <dt>Direct demand</dt>
        <dd>Item-layout sales invoice lines. Credit notes have negative quantities and reduce demand automatically.</dd>
        <dt>Component consumption</dt>
        <dd>Negative lines on MYOB Inventory Build transactions — stock used to assemble finished products.
        Separate movements from sales, so combining them does not double count.</dd>
        <dt>Weekly demand / cover</dt>
        <dd>Weekly demand is units sold plus units used building other products, averaged per week over the
        period set at the top of the page — 6 months by default — ending on the date set beside it.
        Cover = free stock &divide; weekly demand: how long the stock on the shelf would last. The toggle at the
        top of the page shows it in weeks or months (52 weeks to 12 months — the label changes, the figure does
        not); under a month is always shown in weeks.</dd>
        <dt>How we spot a slow mover</dt>
        <dd>An item is tagged <strong>slow mover</strong> when it has not sold or been used <em>at all</em> in
        the last 6 months, but it did move earlier in the year. Rather than show it as having no demand, we
        work its rate out over the longer period instead, which naturally gives a slower one.
        <br /><br />
        <strong>For example:</strong> 60 units went out over the past year, but nothing since February. Left on
        the 6-month view the item looks dead and would never be reordered. Spread over the year it comes out at
        roughly 1 a week — so 200 on the shelf reads as about 4 years of cover, which is the honest answer:
        it still sells, just slowly, and you are carrying far too much of it.
        <br /><br />
        This is what stops the two mistakes at either end — treating a quiet item as finished and letting it run
        out, or reordering it as if it were a fast seller. Both periods shift if you change the setting at the
        top of the page.</dd>
        <dt>Slow mover vs dead stock</dt>
        <dd>A <strong>slow mover</strong> is still selling — just not lately. Nothing has gone out recently,
        but it did move inside the period you are looking at. That is not a problem on its own: plenty of items
        are meant to sell slowly, and the right response is usually to order them less often.
        <br /><br />
        <strong>Dead stock</strong> has stopped. There is stock on the shelf and <em>nothing</em> has moved in
        12 months — not one sale, and not one build using it. No thresholds and no judgement calls: it either
        moved or it did not.
        <br /><br />
        <strong>The period it is judged over is a year at minimum.</strong> Narrowing the view to 3 or 6 months
        never makes an ordinary item look dead — the test still reaches back a full year. Widening it past a
        year does change things, and deliberately so: if you look back 18 months, anything that moved in those
        18 months is a slow mover rather than dead stock, because you can see that movement on screen. An item
        last sold 14 months ago is dead stock on the 6-month view and a slow mover on the 18-month view.
        <br /><br />
        The as-at date moves it too: pick an earlier date and the test runs over the year up to that date. An
        item is only ever one of the two — the lists never overlap.</dd>
        <dt>Product recipes</dt>
        <dd>MYOB's own recipe (its Bill of Materials) is read from each item and covers the items on MYOB's
        Auto-Build list; it is the main source. Recipes are also worked out from MYOB build transactions with a
        single finished item ("Seen in N builds", more certain as more builds agree): the whole recipe for a kit
        MYOB has no recipe for. A part some builds used that MYOB's recipe doesn't list is shown on the item's
        page, faded, and not counted. Anything MYOB does not record can be entered by hand on Products &amp; BOM.</dd>
        <dt>Minimum stock levels</dt>
        <dd>Allied's own, set under Purchasing › Minimum stock review: average monthly consumption over a chosen
        window (6, 12 or 18 months) × the supplier's lead time in months — the stock needed to see out the wait
        for a replacement. Each item can be set from a different window, or typed in by hand. The figure stays as
        applied until it is applied again, so it can always be explained; the review page shows where today's
        figure has moved away from it. MYOB's minimum level is mirrored for reference and no longer drives any
        alert or order.</dd>
        <dt>Purchasing suggestions</dt>
        <dd>Weekly demand × target cover + minimum stock − free stock − incoming, rounded to the MYOB reorder
        multiple. Where no minimum has been set, weekly demand × the supplier's lead time stands in for it — the
        minimum is that same lead-time stock decided by Allied, so the two are never added together.
        Advisory only.</dd>
        <dt>Excess stock</dt>
        <dd>Free stock beyond the excess threshold (default 26 weeks of cover), valued at average cost and only
        counted when the item has real demand and the excess is worth at least $250 — so a slow mover with a
        handful of cheap washers doesn't drown out genuine overstock. It is the counterpart to shortage risk:
        stock Allied could stop reordering.</dd>
        <dt>"Min stock too high"</dt>
        <dd>An item can be flagged as excess (demand-based) and still suggest an order, because the suggestion
        respects the minimum stock level. When both happen, the minimum is far above what current demand
        justifies — usually one set by hand, or from a window when the item was selling faster. Both numbers
        are correct and neither is suppressed — the disagreement is shown so Allied can review the minimum
        itself, which is usually the real cause of the overstock.</dd>
        <dt>Stock adjustments</dt>
        <dd>MYOB inventory adjustments change stock without a sale, purchase or build (write-offs, stocktake
        corrections, reversals). They are never treated as demand; the Overview lists the largest of the last
        30 days by value so unusual movements get investigated rather than silently absorbed.</dd>
        <dt>Demand hiding in packs — "potential pack pull" (inferred, never in totals)</dt>
        <dd>A pack, kit or dressing set often sells out of finished stock built months ago. When one sells more
        in the window than was built or bought in the same window, the shortfall came from that older stock, and
        replacing it would pull its components all over again. MYOB has recorded no movement for that, so the
        platform works the figure out — <em>sold − built − bought = packs never replaced, × how many per
        pack</em> — reports it on its own, and never adds it to weekly demand, cover, purchasing suggestions or
        the risk score. Items tagged <strong>Demand understated</strong> are the ones where it matters: either
        nothing else moved at all, or the hidden pull would add at least a quarter again. The item page shows
        every pack behind the figure and the arithmetic for each. Coverage is limited to products whose
        composition is known, so it grows as BOM coverage improves.</dd>
        <dt>Suppliers, regions &amp; lead times</dt>
        <dd>A product can have several suppliers. Allied records them on the item page — one marked
        <strong>preferred</strong> — and that preferred supplier is what purchasing grouping, region reporting
        and lead times use. Where Allied has set nothing, the platform falls back to MYOB's primary supplier
        field and then, since Allied's file rarely sets one, to the dominant supplier inferred from
        purchase-bill history. Every view labels which of the three applied (Allied-set / MYOB primary /
        inferred), and supplier records are platform data — MYOB is never written to.
        Region labels are platform data: derived automatically from the supplier's MYOB address country
        (NZ / Australia / China / Overseas — other) and overridable on the Suppliers page. Lead times shown as
        "promised" are the median of MYOB purchase-order date → promised date; Allied-entered lead times are
        platform data and take precedence.</dd>
        <dt>Known limitations</dt>
        <dd>Transactional history is limited to the sync window (${d.settings.syncWindowDays} days). Per-location stock split is not
        exposed by the item master. Documents deleted in MYOB after syncing are only removed by a full sync. Supplier lead
        times are not yet estimated — purchase history is shown for human judgement. Service-layout invoices carry no
        item lines and therefore no item demand.</dd>
      </dl>
    </section>`;

  loadDivergence();
  document.getElementById("sync-inc").addEventListener("click", (e) =>
    startSync("incremental", e.currentTarget),
  );
  document.getElementById("sync-full").addEventListener("click", (e) => {
    if (confirm("Run a full sync? This re-reads the whole history window from MYOB and can take several minutes."))
      startSync("full", e.currentTarget);
  });
}

function summariseStats(stats) {
  if (!stats || typeof stats !== "object") return "";
  const parts = [];
  for (const [k, v] of Object.entries(stats)) {
    if (v && typeof v === "object" && "fetched" in v) parts.push(`${k}: ${v.fetched}`);
  }
  // 1.16: records MYOB no longer sends, removed once two complete fetches agree.
  for (const [k, v] of Object.entries(stats)) {
    const r = v && typeof v === "object" ? v.reconcile : null;
    if (!r) continue;
    if (r.error) {
      parts.push(`${k}: check for records deleted in MYOB failed: ${r.error}`);
      continue;
    }
    const named = (n, list) => `${n}${list?.length ? ` (${list.join(", ")}${n > list.length ? ", …" : ""})` : ""}`;
    if (r.removed) parts.push(`${k}: removed ${named(r.removed, r.removedNumbers)}, deleted in MYOB`);
    if (r.skipped) parts.push(`${k}: ${r.skipped}`);
    else if (r.reportOnly && r.absentCount)
      parts.push(`${k}: ${named(r.absentCount, r.absentNumbers)} missing from MYOB (removal switched off)`);
    else if (r.absentCount > (r.removed ?? 0))
      parts.push(
        k === "items"
          ? `items no longer in MYOB: ${named(r.absentCount, r.absentNumbers)}`
          : `${k}: ${named(r.absentCount - (r.removed ?? 0), (r.absentNumbers ?? []).filter((n) => !(r.removedNumbers ?? []).includes(n)))} missing from MYOB, removed if still missing next sync`,
      );
  }
  // 1.1: recorded at the end of each sync; absent on older runs.
  const below = stats.on_order_below_myob;
  if (Array.isArray(below) && below.length) parts.push(`on order below MYOB: ${below.join(", ")}`);
  if (stats.on_order_below_myob_error) parts.push(`on-order check failed: ${stats.on_order_below_myob_error}`);
  return parts.join(" · ");
}

/* ---------- boot ---------- */

// Up to 1.19 the dashboard could be unlocked by putting the access key in the
// address, and a bookmark may still carry one. Nothing reads it any more: it
// is taken out of the address so it isn't left on screen.
const pageAddress = new URL(location.href);
if (pageAddress.searchParams.has("key")) {
  pageAddress.searchParams.delete("key");
  history.replaceState({}, "", `${pageAddress.pathname}${pageAddress.search}${pageAddress.hash}`);
}

/*
 * route() and pollSyncChip() both return at once here: nobody is known to be
 * signed in yet. startSession() asks the server who is, then either shows the
 * sign-in screen or calls the two of them again to draw the page (1.20).
 */
initWindowControls();
route();
pollSyncChip();
setInterval(everyMinute, 60_000);
startSession();

/*
 * The 60-second tick: the status poll, as always. While the "changed back"
 * banner an older server caused is up, the session is asked for again first,
 * so the banner comes down by itself once 1.20 is answering.
 */
async function everyMinute() {
  if (releaseState.olderServer) await startSession();
  pollSyncChip();
}

/* ================= Stock counts (P1) =================
 *
 * One page for the three things Allied do with physical counts:
 *   1. confirm which MYOB adjustments were genuinely stocktakes,
 *   2. enter a count for a single item,
 *   3. paste a whole counting sheet in.
 *
 * A confirmed or entered count becomes the anchor the whole ledger hangs off,
 * so this page is where the platform's numbers stop simply agreeing with MYOB.
 */

const COUNT_SOURCE_LABEL = {
  opening_balance: "Opening balance",
  myob_adjustment: "Stocktake in MYOB",
  manual: "Entered by Allied",
  csv_import: "Imported by Allied",
};

async function renderCounts() {
  main.innerHTML = '<p class="loading">Loading stock counts…</p>';
  const d = await fetchJson("/api/insights/stocktakes");
  const cov = d.coverage ?? {};
  const anchored = Number(cov.anchored_items ?? 0);
  const total = Number(cov.inventoried_items ?? 0);
  const realCounts = d.candidates.filter((c) => c.confirmed === true).length;
  const pending = d.candidates.filter((c) => c.confirmed == null);

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Stock counts</h1>
        <p class="page-sub">A physical count is the reference point every stock figure is built from.
        Confirm the counts already in MYOB, or record one Allied has just done.
        Direct entry: a count recorded here changes the stock figure at once, with no review.</p>
      </div>
    </div>

    <div class="kpis">
      <div class="kpi"><span class="k-label">Items anchored to a real count</span><span class="k-value">${qty(realCounts ? cov.drift?.counted_lines ?? 0 : 0)}</span></div>
      <div class="kpi"><span class="k-label">Still on the opening balance</span><span class="k-value">${qty(anchored - (cov.drift?.counted_lines ?? 0))}</span></div>
      <div class="kpi ${pending.length ? "warn" : ""}"><span class="k-label">Counts awaiting confirmation</span><span class="k-value">${qty(pending.length)}</span></div>
      <div class="kpi"><span class="k-label">Stocked items in total</span><span class="k-value">${qty(total)}</span></div>
    </div>

    <div class="two-col">
      <section class="panel">
        <h2>Record a count</h2>
        <p class="hint">Enter what was physically counted. From that moment the item's stock figure is
        driven by your count plus the movements since — not by MYOB.</p>
        <div class="count-form">
          <label>Item
            <input type="search" id="count-item" placeholder="Type an item number…" autocomplete="off" />
          </label>
          <div class="picker" id="count-item-list" hidden></div>
          <label>Counted quantity
            <input type="number" id="count-qty" step="any" min="0" placeholder="e.g. 1250" />
          </label>
          <label>Count date
            <input type="date" id="count-date" value="${todayLocal()}" />
          </label>
          <label>Note (optional)
            <input type="text" id="count-note" placeholder="Note (optional)" />
          </label>
          <button class="btn primary" id="count-save" disabled>Record count</button>
          <p id="count-result" class="hint"></p>
        </div>
      </section>

      <section class="panel">
        <h2>Paste a counting sheet</h2>
        <p class="hint">One row per item: <code>item number, counted quantity</code>. Everything is checked
        before anything is saved, so a mistake halfway down cannot leave the ledger half-updated.</p>
        <textarea id="count-bulk" rows="8" placeholder="BN1675G, 420&#10;N12S16, 18449&#10;WR16503G, 31000"></textarea>
        <div class="form-row">
          <label>Count date <input type="date" id="count-bulk-date" value="${todayLocal()}" /></label>
          <button class="btn" id="count-bulk-check">Check</button>
          <button class="btn primary" id="count-bulk-save" disabled>Save counts</button>
        </div>
        <div id="count-bulk-result"></div>
      </section>
    </div>

    <section class="panel">
      <h2>Stocktakes found in MYOB</h2>
      <p class="hint">Detected by memo wording, which Allied write inconsistently — so these are
      <strong>suggestions, not conclusions</strong>. Confirm the ones that were genuine physical counts and
      they become anchors; reject the ones that were something else. "Corrected" is the net change the
      count made, after offsetting lines on the same item cancel out.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Memo</th><th class="num">Items</th><th class="num">Corrected</th>
          <th class="num">Value</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${d.candidates.map((c) => `<tr data-adj="${esc(c.adjustmentUid)}">
            <td>${dateFmt(c.date)}</td>
            <td>${esc((c.memo ?? "").replace(/\s+/g, " ").slice(0, 70))}
              ${c.strictMatch ? "" : '<br /><span class="badge idle" title="Matched only a loose keyword — check carefully">weak match</span>'}</td>
            <td class="num">${qty(c.itemCount)}${c.itemsNetZero ? `<br /><span class="muted" title="Lines that cancel out entirely">${c.itemsNetZero} net zero</span>` : ""}</td>
            <td class="num">${qty(Math.round(c.unitsCorrected))}</td>
            <td class="num">${money(c.valueCorrected)}</td>
            <td>${
              c.confirmed === true
                ? '<span class="badge ok">Confirmed</span>'
                : c.confirmed === false
                  ? '<span class="badge idle">Not a count</span>'
                  : '<span class="badge warn">Needs review</span>'
            }</td>
            <td class="nowrap">
              <button class="btn small st-yes" ${c.confirmed === true ? "disabled" : ""}>Was a count</button>
              <button class="btn small st-no" ${c.confirmed === false ? "disabled" : ""}>Wasn't</button>
            </td>
          </tr>`).join("")}
        </tbody>
      </table></div>
    </section>`;

  wireCountForm();
  wireBulkCounts();
  wireStocktakeButtons();
}

/** Single-item count entry, with a type-ahead so the item number is never guessed. */
function wireCountForm() {
  const input = document.getElementById("count-item");
  const list = document.getElementById("count-item-list");
  const save = document.getElementById("count-save");
  const result = document.getElementById("count-result");
  let chosen = null;

  const refresh = () => { save.disabled = !chosen || document.getElementById("count-qty").value === ""; };
  document.getElementById("count-qty").addEventListener("input", refresh);

  let timer;
  input.addEventListener("input", () => {
    chosen = null; refresh();
    clearTimeout(timer);
    const term = input.value.trim();
    if (term.length < 2) { list.hidden = true; return; }
    timer = setTimeout(async () => {
      try {
        // pageSize, not limit — the API reads pageSize, so `limit` was ignored
        // and the type-ahead dropped 50 rows into a dropdown built for 8.
        const r = await fetchJson(`/api/insights/items?q=${encodeURIComponent(term)}&pageSize=10`);
        const rows = r.items ?? r.rows ?? [];
        list.hidden = false;
        list.innerHTML = rows.length
          ? rows.map((i) => `<button type="button" class="picker-row" data-uid="${esc(i.uid)}" data-num="${esc(i.number)}">
               <strong>${esc(i.number)}</strong> <span class="muted">${esc(i.name ?? "")}</span>
               <span class="muted"> · we hold ${qty(i.qtyOnHand)}</span></button>`).join("")
          : '<p class="muted picker-empty">No item matches that.</p>';
        list.querySelectorAll(".picker-row").forEach((b) =>
          b.addEventListener("click", () => {
            chosen = { uid: b.dataset.uid, number: b.dataset.num };
            input.value = b.dataset.num;
            list.hidden = true;
            refresh();
          }));
      } catch { list.hidden = true; }
    }, 200);
  });

  save.addEventListener("click", async () => {
    save.disabled = true;
    result.textContent = "Saving…";
    try {
      const r = await fetchJson("/api/insights/counts", {
        method: "POST",
        body: JSON.stringify({
          itemUid: chosen.uid,
          countedQty: Number(document.getElementById("count-qty").value),
          countDate: document.getElementById("count-date").value,
          note: document.getElementById("count-note").value || null,
        }),
      });
      result.innerHTML = r.drift == null
        ? `Count recorded for <strong>${esc(chosen.number)}</strong>.`
        : `Count recorded for <strong>${esc(chosen.number)}</strong>. It corrected our figure by
           <strong>${qty(r.drift)}</strong> — that is how far the books had drifted from the shelf.`;
    } catch (err) {
      result.textContent = `Could not save: ${err.message}`;
    }
    save.disabled = false;
  });
}

/** Bulk entry: validate first, save only once the user has seen the result. */
function wireBulkCounts() {
  const box = document.getElementById("count-bulk");
  const out = document.getElementById("count-bulk-result");
  const saveBtn = document.getElementById("count-bulk-save");

  const parse = () =>
    box.value.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
      const [num, q] = line.split(/[,\t]/).map((x) => (x ?? "").trim());
      return { itemNumber: num, countedQty: Number(q) };
    });

  const post = async (dryRun) =>
    fetchJson("/api/insights/counts/import", {
      method: "POST",
      body: JSON.stringify({
        rows: parse(),
        countDate: document.getElementById("count-bulk-date").value,
        dryRun,
      }),
    });

  const show = (r, saved) => {
    saveBtn.disabled = !r.accepted.length;
    out.innerHTML = `
      <p class="hint">${saved ? `Saved <strong>${qty(r.written)}</strong> count(s).` : `<strong>${qty(r.accepted.length)}</strong> row(s) ready, <strong>${qty(r.rejected.length)}</strong> rejected.`}</p>
      ${r.rejected.length ? `<div class="notice warn"><ul>${r.rejected.map((x) => `<li><strong>${esc(x.itemNumber || "(blank)")}</strong> — ${esc(x.reason)}</li>`).join("")}</ul></div>` : ""}
      ${saved && r.accepted.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Item</th><th class="num">Counted</th><th class="num">Corrected by</th></tr></thead>
        <tbody>${r.accepted.map((a) => `<tr><td>${esc(a.itemNumber)}</td><td class="num">${qty(a.countedQty)}</td>
          <td class="num">${a.drift == null ? "—" : qty(a.drift)}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  };

  document.getElementById("count-bulk-check").addEventListener("click", async () => {
    out.innerHTML = '<p class="loading">Checking…</p>';
    try { show(await post(true), false); } catch (e) { out.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  });
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    out.innerHTML = '<p class="loading">Saving…</p>';
    try { show(await post(false), true); } catch (e) { out.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  });
}

/** Confirm or reject a detected stocktake; the ledger re-anchors immediately. */
function wireStocktakeButtons() {
  document.querySelectorAll("tr[data-adj]").forEach((tr) => {
    const send = async (isStocktake) => {
      tr.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        await fetchJson(`/api/insights/stocktakes/${encodeURIComponent(tr.dataset.adj)}/confirm`, {
          method: "POST",
          body: JSON.stringify({ isStocktake }),
        });
        renderCounts();
      } catch (err) {
        alert(err.message);
        tr.querySelectorAll("button").forEach((b) => (b.disabled = false));
      }
    };
    tr.querySelector(".st-yes").addEventListener("click", () => send(true));
    tr.querySelector(".st-no").addEventListener("click", () => send(false));
  });
}

/* ---------- the audit trail behind one item's stock figure ---------- */

/**
 * The full working: the anchor this item's stock is measured from, then every
 * document since with a running balance. The client is auditing these figures
 * against their own spreadsheets, so this is the page that has to convince them
 * — a number they cannot trace is a number they will not act on.
 */
async function loadItemLedger(uid) {
  const panel = document.getElementById("item-ledger");
  if (!panel) return;
  try {
    const d = await fetchJson(withWindow(`/api/insights/ledger/${encodeURIComponent(uid)}`));
    if (d.blocked) {
      panel.innerHTML = `<h2>How this stock figure was reached</h2>
        <div class="notice warn">A physical count was taken on
        <strong>${dateFmt(d.blocked.countDate)}</strong>, after the date you are looking at.
        A count corrects drift that no paperwork explains, so working backwards through one
        would produce a figure nobody could defend. Pick a date on or after
        ${dateFmt(d.blocked.countDate)} to see the trail.</div>`;
      return;
    }
    if (!d.anchor) {
      panel.innerHTML = `<h2>How this stock figure was reached</h2>
        <p class="muted">This item is not stocked in MYOB, so there is no shelf figure to trace.</p>`;
      return;
    }
    // Rolling back from the conversion balance is still a reference point and a
    // movement — the movement is just undone rather than applied. Saying so is
    // the difference between a trail that reads as evidence and one that reads
    // as a contradiction of the figure above it.
    const back = d.direction === "backward";
    const src = COUNT_SOURCE_LABEL[d.anchor.source] ?? d.anchor.source;
    const agrees = d.myobOnHand != null && Math.abs((d.closing ?? 0) - d.myobOnHand) < 0.001;
    // Forward trails are oldest-first, so the interesting end is the last 40;
    // backward trails already arrive newest-first.
    const rows = back ? d.entries.slice(0, 40) : d.entries.slice(-40);
    const anchorRow = `<tr class="ledger-anchor"><td>${dateFmt(d.anchor.date)}</td>
      <td colspan="2"><strong>${esc(src)}</strong></td>
      <td class="num">—</td><td class="num"><strong>${qty(d.anchor.qty)}</strong></td></tr>`;

    panel.innerHTML = `
      <h2>How this stock figure was reached</h2>
      <p class="hint">Everything below is computed here from Allied's own documents. MYOB's own figure is
      shown only so any disagreement is visible.${
        back
          ? ` This date sits before the reference point, so the documents below are
             <strong>worked backwards</strong> — each one undone to get from the reference point
             back to ${dateFmt(d.asAt)}.`
          : ""
      }</p>

      <div class="ledger-head">
        <div><span class="k-label">Reference point</span>
          <span class="k-value">${qty(d.anchor.qty)}</span>
          <span class="muted">${esc(src)} · ${dateFmt(d.anchor.date)}</span></div>
        <div><span class="k-label">${back ? "Movements undone" : "Movements since"}</span>
          <span class="k-value">${d.entries.length ? qty(d.entries.reduce((a, e) => a + (back ? -e.qty : e.qty), 0)) : "0"}</span>
          <span class="muted">${qty(d.entries.length)} document(s)</span></div>
        <div><span class="k-label">Our stock figure${back ? ` at ${dateFmt(d.asAt)}` : ""}</span>
          <span class="k-value">${qty(d.closing)}</span>
          <span class="muted">${
            back
              ? "MYOB holds no figure for a past date"
              : agrees
                ? "MYOB agrees"
                : `MYOB says ${qty(d.myobOnHand)} — a difference of ${qty((d.closing ?? 0) - (d.myobOnHand ?? 0))}`
          }</span></div>
      </div>
      ${
        d.anchor.drift != null && Math.abs(d.anchor.drift) > 0.001
          ? `<div class="notice warn">When this count was taken it corrected the books by
             <strong>${qty(d.anchor.drift)}</strong> — the stock on the shelf did not match what was recorded.</div>`
          : ""
      }

      ${
        rows.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Date</th><th>Movement</th><th>Reference</th><th class="num">Change</th><th class="num">Running total</th></tr></thead>
              <tbody>
                ${back ? "" : anchorRow}
                ${rows.map((e) => `<tr>
                  <td>${dateFmt(e.date)}</td>
                  <td>${esc(LEDGER_KIND_LABEL[e.kind] ?? e.kind)}</td>
                  <td class="muted">${esc(e.docNumber ?? "")}${e.party ? ` · ${esc(e.party)}` : ""}${
                    e.memo ? `<br /><span class="muted">${esc(String(e.memo).replace(/\s+/g, " ").slice(0, 60))}</span>` : ""
                  }</td>
                  <td class="num ${e.qty < 0 ? "alert" : ""}">${e.qty > 0 ? "+" : ""}${qty(e.qty)}</td>
                  <td class="num">${qty(e.balance)}</td>
                </tr>`).join("")}
                ${back ? anchorRow : ""}
              </tbody>
            </table></div>
            ${d.entries.length > rows.length ? `<p class="hint">Showing the most recent ${rows.length} of ${qty(d.entries.length)} movements.</p>` : ""}`
          : `<p class="muted">Nothing moved between ${dateFmt(d.asAt)} and the reference point.</p>`
      }`;
  } catch (err) {
    panel.innerHTML = `<h2>How this stock figure was reached</h2>
      <p class="muted">Could not load the trail: ${esc(err.message)}</p>`;
  }
}

const LEDGER_KIND_LABEL = {
  bill: "Received (supplier bill)",
  invoice: "Shipped (sales invoice)",
  build: "Build",
  adjustment: "Adjustment",
};

/* ================= P4: independent facets and tags =================
 *
 * Product type and finish are two separate dimensions and are never combined
 * into one label. Allied currently stack them by hand into compound categories
 * like "bolt and nut stainless", purely to keep the list small enough to work
 * with — a workaround, not a requirement, and rebuilding it here would defeat
 * the point.
 *
 * Finish is commercial, not cosmetic: stainless is high value, bought from only
 * two suppliers and watched far more closely than galvanised, so isolating "all
 * stainless" or "stainless washers only" drives real purchasing decisions.
 *
 * Nothing is suppressed. The brief assumed only galvanised and stainless were
 * live; the data says otherwise (ZINC PLATED is on 381 items, 108 of them
 * holding stock), so the counts are shown and Allied decide what matters.
 */
/** One facet menu's options, with each value's item count (Inventory's, and By item's from 1.15). */
function fillFacetSelect(el, values, allLabel, prefix) {
  el.innerHTML =
    `<option value="">${allLabel}</option>` +
    values
      .map(
        (v) =>
          `<option value="${esc(v.value)}">${prefix}${esc(v.value)} (${qty(v.items)})</option>`,
      )
      .join("");
}

async function loadFacetMenus() {
  const type = document.getElementById("inv-type");
  const finish = document.getElementById("inv-finish");
  const tag = document.getElementById("inv-tag");
  if (!type || !finish || !tag) return;
  try {
    facetCache = facetCache ?? (await fetchJson("/api/insights/facets"));
    const fill = fillFacetSelect;
    fill(type, facetCache.productType, "All product types", "");
    fill(finish, facetCache.productFinish, "All finishes", "");
    fill(
      tag,
      facetCache.tags,
      facetCache.tags.length ? "All tags" : "No tags yet",
      "#",
    );
    type.value = invState.productType;
    finish.value = invState.productFinish;
    tag.value = invState.tag;

    const wire = (el, key) =>
      el.addEventListener("change", () => {
        invState[key] = el.value;
        invState.page = 1;
        syncInventoryUrl();
        loadInventoryTable();
        showFacetNote();
      });
    wire(type, "productType");
    wire(finish, "productFinish");
    wire(tag, "tag");
    showFacetNote();
  } catch (err) {
    // The table still works without facets, but a silent catch here hid a real
    // bug once already, so say what went wrong rather than quietly doing nothing.
    console.error("Facet menus failed to load:", err);
    const note = document.getElementById("inv-facet-note");
    if (note) {
      note.hidden = false;
      note.innerHTML = `<span class="muted">Filter menus unavailable: ${esc(err.message)}</span>`;
    }
  }
}

/** Spell out the active combination, so a two-facet filter is never ambiguous. */
function showFacetNote() {
  const el = document.getElementById("inv-facet-note");
  if (!el) return;
  const bits = [];
  if (invState.productFinish) bits.push(`<strong>${esc(invState.productFinish)}</strong>`);
  if (invState.productType) bits.push(`<strong>${esc(invState.productType)}</strong>`);
  if (invState.tag) bits.push(`tagged <strong>#${esc(invState.tag)}</strong>`);
  if (!bits.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = `Showing ${bits.join(" · ")} —
    <button class="btn small" id="facet-clear" type="button">Clear facets</button>`;
  document.getElementById("facet-clear").addEventListener("click", () => {
    invState.productType = "";
    invState.productFinish = "";
    invState.tag = "";
    invState.page = 1;
    document.getElementById("inv-type").value = "";
    document.getElementById("inv-finish").value = "";
    document.getElementById("inv-tag").value = "";
    syncInventoryUrl();
    loadInventoryTable();
    showFacetNote();
  });
}

/*
 * Tag chips with removal, plus the add box. Re-rendered in place after edits.
 *
 * Adding and removing need the tags permission (1.20). Without it the chips
 * still draw, as links to Inventory, with no × and no add box: renderItem
 * leaves the box out of the page, so its absence must not stop the chips.
 */
function renderItemTags(uid, tags) {
  const list = document.getElementById("item-tag-list");
  const input = document.getElementById("item-tag-new");
  const add = document.getElementById("item-tag-add");
  if (!list) return;
  const mayEdit = userCan("tags");

  const draw = (current) => {
    list.innerHTML = current.length
      ? current
          .map(
            (t) =>
              `<span class="tag-chip"><a href="#/inventory?tag=${encodeURIComponent(t)}"
                 title="Show every item tagged #${esc(t)}">#${esc(t)}</a>${
                   mayEdit
                     ? `
               <button class="tag-x" data-tag="${esc(t)}" title="Remove this tag" type="button">×</button>`
                     : ""
                 }</span>`,
          )
          .join("")
      : '<p class="muted">No tags yet.</p>';
    list.querySelectorAll(".tag-x").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await fetchJson(
            `/api/insights/items/${encodeURIComponent(uid)}/tags?tag=${encodeURIComponent(b.dataset.tag)}`,
            { method: "DELETE" },
          );
          facetCache = null; // the tag menu counts have moved
          draw(current.filter((t) => t !== b.dataset.tag));
        } catch (err) {
          alert(err.message);
          b.disabled = false;
        }
      }),
    );
  };
  draw([...tags]);
  if (!mayEdit || !input || !add) return;

  const submit = async () => {
    const value = input.value.trim();
    if (!value) return;
    add.disabled = true;
    try {
      const r = await fetchJson(`/api/insights/items/${encodeURIComponent(uid)}/tags`, {
        method: "POST",
        body: JSON.stringify({ tag: value }),
      });
      input.value = "";
      facetCache = null;
      const next = [...new Set([...tags, r.tag])].sort();
      tags = next;
      draw(next);
    } catch (err) {
      alert(err.message);
    }
    add.disabled = false;
  };
  add.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
}

/* ================= Purchasing cart (P5 + P6) =================
 *
 * Designed around how Allied actually buy. Their goal is not more dashboards —
 * it is less time crunching numbers and more time talking to suppliers. Several
 * are overseas with a language barrier and can only handle one issue per
 * conversation, so a padded or garbled order costs a full round trip.
 *
 * That shapes three decisions:
 *
 *  1. **The supplier bucket is the unit of work**, because one bucket becomes
 *     one email. Buckets are collapsed by default; you open the one you are
 *     about to contact and ignore the rest.
 *  2. **Decisions come before lists.** An item under several suppliers is not a
 *     row to scroll past, it is a choice to make, so the count sits at the top
 *     and can be worked through directly.
 *  3. **Compare without leaving.** Choosing a supplier means weighing lead time
 *     against cost against what is already on the water, so that comparison
 *     opens in place rather than sending someone to another page.
 */

let cartData = null;
const cartOpen = new Set();

/*
 * Purchasing has three sub-tabs: the order list one row per item (#/purchasing,
 * the default from 1.6, as Allied asked), the same order one card per supplier
 * (#/purchasing/suppliers, unchanged: one card is one PO, so it stays for
 * raising them) and the minimum stock review that decides what "below
 * minimum" means for both. All one question — what should we be buying —
 * asked at two horizons.
 *
 * Any other tab opens By item, as any other tab opened the Order list before
 * 1.6. That is also how a rollback stays safe: a release before 1.6 opens
 * both #/purchasing and #/purchasing/suppliers as its one Order list.
 */
async function renderPurchasing(tab) {
  if (tab === "minimums") {
    await renderMinStockReview();
    return;
  }
  orderListView = tab === "suppliers" ? "suppliers" : "items";
  // A fresh visit opens with every drill-down closed; redraws after a write keep them.
  orderItemOpen.clear();
  main.innerHTML = '<p class="loading">Building the order list…</p>';
  await reloadOrderList();
}

/*
 * Fetch the Order list again and redraw the view on screen (1.5).
 *
 * Every write on the Order list (a typed qty, ×, Put back, Use preferred,
 * Keep, Choose, Split, Undo) used to re-fetch /cart and call drawCart itself,
 * in eight places. They all come here instead, and this redraws whichever
 * view the write was made from, By item or By supplier.
 */
async function reloadOrderList() {
  // By item's filter is asked again beside the cart (1.15), so a write that
  // moved an item in or out of the view (a minimum, a supplier) shows at once.
  const [cart] = await Promise.all([
    fetchJson(withWindow("/api/insights/cart")),
    orderListView === "items" ? loadOrderMatch() : null,
  ]);
  cartData = cart;
  drawOrderList();
}

/** The server's answer for By item's filter (1.15); see orderMatch. */
async function loadOrderMatch() {
  const seq = ++orderMatchSeq;
  if (!orderFilterActive(orderFilter)) {
    orderMatch = null;
    return;
  }
  const url = withWindow(`/api/insights/items/match?${orderFilterQuery(orderFilter)}`);
  let next;
  try {
    const data = await fetchJson(url);
    next = { url, uids: new Set(data.uids ?? []), total: data.total ?? null, filter: data.filter ?? null };
  } catch (err) {
    next = { url, error: err.message };
  }
  if (seq === orderMatchSeq) orderMatch = next;
}

/** Draw whichever Order list view is active. */
function drawOrderList() {
  if (orderListView === "suppliers") drawCart();
  else drawOrderByItem();
}

function purchasingTabs(active) {
  return `<nav class="subtabs" aria-label="Purchasing sections">
    <a href="#/purchasing" class="${active === "items" ? "active" : ""}">By item</a>
    <a href="#/purchasing/suppliers" class="${active === "suppliers" ? "active" : ""}">By supplier</a>
    <a href="#/purchasing/minimums" class="${active === "minimums" ? "active" : ""}">Minimum stock review</a>
  </nav>`;
}

function cartExportUrl() {
  return `/api/insights/cart.csv?asAt=${encodeURIComponent(windowState.asAt)}&windowMonths=${windowState.windowMonths}`;
}

/*
 * What the order is worth, counted once per item.
 *
 * This used to read "estimated $X" off the sum of every line, but an undecided
 * item appears under each of its candidate suppliers carrying the full
 * quantity — so that sum was NZ$826,199 against a real requirement of
 * NZ$427,255 to NZ$592,140. Not a cautious estimate: NZ$234,000 above the
 * worst case, and unreachable by any set of decisions.
 *
 * The range collapses to a single figure once every item has one supplier,
 * or one deliberate split, which is exactly when a single figure becomes true.
 * From 1.4 the server counts a split's parts added together; before that a
 * split showed as a range, one part at each end.
 */
function cartRequirementLabel(d) {
  const low = d.requirementLow;
  const high = d.requirementHigh;
  if (low == null || high == null) return `estimated ${money(d.estimatedCost)}`;
  if (Math.round(high) <= Math.round(low)) return `${money(low)} to order`;
  return `${money(low)}–${money(high)} to order`;
}

function drawCart() {
  const d = cartData;

  main.innerHTML = `
    ${historicalNotice(d)}
    <div class="page-head">
      <div>
        <h1>Purchasing</h1>
        <p class="page-sub">${qty(d.totalItems)} items need an order, ${qty(d.totalLines)} lines across
        ${qty(d.suppliers.length)} suppliers · ${cartRequirementLabel(d)} ·
        demand over the last ${windowLabel()}. Nothing is written to MYOB.</p>
      </div>
      ${orderListActions()}
    </div>
    ${purchasingTabs("suppliers")}

    ${cartDuplicatesNotice(d)}

    ${cartKitNotice(d)}

    ${cartPickConflicts(d)}
    ${cartDecisionsMade(d)}
    ${cartRemovedItems(d)}

    <div class="cart-suppliers">
      ${d.suppliers.map(cartSupplierCard).join("")}
    </div>`;

  wireOrderListCommon();
  wireCartCards();
}

/*
 * What both Order list views share (1.6): the header buttons, the notices
 * above the list, and the Start again, Work through them, Undo, Put back and
 * Use preferred / Keep wiring. Moved here out of drawCart unchanged, so By
 * item and By supplier can never word or wire them differently.
 */
function orderListActions() {
  return `<div class="head-actions">
        <button class="btn" id="cart-reset" type="button" title="Discard every edit, choice and split">Start again</button>
        <a class="btn primary" href="${cartExportUrl()}" download>Export order sheets</a>
      </div>`;
}

function cartDuplicatesNotice(d) {
  const undecided = d.unresolvedDuplicates;
  return undecided
    ? `<div class="notice warn cart-decisions">
             <strong>${qty(undecided)} item${undecided === 1 ? " sits" : "s sit"} under more than one supplier</strong>
             with no choice recorded. Each is a sourcing decision — usually a smaller local order against a
             cheaper, slower one direct from the factory. Left undecided they can be ordered twice, so the
             export flags them.${
               d.requirementHigh > d.requirementLow
                 ? ` Settling them is worth ${money(d.requirementHigh - d.requirementLow)} — the width of the
                     figure above.`
                 : ""
             }
             <button class="btn small" id="cart-decide" type="button">Work through them</button>
           </div>`
    : `<div class="notice ok">Every item has one supplier, or a deliberate split. Nothing can be ordered twice.</div>`;
}

function cartKitNotice(d) {
  return d.kit && (d.kit.buildPlans || d.kit.doubleOrders)
    ? `<div class="notice cart-kit">
             ${d.kit.buildPlans ? `<strong>${qty(d.kit.buildPlans)} product${d.kit.buildPlans === 1 ? " has" : "s have"} never been bought complete</strong>,
               so they are not in this cart — there is no purchase price to put on them. They show on
               <a href="#/products">Products &amp; BOM</a> as a quantity to build. ` : ""}
             ${d.kit.doubleOrders ? `<strong>${qty(d.kit.doubleOrders)} kit${d.kit.doubleOrders === 1 ? " is" : "s are"}</strong> on order
               together with ${d.kit.doubleOrders === 1 ? "its" : "their"} own parts, or with a kit ${d.kit.doubleOrders === 1 ? "it goes" : "they go"} into — worth a look before exporting. ` : ""}
           </div>`
    : "";
}

function wireOrderListCommon() {
  document.getElementById("cart-reset").addEventListener("click", async () => {
    if (!confirm("Discard every quantity edit, supplier choice and split? Allied data only — MYOB is untouched.")) return;
    await fetchJson("/api/insights/cart/reset", { method: "POST" });
    // Back to the view it was pressed on, not to the default.
    renderPurchasing(orderListView);
  });
  const decide = document.getElementById("cart-decide");
  if (decide) decide.addEventListener("click", showCartDecisions);
  main.querySelectorAll(".cart-undo").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      await fetchJson("/api/insights/cart/undo", {
        method: "POST",
        body: JSON.stringify({ itemUid: b.dataset.item }),
      });
      await reloadOrderList();
    }),
  );
  main.querySelectorAll(".cart-put-back").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await fetchJson("/api/insights/cart/put-back", {
          method: "POST",
          body: JSON.stringify({ itemUid: b.dataset.item }),
        });
        await reloadOrderList();
      } catch (err) {
        b.disabled = false;
        alert(err.message);
      }
    }),
  );
  wirePickConflictButtons(main);
}

/* ================= Order list by item (1.6) =================
 *
 * Allied's request #3: "change the view to be by item NOT by Supplier — it
 * shows recommended order qty; drill down in item code; it shows current data
 * on that item". One row per item, the item's stock beside its order, highest
 * risk first (Inventory's default), then item number.
 *
 * Nothing here is a second source of numbers. The rows are /cart's lines
 * regrouped (order-list.js), so this view and By supplier list the same items,
 * suppliers and quantities, and every write goes through the endpoints By
 * supplier uses: a typed qty is the same POST /cart/line with the line's
 * supplier, × the same take-off, Use preferred / Keep the same buttons, and a
 * supplier choice or split the same Compare drawer. The stock columns are the
 * item's own figures, copied onto each line by the server (1.5), so they equal
 * Inventory's and the item page's.
 *
 * From 1.8 the supplier is chosen on the row itself, from a dropdown of the
 * suppliers on file that sends Compare → Choose's own request; splits are
 * still made in Compare, which every row links to.
 */
function drawOrderByItem(rebuildBar = false) {
  const d = cartData;
  // The header counts the whole order list, whatever the filter shows (1.15).
  const sum = orderListSummary(d, orderByItemRows(d));
  /*
   * The filter bar on screen is moved into the new page rather than drawn
   * again, so a write that lands while someone types in the search box (a
   * qty saved on blur, say) keeps their text, their cursor and the pending
   * search. It is drawn afresh on a new visit, and when a quick view or
   * Clear has changed what it should show.
   */
  const bar = rebuildBar ? null : document.getElementById("obi-bar");
  const focus = bar?.contains(document.activeElement) ? document.activeElement : null;
  const caret = focus && "selectionStart" in focus ? [focus.selectionStart, focus.selectionEnd] : null;

  main.innerHTML = `
    ${historicalNotice(d)}
    <div class="page-head">
      <div>
        <h1>Purchasing</h1>
        <p class="page-sub">${qty(sum.toOrder)} item${sum.toOrder === 1 ? "" : "s"} to order · ${qty(sum.takenOff)} taken off ·
        ${money(sum.estimatedCost)} estimated · demand over the last ${windowLabel()}. Nothing is written to MYOB.</p>
      </div>
      ${orderListActions()}
    </div>
    ${purchasingTabs("items")}

    ${cartDuplicatesNotice(d)}

    ${cartKitNotice(d)}

    ${cartPickConflicts(d)}
    ${cartDecisionsMade(d)}
    ${cartRemovedItems(d)}

    ${bar ? '<div id="obi-bar-slot"></div>' : orderFilterBarHtml()}
    <div id="obi-list"></div>`;

  wireOrderListCommon();
  if (bar) {
    main.querySelector("#obi-bar-slot").replaceWith(bar);
    if (focus) {
      focus.focus();
      if (caret) focus.setSelectionRange(caret[0], caret[1]);
    }
  } else {
    wireOrderFilterBar();
  }
  drawOrderByItemList();
}

/*
 * By item's rows: the summary line and the table (1.15 split this out of
 * drawOrderByItem). A sort, a search or a filter redraws only this, so the
 * search box keeps its focus while you type; a write redraws the whole page
 * through drawOrderList, as before.
 */
function drawOrderByItemList() {
  const el = document.getElementById("obi-list");
  if (!el) return;
  const d = cartData;
  const all = orderByItemRows(d);
  const filtered = orderMatch && !orderMatch.error;
  // Sorted here, over the cart already loaded (1.7): a header click redraws
  // from cartData without a fetch, and a redraw after a write keeps the order.
  const rows = sortRows(rowsInView(all, filtered ? orderMatch.uids : null), orderSort.sort, orderSort.dir);
  const sortIsDefault = orderSortQuery(orderSort) === "";
  const sum = orderListSummary(d, all);
  orderItemRows = new Map(rows.map((r) => [r.itemUid, r]));
  const cols = BY_ITEM_COLUMNS.length;
  // Forget drill-downs for items no longer on the list (taken off, settled or filtered out).
  for (const uid of [...orderItemOpen]) if (!orderItemRows.has(uid)) orderItemOpen.delete(uid);

  const bits = orderFilterBits();
  const count = filtered
    ? `${qty(rows.length)} of ${qty(all.length)} item${all.length === 1 ? "" : "s"}${bits.length ? ` · ${esc(bits.join(", "))}` : ""}`
    : `${qty(rows.length)} item${rows.length === 1 ? "" : "s"}`;
  const empty = filtered
    ? `No items on the order list match this view.${
        GAP_FILTERS.has(orderFilter.filter) && isHistorical()
          ? " Gaps and overdue POs are worked out for today only: MYOB keeps no history of open POs or their dates."
          : ""
      } <button class="linkish" id="obi-empty-clear" type="button">Clear filters</button>`
    : `Nothing needs an order${sum.takenOff ? "; the items taken off are listed above" : ""}.`;

  el.innerHTML = `
    ${orderMatch?.error ? `<div class="notice fail">The filter could not be applied, so every item on the order list is shown: ${esc(orderMatch.error)}</div>` : ""}
    <p class="view-summary">${count} · ${esc(orderSortSummary(orderSort))}${
      sortIsDefault
        ? " (Inventory's risk score), then item number"
        : ' · <button class="linkish" id="obi-sort-reset" type="button">back to highest risk first</button>'
    } ·
      click a column heading to sort, an item or ▸ for its detail · To raise a purchase order, use By supplier: one card is one order.</p>
    <div class="table-wrap obi-wrap"><table class="obi-table">
      <thead><tr>${BY_ITEM_COLUMNS.map(byItemTh).join("")}</tr></thead>
      <tbody>
        ${rows.length ? rows.map(orderItemRowHtml).join("") : `<tr><td colspan="${cols}" class="muted">${empty}</td></tr>`}
      </tbody>
    </table></div>`;

  el.querySelector("#obi-empty-clear")?.addEventListener("click", () => clearOrderFilter());
  // The rows' own Use preferred / Keep: wireOrderListCommon wired the panel
  // above before these rows existed, so the rows are wired here, once each.
  wirePickConflictButtons(el);
  wireOrderByItem(cols);
  wireOrderSort();
  syncOrderSortUrl();
}

/*
 * By item's filter bar (1.15): Inventory's quick views, search, filter list,
 * region and facets, with Inventory's labels and options (the same
 * constants), drawn from orderFilter. The facet menus are filled from the
 * same /facets answer Inventory caches.
 */
function orderFilterBarHtml() {
  const option = (v, l, current) => `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(l)}</option>`;
  // Until /facets has loaded, a facet menu holds only its choice on screen.
  const facet = (key, allLabel) =>
    `<option value="">${esc(allLabel)}</option>${orderFilter[key] ? option(orderFilter[key], orderFilter[key], orderFilter[key]) : ""}`;
  return `
    <div id="obi-bar">
    <div class="presets">
      <span class="presets-label">Quick views</span>
      ${presetButtonsHtml("data-obi-preset")}
      <button class="chip-btn clear" id="obi-clear" type="button">Clear</button>
    </div>
    <div class="toolbar">
      <input type="search" id="obi-q" placeholder="Search number, name, supplier…" value="${esc(orderFilter.q)}" />
      <select id="obi-filter" aria-label="Filter">
        ${INVENTORY_FILTERS.map(([v, l]) => option(v, l, orderFilter.filter)).join("")}
      </select>
      <select id="obi-region" aria-label="Supplier region">
        ${INVENTORY_REGIONS.map(([v, l]) => option(v, l, orderFilter.region)).join("")}
      </select>
      <select id="obi-type" aria-label="Product type">${facet("productType", "All product types")}</select>
      <select id="obi-finish" aria-label="Product finish">${facet("productFinish", "All finishes")}</select>
      <select id="obi-tag" aria-label="Tag">${facet("tag", "All tags")}</select>
    </div>
    <div id="obi-facet-note" class="hint" hidden></div>
    </div>`;
}

/** The filter on screen in words, as Inventory's summary line says it: filter, region, search. */
function orderFilterBits() {
  const bits = [];
  // The filter the server applied: an unknown key lists everything and says "all".
  const applied = orderMatch?.filter ?? orderFilter.filter;
  const label = applied === orderFilter.filter ? INVENTORY_FILTERS.find(([v]) => v === applied)?.[1] : null;
  if (applied && applied !== "all" && label) bits.push(label.toLowerCase());
  if (orderFilter.region) bits.push(orderFilter.region === "none" ? "unlabelled region" : `from ${orderFilter.region}`);
  if (orderFilter.q) bits.push(`matching “${orderFilter.q}”`);
  return bits;
}

/*
 * Ask the server which items the filter holds, then redraw: the rows only
 * for a choice made in the bar (so the search box keeps its focus), the
 * whole page when a quick view or Clear has changed what the bar shows.
 */
async function applyOrderFilter(whole = false) {
  await loadOrderMatch();
  if (orderListView !== "items" || !document.getElementById("obi-list")) return;
  if (whole) return drawOrderByItem(true);
  showOrderFacetNote();
  drawOrderByItemList();
}

/** Inventory's Clear: search, filter, region and sort back to the default; the facets keep. */
function clearOrderFilter() {
  Object.assign(orderFilter, { q: "", filter: "all", region: "" });
  Object.assign(orderSort, { sort: "risk", dir: "" });
  applyOrderFilter(true);
}

function wireOrderFilterBar() {
  main.querySelectorAll("[data-obi-preset]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const preset = INVENTORY_PRESETS.find((p) => p.id === btn.dataset.obiPreset);
      if (!preset) return;
      // As on Inventory: a quick view sets only what it names, anything else
      // returns to default, and the facets keep. Its sort, where By item has
      // that column; otherwise By item's default order.
      Object.assign(orderFilter, { q: "", filter: "all", region: "" });
      for (const k of ["q", "filter", "region"]) if (k in preset.state) orderFilter[k] = preset.state[k];
      Object.assign(orderSort, presetOrderSort(preset.state.sort, preset.state.dir));
      applyOrderFilter(true);
    }),
  );
  document.getElementById("obi-clear")?.addEventListener("click", clearOrderFilter);

  const q = document.getElementById("obi-q");
  let debounce;
  q?.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      // A box a quick view or Clear has since replaced has nothing to say.
      if (!q.isConnected) return;
      orderFilter.q = q.value;
      applyOrderFilter();
    }, 300);
  });
  for (const [id, key] of [["obi-filter", "filter"], ["obi-region", "region"], ["obi-type", "productType"], ["obi-finish", "productFinish"], ["obi-tag", "tag"]]) {
    const el = document.getElementById(id);
    el?.addEventListener("change", () => {
      orderFilter[key] = el.value;
      applyOrderFilter();
    });
  }
  fillOrderFacets();
  showOrderFacetNote();
}

/** Fill By item's facet menus from Inventory's cached /facets answer, fetching it once if needed. */
function fillOrderFacets() {
  const els = { productType: "obi-type", productFinish: "obi-finish", tag: "obi-tag" };
  const apply = () => {
    const type = document.getElementById(els.productType);
    const finish = document.getElementById(els.productFinish);
    const tag = document.getElementById(els.tag);
    if (!type || !finish || !tag) return;
    fillFacetSelect(type, facetCache.productType, "All product types", "");
    fillFacetSelect(finish, facetCache.productFinish, "All finishes", "");
    fillFacetSelect(tag, facetCache.tags, facetCache.tags.length ? "All tags" : "No tags yet", "#");
    type.value = orderFilter.productType;
    finish.value = orderFilter.productFinish;
    tag.value = orderFilter.tag;
  };
  if (facetCache) return apply();
  fetchJson("/api/insights/facets")
    .then((f) => {
      facetCache = facetCache ?? f;
      apply();
    })
    .catch((err) => {
      console.error("Facet menus failed to load:", err);
      const note = document.getElementById("obi-facet-note");
      if (note) {
        note.hidden = false;
        note.innerHTML = `<span class="muted">Filter menus unavailable: ${esc(err.message)}</span>`;
      }
    });
}

/** Inventory's facet note, for By item: the facets chosen, and Clear facets. */
function showOrderFacetNote() {
  const el = document.getElementById("obi-facet-note");
  if (!el) return;
  const bits = [];
  if (orderFilter.productFinish) bits.push(`<strong>${esc(orderFilter.productFinish)}</strong>`);
  if (orderFilter.productType) bits.push(`<strong>${esc(orderFilter.productType)}</strong>`);
  if (orderFilter.tag) bits.push(`tagged <strong>#${esc(orderFilter.tag)}</strong>`);
  if (!bits.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = `Showing ${bits.join(" · ")} —
    <button class="btn small" id="obi-facet-clear" type="button">Clear facets</button>`;
  document.getElementById("obi-facet-clear").addEventListener("click", () => {
    Object.assign(orderFilter, { productType: "", productFinish: "", tag: "" });
    for (const id of ["obi-type", "obi-finish", "obi-tag"]) {
      const sel = document.getElementById(id);
      if (sel) sel.value = "";
    }
    applyOrderFilter();
  });
}

/*
 * Click a heading to sort by it; click the one in use to flip it (1.7), as on
 * Inventory. Only the rows are redrawn from the cart in hand; open drill-downs
 * re-open under their own rows.
 */
function wireOrderSort() {
  main.querySelectorAll(".obi-table th.sortable").forEach((header) =>
    header.addEventListener("click", () => {
      const key = header.dataset.sort;
      if (orderSort.sort === key) {
        orderSort.dir = sortDirection(key, orderSort.dir) === "desc" ? "asc" : "desc";
      } else {
        orderSort.sort = key;
        orderSort.dir = ""; // start in this column's most useful direction
      }
      drawOrderByItemList();
    }),
  );
  main.querySelector("#obi-sort-reset")?.addEventListener("click", () => {
    Object.assign(orderSort, { sort: "risk", dir: "" });
    drawOrderByItemList();
  });
}

/*
 * A sortable Purchasing header (1.7). It draws exactly what Inventory's
 * sortTh draws (th.sortable, ▲/▼, the hover ↕, the same tip), but reads the
 * state it is given rather than Inventory's, so sorting Purchasing can never
 * touch Inventory. `tip` is the column's glossary or own hover text.
 */
function sortableHeader(state, key, label, tip, cls = "") {
  const active = state.sort === key;
  const dir = active ? sortDirection(key, state.dir) : null;
  const arrow = active ? (dir === "asc" ? "▲" : "▼") : "";
  const flip = ` ${sortWord(key, dir === "asc" ? "desc" : "asc")}`;
  const title = `${tip ? `${tip} · ` : ""}Click to sort${active ? flip : ""}`;
  return `<th class="${cls} sortable${active ? " sorted" : ""}"
    data-sort="${esc(key)}" title="${esc(title)}"
    aria-sort="${active ? (dir === "asc" ? "ascending" : "descending") : "none"}"
    ><span class="th-inner">${esc(label)}<span class="sort-arrow">${arrow}</span></span></th>`;
}

/** A By item header: Inventory's label and glossary hover where it has one, else its own tip. */
function byItemTh(c) {
  if (c.sort) return sortableHeader(orderSort, c.sort, c.label, c.term ? TERMS[c.term]?.short : c.tip, c.cls ?? "");
  if (c.term) return th(c.term, c.label, c.cls ?? "");
  if (!c.tip) return `<th class="${c.cls ?? ""}">${esc(c.label)}</th>`;
  return `<th class="${c.cls ?? ""}"><span class="term" title="${esc(c.tip)}">${esc(c.label)}</span></th>`;
}

/*
 * The Supplier cell (1.8): a dropdown of the suppliers on file (supplierSelect),
 * with what 1.6 said beside it: why the item is with that supplier when it
 * disagrees with the preferred one, and Use preferred / Keep. The option text
 * carries each supplier's role, lead time and last cost, so the closed
 * dropdown also says why the current one is there. Splits, two-line items,
 * and items with no supplier keep 1.6's text and are changed in Compare or on
 * the item page.
 */
function byItemSupplierHtml(r) {
  const s = supplierSelect(r);
  const m = s.cell;
  const compareBtn = (label = "Compare", title = "Compare every supplier on file for this item") =>
    `<button class="linkish obi-compare" type="button" title="${esc(title)}">${esc(label)}</button>`;
  if (s.kind === "split" || s.kind === "several") {
    const parts = m.parts.map((p) => `${esc(p.name ?? "—")} ${qty(p.qty)}`).join(" · ");
    let html =
      s.kind === "split"
        ? `<span title="Deliberately ordered from more than one supplier">Split (${qty(s.count)})</span> —
            ${compareBtn("change in Compare", "A split's suppliers and quantities are changed in Compare")}
            <br /><span class="muted">${parts}</span>`
        : `${parts} <span class="badge warn" title="The item sits under more than one supplier with no choice recorded; it can be ordered twice">decide in Compare</span> ${compareBtn()}`;
    if (m.conflict)
      html += `<br /><span class="muted" title="${esc(pickReason(m.conflict))}">preferred: ${esc(m.conflict.preferredSupplierName ?? "—")}</span>
        <br />${pickConflictButtons(r.itemUid, r.number, m.conflict.preferredSupplierName, true)}`;
    return html;
  }
  if (s.kind === "ruled")
    return '<span class="muted" title="Allied ruled on the item page that this item has no supplier">No supplier (ruled)</span>';
  if (s.kind === "unknown") return `<span class="muted">${esc(m.name ?? "No known supplier")}</span>`;

  const labels = s.options.map((o) => supplierOptionLabel(o, price));
  const current = labels[s.options.findIndex((o) => o.selected)] ?? "";
  // "Add a supplier on the item page" (1.20): offered only to someone who can
  // open item pages and change an item's suppliers there.
  const offerAdd = s.single && userCan("inventory") && userCan("item_edits");
  const select = `<select class="obi-supplier-select" title="${esc(current)}" data-current="${esc(s.current ?? "")}"
      aria-label="Supplier for ${esc(r.number ?? "this item")}">${s.options
        .map((o, i) => `<option value="${esc(o.supplierUid)}" data-name="${esc(o.name ?? "")}"${o.selected ? " selected" : ""}>${esc(labels[i])}</option>`)
        .join("")}${offerAdd ? '<option disabled value="">Add a supplier on the item page →</option>' : ""}</select>`;
  let why = "";
  if (m.kind === "conflict") {
    // A struck preferred line is not a pick: say what happened, as By supplier's chip does.
    why = `<br /><span class="muted" title="${esc(pickReason(m.conflict))}">${
      m.struck ? `preferred ${esc(m.preferredName ?? "supplier")} was struck off` : `your pick (preferred: ${esc(m.preferredName ?? "—")})`
    }</span>
      <br />${pickConflictButtons(r.itemUid, r.number, m.preferredName, true)}`;
  } else if (m.kind === "kept") {
    const over = `kept over ${esc(m.preferredName ?? "preferred")}`;
    why = `<br /><span class="muted" title="${esc(pickReason(m.conflict))} Kept on purpose.">${m.struck ? over : `your pick (${over})`}</span>`;
  }
  const chosen = r.lines[0]?.state === "selected"
    ? ' <span class="badge ok" title="Chosen supplier for this item">Chosen</span>'
    : "";
  const add = offerAdd
    ? `<br /><a class="obi-add-supplier" href="#/item/${esc(r.itemUid)}" title="Only one supplier is on file for this item">Add a supplier on the item page →</a>`
    : "";
  return `${select}${why}<br />${chosen}${chosen ? " " : ""}${compareBtn()}${add}`;
}

/** The Order qty cell, from qtyCell's model. */
function byItemQtyHtml(r) {
  const q = qtyCell(r);
  if (!q.editable)
    return `<strong>${qty(q.qty)}</strong><br />
      <button class="linkish obi-compare" type="button" title="${
        q.why === "split" ? "A split's parts are set in Compare" : "Choose one supplier, or record a split, in Compare"
      }">edit in Compare</button>`;
  return `<input class="cart-qty" type="number" step="any" min="0" value="${q.qty}"
      aria-label="Order quantity for ${esc(r.number ?? "")}" />
    ${q.edited ? '<br /><span class="badge brand" title="You typed this quantity">Edited</span>' : ""}
    ${q.coveredByOnOrder ? `<br /><span class="muted" title="${esc(coveredByOnOrderTitle(r))}">covered by on order</span>` : ""}
    ${q.carriedFrom ? `<br /><span class="muted" title="Typed while this item was under ${esc(q.carriedFrom)}; it follows the item">typed under ${esc(q.carriedFrom)}</span>` : ""}`;
}

/*
 * The Lead time cell: each line's figure once, "unknown" where there is none.
 * Each figure stays on one line, but a split under two leads may break
 * between them (1.8): "42 d / 131 d" on one line made the column 107 px and
 * the table 28 px too wide at 1366 px.
 */
function byItemLeadHtml(r) {
  const leads = rowLeadTimes(r);
  if (!leads.length) return "—";
  return leads
    .map((t) =>
      t.days == null
        ? '<span class="muted nowrap" title="No lead time set, and none measured from their orders">unknown</span>'
        : `<span class="nowrap" title="${t.setByAllied ? "Set by Allied" : `Median measured across ${t.orders} matched order${t.orders === 1 ? "" : "s"}`}">${qty(t.days)} d</span>`,
    )
    .join(" / ");
}

function orderItemRowHtml(r) {
  const first = r.lines[0] ?? {};
  // A server before 1.5 sends no Cover incl. on order; that reads "—", not "no demand".
  const incl =
    "coverWeeksInclOnOrder" in first
      ? { coverWeeksInclOnOrder: r.coverWeeksInclOnOrder, coverBelowLeadTime: r.coverBelowLeadTime }
      : {};
  const kitBadge = r.kitDoubleOrder
    ? ' <span class="badge warn" title="This item and something it is made of are both on the order list — one requirement can end up bought twice">kit + parts both ordered</span>'
    : "";
  return `
    <tr class="obi-row" data-uid="${esc(r.itemUid)}" data-number="${esc(r.number ?? "")}"
        data-supplier="${esc(r.lines.length === 1 ? first.supplierUid : "")}" data-state="${esc(r.lines.length === 1 ? first.state : "")}">
      <td class="caret obi-caret" title="Show this item's detail">▸</td>
      <td><button class="linkish obi-toggle" type="button" title="Show this item's detail"><strong>${esc(r.number ?? "—")}</strong></button>${kitBadge}
        <br /><span class="muted obi-name">${esc((r.name ?? "").slice(0, 60))}${r.productFinish ? ` · ${esc(r.productFinish)}` : ""}</span></td>
      <td class="obi-supplier">${byItemSupplierHtml(r)}</td>
      <td class="num">${qty(r.suggestedQty)}</td>
      <td class="num obi-qty">${byItemQtyHtml(r)}</td>
      <td class="num">${qty(r.onHand)}</td>
      <td class="num">${qty(r.qtyCommitted)}</td>
      <td class="num"><strong>${qty(r.freeStock)}</strong></td>
      <td class="num">${qty(r.incomingQty)}</td>
      <td class="num">${r.weeklyDemand ? Number(r.weeklyDemand).toFixed(1) : "—"}</td>
      <td>${coverFmt(r.coverWeeks, first.rationale?.demandBasis)}</td>
      <td>${coverInclFmt(incl)}</td>
      <td class="gap-cell">${gapCellHtml(r.gap, r.gap?.status ?? null, r.hasGap)}</td>
      <td class="num">${byItemLeadHtml(r)}</td>
      <td class="num">${money(r.estCost)}</td>
      <td class="num"><button class="tag-x obi-remove" type="button" title="Take this item off this order">×</button></td>
    </tr>`;
}

function wireOrderByItem(cols) {
  main.querySelectorAll("tr.obi-row").forEach((tr) => {
    const itemUid = tr.dataset.uid;
    const number = tr.dataset.number;

    tr.querySelector(".obi-caret").addEventListener("click", () => toggleOrderItemRow(tr, cols));
    tr.querySelector(".obi-toggle").addEventListener("click", () => toggleOrderItemRow(tr, cols));

    const qtyInput = tr.querySelector(".cart-qty");
    if (qtyInput) wireCartQtyInput(qtyInput, itemUid, tr.dataset.supplier, tr.dataset.state);

    tr.querySelectorAll(".obi-compare").forEach((b) =>
      b.addEventListener("click", () => openCompareFromList(itemUid, tr.dataset.supplier || null, number)),
    );

    /*
     * On Windows, an arrow key or a typed letter on a closed dropdown changes
     * it and fires "change" at once, so a keyboard user looking through the
     * suppliers would record a pick (a log entry, the item moved on By
     * supplier and in the export) with each key. A change that came from the
     * keyboard is confirmed first; a mouse choice is already deliberate.
     */
    const supplierPick = tr.querySelector(".obi-supplier-select");
    if (supplierPick) {
      let viaKeys = false;
      supplierPick.addEventListener("keydown", () => {
        viaKeys = true;
      });
      supplierPick.addEventListener("pointerdown", () => {
        viaKeys = false;
      });
      supplierPick.addEventListener("change", () => {
        const name = supplierPick.selectedOptions[0]?.dataset.name || "this supplier";
        if (viaKeys && !confirm(`Order ${number} from ${name}, for this order only?`)) {
          supplierPick.value = supplierPick.dataset.current ?? "";
          return;
        }
        changeRowSupplier(tr, supplierPick.value);
      });
    }

    // × takes the whole item off, split or not, exactly as By supplier's ×
    // does for an unsplit line. Put back is in the Taken off list above.
    const remove = tr.querySelector(".obi-remove");
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      try {
        await fetchJson("/api/insights/cart/take-off", {
          method: "POST",
          body: JSON.stringify({ itemUid }),
        });
        orderItemOpen.delete(itemUid);
        await reloadOrderList();
      } catch (err) {
        remove.disabled = false;
        alert(err.message);
      }
    });
  });

  // A redraw after a write re-opens what was open, from the cached detail.
  for (const uid of orderItemOpen) {
    const tr = main.querySelector(`tr.obi-row[data-uid="${CSS.escape(uid)}"]`);
    if (tr) toggleOrderItemRow(tr, cols);
  }
}

/*
 * A supplier chosen in the row's dropdown (1.8). It sends what Compare →
 * Choose sends (or, for the preferred supplier again, what Use preferred
 * sends: supplierChangeRequest), so the pick is the same row with the same
 * flag and the same change-log entry. The row is locked while it saves. A
 * refusal (400: not a supplier on file; 409: the page is out of date) says
 * why and fetches /cart again, which puts the dropdown back where the item
 * really is.
 * Afterwards a message says what the quantity did, read from the redrawn
 * row, so it quotes what the server now says: from 1.13 a suggestion rebuilt
 * on the chosen supplier's lead, with what it was before; a typed quantity
 * or a hand-set minimum stays (quantityChangedMessage). Against a server
 * before 1.13 it says why the quantity didn't move, as 1.12 did.
 */
async function changeRowSupplier(tr, supplierUid) {
  const itemUid = tr.dataset.uid;
  // The row as it was, so the message can say what the quantity was (1.13).
  const before = orderItemRows.get(itemUid);
  const req = supplierChangeRequest(before, supplierUid);
  if (!req) return;
  tr.querySelectorAll("select, button, input").forEach((el) => {
    el.disabled = true;
  });
  try {
    await fetchJson(`/api/insights/cart/${req.endpoint}`, { method: "POST", body: JSON.stringify(req.body) });
  } catch (err) {
    alert(err.message);
    // Fetched again, not redrawn from the cache: a 400 means this tab's
    // options are out of date, and the cache would offer the same choice.
    reloadOrderList().catch(() => drawOrderList());
    return;
  }
  try {
    await reloadOrderList();
  } catch (err) {
    alert(err.message);
    drawOrderList(); // unlock the row
    return;
  }
  // Only on By item: the view may have been switched while it saved.
  const row = orderListView === "items" ? orderItemRows.get(itemUid) : null;
  if (row) showToast(`${supplierChangedMessage(row, req.endpoint)} ${quantityChangedMessage(row, before, qty)}`);
}

/*
 * A short message that doesn't block the page (1.8), for news that needs no
 * answer. Errors still use alert(), as everywhere else here. One at a time:
 * a new one replaces the last. It stays until closed or for 20 seconds,
 * long enough to read two sentences.
 */
let toastTimer = null;
function showToast(text) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  el.innerHTML = `<p>${esc(text)}</p><button class="tag-x" type="button" title="Close" aria-label="Close">×</button>`;
  el.querySelector("button").addEventListener("click", () => el.remove());
  document.body.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), 20000);
}

/*
 * The item's own detail for a drill-down: GET /items/:uid at the dates on
 * screen. The row's stock came from /cart; the panel's comes from here, and
 * the two are the same computed item. If a sync landed in between they would
 * differ, so a cached copy whose stock no longer matches the row is fetched
 * again rather than shown beside it.
 */
async function orderItemDetail(row) {
  const url = withWindow(`/api/insights/items/${encodeURIComponent(row.itemUid)}`);
  const cached = orderItemDetails.get(url);
  if (cached && sameStock(row, cached.item)) return cached;
  const detail = await fetchJson(url);
  orderItemDetails.set(url, detail);
  return detail;
}

function sameStock(row, i) {
  return (
    i != null &&
    row.onHand === i.qtyOnHand &&
    row.freeStock === i.qtyFreeStock &&
    row.incomingQty === i.incomingQty &&
    (row.qtyCommitted == null || row.qtyCommitted === i.qtyCommitted)
  );
}

/*
 * Open or close an item's drill-down: Inventory's expand panel for the full
 * computed item, plus why this quantity and the suppliers on file. The panel
 * is Inventory's own (toggleExpandRow), so the two can't drift apart.
 */
async function toggleOrderItemRow(tr, cols) {
  const uid = tr.dataset.uid;
  if (tr.nextElementSibling?.classList.contains("expand-row")) {
    orderItemOpen.delete(uid);
    toggleExpandRow(tr, null, cols);
    return;
  }
  const row = orderItemRows.get(uid);
  if (!row || tr.dataset.loading) return;
  const caret = tr.querySelector(".caret");
  tr.dataset.loading = "1";
  caret.textContent = "…";
  let detail;
  try {
    detail = await orderItemDetail(row);
  } catch (err) {
    caret.textContent = "▸";
    delete tr.dataset.loading;
    alert(`Could not load ${row.number ?? "this item"}: ${err.message}`);
    return;
  }
  delete tr.dataset.loading;
  caret.textContent = "▸";
  // Redrawn while it loaded, or opened twice: nothing to add.
  if (!tr.isConnected || tr.nextElementSibling?.classList.contains("expand-row")) return;
  orderItemOpen.add(uid);
  /*
   * The panel's own suggestion is the item's, its usual supplier's. On a
   * line rebuilt on another supplier's lead (1.13) it sits beside a
   * different Suggested, so it says whose it is.
   */
  const sf = row.lines.length === 1 ? row.lines[0].rationale?.suggestionFor : null;
  toggleExpandRow(tr, new Map([[uid, detail.item]]), cols, {
    targetCoverWeeks: orderTargetCover(row, detail),
    extraHtml: orderItemPanelHtml(row),
    detail,
    suggestionOwner: sf?.basis === "rebuilt" ? (sf.usualSupplierName ?? "the usual supplier") : null,
  });
  tr.nextElementSibling
    ?.querySelectorAll(".obi-compare")
    .forEach((b) => b.addEventListener("click", () => openCompareFromList(uid, tr.dataset.supplier || null, row.number)));
}

/*
 * The target cover the panel's cover row quotes. It is one setting for every
 * item (TARGET_COVER_WEEKS, 8), but /items/:uid carries it only inside a
 * suggestion, and an item below its minimum but covered by on order has none
 * (D19). So: this item's rationale, else any row's on the list, else the one
 * Inventory last loaded, so the panel reads as Inventory's does.
 */
function orderTargetCover(row, detail) {
  const own = row.lines[0]?.rationale?.targetCoverWeeks ?? detail.item?.suggestion?.rationale?.targetCoverWeeks;
  if (own != null) return own;
  for (const r of orderItemRows.values())
    for (const l of r.lines) if (l.rationale?.targetCoverWeeks != null) return l.rationale.targetCoverWeeks;
  return invTargetCover ?? null;
}

/** The drill-down's own section: why this quantity, and every supplier on file. */
function orderItemPanelHtml(r) {
  const why =
    r.lines.length === 1
      ? cartRationale(r.lines[0])
      : r.lines
          .map((l) => `<div><strong>${esc(l.supplierName ?? "—")}</strong> ${qty(l.qty)} · ${cartRationale(l)}</div>`)
          .join("");
  const q = qtyCell(r);
  const options = r.options ?? [];
  // The lead time and minimum the suggestion was built on (1.8), and, on a
  // pick, the picked supplier's own lead beside it. Absent from an old server.
  const basis = r.lines[0] ? leadBasisSentence(r.lines[0], options, qty, r.lines.length === 1) : null;
  return `
    <div class="expand-order-grid">
      <div>
        <h3>Why this quantity</h3>
        <p class="obi-why-head">Suggested <strong>${qty(r.suggestedQty)}</strong> · on this order <strong>${qty(r.qty)}</strong>${
          q.edited ? ' <span class="badge brand">Edited</span>' : ""
        }${q.coveredByOnOrder ? ` <span class="muted" title="${esc(coveredByOnOrderTitle(r))}">· covered by on order</span>` : ""}</p>
        ${why}
        ${basis ? `<p class="obi-why-basis">${esc(basis)}</p>` : ""}
      </div>
      <div>
        <h3>Suppliers on file — ${qty(options.length)}</h3>
        ${
          options.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>Supplier</th><th>Role</th><th class="num">Lead time</th><th class="num">Last cost</th></tr></thead>
                <tbody>${options
                  .map(
                    (o) => `<tr>
                      <td>${esc(o.supplierName ?? "—")} ${
                        o.inCart ? (o.state === "split" ? '<span class="badge ok">In the split</span>' : '<span class="badge brand">On this order</span>') : ""
                      }</td>
                      <td>${esc(supplierRole(o) ?? "—")}</td>
                      <td class="num">${
                        o.leadTimeDays == null
                          ? '<span class="muted">unknown</span>'
                          : `${qty(o.leadTimeDays)} d <span class="muted">${esc(leadTimeNote(o))}</span>`
                      }</td>
                      <td class="num">${o.lastCost != null ? price(o.lastCost) : '<span class="muted" title="This supplier has never billed the item">—</span>'}</td>
                    </tr>`,
                  )
                  .join("")}</tbody>
              </table></div>
              <p><button class="btn small obi-compare" type="button">Compare and choose</button></p>`
            : '<p class="muted">No supplier on file. Add one on the item page.</p>'
        }
      </div>
    </div>`;
}

/*
 * Earlier picks that disagree with the preferred supplier.
 *
 * The Order list follows the preferred supplier set on the item page, but a
 * choice already made here is Allied's decision and is never overridden. Where
 * the two disagree — usually because the preferred supplier was set after the
 * pick — the item stays where it was put, and this asks which one is right:
 * switch to the preferred supplier, or keep the pick and stop asking.
 */
const PICK_REASON = {
  pick: (p) => `It was chosen for this supplier earlier. The preferred supplier is ${p}.`,
  split: (p) => `It was split earlier without the preferred supplier, ${p}.`,
  removed: (p) => `${p}, the preferred supplier, was struck off this order earlier.`,
};

function pickReason(c) {
  return (PICK_REASON[c.kind] ?? PICK_REASON.pick)(c.preferredSupplierName ?? "another supplier");
}

function cartPickConflicts(d) {
  const open = (d.pickConflicts ?? []).filter((c) => !c.acknowledged);
  if (!open.length) return "";
  return `
    <section class="panel cart-conflicts">
      <h2>Earlier picks that differ from the preferred supplier — ${qty(open.length)}</h2>
      <p class="hint">These items were put with a supplier here before their preferred supplier was set or
      changed. They stay exactly as you left them until you decide: use the preferred supplier, or keep the
      earlier pick and this warning goes away.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Item</th><th>On this order from</th><th>Preferred supplier</th><th></th></tr></thead>
        <tbody>
          ${open
            .map(
              (c) => `<tr>
                <td><strong>${esc(c.number ?? "—")}</strong><br />
                  <span class="muted">${esc(c.name ?? "")}</span></td>
                <td>${c.keptSuppliers
                  .map((s) => `${esc(s.supplierName)} <span class="muted">(${qty(s.qty)})</span>`)
                  .join(" + ")}<br /><span class="muted">${esc(pickReason(c))}</span></td>
                <td><span class="badge ok">Preferred</span> ${esc(c.preferredSupplierName ?? "—")}</td>
                <td class="nowrap">${pickConflictButtons(c.itemUid, c.number, c.preferredSupplierName)}</td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table></div>
    </section>`;
}

/*
 * `short` (1.8, By item's Supplier cell): the button reads "Use preferred",
 * because the cell already names the preferred supplier and "Use SHANDONG
 * TENGDA" beside Keep is 241 px, which pushed the fifteen columns past a
 * 1440 px window whenever a pick was open. The title and the confirm still
 * name it.
 */
function pickConflictButtons(itemUid, number, preferredName, short = false) {
  return `<button class="btn small primary cart-use-preferred" type="button" data-item="${esc(itemUid)}"
            data-number="${esc(number ?? "")}" data-preferred="${esc(preferredName ?? "")}"
            title="Clear the earlier pick; the item goes to its preferred supplier${preferredName ? `, ${esc(preferredName)}` : ""}">Use ${
              short ? "preferred" : esc(preferredName ?? "preferred")
            }</button>
          <button class="btn small cart-keep-pick" type="button" data-item="${esc(itemUid)}"
            title="Keep the earlier pick and stop warning about it">Keep</button>`;
}

function wirePickConflictButtons(root) {
  root.querySelectorAll(".cart-use-preferred").forEach((b) =>
    b.addEventListener("click", async () => {
      const ok = confirm(
        `Move ${b.dataset.number || "this item"} to ${b.dataset.preferred || "its preferred supplier"}?\n\n` +
          "The earlier pick is cleared for this item only. A quantity you typed for it comes with it " +
          "(a split's separate quantities do not).",
      );
      if (!ok) return;
      b.disabled = true;
      try {
        await fetchJson("/api/insights/cart/use-preferred", {
          method: "POST",
          body: JSON.stringify({ itemUid: b.dataset.item }),
        });
        await reloadOrderList();
      } catch (err) {
        b.disabled = false;
        alert(err.message);
      }
    }),
  );
  root.querySelectorAll(".cart-keep-pick").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await fetchJson("/api/insights/cart/keep-pick", {
          method: "POST",
          body: JSON.stringify({ itemUid: b.dataset.item }),
        });
        await reloadOrderList();
      } catch (err) {
        b.disabled = false;
        alert(err.message);
      }
    }),
  );
}

/** Items taken off this order, each one click from coming back. */
function cartRemovedItems(d) {
  if (!d.removedItems?.length) return "";
  return `
    <section class="panel cart-decided">
      <h2>Taken off this order — ${qty(d.removedItems.length)} item${d.removedItems.length === 1 ? "" : "s"}</h2>
      <p class="hint">These need an order but were taken off this one. Put back returns an item exactly as it
      was — the same supplier, and any quantity you typed.</p>
      <div class="table-wrap"><table>
        <tbody>
          ${d.removedItems
            .map(
              (x) => `<tr>
                <td><strong>${esc(x.number ?? "—")}</strong><br />
                  <span class="muted">${esc(x.name ?? "")}</span></td>
                <td><button class="btn small cart-put-back" data-item="${esc(x.itemUid)}" type="button">Put back</button></td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table></div>
    </section>`;
}

/** One supplier, one conversation. Collapsed until you are working on it. */
function cartSupplierCard(g) {
  const open = cartOpen.has(g.supplierUid);
  const lead =
    g.leadTimeDays == null
      ? '<span class="muted" title="No purchase order has been matched to a bill for this supplier yet">lead time unknown</span>'
      : `<span title="Typical wait from purchase order to goods billed, measured from their own orders">~${g.leadTimeDays} day lead</span>`;
  const flagged = g.lines.filter((l) => l.supplierCount > 1 && l.state !== "selected" && l.state !== "split").length;
  // Cards are collapsed by default, so anything needing a decision has to be
  // countable from the outside or nobody opens the card to find it.
  const kitClashes = g.lines.filter((l) => l.kitDoubleOrder).length;
  const earlierPicks = g.lines.filter((l) => l.conflict && !l.conflict.acknowledged && !l.isPreferred).length;

  return `
    <section class="panel cart-supplier ${open ? "is-open" : ""}" data-supplier="${esc(g.supplierUid)}">
      <button class="cart-head" type="button" data-toggle="${esc(g.supplierUid)}" aria-expanded="${open}">
        <span class="cart-head-main">
          <strong>${esc(g.supplierName)}</strong>
          ${g.region ? `<span class="chip">${esc(g.region)}</span>` : ""}
          <span class="muted">${lead}</span>
        </span>
        <span class="cart-head-stats">
          ${flagged ? `<span class="badge warn" title="${flagged} line(s) also sit under another supplier">${flagged} to decide</span>` : ""}
          ${kitClashes ? `<span class="badge warn" title="${kitClashes} line(s) order a kit and something it is made of at the same time">${kitClashes} kit + parts</span>` : ""}
          ${earlierPicks ? `<span class="badge warn" title="${earlierPicks} item(s) here were picked earlier and are not with their preferred supplier">${earlierPicks} not preferred</span>` : ""}
          <span>${qty(g.itemCount)} line${g.itemCount === 1 ? "" : "s"}</span>
          <strong>${money(g.estimatedCost)}</strong>
          <span class="cart-caret">${open ? "▾" : "▸"}</span>
        </span>
      </button>
      ${open ? cartLinesTable(g) : ""}
    </section>`;
}

function cartLinesTable(g) {
  return `
    <div class="table-wrap cart-lines">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th class="num">Order qty</th>
            <th class="num">Unit cost</th>
            <th class="num">Est cost</th>
            <th>Why this quantity</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${g.lines.map((l) => cartLineRow(g, l)).join("")}
        </tbody>
      </table>
    </div>`;
}

function cartLineRow(g, l) {
  const cost = l.lastCost ?? l.averageCost ?? 0;
  const undecided = l.supplierCount > 1 && l.state !== "selected" && l.state !== "split";
  const stateChip =
    l.state === "split"
      ? '<span class="badge ok" title="Deliberately ordered from more than one supplier">Split</span>'
      : l.state === "selected"
        ? '<span class="badge ok" title="Chosen supplier for this item">Chosen</span>'
        : l.state === "edited"
          ? '<span class="badge brand">Edited</span>'
          : "";

  /*
   * Why the item is under this supplier, readable without hovering. Normally
   * it is the preferred supplier from the item page. MYOB's supplier or the
   * past supplier appear only when no preferred supplier is set; anything else
   * is an earlier pick, explained by the warning beside it.
   */
  const c = l.conflict;
  const sourceChip =
    l.supplierUid === "none"
      ? ""
      : l.isPreferred
        ? '<span class="badge ok" title="Preferred supplier, set on the item page">Preferred</span>'
        : l.preferredSupplierUid
          ? ""
          : l.supplierSource === "myob"
            ? '<span class="badge idle" title="No preferred supplier is set; MYOB names this supplier as primary">MYOB supplier</span>'
            : l.supplierSource === "inferred"
              ? '<span class="badge idle" title="No preferred supplier is set; this supplier has billed the item most">Past supplier</span>'
              : l.supplierSource === "picked"
                ? '<span class="badge idle" title="Chosen here earlier; this supplier is no longer on file for the item">Picked earlier</span>'
                : '<span class="badge idle" title="Recorded on the item page but not marked preferred">On item page</span>';
  const pickChip =
    c && !l.isPreferred
      ? c.acknowledged
        ? `<span class="badge idle" title="${esc(pickReason(c))} Kept on purpose.">kept over ${esc(c.preferredSupplierName ?? "preferred")}</span>`
        : `<span class="badge warn" title="${esc(pickReason(c))}">preferred is ${esc(c.preferredSupplierName ?? "another supplier")}</span>
           ${pickConflictButtons(l.itemUid, l.number, c.preferredSupplierName)}`
      : "";

  /*
   * "also under" is the duplicate alarm and appears only for a real duplicate.
   * Otherwise the same button opens the comparison with every supplier on file.
   */
  const optionCount = (l.options ?? []).length;
  const others = l.supplierCount - 1;
  const badgeText =
    l.state === "split"
      ? `split across ${l.supplierCount} supplier${l.supplierCount === 1 ? "" : "s"}`
      : undecided
        ? `also under ${others} other${others === 1 ? "" : "s"}`
        : `compare ${optionCount} suppliers`;
  const alsoUnder = optionCount > 1 || l.supplierCount > 1
    ? `<button class="badge ${undecided ? "warn" : "idle"} cart-compare" type="button"
         data-item="${esc(l.itemUid)}" data-number="${esc(l.number ?? "")}"
         title="Compare every supplier on file for this item">${badgeText}</button>`
    : "";

  /*
   * P7. Two different warnings, and they must not be confused with the
   * multi-supplier one above: that is "the same order placed twice with two
   * suppliers", this is "the same requirement bought twice in two forms".
   */
  const kitBadge = l.kitDoubleOrder
    ? `<span class="badge warn" title="This item and something it is made of are both on the order list — one requirement can end up bought twice">kit + parts both ordered</span>`
    : l.kitWithheldQty > 0
      ? `<span class="badge brand" title="${esc(withheldReason(l.kitWithheldReason))}">${qty(l.kitWithheldQty)} covered by pack stock</span>`
      : "";

  return `
    <tr data-item="${esc(l.itemUid)}" data-supplier="${esc(g.supplierUid)}" data-state="${esc(l.state)}">
      <td>
        <a href="#/item/${esc(l.itemUid)}"><strong>${esc(l.number ?? "—")}</strong></a>
        ${sourceChip} ${stateChip} ${pickChip} ${alsoUnder} ${kitBadge}
        <br /><span class="muted">${esc(l.name ?? "")}${l.productFinish ? ` · ${esc(l.productFinish)}` : ""}</span>
      </td>
      <td class="num">
        <input class="cart-qty" type="number" step="any" min="0" value="${l.qty}"
               aria-label="Order quantity for ${esc(l.number ?? "")}" />
        ${l.qty !== l.suggestedQty ? `<br /><span class="muted" title="The platform suggested ${qty(l.suggestedQty)}">was ${qty(l.suggestedQty)}</span>` : ""}
        ${l.qtyCarriedFrom ? `<br /><span class="muted" title="Typed while this item was under ${esc(l.qtyCarriedFrom)}; it follows the item">typed under ${esc(l.qtyCarriedFrom)}</span>` : ""}
      </td>
      <td class="num">${cost ? price(cost) : "—"}<br />
        <span class="muted">${l.lastCost != null ? "last paid" : "average"}</span></td>
      <td class="num">${money(l.qty * cost)}</td>
      <td class="cart-why">${cartRationale(l)}</td>
      <td class="num"><button class="tag-x cart-remove" type="button" title="${
        l.state === "split" && l.supplierCount > 1 ? `Remove ${esc(g.supplierName)} from this split` : "Take this item off this order"
      }">×</button></td>
    </tr>`;
}

/** The working behind the number, in the order someone actually checks it. */
function cartRationale(l) {
  const bits = [
    `<span title="Free stock today">${qty(l.freeStock)} free</span>`,
    l.minLevel ? `<span title="${esc(cartMinTitle(l))}">min ${qty(l.minLevel)}</span>` : "",
    `<span title="Demand over the last ${l.rationale.demandWindowMonths} months">${l.weeklyDemand.toFixed(1)}/wk</span>`,
    l.coverWeeks != null ? `<span title="Cover at that rate">${coverLabel(l.coverWeeks)} cover</span>` : "",
    l.incomingQty ? `<span title="Already on order and not yet received">+${qty(l.incomingQty)} incoming</span>` : "",
    cartLeadBit(l),
  ].filter(Boolean);
  return `<span class="why-bits">${bits.join(" · ")}</span>`;
}

/** Where the minimum came from (1.8): a window and the lead it was set from, or typed by hand. */
function cartMinTitle(l) {
  const r = l.rationale ?? {};
  const base = "Minimum stock level set under Purchasing › Minimum stock review";
  if (r.leadStockBasis === "manual") return `${base}, typed by hand`;
  if (r.leadStockBasis !== "window") return base;
  // On a line rebuilt on another supplier's lead (1.13) the minimum is the
  // item's, set from the item's lead, and comes to less or more at this one.
  const owner = minLeadOwner(r);
  const lead = r.minLeadTimeDays != null ? ` ${owner ? `${owner} ` : "a "}${r.minLeadTimeDays}-day lead time` : " lead time";
  const sf = r.suggestionFor;
  const sets =
    sf?.basis === "rebuilt"
      ? `At this supplier's ${sf.leadDays}-day lead time it comes to ${qty(r.leadStock ?? 0)}, and that sets the lead-time stock.`
      : "It sets the lead-time stock.";
  return `${base}, from${lead}${r.minWindowMonths != null ? ` over ${r.minWindowMonths} months of use` : ""}. ${sets}`;
}

/*
 * The lead-time bit of the working, named for what the quantity was built on
 * (1.8, rationale.leadStockBasis):
 *
 *   lead    the item's usual (effective) supplier's lead (leadTimeDaysUsed,
 *           leadTimeUsedFor), not this line's. On a pick the two differ, and
 *           quoting only the line's read as if the quantity were built on it:
 *           N24S16M picked to Tong Ming said "42d lead" while built on
 *           Shandong Tengda's 131. A lead set on the item reads "built on
 *           this item's own 107d lead" beside the pick's own from 1.12,
 *           where only the usual supplier's line shows it; before 1.12 it
 *           was every line's, so the line's own bit already said it.
 *   window  Allied's minimum replaces the live lead term (queries.ts), so no
 *           live lead is in the arithmetic: "min from X's 120d lead", beside
 *           this line's own where they differ.
 *   manual  no lead at all; the min bit's title says it was typed by hand,
 *           and the line's own lead is shown for reference.
 *
 * With the usual supplier, or from a server before 1.8, it reads as it
 * always did. From 1.13 a line under another supplier is rebuilt on its own
 * lead (rationale.suggestionFor "rebuilt"): "built on this supplier's 24d
 * lead", or for a window minimum "min at this supplier's 24d lead: 387"
 * (N24S16M with Hobson on the 26 Aug copy, Stage 14 test decisions);
 * the title says what the usual supplier's would be. A hand-set minimum, an
 * unknown lead or the same lead keep the item's own suggestion, and read as
 * in 1.12.
 */
function cartLeadBit(l) {
  const r = l.rationale ?? {};
  const own =
    l.leadTimeDays != null
      ? `<span title="${l.leadTimeSource === "item" ? "Lead time set by Allied on this item" : l.leadTimeSetByAllied ? "Lead time set by Allied" : `Median measured across ${l.leadTimeOrders} matched orders`}">${l.leadTimeDays}d lead</span>`
      : "";
  if (!("leadTimeDaysUsed" in r)) return own;
  // 1.13: a line under another supplier rebuilt on that supplier's own lead.
  const sf = r.suggestionFor;
  if (sf?.basis === "rebuilt") {
    const usual = `${sf.usualSupplierName ?? "the usual supplier"} it would be ${qty(sf.usualQty ?? 0)}`;
    if (r.leadStockBasis === "window")
      return `<span title="${esc(`Your minimum of ${qty(l.minLevel ?? r.minLevel ?? 0)} comes to ${qty(r.leadStock ?? 0)} at this supplier's ${sf.leadDays}-day lead time, and that sets the lead-time stock. With ${usual}.`)}">min at this supplier's ${sf.leadDays}d lead: ${qty(r.leadStock ?? 0)}</span>`;
    return `<span title="${esc(`The suggested quantity is built on this supplier's own lead time. With ${usual}.`)}">built on this supplier's ${sf.leadDays}d lead</span>`;
  }
  const picked = !!r.leadTimeUsedFor && l.supplierUid !== "none" && r.leadTimeUsedFor !== l.supplierName;
  const mine = () => (l.leadTimeDays != null ? `this supplier ${own}` : '<span class="muted">this supplier\'s lead unknown</span>');
  if (r.leadStockBasis === "manual") return picked ? mine() : own;
  if (r.leadStockBasis === "window") {
    const days = r.minLeadTimeDays;
    if (days == null || (!picked && Number(days) === Number(l.leadTimeDays))) return own;
    const owner = leadOwner(r, days);
    const from = `<span title="Your minimum sets the lead-time stock; it was set from ${esc(owner ? `${owner} ` : "a ")}${days}-day lead time">min from ${esc(owner ? `${owner} ` : "")}${days}d lead</span>`;
    return `${from} · ${picked ? mine() : own || '<span class="muted">lead unknown</span>'}`;
  }
  if (!picked) return own;
  // Why a pick still carries the item's own suggestion: before 1.13 always
  // ("whichever supplier"); from 1.13 only for an unknown or the same lead.
  const because =
    sf?.basis === "no_lead"
      ? ", because no lead time is known for this supplier"
      : sf?.basis === "same_lead"
        ? "; this supplier's lead time is the same"
        : sf
          ? ""
          : ", whichever supplier it is ordered from";
  if (r.leadTimeUsedSource === "item") {
    // Before 1.12 the item's lead was every line's, so the line's own bit said it.
    if (!("leadTimeSource" in l)) return own;
    return `<span title="The suggested quantity is built on the lead time set on this item${because}">built on this item's own ${r.leadTimeDaysUsed}d lead</span> · ${mine()}`;
  }
  const who = esc(r.leadTimeUsedFor);
  const used =
    r.leadTimeDaysUsed != null
      ? `<span title="The suggested quantity is built on ${who}'s lead time, the item's usual supplier${because}">built on ${who}'s ${r.leadTimeDaysUsed}d lead</span>`
      : `<span title="No lead time is known for ${who}, the item's usual supplier, so the quantity adds no lead-time stock">no lead time for ${who}</span>`;
  return `${used} · ${mine()}`;
}

/** Expand/collapse, inline quantity edits, removals and the compare drawer. */
function wireCartCards() {
  main.querySelectorAll("[data-toggle]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const uid = btn.dataset.toggle;
      if (cartOpen.has(uid)) cartOpen.delete(uid);
      else cartOpen.add(uid);
      drawCart();
    }),
  );

  main.querySelectorAll("tr[data-item]").forEach((tr) => {
    const itemUid = tr.dataset.item;
    const supplierUid = tr.dataset.supplier;

    const qtyInput = tr.querySelector(".cart-qty");
    if (qtyInput) wireCartQtyInput(qtyInput, itemUid, supplierUid, tr.dataset.state);

    const remove = tr.querySelector(".cart-remove");
    if (remove)
      remove.addEventListener("click", async () => {
        // A split loses just this part. Anything else leaves the order whole:
        // striking only the line in view would move the item to its next
        // supplier rather than take it off.
        const line = cartLine(itemUid, supplierUid);
        if (tr.dataset.state === "split" && (line?.supplierCount ?? 1) > 1) {
          await saveCartLine({ itemUid, supplierUid, state: "removed" });
          return;
        }
        try {
          await fetchJson("/api/insights/cart/take-off", {
            method: "POST",
            body: JSON.stringify({ itemUid }),
          });
          await reloadOrderList();
        } catch (err) {
          alert(err.message);
        }
      });

    const compare = tr.querySelector(".cart-compare");
    if (compare)
      compare.addEventListener("click", () => openCompareFromList(itemUid, supplierUid, compare.dataset.number));
  });
}

/** The compare drawer, opened from a row of either Order list view. */
function openCompareFromList(itemUid, supplierUid, number) {
  // Entering from a duplicate queues the other duplicates too, so a
  // decision made here can roll straight into the next one. An item
  // that is already settled just opens its comparison.
  const line = cartLine(itemUid, supplierUid);
  const undecidedHere =
    line && line.supplierCount > 1 && line.state !== "selected" && line.state !== "split";
  if (!undecidedHere) decisionQueue = [];
  else if (!decisionQueue.includes(itemUid)) {
    decisionQueue = [itemUid, ...buildDecisionQueue().filter((u) => u !== itemUid)];
  }
  openSupplierCompare(itemUid, number);
}

/*
 * A typed order quantity, saved. One function for both Order list views
 * (1.6), so a qty typed in By item is the same request, the same row and the
 * same change-log entry as one typed in By supplier.
 */
function wireCartQtyInput(qtyInput, itemUid, supplierUid, state) {
  // Save on blur rather than per keystroke: Allied are typing a considered
  // number, not searching, and a request per digit would fight them.
  //
  // Only a changed number is saved, and a Chosen or Split line keeps its
  // state. Clicking in and out of the box used to save it as a plain edit,
  // which quietly undid the choice it belonged to.
  qtyInput.addEventListener("blur", async () => {
    // An emptied or unreadable box puts the saved number back rather than
    // saving 0, which would quietly order none. Typing 0 still saves.
    if (qtyInput.value.trim() === "" || qtyInput.validity.badInput) {
      qtyInput.value = qtyInput.defaultValue;
      return;
    }
    const value = Number(qtyInput.value);
    if (!Number.isFinite(value) || value < 0) return;
    if (value === Number(qtyInput.defaultValue)) return;
    const decided = state === "selected" || state === "split";
    await saveCartLine({ itemUid, supplierUid, qty: value, ...(decided ? {} : { state: "edited" }) });
  });
  qtyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") qtyInput.blur();
  });
}

function cartLine(itemUid, supplierUid) {
  for (const g of cartData.suppliers)
    for (const l of g.lines) if (l.itemUid === itemUid && (!supplierUid || l.supplierUid === supplierUid)) return l;
  return null;
}

async function saveCartLine(body) {
  try {
    await fetchJson("/api/insights/cart/line", { method: "POST", body: JSON.stringify(body) });
    await reloadOrderList();
  } catch (err) {
    alert(err.message);
  }
}

/**
 * Every supplier for one item, side by side.
 *
 * This is the decision the brief describes: the same product is often available
 * as a smaller, dearer order from a local warehouse or a larger, cheaper one
 * direct from the factory, and that trade-off can only be judged with lead time,
 * cost, current stock and incoming supply on screen together.
 */
let decisionQueue = [];

function openSupplierCompare(itemUid, number) {
  /*
   * Every supplier on file for the item travels with its line, so the
   * comparison no longer depends on the item sitting in several buckets at
   * once — it is listed under one supplier, and the others are offered here.
   */
  const first = cartLine(itemUid);
  const rows = first?.options ?? [];
  if (!first || !rows.length) {
    // Never leave the drawer showing an item that is no longer on the order.
    closeDrawer();
    return;
  }

  /*
   * Badge a winner only when there is exactly one. Three suppliers all marked
   * "fastest" at one day tells the reader nothing and makes the badge look
   * decorative; where several tie, the numbers speak for themselves.
   */
  const uniqueBest = (values) => {
    const clean = values.filter((v) => v != null && Number.isFinite(v));
    if (clean.length < 2) return null;
    const best = Math.min(...clean);
    return clean.filter((v) => v === best).length === 1 ? best : null;
  };
  const costOf = (o) => o.lastCost ?? first.averageCost ?? null;
  const cheapest = uniqueBest(rows.map(costOf));
  const fastest = uniqueBest(rows.map((o) => o.leadTimeDays));
  const sourceLabel = (o) =>
    o.isPreferred
      ? "Preferred on the item page"
      : o.source === "allied"
        ? "Also recorded on the item page"
        : o.source === "myob"
          ? "MYOB primary supplier"
          : o.source === "picked"
            ? "Chosen here earlier; no longer on file for this item"
            : "Has billed this item most";

  const body = `
    <div class="compare-head">
      <div>
        <h2>${esc(number || first.number || "Item")}</h2>
        <p class="muted">${esc(first.name ?? "")}</p>
      </div>
      <div class="compare-stock">
        <span><strong>${qty(first.freeStock)}</strong> free stock</span>
        <span><strong>${qty(first.incomingQty)}</strong> incoming</span>
        <span><strong>${first.weeklyDemand.toFixed(1)}</strong>/week</span>
        ${first.coverWeeks != null ? `<span><strong>${coverValue(first.coverWeeks)}</strong> ${coverUnitWord(first.coverWeeks)} cover</span>` : ""}
      </div>
    </div>
    ${
      first.conflict && !first.conflict.acknowledged
        ? `<div class="notice warn">${esc(pickReason(first.conflict))}</div>`
        : ""
    }

    <div class="table-wrap">
      <table>
        <thead><tr><th>Supplier</th><th class="num">Unit cost</th><th class="num">Lead time</th>
          <th class="num">Qty</th><th class="num" title="At each supplier's own suggested quantity, built on that supplier's lead time (the same quantity for every supplier before 1.13)">Est cost</th><th></th></tr></thead>
        <tbody>
          ${rows
            .map((o) => {
              const cost = costOf(o) ?? 0;
              const isCheapest = cheapest != null && cost === cheapest;
              const isFastest = fastest != null && o.leadTimeDays === fastest;
              return `<tr>
                <td><strong>${esc(o.supplierName ?? "—")}</strong>
                  ${o.region ? `<span class="chip">${esc(o.region)}</span>` : ""}
                  ${o.isPreferred ? '<span class="badge ok">Preferred</span>' : ""}
                  ${o.inCart ? (o.state === "split" ? '<span class="badge ok">In the split</span>' : '<span class="badge brand">On this order</span>') : ""}
                  <br /><span class="muted">${sourceLabel(o)}</span></td>
                <td class="num">${cost ? price(cost) : "—"} ${isCheapest ? '<span class="badge ok">cheapest</span>' : ""}</td>
                <td class="num">${
                  o.leadTimeDays == null
                    ? '<span class="muted">unknown</span>'
                    : `${o.leadTimeDays} ${o.leadTimeDays === 1 ? "day" : "days"} ${isFastest ? '<span class="badge ok">fastest</span>' : ""}
                       <br /><span class="muted" title="Same-day order/bill pairs are ignored — they record paperwork, not a wait">${esc(
                         leadTimeNote(o),
                       )}${o.leadTimeSameDayExcluded ? `, ${o.leadTimeSameDayExcluded} same-day ignored` : ""}</span>`
                }</td>
                <td class="num"><input class="cmp-qty" type="number" step="any" min="0" value="${o.inCart ? o.qty : 0}"
                     data-supplier="${esc(o.supplierUid)}" aria-label="Quantity from ${esc(o.supplierName ?? "")}" /></td>
                <td class="num">${compareEstCell(o, first, cost)}</td>
                <td><button class="btn small cmp-choose" data-supplier="${esc(o.supplierUid)}" type="button"
                      title="Order the whole quantity from ${esc(o.supplierName ?? "")}">Choose</button></td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>

    <div class="compare-actions">
      <p class="hint">The item is ordered from its preferred supplier unless you choose another here. A choice
      made here is kept even if the preferred supplier changes later — the Order list will point out the
      difference. To buy from more than one on purpose, set the quantities above and record it as a split.</p>
      <!-- Splitting by hand across several boxes is exactly where a quantity
           goes missing or gets counted twice, so the arithmetic is done here
           and shown live rather than left to the person typing. Only the
           supplier the item is on the order from starts with a quantity, so
           a split begins from the real order rather than a double one. -->
      <div class="split-tally" id="split-tally"></div>
      <button class="btn" id="cmp-split" type="button">Record as a deliberate split</button>
    </div>`;

  // Position in the queue, so working through many decisions is one pass
  // rather than open-decide-close repeated dozens of times.
  const pos = decisionQueue.indexOf(itemUid);
  const nav =
    pos >= 0 && decisionQueue.length > 1
      ? `<div class="compare-nav">
           <span class="muted">Decision ${pos + 1} of ${decisionQueue.length}</span>
           <span>
             <button class="btn small" id="cmp-skip" type="button"
               ${pos === decisionQueue.length - 1 ? "disabled" : ""}>Skip for now</button>
           </span>
         </div>`
      : "";

  openDrawer(`Suppliers for ${number || ""}`, nav + body);

  /*
   * Live tally: what was suggested, what has been allocated, and the gap.
   * From 1.13 each line carries its own supplier's suggestion, so on a split
   * the first line's depends on which supplier /cart lists first (N10S16 on
   * the 26 Aug copy, Stage 14 test decisions: Tong Ming's part 4,495, the
   * item's own 9,472). A split compares with the item's own, as By item's
   * Suggested does (groupLinesByItem); one line with its own.
   */
  const itemLines = cartData.suppliers.flatMap((g) => g.lines.filter((l) => l.itemUid === itemUid));
  const suggested =
    itemLines.length > 1 ? (first.rationale?.suggestionFor?.usualQty ?? first.suggestedQty) : first.suggestedQty;
  const tally = () => {
    const el = document.getElementById("split-tally");
    if (!el) return;
    const parts = [...document.querySelectorAll(".cmp-qty")]
      .map((i) => ({ supplierUid: i.dataset.supplier, qty: Number(i.value) || 0 }))
      .filter((p) => p.qty > 0);
    const allocated = parts.reduce((a, p) => a + p.qty, 0);
    const diff = allocated - suggested;
    const state = parts.length < 2 ? "idle" : Math.abs(diff) < 0.001 ? "ok" : "warn";
    el.className = `split-tally is-${state}`;
    el.innerHTML =
      parts.length < 2
        ? `<span class="muted">Set a quantity against at least two suppliers to split.
             Suggested total is <strong>${qty(suggested)}</strong>.</span>`
        : `<span>Suggested <strong>${qty(suggested)}</strong></span>
           <span>Allocated <strong>${qty(allocated)}</strong> across ${parts.length} suppliers</span>
           <span class="split-diff">${
             Math.abs(diff) < 0.001
               ? "adds up exactly"
               : diff > 0
                 ? `<strong>${qty(diff)} more</strong> than suggested`
                 : `<strong>${qty(-diff)} short</strong> of the suggestion`
           }</span>`;
  };
  document.querySelectorAll(".cmp-qty").forEach((i) => {
    i.addEventListener("input", tally);
    i.addEventListener("change", tally);
  });
  tally();

  const skip = document.getElementById("cmp-skip");
  if (skip)
    skip.addEventListener("click", () => {
      // From the live queue, not the one captured when the drawer opened.
      const live = new Set(buildDecisionQueue());
      decisionQueue = decisionQueue.filter((u) => live.has(u) || u === itemUid);
      const next = decisionQueue[decisionQueue.indexOf(itemUid) + 1];
      if (next) openSupplierCompare(next, null);
    });

  /*
   * A refusal from Choose or Split (1.8: a supplier no longer on file for the
   * item, say a pick cleared in another tab that was the only reason it was
   * offered, 400) used to go unanswered with the button left disabled. It
   * now says why and reopens the drawer on the item's current options.
   */
  const refused = async (err) => {
    alert(err.message);
    try {
      await reloadOrderList();
    } catch {
      drawOrderList();
    }
    openSupplierCompare(itemUid, null);
  };

  document.querySelectorAll(".cmp-choose").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await fetchJson("/api/insights/cart/select", {
          method: "POST",
          body: JSON.stringify({ itemUid, supplierUid: b.dataset.supplier }),
        });
      } catch (err) {
        await refused(err);
        return;
      }
      await afterCartDecision(itemUid);
    }),
  );

  document.getElementById("cmp-split").addEventListener("click", async () => {
    const parts = [...document.querySelectorAll(".cmp-qty")]
      .map((i) => ({ supplierUid: i.dataset.supplier, qty: Number(i.value) }))
      .filter((p) => p.qty > 0);
    if (parts.length < 2) {
      alert("A split needs a quantity against at least two suppliers.");
      return;
    }
    const allocated = parts.reduce((a, p) => a + p.qty, 0);
    const diff = allocated - suggested;
    // A mismatch can be deliberate — a minimum order quantity, or topping up
    // beyond the suggestion — so this confirms rather than blocks.
    if (Math.abs(diff) > 0.001) {
      const ok = confirm(
        `This split comes to ${qty(allocated)}, which is ${
          diff > 0 ? `${qty(diff)} more than` : `${qty(-diff)} short of`
        } the suggested ${qty(suggested)}.\n\nRecord it anyway?`,
      );
      if (!ok) return;
    }
    try {
      await fetchJson("/api/insights/cart/split", {
        method: "POST",
        body: JSON.stringify({ itemUid, parts }),
      });
    } catch (err) {
      await refused(err);
      return;
    }
    await afterCartDecision(itemUid);
  });
}

/*
 * Compare's Est cost cell (1.13): each supplier at its own suggested
 * quantity, built on its own lead time (cart.ts supplierSuggestion), with
 * that quantity under the figure. A server before 1.13 sends no
 * suggestedQty, and every supplier is priced at the line's suggestion, as
 * before.
 */
function compareEstCell(o, first, cost) {
  if (o.suggestedQty == null) return money(first.suggestedQty * cost);
  const est = o.suggestedEstCost ?? o.suggestedQty * cost;
  const why =
    o.suggestionBasis === "rebuilt"
      ? "Built on this supplier's own lead time"
      : o.suggestionBasis === "manual"
        ? "Your hand-set minimum doesn't depend on lead time, so this is the item's own suggestion"
        : o.suggestionBasis === "no_lead"
          ? "No lead time is known for this supplier, so this is the item's own suggestion"
          : "The item's own suggestion";
  return `${money(est)}<br /><span class="muted" title="${esc(why)}">for ${qty(o.suggestedQty)} suggested</span>`;
}

/**
 * The undecided items, as a modal.
 *
 * This began as a panel folded into the purchasing page and was too easy to
 * miss — it looked like one more section among the supplier buckets, when it is
 * the thing that has to happen before any order goes out. A modal states that:
 * it interrupts, it is the only thing on screen, and it does not close until
 * dismissed.
 *
 * It also paginates. The first version showed the 40 largest with no way to
 * reach the rest, which quietly hid 172 of 212 decisions.
 */
let decisionPage = 1;
const DECISIONS_PER_PAGE = 25;

function showCartDecisions() {
  decisionPage = 1;
  drawDecisionModal();
}

function decisionRows() {
  const byItem = new Map();
  for (const g of cartData.suppliers)
    for (const l of g.lines) {
      if (l.supplierCount < 2 || l.state === "selected" || l.state === "split") continue;
      const e = byItem.get(l.itemUid) ?? { line: l, value: 0, suppliers: [] };
      e.value += l.qty * (l.lastCost ?? l.averageCost ?? 0);
      e.suppliers.push(g.supplierName);
      byItem.set(l.itemUid, e);
    }
  return [...byItem.entries()].sort((a, b) => b[1].value - a[1].value);
}

function drawDecisionModal() {
  const list = decisionRows();
  decisionQueue = list.map(([uid]) => uid);

  if (!list.length) {
    openModal(
      "Decisions to make",
      '<div class="notice ok">Every item has one supplier or a deliberate split. Nothing can be ordered twice.</div>',
    );
    return;
  }

  const pages = Math.max(1, Math.ceil(list.length / DECISIONS_PER_PAGE));
  decisionPage = Math.min(Math.max(decisionPage, 1), pages);
  const from = (decisionPage - 1) * DECISIONS_PER_PAGE;
  const slice = list.slice(from, from + DECISIONS_PER_PAGE);
  const totalAtStake = list.reduce((a, [, e]) => a + e.value, 0);

  openModal(
    `${qty(list.length)} sourcing decision${list.length === 1 ? "" : "s"}`,
    `<p class="hint">Each of these is available from more than one supplier. Until one is chosen —
     or a split recorded — it can be ordered twice. Ranked by what is at stake, so the costly
     mistakes are settled first. <strong>${money(totalAtStake)}</strong> in total.</p>
     <div class="table-wrap"><table>
       <thead><tr><th>Item</th><th>Available from</th><th class="num">At stake</th><th></th></tr></thead>
       <tbody>
         ${slice
           .map(
             ([uid, e]) => `<tr>
               <td><strong>${esc(e.line.number ?? "—")}</strong><br />
                 <span class="muted">${esc(e.line.name ?? "")}</span></td>
               <td class="muted">${e.suppliers.map((x) => esc(x)).join(" · ")}</td>
               <td class="num">${money(e.value)}</td>
               <td><button class="btn small dec-open" data-item="${esc(uid)}"
                     data-number="${esc(e.line.number ?? "")}" type="button">Compare</button></td>
             </tr>`,
           )
           .join("")}
       </tbody>
     </table></div>
     <div class="modal-pager">
       <button class="btn small" id="dec-prev" type="button" ${decisionPage === 1 ? "disabled" : ""}>Previous</button>
       <span class="muted">${from + 1}–${Math.min(from + DECISIONS_PER_PAGE, list.length)} of ${qty(list.length)}</span>
       <button class="btn small" id="dec-next" type="button" ${decisionPage === pages ? "disabled" : ""}>Next</button>
     </div>`,
  );

  document.querySelectorAll(".dec-open").forEach((b) =>
    b.addEventListener("click", () => {
      closeModal();
      openSupplierCompare(b.dataset.item, b.dataset.number);
    }),
  );
  document.getElementById("dec-prev")?.addEventListener("click", () => {
    decisionPage -= 1;
    drawDecisionModal();
  });
  document.getElementById("dec-next")?.addEventListener("click", () => {
    decisionPage += 1;
    drawDecisionModal();
  });
}

/* ---------- reusable side drawer ---------- */

function openDrawer(title, html) {
  const d = document.getElementById("side-drawer");
  document.getElementById("side-drawer-title").textContent = title;
  document.getElementById("side-drawer-body").innerHTML = html;
  d.hidden = false;
  document.body.classList.add("drawer-open");
  document.getElementById("side-drawer-close").focus();
}

function closeDrawer() {
  const d = document.getElementById("side-drawer");
  if (!d) return;
  d.hidden = true;
  document.body.classList.remove("drawer-open");
}

document.getElementById("side-drawer-close")?.addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeDrawer();
});

/**
 * What has already been decided, and how to take it back.
 *
 * People hesitate over a decision they cannot review or reverse, and choosing a
 * supplier removes the item from other buckets — so without this, the only
 * evidence of the choice is an item that has quietly disappeared from
 * everywhere else.
 */
function cartDecisionsMade(d) {
  if (!d.decisions.length) return "";
  return `
    <section class="panel cart-decided">
      <h2>Decided — ${qty(d.decisions.length)} item${d.decisions.length === 1 ? "" : "s"}</h2>
      <p class="hint">These are settled and will export cleanly. Undo puts an item back
      under its preferred supplier, or the supplier MYOB names if none is set. A quantity you
      typed for a chosen supplier comes with it; a split's separate quantities do not.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Item</th><th>Decision</th><th class="num">Qty</th><th></th></tr></thead>
        <tbody>
          ${d.decisions
            .map(
              (x) => `<tr>
                <td><strong>${esc(x.number ?? "—")}</strong><br />
                  <span class="muted">${esc(x.name ?? "")}</span></td>
                <td>${
                  x.kind === "split"
                    ? `<span class="badge ok">Split</span> ${x.suppliers
                        .map((s) => `${esc(s.supplierName)} <span class="muted">(${qty(s.qty)})</span>`)
                        .join(" + ")}`
                    : `<span class="badge ok">Chosen</span> ${esc(x.suppliers[0]?.supplierName ?? "")}`
                }</td>
                <td class="num">${qty(x.suppliers.reduce((a, s) => a + s.qty, 0))}</td>
                <td><button class="btn small cart-undo" data-item="${esc(x.itemUid)}" type="button">Undo</button></td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table></div>
    </section>`;
}

/**
 * Refresh, then move straight to the next undecided item.
 *
 * Working through 200 sourcing decisions should be one pass, not two hundred
 * rounds of open, decide, close, scroll, find the next one. The drawer only
 * closes when the queue runs out.
 */
async function afterCartDecision(itemUid) {
  // Redrawn before the queue is trimmed: drawing never reads the queue.
  await reloadOrderList();
  const at = decisionQueue.indexOf(itemUid);
  decisionQueue = decisionQueue.filter((u) => u !== itemUid);
  // Not part of a run of decisions (a settled item opened to compare): done.
  if (at < 0) {
    closeDrawer();
    return;
  }
  // Keep only items still waiting for a decision: one may have been settled or
  // taken off while the queue was open.
  const live = new Set(buildDecisionQueue());
  decisionQueue = decisionQueue.filter((u) => live.has(u));

  const next = decisionQueue[at] ?? decisionQueue[0];
  if (next) {
    openSupplierCompare(next, null);
    return;
  }
  // Queue exhausted. Say so plainly rather than just closing, so finishing a
  // run of decisions feels finished.
  closeDrawer();
  if (cartData.unresolvedDuplicates === 0) {
    openModal(
      "All decided",
      `<div class="notice ok">Every sourcing decision is made. The order sheets will export
       with no duplicate warnings.</div>
       <p class="hint">Any of these can still be changed — the Decided list on the purchasing
       page has an Undo against each one.</p>`,
    );
  }
}

/** Undecided items, highest value at stake first. */
function buildDecisionQueue() {
  const byItem = new Map();
  for (const g of cartData.suppliers)
    for (const l of g.lines) {
      if (l.supplierCount < 2 || l.state === "selected" || l.state === "split") continue;
      const v = (byItem.get(l.itemUid) ?? 0) + l.qty * (l.lastCost ?? l.averageCost ?? 0);
      byItem.set(l.itemUid, v);
    }
  return [...byItem.entries()].sort((a, b) => b[1] - a[1]).map(([uid]) => uid);
}

/** Inventory export carries the same filters as the view on screen. */
function inventoryCsvUrl() {
  const p = new URLSearchParams({
    q: invState.q,
    filter: invState.filter,
    region: invState.region,
    sort: invState.sort,
    asAt: windowState.asAt,
    windowMonths: String(windowState.windowMonths),
  });
  if (invState.dir) p.set("dir", invState.dir);
  if (invState.productType) p.set("productType", invState.productType);
  if (invState.productFinish) p.set("productFinish", invState.productFinish);
  if (invState.tag) p.set("tag", invState.tag);
  if (invState.location) p.set("location", invState.location);
  return `/api/insights/items.csv?${p}`;
}

function suppliersCsvUrl() {
  return "/api/insights/suppliers.csv";
}

/* ---------- modal ---------- */

function openModal(title, html) {
  const b = document.getElementById("modal-backdrop");
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").innerHTML = html;
  b.hidden = false;
  document.body.classList.add("modal-open");
  document.getElementById("modal-close").focus();
}

function closeModal() {
  const b = document.getElementById("modal-backdrop");
  if (!b) return;
  b.hidden = true;
  document.body.classList.remove("modal-open");
}

document.getElementById("modal-close")?.addEventListener("click", closeModal);
document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
  // Click the backdrop to dismiss, but not a click inside the dialog itself.
  if (e.target.id === "modal-backdrop") closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeModal();
});

/* ================= Minimum stock review =================
 *
 * Purchasing › Minimum stock review. One rule, stated by Allied: minimum stock
 * = average monthly consumption over a chosen window × the supplier's lead
 * time in months. This page shows the 6, 12 and 18-month answers side by side
 * for every item that moved, and is the only place a minimum is set.
 *
 * Applying is deliberately two-speed. A figure can be clicked onto one item,
 * or one window applied to everything the filters select — so a stainless
 * range goes on 18 months and galvanised on 6 without touching each row.
 * Anything typed in by hand is never overwritten by a sweep.
 *
 * It ignores the shared as-at / window controls above the page: consumption
 * is always measured up to today, and the window choice lives here.
 */

function minStockParams(extra = {}) {
  const p = new URLSearchParams({
    windowMonths: String(minState.window),
    q: minState.q,
    status: minState.status,
    sort: minState.sort,
    page: String(minState.page),
  });
  if (minState.dir) p.set("dir", minState.dir);
  if (minState.productType) p.set("productType", minState.productType);
  if (minState.productFinish) p.set("productFinish", minState.productFinish);
  if (minState.region) p.set("region", minState.region);
  if (minState.tag) p.set("tag", minState.tag);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p;
}

function minStockCsvUrl() {
  return `/api/insights/min-stock.csv?${minStockParams()}`;
}

async function renderMinStockReview() {
  // An item page can send the reader here with its number already searched.
  const query = location.hash.split("?")[1];
  if (query) {
    const p = new URLSearchParams(query);
    if (p.has("q")) Object.assign(minState, { q: p.get("q") ?? "", status: "all", page: 1 });
  }

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Purchasing</h1>
        <p class="page-sub">Minimum stock = average monthly consumption × lead time in months. The applied
        figure is what the Below min tag, the risk score and the order list read — MYOB's minimum is shown for
        reference only. Nothing is written to MYOB.</p>
      </div>
      ${
        // Admins only (1.20): the server gives min-stock.csv to nobody else.
        userCan("admin")
          ? `<div class="head-actions">
        <a class="btn" id="min-export" href="${minStockCsvUrl()}" download
           title="Every item in this view with all three figures">Export this review</a>
      </div>`
          : ""
      }
    </div>
    ${purchasingTabs("minimums")}

    <div class="min-controls">
      <div class="min-window" role="group" aria-label="Consumption window">
        <span class="presets-label">Consumption over the last</span>
        ${MIN_WINDOWS.map(
          (m) => `<button class="chip-btn win ${m === minState.window ? "active" : ""}" data-window="${m}" type="button">${m} months</button>`,
        ).join("")}
        <span class="hint-inline" id="min-window-note"></span>
      </div>
      <div class="toolbar">
        <input type="search" id="min-q" placeholder="Search number, name, supplier…" value="${esc(minState.q)}" />
        <select id="min-region" aria-label="Supplier region">
          <option value="">All regions</option>
          <option value="NZ">Region: NZ</option>
          <option value="Australia">Region: Australia</option>
          <option value="China">Region: China</option>
          <option value="Overseas — other">Region: Overseas — other</option>
          <option value="none">Region: unlabelled</option>
        </select>
        <select id="min-type" aria-label="Product type"><option value="">All product types</option></select>
        <select id="min-finish" aria-label="Product finish"><option value="">All finishes</option></select>
        <select id="min-tag" aria-label="Tag"><option value="">All tags</option></select>
      </div>
    </div>
    <p class="min-status" id="min-status-msg" hidden></p>
    <div id="min-table"><p class="loading">Working out the figures…</p></div>`;

  document.getElementById("min-region").value = minState.region;

  main.querySelectorAll("[data-window]").forEach((b) =>
    b.addEventListener("click", () => {
      minState.window = Number(b.dataset.window);
      minState.page = 1;
      localStorage.setItem("afMinWindow", String(minState.window));
      main.querySelectorAll("[data-window]").forEach((x) =>
        x.classList.toggle("active", Number(x.dataset.window) === minState.window),
      );
      loadMinStockTable();
    }),
  );
  let debounce;
  document.getElementById("min-q").addEventListener("input", (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      minState.q = e.target.value;
      minState.page = 1;
      loadMinStockTable();
    }, 300);
  });
  const wire = (id, key) =>
    document.getElementById(id).addEventListener("change", (e) => {
      minState[key] = e.target.value;
      minState.page = 1;
      loadMinStockTable();
    });
  wire("min-region", "region");

  // Facet menus share the inventory page's values.
  try {
    facetCache = facetCache ?? (await fetchJson("/api/insights/facets"));
    const fill = (id, values, allLabel, prefix, current) => {
      const el = document.getElementById(id);
      el.innerHTML =
        `<option value="">${allLabel}</option>` +
        values.map((v) => `<option value="${esc(v.value)}">${prefix}${esc(v.value)}</option>`).join("");
      el.value = current;
    };
    fill("min-type", facetCache.productType, "All product types", "", minState.productType);
    fill("min-finish", facetCache.productFinish, "All finishes", "", minState.productFinish);
    fill("min-tag", facetCache.tags, facetCache.tags.length ? "All tags" : "No tags yet", "#", minState.tag);
    wire("min-type", "productType");
    wire("min-finish", "productFinish");
    wire("min-tag", "tag");
  } catch (err) {
    console.error("Facet menus failed to load:", err);
  }

  await loadMinStockTable();
}

/** Plain-English description of the rows on screen, for the bulk button and the summary line. */
function minViewLabel() {
  const bits = [];
  if (minState.productFinish) bits.push(minState.productFinish);
  if (minState.productType) bits.push(minState.productType);
  if (minState.tag) bits.push(`#${minState.tag}`);
  if (minState.region) bits.push(minState.region === "none" ? "unlabelled region" : `from ${minState.region}`);
  if (minState.q) bits.push(`matching “${minState.q}”`);
  const status = MIN_STATUS_OPTIONS.find(([v]) => v === minState.status)?.[1];
  if (minState.status !== "all" && status) bits.push(status);
  return bits.length ? bits.join(", ") : "every item that moved";
}

async function loadMinStockTable() {
  const container = document.getElementById("min-table");
  if (!container) return;
  container.innerHTML = '<p class="loading">Working out the figures…</p>';
  const data = await fetchJson(`/api/insights/min-stock?${minStockParams()}`);
  const w = data.windowMonths;
  const s = data.summary;
  const exportLink = document.getElementById("min-export");
  if (exportLink) exportLink.href = minStockCsvUrl();
  const note = document.getElementById("min-window-note");
  if (note)
    note.textContent = `${qty(s.moved)} items moved in the last ${w} months · ${qty(s.unset)} with no minimum yet`;

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const filtered = minState.status !== "all" || minState.q || minState.productType ||
    minState.productFinish || minState.region || minState.tag;

  // One click narrows the list to that state; clicking the lit chip, or
  // "All", widens it again. Counts describe the whole window, not the page.
  const chip = (label, n, status, tone, title) =>
    `<button class="badge ${tone} min-chip ${minState.status === status ? "on" : ""}" type="button"
       data-status="${status}" title="${esc(title)}">${esc(label)} ${qty(n)}</button>`;

  container.innerHTML = `
    <div class="min-summary">
      <span class="presets-label">Show</span>
      ${chip("All", s.moved, "all", "idle", `Every item that was sold or used in the last ${w} months`)}
      ${chip("No minimum yet", s.unset, "unset", s.unset ? "warn" : "idle", "Moved in the window but has no minimum stock level applied")}
      ${chip("Minimum from a window", s.window, "window", "ok", "Minimum was applied from the 6, 12 or 18-month figure")}
      ${chip("Minimum set by hand", s.manual, "manual", "brand", "Minimum was typed in — bulk actions leave these alone")}
      ${chip("Minimum out of date", s.drift, "drift", s.drift ? "warn" : "idle", "Set from a window, and that same window gives a different figure today")}
      ${chip("No lead time", s.noLead, "nolead", s.noLead ? "warn" : "idle", "No lead time is known, so no figure can be suggested — type one in on the row")}
      ${s.stale ? chip("Set, but not moving", s.stale, "stale", "fail", `Has a minimum, but nothing was sold or used in the last ${w} months — worth clearing`) : ""}
    </div>

    <div class="min-bulk">
      <button class="btn primary" id="min-apply-all" type="button" ${data.applicable ? "" : "disabled"}
              title="Applies the ${w}-month figure to every item in this view. Figures set by hand are left alone.">
        Apply the ${w}-month minimum to ${filtered ? `these ${qty(data.applicable)}` : `all ${qty(data.applicable)}`} items
      </button>
      <span class="muted">${filtered ? esc(minViewLabel()) : "every item that moved"} · figures set by hand are never overwritten</span>
      <button class="btn" id="min-recalc" type="button" ${s.windowBasedTotal ? "" : "disabled"}
              title="Every minimum set from a window is worked out again with today's consumption, each on the window it was set from">
        Recalculate ${qty(s.windowBasedTotal)} window-based minimums
      </button>
    </div>
    <div class="min-bulk lead-bulk">
      <label for="lead-bulk-days">Lead time</label>
      <input class="cart-qty lead-input" id="lead-bulk-days" type="number" step="1" min="1" max="365" placeholder="days" />
      <button class="btn" id="lead-apply-all" type="button" ${data.total ? "" : "disabled"}
              title="Sets this lead time on every item in this view. It wins over the supplier's figure, and any minimum set from a window is worked out again from it.">
        Set for ${filtered ? `these ${qty(data.total)}` : `all ${qty(data.total)}`} items
      </button>
      <span class="muted">set on each item · wins over the supplier's figure · window-based minimums are re-derived from it</span>
      ${
        data.leadOverridesInView
          ? `<button class="linkish" id="lead-clear-all" type="button"
               title="Removes the item-level lead time from every item in this view, so they use their supplier's figure again">
               back to supplier lead times (${qty(data.leadOverridesInView)})</button>`
          : ""
      }
    </div>
    <div class="table-wrap"><table class="min-table">
      <thead><tr>
        ${minSortTh("number", "Item")}
        <th>Supplier · lead time</th>
        ${minSortTh("burn", `Per month (${w}m)`, "num")}
        ${MIN_WINDOWS.map((m) => minSortTh(m === w ? "suggested" : null, `${m}m`, `num win-col ${m === w ? "win-active" : ""}`, `Suggested minimum from ${m} months of consumption × lead time — click to apply`)).join("")}
        ${minSortTh("applied", "Minimum stock", "num")}
        <th class="num" title="MYOB's own minimum level — reference only, drives nothing">MYOB min</th>
        ${minSortTh("free", "Free stock", "num")}
      </tr></thead>
      <tbody>
        ${
          data.rows.length
            ? data.rows.map((r) => minStockRow(r, w)).join("")
            : `<tr><td colspan="9" class="muted">${
                minState.status === "stale"
                  ? "Every item with a minimum moved in this window."
                  : "Nothing matches this view."
              } ${filtered ? '<button class="linkish" id="min-empty-clear">Clear filters</button>' : ""}</td></tr>`
        }
      </tbody>
    </table></div>
    <div class="pager">
      <button class="btn small" id="min-prev" ${data.page <= 1 ? "disabled" : ""}>&larr; Prev</button>
      <span>Page ${data.page} of ${pages} · ${qty(data.total)} items</span>
      <button class="btn small" id="min-next" ${data.page >= pages ? "disabled" : ""}>Next &rarr;</button>
    </div>`;

  wireMinStockTable(container, data);
}

function minSortTh(sortKey, label, cls = "", title = "") {
  if (!sortKey) return `<th class="${cls}" title="${esc(title)}">${label}</th>`;
  const active = minState.sort === sortKey;
  const dir = minState.dir || (sortKey === "number" ? "asc" : "desc");
  return `<th class="sortable ${cls} ${active ? "active" : ""}" data-sort="${sortKey}"
             title="${esc(title || "Click to sort")}">${label}${active ? (dir === "asc" ? " ▲" : " ▼") : ""}</th>`;
}

function minStockRow(r, w) {
  const a = r.applied;
  /*
   * Lead time is editable here, in days. The input shows the figure in force
   * and where it came from; typing writes an item-level figure that wins over
   * the supplier's, and × takes it back to the supplier's. Any window-based
   * minimum on the row is re-derived in the same action, because the minimum
   * is this number × consumption.
   */
  const leadSource =
    r.leadTimeSource === "item"
      ? `<span class="badge brand" title="Set by Allied on this item${r.leadTimeSupplierDays != null ? ` (supplier: ${qty(r.leadTimeSupplierDays)}d)` : r.leadTimeMeasuredDays != null ? ` (measured: ${qty(r.leadTimeMeasuredDays)}d)` : ""}">on item</span>`
      : r.leadTimeSource === "supplier"
        ? '<span class="badge ok" title="Set by Allied on the supplier, on the Suppliers page">supplier</span>'
        : r.leadTimeSource === "measured"
          ? `<span class="badge idle" title="Median of ${r.leadTimeOrders} matched orders for this supplier">measured</span>`
          : `<span class="badge warn" title="No purchase order has been matched to a bill for this supplier, and Allied have not set a lead time. Type one here, or set it for the whole supplier on the Suppliers page.">none</span>`;
  const lead = `
    <span class="lead-edit">
      <input class="cart-qty lead-input" type="number" step="1" min="1" max="365"
             value="${r.leadTimeDays != null ? qty(Math.round(r.leadTimeDays)).replace(/,/g, "") : ""}"
             placeholder="days" aria-label="Lead time in days for ${esc(r.number ?? "")}" />
      <span class="muted" title="${r.leadTimeDays != null ? `${qty(r.leadTimeDays)} days ÷ 30.44 (the average month) = ${(r.leadTimeDays / 30.4375).toFixed(4)} months` : ""}">d${r.leadTimeDays != null ? ` · ${(r.leadTimeDays / 30.4375).toFixed(2)} mo` : ""}</span>
      ${r.leadTimeSource === "item" ? '<button class="tag-x lead-clear" type="button" title="Back to the supplier\'s lead time">×</button>' : ""}
    </span>
    <br />${leadSource}`;

  /*
   * The tooltip carries the exact working. The figures on screen are rounded
   * for display — 16,801 a month, 2.73 months — and multiplying those gives a
   * number a few dozen off the real product of 16,800.92 × 2.7269, which then
   * rounds up. Anyone checking the arithmetic should be able to see that.
   */
  const working = (m) => {
    const burn = r.burn[m];
    if (burn == null || r.leadTimeDays == null) return "";
    const months = r.leadTimeDays / 30.4375;
    const two = (x) => x.toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${two(burn)} a month × ${months.toFixed(4)} months (${qty(r.leadTimeDays)} days ÷ 30.44) = ${two(burn * months)}, rounded up`;
  };
  const figure = (m) => {
    const v = r.suggested[m];
    if (v == null)
      return `<td class="num win-col ${m === w ? "win-active" : ""}"><span class="muted">—</span></td>`;
    const isApplied = a?.basis === "window" && a.windowMonths === m && a.level === v;
    return `<td class="num win-col ${m === w ? "win-active" : ""}">
      <button class="min-pick ${isApplied ? "is-applied" : ""}" type="button" data-window="${m}"
              title="${esc(isApplied ? `This is the applied figure. ${working(m)}` : `Apply ${qty(v)} to this item — ${working(m)}`)}"
              ${isApplied ? "disabled" : ""}>${qty(v)}</button>
    </td>`;
  };

  const basis = !a
    ? '<span class="muted">not set</span>'
    : a.basis === "manual"
      ? `<span class="badge brand" title="Typed in on ${dateFmt(a.setAt)} — bulk actions leave it alone">by hand</span>`
      : `<span class="badge ok" title="${a.windowMonths}-month consumption × lead time, set ${dateFmt(a.setAt)}">${a.windowMonths}-month</span>`;
  const drift =
    r.nowForWindow != null
      ? `<button class="badge warn min-pick" type="button" data-window="${a.windowMonths}"
           title="The same ${a.windowMonths}-month rule gives ${qty(r.nowForWindow)} today. Click to apply it.">now ${qty(r.nowForWindow)}</button>`
      : "";

  return `
    <tr data-uid="${esc(r.uid)}" data-number="${esc(r.number ?? "")}">
      <td>
        <a href="#/item/${esc(r.uid)}"><strong>${esc(r.number ?? "—")}</strong></a>
        <br /><span class="muted">${esc((r.name ?? "").slice(0, 60))}${r.productFinish ? ` · ${esc(r.productFinish)}` : ""}</span>
      </td>
      <td>${esc(r.supplierName ?? "—")}<br />${lead}</td>
      <td class="num">${r.burn[w] ? r.burn[w].toFixed(1) : "—"}<br />
        <span class="muted" title="Units consumed in the last ${w} months">${qty(r.consumed[w])} in ${w}m</span></td>
      ${MIN_WINDOWS.map(figure).join("")}
      <td class="num min-applied">
        <input class="cart-qty min-input" type="number" step="1" min="0" value="${a ? a.level : ""}"
               placeholder="—" aria-label="Minimum stock for ${esc(r.number ?? "")}" />
        ${a ? `<button class="tag-x min-clear" type="button" title="Clear the minimum for this item">×</button>` : ""}
        <br />${basis} ${drift}
      </td>
      <td class="num muted">${r.myobMinLevel ? qty(r.myobMinLevel) : "—"}</td>
      <td class="num ${r.belowMin ? "min-below" : ""}" title="${r.belowMin ? "Below the applied minimum" : ""}">${qty(r.freeStock)}</td>
    </tr>`;
}

function wireMinStockTable(container, data) {
  const w = data.windowMonths;
  const msg = document.getElementById("min-status-msg");
  const say = (text, tone = "ok") => {
    if (!msg) return;
    msg.hidden = false;
    msg.className = `min-status ${tone}`;
    msg.textContent = text;
  };
  const fail = (err) => say(err.message ?? String(err), "fail");

  container.querySelectorAll(".min-chip").forEach((b) =>
    b.addEventListener("click", () => {
      minState.status = minState.status === b.dataset.status ? "all" : b.dataset.status;
      minState.page = 1;
      loadMinStockTable();
    }),
  );
  container.querySelector("#min-empty-clear")?.addEventListener("click", () => {
    Object.assign(minState, { q: "", productType: "", productFinish: "", region: "", tag: "", status: "all", page: 1 });
    renderMinStockReview();
  });

  container.querySelectorAll("th.sortable").forEach((h) =>
    h.addEventListener("click", () => {
      const key = h.dataset.sort;
      if (minState.sort === key) minState.dir = (minState.dir || data.dir) === "desc" ? "asc" : "desc";
      else {
        minState.sort = key;
        minState.dir = "";
      }
      minState.page = 1;
      loadMinStockTable();
    }),
  );
  container.querySelector("#min-prev")?.addEventListener("click", () => {
    minState.page -= 1;
    loadMinStockTable();
  });
  container.querySelector("#min-next")?.addEventListener("click", () => {
    minState.page += 1;
    loadMinStockTable();
  });

  // One item: click a window's figure, type a number, or clear it.
  container.querySelectorAll("tr[data-uid]").forEach((tr) => {
    const uid = tr.dataset.uid;
    const number = tr.dataset.number;
    tr.querySelectorAll(".min-pick").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const out = await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}`, {
            method: "POST",
            body: JSON.stringify({ windowMonths: Number(b.dataset.window) }),
          });
          say(`${number}: minimum set to ${qty(out.minLevel)} from ${b.dataset.window} months of consumption.`);
          await loadMinStockTable();
        } catch (err) {
          b.disabled = false;
          fail(err);
        }
      }),
    );
    const input = tr.querySelector(".min-input");
    input?.addEventListener("change", async () => {
      const v = input.value.trim();
      try {
        if (v === "") {
          if (!tr.querySelector(".min-clear")) return;
          await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}`, { method: "DELETE" });
          say(`${number}: minimum cleared.`);
        } else {
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0) throw new Error("Enter a whole number of zero or more.");
          await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}`, {
            method: "POST",
            body: JSON.stringify({ minLevel: Math.round(n) }),
          });
          say(`${number}: minimum set to ${qty(Math.round(n))} by hand. Bulk actions will leave it alone.`);
        }
        await loadMinStockTable();
      } catch (err) {
        fail(err);
      }
    });
    tr.querySelector(".min-clear")?.addEventListener("click", async () => {
      try {
        await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}`, { method: "DELETE" });
        say(`${number}: minimum cleared.`);
        await loadMinStockTable();
      } catch (err) {
        fail(err);
      }
    });

    // Lead time on this item. A blank on an item-level figure clears it.
    const refreshed = (n) => (n ? ` ${qty(n)} window-based minimum${n === 1 ? "" : "s"} re-derived.` : "");
    const leadInput = tr.querySelector(".lead-input");
    leadInput?.addEventListener("change", async () => {
      const v = leadInput.value.trim();
      try {
        if (v === "") {
          if (!tr.querySelector(".lead-clear")) return;
          const out = await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}/lead-time`, { method: "DELETE" });
          say(`${number}: back to the supplier's lead time.${refreshed(out.minimumsRefreshed)}`);
        } else {
          const d = Number(v);
          if (!Number.isFinite(d) || d < 1 || d > 365) throw new Error("Lead time must be between 1 and 365 days.");
          const out = await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}/lead-time`, {
            method: "POST",
            body: JSON.stringify({ leadTimeDays: Math.round(d) }),
          });
          say(`${number}: lead time set to ${qty(out.leadTimeDays)} days on this item.${refreshed(out.minimumsRefreshed)}`);
        }
        await loadMinStockTable();
      } catch (err) {
        fail(err);
      }
    });
    tr.querySelector(".lead-clear")?.addEventListener("click", async () => {
      try {
        const out = await fetchJson(`/api/insights/min-stock/${encodeURIComponent(uid)}/lead-time`, { method: "DELETE" });
        say(`${number}: back to the supplier's lead time.${refreshed(out.minimumsRefreshed)}`);
        await loadMinStockTable();
      } catch (err) {
        fail(err);
      }
    });
  });

  // Lead time on everything in the view.
  container.querySelector("#lead-apply-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const d = Number(document.getElementById("lead-bulk-days")?.value);
    if (!Number.isFinite(d) || d < 1 || d > 365) {
      fail(new Error("Enter a lead time between 1 and 365 days first."));
      return;
    }
    const n = data.total;
    if (
      !confirm(
        `Set a lead time of ${qty(Math.round(d))} days on ${qty(n)} item${n === 1 ? "" : "s"} — ${minViewLabel()}?\n\n` +
          `It is recorded on each item and wins over the supplier's figure. Minimums set from a window are worked out again from it. MYOB is untouched.`,
      )
    )
      return;
    btn.disabled = true;
    try {
      const body = { ...Object.fromEntries(minStockParams().entries()), leadTimeDays: Math.round(d) };
      const out = await fetchJson("/api/insights/min-stock/lead-time/apply", { method: "POST", body: JSON.stringify(body) });
      say(`Lead time set to ${qty(Math.round(d))} days on ${qty(out.items)} item${out.items === 1 ? "" : "s"}.${refreshedAll(out.minimumsRefreshed)}`);
      await loadMinStockTable();
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });
  container.querySelector("#lead-clear-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const n = data.leadOverridesInView;
    if (!confirm(`Remove the item-level lead time from ${qty(n)} item${n === 1 ? "" : "s"} in this view, so they use their supplier's figure again?`)) return;
    btn.disabled = true;
    try {
      const body = { ...Object.fromEntries(minStockParams().entries()), leadTimeDays: null };
      const out = await fetchJson("/api/insights/min-stock/lead-time/apply", { method: "POST", body: JSON.stringify(body) });
      say(`${qty(out.items)} item${out.items === 1 ? "" : "s"} back on their supplier's lead time.${refreshedAll(out.minimumsRefreshed)}`);
      await loadMinStockTable();
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });
  function refreshedAll(n) {
    return n ? ` ${qty(n)} window-based minimum${n === 1 ? "" : "s"} re-derived.` : "";
  }

  // Everything in the view, in one action.
  container.querySelector("#min-apply-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const n = data.applicable;
    if (
      !confirm(
        `Apply the ${w}-month minimum (consumption × lead time) to ${qty(n)} item${n === 1 ? "" : "s"} — ${minViewLabel()}?\n\n` +
          `Minimums already set from another window are replaced. Figures set by hand are left alone. MYOB is untouched.`,
      )
    )
      return;
    btn.disabled = true;
    try {
      const body = Object.fromEntries(minStockParams().entries());
      const out = await fetchJson("/api/insights/min-stock/apply", { method: "POST", body: JSON.stringify(body) });
      say(
        `Applied the ${w}-month minimum to ${qty(out.applied)} item${out.applied === 1 ? "" : "s"}` +
          (out.skippedManual ? ` · left ${qty(out.skippedManual)} set by hand alone` : "") +
          (out.skippedNoFigure ? ` · ${qty(out.skippedNoFigure)} had no lead time` : "") +
          ".",
      );
      await loadMinStockTable();
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });

  container.querySelector("#min-recalc")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (
      !confirm(
        `Recalculate every minimum that was set from a window, using today's consumption on the same window each was set from?\n\n` +
          `Figures set by hand are left alone. Items that no longer move are left as they are and listed under "Set, but not moving".`,
      )
    )
      return;
    btn.disabled = true;
    try {
      const out = await fetchJson("/api/insights/min-stock/recalculate", { method: "POST" });
      say(
        `Recalculated: ${qty(out.updated)} changed, ${qty(out.unchanged)} already current` +
          (out.noFigure ? `, ${qty(out.noFigure)} no longer moving and left as they were` : "") +
          ".",
      );
      await loadMinStockTable();
    } catch (err) {
      btn.disabled = false;
      fail(err);
    }
  });
}
