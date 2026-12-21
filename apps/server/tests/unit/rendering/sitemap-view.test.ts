// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { SITEMAP_SCRIPT, SITEMAP_SCRIPT_ELEMENT, SITEMAP_SCRIPT_PATH } from "../../../src/lib/rendering/sitemap-view.js";
import { SITEMAP_VIEW_CSS, SITEMAP_XSL } from "../../../src/lib/rendering/sitemap-xsl.js";

const SM = "http://www.sitemaps.org/schemas/sitemap/0.9";

/**
 * Run the script on a parsed sitemap, as a browser without XSLT does: the
 * document is the XML, `document` points at it.
 */
function view(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  new Function("document", SITEMAP_SCRIPT)(doc);
  return doc;
}

const urlset = (urls: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${SM}" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n  ${SITEMAP_SCRIPT_ELEMENT}\n</urlset>\n`;

describe("sitemap script view", () => {
  it("is loaded from /sitemap.js by an XHTML script element", () => {
    expect(SITEMAP_SCRIPT_PATH).toBe("/sitemap.js");
    expect(SITEMAP_SCRIPT_ELEMENT).toBe('<script xmlns="http://www.w3.org/1999/xhtml" src="/sitemap.js"></script>');
  });

  it("shows a urlset as a table of addresses, languages and dates, styled like the stylesheet", () => {
    const doc = view(
      urlset(
        `  <url>\n    <loc>https://example.test/p/phone</loc>\n    <lastmod>2026-12-17T08:57:01.000Z</lastmod>\n` +
          `    <xhtml:link rel="alternate" hreflang="en-DE" href="https://example.test/p/phone?country=DE"/>\n` +
          `    <xhtml:link rel="alternate" hreflang="x-default" href="https://example.test/p/phone"/>\n  </url>\n` +
          `  <url>\n    <loc>https://example.test/about</loc>\n  </url>`,
      ),
    );
    expect(doc.documentElement.localName).toBe("html");
    expect(doc.documentElement.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
    expect(doc.querySelector("title")?.textContent).toBe("XML Sitemap");
    expect(doc.querySelector("style")?.textContent).toBe(SITEMAP_VIEW_CSS);
    expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, follow");
    expect(doc.querySelector("p.lead")?.textContent).toBe("This sitemap is for search engines. It lists 2 addresses.");
    expect([...doc.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["#", "Address", "Languages", "Last modified"]);
    const rows = [...doc.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(2);
    const first = rows[0]!.querySelectorAll("td");
    expect(first[0]!.textContent).toBe("1");
    expect(first[1]!.querySelector("a")?.getAttribute("href")).toBe("https://example.test/p/phone");
    expect([...first[2]!.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["en-DE", "https://example.test/p/phone?country=DE"],
      ["x-default", "https://example.test/p/phone"],
    ]);
    expect(first[3]!.textContent).toBe("2026-12-17 08:57");
    expect(rows[1]!.querySelectorAll("td")[3]!.textContent).toBe("");
  });

  it("shows a sitemap index as its list of files", () => {
    const doc = view(
      `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="${SM}">\n  <sitemap>\n    <loc>https://example.test/sitemap-nl.xml</loc>\n    <lastmod>2026-12-02T15:43:36.000Z</lastmod>\n  </sitemap>\n  ${SITEMAP_SCRIPT_ELEMENT}\n</sitemapindex>\n`,
    );
    expect(doc.querySelector("h1")?.textContent).toBe("XML Sitemap index");
    expect(doc.querySelector("p.lead")?.textContent).toBe("This index is for search engines. It lists 1 sitemap files.");
    expect([...doc.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["#", "Sitemap", "Last modified"]);
    expect(doc.querySelector("tbody a")?.getAttribute("href")).toBe("https://example.test/sitemap-nl.xml");
    expect(doc.querySelector("td.date")?.textContent).toBe("2026-12-02 15:43");
  });

  it("puts values in as text and links only http(s) URLs and paths on the site", () => {
    const doc = view(
      urlset(
        `  <url>\n    <loc>javascript:alert(1)</loc>\n    <xhtml:link rel="alternate" hreflang="&lt;b&gt;x" href="//evil.example/"/>\n` +
          `    <xhtml:link rel="alternate" hreflang="nl" href="/nl/over"/>\n  </url>`,
      ),
    );
    const cells = doc.querySelectorAll("tbody td");
    expect(cells[1]!.querySelector("a")).toBeNull();
    expect(cells[1]!.textContent).toBe("javascript:alert(1)");
    expect(cells[2]!.querySelector("b")).toBeNull();
    expect([...cells[2]!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/nl/over"]);
    expect(cells[2]!.textContent).toContain("<b>x");
  });

  it("leaves a document that is not a sitemap alone", () => {
    const doc = new DOMParser().parseFromString('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"/>', "application/xml");
    new Function("document", SITEMAP_SCRIPT)(doc);
    expect(doc.documentElement.localName).toBe("feed");
  });

  it("shares its styles with the stylesheet", () => {
    expect(SITEMAP_XSL).toContain(SITEMAP_VIEW_CSS);
    expect(SITEMAP_VIEW_CSS).not.toMatch(/[<&]|@import|url\(/i);
  });
});
