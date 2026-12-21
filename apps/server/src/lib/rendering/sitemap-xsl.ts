// SPDX-License-Identifier: MIT

/**
 * Path of the stylesheet every sitemap names in its `xml-stylesheet`
 * instruction. Crawlers ignore it; a browser uses it to show the sitemap as a
 * readable table instead of running text (the `xhtml:link` hreflang elements
 * stop the browser's own XML tree view).
 */
export const SITEMAP_XSL_PATH = "/sitemap.xsl";

/** Content type browsers accept for an XSLT stylesheet. */
export const SITEMAP_XSL_TYPE = "text/xsl; charset=utf-8";

/** The processing instruction that links {@link SITEMAP_XSL_PATH}. */
export const SITEMAP_XSL_INSTRUCTION = `<?xml-stylesheet type="text/xsl" href="${SITEMAP_XSL_PATH}"?>\n`;

/**
 * Styles of the readable sitemap, shared by the stylesheet and the script view
 * (`sitemap-view.ts`) so both look the same: light and dark from the visitor's
 * system setting, no fonts or images.
 */
export const SITEMAP_VIEW_CSS = `:root { color-scheme: light dark; --bg: #f7f8fa; --card: #fff; --text: #1b1f27; --muted: #5d6573; --line: #e3e6eb; --accent: #4f46e5; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d0f13; --card: #15181e; --text: #e8eaf0; --muted: #a7aebc; --line: #262b34; --accent: #8e90fa; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 32px 20px 48px; }
h1 { margin: 0 0 4px; font-size: 22px; }
p.lead { margin: 0 0 20px; color: var(--muted); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 10px 14px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 600; white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
td.n { color: var(--muted); width: 1%; white-space: nowrap; text-align: right; }
td.date { white-space: nowrap; color: var(--muted); width: 1%; }
a { color: var(--accent); text-decoration: none; word-break: break-all; }
a:hover { text-decoration: underline; }
.langs a { display: inline-block; margin: 0 6px 2px 0; padding: 0 6px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; word-break: normal; }`;

/**
 * XSLT 1.0 for a sitemap index and a urlset. Same-origin and self-contained:
 * inline styles only (the default policy allows them), no scripts, no fonts,
 * light and dark from the visitor's system setting.
 */
export const SITEMAP_XSL = `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
  xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml"
  exclude-result-prefixes="s xhtml">
  <xsl:output method="html" encoding="UTF-8" indent="yes" doctype-system="about:legacy-compat"/>

  <xsl:template match="/">
    <html lang="en">
      <head>
        <meta charset="utf-8"/>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>
        <meta name="robots" content="noindex, follow"/>
        <title>XML Sitemap</title>
        <style>
${SITEMAP_VIEW_CSS}
        </style>
      </head>
      <body>
        <main>
          <xsl:choose>
            <xsl:when test="s:sitemapindex">
              <h1>XML Sitemap index</h1>
              <p class="lead">This index is for search engines. It lists <xsl:value-of select="count(s:sitemapindex/s:sitemap)"/> sitemap files.</p>
              <div class="card">
                <table>
                  <thead><tr><th>#</th><th>Sitemap</th><th>Last modified</th></tr></thead>
                  <tbody>
                    <xsl:for-each select="s:sitemapindex/s:sitemap">
                      <tr>
                        <td class="n"><xsl:value-of select="position()"/></td>
                        <td><a href="{s:loc}"><xsl:value-of select="s:loc"/></a></td>
                        <td class="date"><xsl:call-template name="date"><xsl:with-param name="value" select="s:lastmod"/></xsl:call-template></td>
                      </tr>
                    </xsl:for-each>
                  </tbody>
                </table>
              </div>
            </xsl:when>
            <xsl:otherwise>
              <h1>XML Sitemap</h1>
              <p class="lead">This sitemap is for search engines. It lists <xsl:value-of select="count(s:urlset/s:url)"/> addresses.</p>
              <div class="card">
                <table>
                  <thead><tr><th>#</th><th>Address</th><th>Languages</th><th>Last modified</th></tr></thead>
                  <tbody>
                    <xsl:for-each select="s:urlset/s:url">
                      <tr>
                        <td class="n"><xsl:value-of select="position()"/></td>
                        <td><a href="{s:loc}"><xsl:value-of select="s:loc"/></a></td>
                        <td class="langs">
                          <xsl:for-each select="xhtml:link[@rel='alternate']">
                            <a href="{@href}"><xsl:value-of select="@hreflang"/></a>
                          </xsl:for-each>
                        </td>
                        <td class="date"><xsl:call-template name="date"><xsl:with-param name="value" select="s:lastmod"/></xsl:call-template></td>
                      </tr>
                    </xsl:for-each>
                  </tbody>
                </table>
              </div>
            </xsl:otherwise>
          </xsl:choose>
        </main>
      </body>
    </html>
  </xsl:template>

  <!-- 2026-12-02T15:43:36.000Z becomes 2026-12-02 15:43 (UTC as stored). -->
  <xsl:template name="date">
    <xsl:param name="value"/>
    <xsl:choose>
      <xsl:when test="string-length($value) &gt;= 16"><xsl:value-of select="concat(substring($value, 1, 10), ' ', substring($value, 12, 5))"/></xsl:when>
      <xsl:otherwise><xsl:value-of select="$value"/></xsl:otherwise>
    </xsl:choose>
  </xsl:template>
</xsl:stylesheet>
`;
