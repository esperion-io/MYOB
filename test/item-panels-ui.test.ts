/**
 * The item page's panels (1.24, Allied's feedback of 9 Dec 2026), in the
 * browser: Purchase history at the top of the right-hand column when the item
 * has bills, a minimise button on every panel, Minimise all / Expand all,
 * remembered per person in the browser (public/item-panels.js), and how
 * dashboard.js uses them. Nothing here changes a figure.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore: a plain browser module, with no types
import * as P from "../public/item-panels.js";

const ROOT = join(import.meta.dirname, "..");
const dashboard = readFileSync(join(ROOT, "public/dashboard.js"), "utf8");
const css = readFileSync(join(ROOT, "public/dashboard.css"), "utf8");
const panelsSrc = readFileSync(join(ROOT, "public/item-panels.js"), "utf8");

const fnBody = (name: string) => {
  const at = dashboard.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(at >= 0, name);
  const next = dashboard.slice(at + 10).search(/\n(?:async )?function |\n\/\* -{5,}/);
  return dashboard.slice(at, next < 0 ? undefined : at + 10 + next);
};

/* ---------- item-panels.js ---------- */

test("the module touches no page, storage, clock or network", () => {
  const code = panelsSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\b(document|window|localStorage|sessionStorage|fetch|Date)\b/);
});

test("every panel that can be minimised is one the item page draws, once per id", () => {
  assert.equal(new Set(P.ITEM_PANELS).size, P.ITEM_PANELS.length, "no id twice");
  for (const id of P.ITEM_PANELS) {
    assert.match(dashboard, new RegExp(`<section class="panel" id="${id}"`), `${id} is drawn`);
  }
  // The panels kept for a server before 1.21 have no id and no button; a test pins their markup.
  assert.match(dashboard, /<section class="panel">\n\s+<h2>Recent movements/);
});

test("remembered per person: the next person on a shared PC starts with every panel open", () => {
  assert.equal(P.minimisedStoreName("u1"), "afItemPanelsMin.u1");
  assert.notEqual(P.minimisedStoreName("u1"), P.minimisedStoreName("u2"));
  assert.equal(P.minimisedStoreName(null), "afItemPanelsMin.");
  assert.match(P.minimisedStoreName("u1"), /^af/, "the browser's other remembered settings start af");
});

test("an unreadable remembered list counts as nothing minimised, never as an error", () => {
  for (const text of [null, undefined, "", "not json", "{", "{}", "42", '"item-risk"', "null"]) {
    assert.deepEqual([...P.readMinimised(text)], [], String(text));
  }
  assert.deepEqual([...P.readMinimised('["item-risk","nope",3,"item-tags"]')], ["item-risk", "item-tags"], "only known panels");
});

test("one panel at a time, or all of them", () => {
  const none = P.readMinimised(null);
  const one = P.withPanel(none, "item-risk", true);
  assert.deepEqual([...one], ["item-risk"]);
  assert.deepEqual([...none], [], "the list it was given is left alone");
  assert.deepEqual([...P.withPanel(one, "item-risk", false)], []);
  assert.deepEqual([...P.withPanel(one, "not-a-panel", true)], ["item-risk"], "an unknown id is never remembered");
  assert.deepEqual([...P.everyPanel(true)], [...P.ITEM_PANELS], "Minimise all: every panel, including ones this item doesn't have");
  assert.deepEqual([...P.everyPanel(false)], [], "Expand all: none");
});

test("the list is kept in page order, and nothing to keep means forget it", () => {
  const ids = new Set(["item-kit", "item-locations", "item-risk"]);
  assert.equal(P.minimisedText(ids), '["item-locations","item-risk","item-kit"]');
  assert.equal(P.minimisedText(new Set()), null);
  assert.deepEqual([...P.readMinimised(P.minimisedText(P.everyPanel(true)))], [...P.ITEM_PANELS], "round trip");
});

test("Purchase history leads the right-hand column only when the item has bills", () => {
  assert.equal(P.purchasesOnTop([{ date: "2026-10-27", qty: 20200 }]), true);
  assert.equal(P.purchasesOnTop([]), false, "a kit Allied build: no empty panel at the top");
  assert.equal(P.purchasesOnTop(undefined), false);
  assert.equal(P.purchasesOnTop(null), false);
});

test("the button says what it will do, naming the panel", () => {
  assert.equal(P.minimiseButtonLabel("Why this risk score", false), "Minimise Why this risk score");
  assert.equal(P.minimiseButtonLabel("Why this risk score", true), "Expand Why this risk score");
  assert.equal(P.minimiseButtonLabel("  ", false), "Minimise this panel");
});

/* ---------- how dashboard.js uses them ---------- */

test("Purchase history is drawn once: top of the right-hand column with bills, foot of the left without", () => {
  const item = fnBody("renderItem");
  assert.doesNotMatch(item, /<h2>Purchase history<\/h2>/, "drawn by its own function");
  assert.match(item, /\$\{purchasesOnTop\(d\.purchases\) \? "" : purchaseHistoryPanelHtml\(d\)\}\n\s*<\/div>\n\n\s*<div>\n\s*\$\{purchasesOnTop\(d\.purchases\) \? purchaseHistoryPanelHtml\(d\) : ""\}\n\n\s*\$\{outlookPanelHtml\(i, d\)\}/,
    "the left column ends with it when there are no bills; the right column opens with it, Stock outlook straight under");
  const panel = fnBody("purchaseHistoryPanelHtml");
  assert.match(panel, /<section class="panel" id="item-purchases">\n\s*<h2>Purchase history<\/h2>/);
  assert.match(panel, /No bills for this item in the synced window\./, "the empty state as before");
  assert.match(panel, /<th>Date<\/th><th>Supplier<\/th><th class="num">Qty<\/th><th class="num">Unit cost<\/th>/, "the same columns as before");
});

