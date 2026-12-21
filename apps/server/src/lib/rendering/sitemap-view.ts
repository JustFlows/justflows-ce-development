// SPDX-License-Identifier: MIT

import { SITEMAP_VIEW_CSS } from "./sitemap-xsl.js";

/**
 * Path of the script every sitemap loads, so browsers that no longer run XSLT
 * (Chrome since 2026) still show the sitemap as a readable table. Browsers that
 * still run XSLT use `/sitemap.xsl` and never reach the script; crawlers ignore
 * both.
 */
export const SITEMAP_SCRIPT_PATH = "/sitemap.js";

export const SITEMAP_SCRIPT_TYPE = "text/javascript; charset=utf-8";

/**
 * The element that loads {@link SITEMAP_SCRIPT_PATH}, written as the last child
 * of a sitemap's root element. It is an XHTML element, like the `xhtml:link`
 * hreflang links, so it runs in a browser and is an extension element search
 * engines skip.
 */
export const SITEMAP_SCRIPT_ELEMENT = `<script xmlns="http://www.w3.org/1999/xhtml" src="${SITEMAP_SCRIPT_PATH}"></script>`;

/**
 * The script. It reads the sitemap the browser has parsed and puts an XHTML page
 * in its place: the same table as the stylesheet (address, languages, last
 * modified; or the files of an index), with the same styles. Every value goes in
 * as text, and a link keeps only an http(s) URL or a path on this site.
 */
export const SITEMAP_SCRIPT = `(function () {
  "use strict";
  var SM = "http://www.sitemaps.org/schemas/sitemap/0.9";
  var XH = "http://www.w3.org/1999/xhtml";
  var CSS = ${JSON.stringify(SITEMAP_VIEW_CSS)};

  function el(name, className, text) {
    var node = document.createElementNS(XH, name);
    if (className) node.setAttribute("class", className);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function childText(parent, name) {
    for (var node = parent.firstElementChild; node; node = node.nextElementSibling) {
      if (node.namespaceURI === SM && node.localName === name) return (node.textContent || "").trim();
    }
    return "";
  }

  function safeHref(value) {
    return /^https?:\\/\\//i.test(value) || /^\\/(?![\\/\\\\])/.test(value) ? value : "";
  }

  function link(href, text) {
    var safe = safeHref(href);
    if (!safe) return document.createTextNode(text);
    var a = el("a", "", text);
    a.setAttribute("href", safe);
    return a;
  }

  function day(value) {
    return value.length >= 16 ? value.slice(0, 10) + " " + value.slice(11, 16) : value;
  }

  function row(cells) {
    var tr = el("tr");
    for (var i = 0; i < cells.length; i++) tr.appendChild(cells[i]);
    return tr;
  }

  function cell(className, content) {
    var td = el("td", className);
    if (typeof content === "string") td.textContent = content;
    else if (content) td.appendChild(content);
    return td;
  }

  function render() {
    var root = document.documentElement;
    if (!root || root.namespaceURI !== SM) return;
    var index = root.localName === "sitemapindex";
    var items = [];
    for (var node = root.firstElementChild; node; node = node.nextElementSibling) {
      if (node.namespaceURI === SM && node.localName === (index ? "sitemap" : "url")) items.push(node);
    }

    var html = el("html");
    html.setAttribute("lang", "en");
    var head = el("head");
    var viewport = el("meta");
    viewport.setAttribute("name", "viewport");
    viewport.setAttribute("content", "width=device-width, initial-scale=1");
    head.appendChild(viewport);
    var robots = el("meta");
    robots.setAttribute("name", "robots");
    robots.setAttribute("content", "noindex, follow");
    head.appendChild(robots);
    head.appendChild(el("title", "", index ? "XML Sitemap index" : "XML Sitemap"));
    head.appendChild(el("style", "", CSS));
    html.appendChild(head);

    var body = el("body");
    var main = el("main");
    main.appendChild(el("h1", "", index ? "XML Sitemap index" : "XML Sitemap"));
    main.appendChild(el("p", "lead", index
      ? "This index is for search engines. It lists " + items.length + " sitemap files."
      : "This sitemap is for search engines. It lists " + items.length + " addresses."));
    var card = el("div", "card");
    var table = el("table");
    var thead = el("thead");
    var heads = index ? ["#", "Sitemap", "Last modified"] : ["#", "Address", "Languages", "Last modified"];
    var headRow = el("tr");
    for (var h = 0; h < heads.length; h++) headRow.appendChild(el("th", "", heads[h]));
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el("tbody");
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var loc = childText(item, "loc");
      var cells = [cell("n", String(i + 1)), cell("", link(loc, loc))];
      if (!index) {
        var langs = el("td", "langs");
        for (var alt = item.firstElementChild; alt; alt = alt.nextElementSibling) {
          if (alt.namespaceURI === XH && alt.localName === "link" && alt.getAttribute("rel") === "alternate") {
            langs.appendChild(link(alt.getAttribute("href") || "", alt.getAttribute("hreflang") || ""));
          }
        }
        cells.push(langs);
      }
      cells.push(cell("date", day(childText(item, "lastmod"))));
      tbody.appendChild(row(cells));
    }
    table.appendChild(tbody);
    card.appendChild(table);
    main.appendChild(card);
    body.appendChild(main);
    html.appendChild(body);
    document.replaceChild(html, root);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
`;