test("Minimise all and Expand all at the top of the item page, never printed", () => {
  const item = fnBody("renderItem");
  assert.match(item, /<p class="crumbs"><a href="#\/inventory">&larr; Inventory<\/a><\/p>\n\s*<div class="item-panels-all no-print">/);
  assert.match(item, /id="item-panels-min"[^>]*>Minimise all<\/button>/);
  assert.match(item, /id="item-panels-open"[^>]*>Expand all<\/button>/);
  assert.match(item, /wireItemPanels\(\);\n\s*wireUsedInLevels\(\);/, "wired after the page is drawn, before the panels that load later");
  const wire = fnBody("wireItemPanels");
  assert.match(wire, /rememberMinimised\(everyPanel\(minimised\)\)/, "both buttons are remembered");
  assert.match(wire, /\["item-panels-min", true\],\n\s*\["item-panels-open", false\],/);
});

test("minimised is a class on the panel, so panels that redraw themselves stay minimised", () => {
  const wire = fnBody("wireItemPanels") + fnBody("setPanelMinimised") + fnBody("syncMinimiseButton");
  assert.match(wire, /section\.classList\.toggle\("is-min", minimised\)/);
  assert.doesNotMatch(wire, /\.hidden\b|removeAttribute\("hidden"\)|setAttribute\("hidden"/, "never `hidden`: the Kit panel and Used in's switch use it");
  assert.match(wire, /new MutationObserver\(\(\) => syncMinimiseButton\(section\)\)\.observe\(section, \{ childList: true \}\)/,
    "the stock trail and Suppliers replace their heading; the button comes back");
  // The loaders that do that are left as they were: no new helper inside them (a test runs loadItemSuppliers in a sandbox).
  for (const loader of ["loadItemSuppliers", "loadItemLedger"]) assert.doesNotMatch(fnBody(loader), /MinimiseButton|is-min|item-panels/, loader);
  assert.match(fnBody("syncMinimiseButton"), /btn\.className = "panel-min-btn no-print";/, "never printed");
  // Beside the heading, not in it: a screen reader names the heading once, and the guides find a panel by its heading's words.
  assert.match(fnBody("syncMinimiseButton"), /let btn = section\.querySelector\(":scope > \.panel-min-btn"\);/);
  assert.match(fnBody("syncMinimiseButton"), /head\.after\(btn\);/);
  assert.doesNotMatch(fnBody("syncMinimiseButton"), /head\.(append|prepend|appendChild|insertBefore)\(/);
  assert.match(fnBody("syncMinimiseButton"), /btn\.setAttribute\("aria-expanded", String\(!minimised\)\);/);
  assert.match(fnBody("syncMinimiseButton"), /btn\.type = "button";/);
});

test("clicking a link, field or other button in a heading never minimises the panel", () => {
  const wire = fnBody("wireItemPanels");
  assert.match(wire, /if \(btn \? btn\.parentElement !== section : !head \|\| head\.parentElement !== section\) return;/,
    "its own button or its own heading, not a heading inside it");
  assert.match(wire, /if \(!btn && e\.target\.closest\("a, input, select, textarea, label, button"\)\) return;/);
});

test("remembered per person, read afresh on each click, through the storage helpers", () => {
  assert.match(fnBody("minimisedPanels"), /readMinimised\(readStored\(minimisedStoreName\(session\?\.user\?\.id\)\)\)/);
  const keep = fnBody("rememberMinimised");
  assert.match(keep, /if \(text == null\) forgetStored\(name\);\n\s*else writeStored\(name, text\);/);
  assert.match(fnBody("wireItemPanels"), /rememberMinimised\(withPanel\(minimisedPanels\(\), section\.id, minimised\)\)/);
});

test("a jump to a minimised panel opens it, for this visit only", () => {
  const item = fnBody("renderItem");
  assert.match(item, /if \(target\?\.classList\.contains\("is-min"\)\) setPanelMinimised\(target, false\);\n\s*scrollIntoViewSafely\(target\);/);
  const handler = item.slice(item.indexOf('main.querySelectorAll("[data-scroll-to]")'), item.indexOf("wireItemPanels();"));
  assert.ok(handler.length > 0, "the jump handler is found");
  assert.doesNotMatch(handler, /rememberMinimised|writeStored|forgetStored/, "a jump never changes what is remembered");
});

test("the styles: hidden on screen only, never by setting display on the panel itself", () => {
  assert.match(css, /@media screen \{\n\s*\.panel\.is-min > :not\(h2, \.panel-min-btn\) \{ display: none; \}/, "a printed page shows every panel; the button stays to open it again");
  assert.doesNotMatch(css, /\.panel\.is-min\s*\{/, "the panel keeps its own display, so a hidden Kit panel stays hidden");
  assert.doesNotMatch(css, /\.panel(\.can-min)?\s*\{[^}]*display/, "no display on .panel");
  assert.doesNotMatch(css, /\.panel\.can-min > h2 \{[^}]*display/, "the heading stays a block, so a badge wraps as before");
  assert.match(css, /\.panel-min-btn \{\n\s*position: absolute;/);
  assert.match(css, /\.panel\.can-min \{ position: relative; \}/);
});

test("the item page's panels each have their own id", () => {
  const item = fnBody("renderItem");
  for (const id of ["item-demand", "item-suggestion", "item-risk"]) assert.match(item, new RegExp(`<section class="panel" id="${id}">`), id);
  for (const h of ["Demand —", "Purchasing suggestion", "Why this risk score"]) {
    assert.doesNotMatch(item, new RegExp(`<section class="panel">\\s*<h2>${h}`), `${h} has an id`);
  }
});
