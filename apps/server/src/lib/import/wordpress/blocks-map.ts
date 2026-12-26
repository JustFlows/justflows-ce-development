// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { DomUtils, ElementType, parseDocument } from "htmlparser2";
import { sanitizeHtmlBlock, sanitizeRichText } from "@justflows/blocks";
import { STYLED_BLOCKS, wpBlockStyle, type PresetColor } from "./block-style-map.js";

/**
 * Turns WordPress post content into a Justflows block document.
 *
 * Block-editor content (`<!-- wp:paragraph -->…<!-- /wp:paragraph -->`) is
 * parsed into its block tree and every core block with a Justflows
 * counterpart becomes that native block. Classic-editor content is split into
 * paragraphs, headings, lists, images and so on, the way WordPress's own
 * `wpautop` reads it. Anything without a counterpart (page-builder
 * shortcodes, third-party blocks) is kept as a sanitised HTML block, so no
 * content is lost, and is counted in `unmapped` for the import report.
 */

type DomDocument = ReturnType<typeof parseDocument>;
type DomNode = DomDocument["children"][number];
type DomElement = Extract<DomNode, { attribs: Record<string, string> }>;

export interface JfBlock {
  id: string;
  type: string;
  version: 1;
  props: Record<string, unknown>;
  children?: JfBlock[];
}

/** Lookups the mapper needs from the import: attachments by WordPress id. */
export interface MapContext {
  /** An attachment's new URL, alt text and caption, by WordPress post id. */
  attachment(id: string): { url: string; alt: string; caption: string } | undefined;
  /** Rewrite one URL to its imported media URL, or return it unchanged. */
  mediaUrl(url: string): string;
  /** A theme colour's value by WordPress slug, when the import has the old theme's palette. */
  presetColor?: PresetColor;
  /**
   * The Justflows menu slug for a navigation block's `justflowsMenu` key (set
   * by the Justflows Export plugin), or null when that menu was not imported.
   * Without it, navigation blocks are kept as HTML like other unknown blocks.
   */
  menuSlug?(key: string): string | null;
}

export interface MapResult {
  blocks: JfBlock[];
  /** Block or shortcode names kept as HTML, with how often each appeared. */
  unmapped: Map<string, number>;
  /** Blocks whose theme colours could not be resolved, so the Justflows theme's colours apply. */
  themeColors: number;
}

/** One parsed block-editor block. `innerContent` holds `null` where each inner block sits. */
export interface GutenbergBlock {
  name: string | null;
  attrs: Record<string, unknown>;
  innerBlocks: GutenbergBlock[];
  innerContent: (string | null)[];
}

const DELIMITER_RE = /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?)\s+(\{[\s\S]*?\}\s+)?(\/)?-->/g;

/** Whether content was written in the block editor. */
export function isBlockContent(content: string): boolean {
  return /<!--\s+wp:[a-z]/.test(content);
}

function attrsOf(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw.trim());
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Parse block-editor content into its block tree, following WordPress's
 * block grammar. HTML between top-level blocks becomes a block with
 * `name: null` (classic content). Unbalanced delimiters are tolerated: an
 * unclosed block ends at the end of its parent.
 */
export function parseGutenberg(content: string): GutenbergBlock[] {
  const root: GutenbergBlock = { name: null, attrs: {}, innerBlocks: [], innerContent: [] };
  const stack: GutenbergBlock[] = [root];
  let cursor = 0;

  const pushHtml = (html: string) => {
    if (!html) return;
    const parent = stack[stack.length - 1]!;
    if (parent === root) {
      if (html.trim()) root.innerBlocks.push({ name: null, attrs: {}, innerBlocks: [], innerContent: [html] });
    } else {
      parent.innerContent.push(html);
    }
  };
  const pushBlock = (block: GutenbergBlock) => {
    const parent = stack[stack.length - 1]!;
    parent.innerBlocks.push(block);
    if (parent !== root) parent.innerContent.push(null);
  };

  for (const match of content.matchAll(DELIMITER_RE)) {
    const [whole, closer, rawName, rawAttrs, selfClosing] = match;
    pushHtml(content.slice(cursor, match.index));
    cursor = match.index + whole.length;
    const name = rawName!.includes("/") ? rawName! : `core/${rawName}`;
    if (closer) {
      const at = stack.map((block) => block.name).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    const block: GutenbergBlock = { name, attrs: attrsOf(rawAttrs), innerBlocks: [], innerContent: [] };
    pushBlock(block);
    if (!selfClosing) stack.push(block);
  }
  pushHtml(content.slice(cursor));
  return root.innerBlocks;
}

/** A block's HTML with its inner blocks' HTML put back in place. */
export function blockHtml(block: GutenbergBlock): string {
  let inner = 0;
  return block.innerContent
    .map((part) => (part === null ? blockHtml(block.innerBlocks[inner++]!) : part))
    .join("");
}

/** Only the block's own markup, without its inner blocks. */
function ownHtml(block: GutenbergBlock): string {
  return block.innerContent.filter((part): part is string => part !== null).join("");
}

function node(type: string, props: Record<string, unknown>, children?: JfBlock[]): JfBlock {
  return { id: randomUUID(), type, version: 1, props, ...(children ? { children } : {}) };
}

function count(unmapped: Map<string, number>, name: string): void {
  unmapped.set(name, (unmapped.get(name) ?? 0) + 1);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function htmlBlock(html: string): JfBlock[] {
  const clean = sanitizeHtmlBlock(html).trim();
  return clean ? [node("core.html", { html: clean })] : [];
}

function text(el: DomNode): string {
  return DomUtils.textContent(el).replace(/\s+/g, " ").trim();
}

function inner(el: DomElement): string {
  return DomUtils.getInnerHTML(el);
}

/** An element node (a tag, script or style). domutils 4 no longer has `isTag`. */
function isTag(n: DomNode): n is DomElement {
  return ElementType.isTag(n);
}

function elementChildren(el: DomElement): DomElement[] {
  return el.children.filter(isTag);
}

function findFirst(el: DomElement, name: string): DomElement | null {
  return DomUtils.findOne((candidate) => candidate.name === name, el.children, true);
}

/** Decode entities in a plain string (titles, term names) through the HTML parser. */
export function decodeText(value: string): string {
  return DomUtils.textContent(parseDocument(value)).trim();
}

function classOf(el: DomElement): string {
  return el.attribs["class"] ?? "";
}

/* ------------------------------ classic HTML ------------------------------ */

const BLOCK_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "figure", "table", "hr",
  "div", "section", "article", "aside", "header", "footer", "nav", "iframe", "video", "audio", "form",
  "dl", "address", "details", "script", "style", "noscript", "jf-gallery", "jf-embed", "jf-shortcode",
]);

/** Hosts WordPress turns into an embed when their URL sits alone on a line. */
const EMBED_HOST_RE =
  /^(?:www\.|m\.)?(?:youtube\.com|youtu\.be|vimeo\.com|twitter\.com|x\.com|instagram\.com|soundcloud\.com|spotify\.com|open\.spotify\.com|tiktok\.com|dailymotion\.com|flickr\.com|ted\.com|reddit\.com|slideshare\.net|mixcloud\.com|wordpress\.tv|tumblr\.com|kickstarter\.com|imgur\.com|scribd\.com|speakerdeck\.com|issuu\.com|pinterest\.com|facebook\.com|bsky\.app)$/i;

function isEmbedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && EMBED_HOST_RE.test(url.hostname);
  } catch {
    return false;
  }
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function shortcodeAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
    attrs[match[1]!.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
}

/**
 * Rewrite the shortcodes WordPress core understands into placeholder elements
 * the HTML walk maps to blocks. `[caption]` becomes a `<figure>`, `[gallery]`
 * and `[embed]` become placeholders; bare embeddable URLs on their own line
 * become embeds. Other shortcodes on a line of their own become
 * `<jf-shortcode>` and are kept as HTML.
 */
export function expandClassicShortcodes(html: string): string {
  return html
    .replace(/\[caption[^\]]*\]([\s\S]*?)\[\/caption\]/gi, (_whole, body: string) => {
      const parts = /^\s*((?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?)([\s\S]*)$/i.exec(body);
      const media = parts ? parts[1]! : body;
      const caption = parts ? parts[2]!.trim() : "";
      return `\n\n<figure>${media}${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>\n\n`;
    })
    .replace(/\[gallery([^\]]*)\]/gi, (_whole, attrs: string) => {
      const parsed = shortcodeAttrs(attrs);
      return `\n\n<jf-gallery data-ids="${escapeAttr(parsed["ids"] ?? parsed["include"] ?? "")}" data-columns="${escapeAttr(parsed["columns"] ?? "")}"></jf-gallery>\n\n`;
    })
    .replace(/\[embed[^\]]*\]([\s\S]*?)\[\/embed\]/gi, (_whole, url: string) => `\n\n<jf-embed data-url="${escapeAttr(url.trim())}"></jf-embed>\n\n`)
    .replace(/^[ \t]*(https?:\/\/[^\s<>"]+)[ \t]*$/gm, (line, url: string) =>
      isEmbedUrl(url) ? `\n\n<jf-embed data-url="${escapeAttr(url)}"></jf-embed>\n\n` : line,
    )
    .replace(/^[ \t]*(\[([a-z][\w-]*)\b[^\]]*\][\s\S]*?\[\/\2\])[ \t]*$/gm, (_line, code: string, name: string) => shortcodePlaceholder(name, code))
    .replace(/^[ \t]*(\[([a-z][\w-]*)\b[^\]]*\])[ \t]*$/gm, (_line, code: string, name: string) => shortcodePlaceholder(name, code));
}

/**
 * A shortcode on a line of its own. Only lowercase names count, so a line
 * such as `[Update] We moved` stays an ordinary paragraph.
 */
function shortcodePlaceholder(name: string, code: string): string {
  return `\n\n<jf-shortcode data-name="${escapeAttr(name)}">${code.replace(/</g, "&lt;")}</jf-shortcode>\n\n`;
}

/** Classic paragraphs: blank lines split paragraphs, single line breaks become `<br>`. */
function paragraphsFromInline(html: string, ctx?: MapContext): JfBlock[] {
  const blocks: JfBlock[] = [];
  for (const chunk of html.split(/\n\s*\n/)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const withBreaks = trimmed.replace(/<br\s*\/?>\s*\n/gi, "<br>").replace(/\n/g, "<br>");
    blocks.push(...paragraphOrImage(withBreaks, ctx));
  }
  return blocks;
}

function paragraphOrImage(html: string, ctx?: MapContext): JfBlock[] {
  const doc = parseDocument(html);
  const meaningful = doc.children.filter((child) => isTag(child) || text(child));
  if (meaningful.length === 1 && isTag(meaningful[0]!)) {
    const only = meaningful[0]!;
    const img = only.name === "img" ? only : only.name === "a" && elementChildren(only).length === 1 && !text(only) ? findFirst(only, "img") : null;
    if (img) return [imageBlock(img, "", ctx)];
  }
  const clean = sanitizeRichText(html).trim();
  return clean ? [node("core.paragraph", { text: clean })] : [];
}

function imageBlock(img: DomElement, caption: string, ctx?: MapContext): JfBlock {
  const id = /wp-image-(\d+)/.exec(classOf(img))?.[1];
  const attachment = id ? ctx?.attachment(id) : undefined;
  const src = ctx ? ctx.mediaUrl(img.attribs["src"] ?? "") : img.attribs["src"] ?? "";
  return node("core.image", {
    src: src || attachment?.url || "",
    alt: img.attribs["alt"] || attachment?.alt || "",
    caption: caption || "",
    width: Number(img.attribs["width"]) || 0,
    height: Number(img.attribs["height"]) || 0,
  });
}

function listBlock(el: DomElement, ctx?: MapContext): JfBlock {
  const ordered = el.name === "ol";
  const items: JfBlock[] = [];
  for (const li of elementChildren(el).filter((child) => child.name === "li")) {
    const nested = elementChildren(li).filter((child) => child.name === "ul" || child.name === "ol");
    for (const list of nested) DomUtils.removeElement(list);
    const own = sanitizeRichText(inner(li)).trim();
    items.push(node("core.list-item", { text: own, checked: false }, nested.length ? nested.map((list) => listBlock(list, ctx)) : undefined));
  }
  const start = Number(el.attribs["start"]);
  return node(
    "core.list",
    {
      listStyle: ordered ? "numbered" : "bullet",
      start: Number.isFinite(start) && start > 0 ? start : 1,
      reversed: "reversed" in el.attribs,
      marker: ordered ? "decimal" : "disc",
      gap: 8,
    },
    items,
  );
}

function quoteBlock(el: DomElement): JfBlock {
  const cite = findFirst(el, "cite");
  const attribution = cite ? text(cite) : "";
  if (cite) DomUtils.removeElement(cite);
  const paragraphs = elementChildren(el).filter((child) => child.name === "p");
  const body = paragraphs.length ? paragraphs.map((p) => inner(p).trim()).filter(Boolean).join("<br><br>") : inner(el).trim();
  return node("core.quote", { text: sanitizeRichText(body).trim(), attribution });
}

function tableBlock(el: DomElement): JfBlock {
  const rows = DomUtils.findAll((candidate) => candidate.name === "tr", el.children).slice(0, 100);
  const header = !!findFirst(el, "thead") || (rows[0] ? elementChildren(rows[0]).every((cell) => cell.name === "th") : false);
  const footer = !!findFirst(el, "tfoot");
  const caption = findFirst(el, "caption") ?? (el.parent && isTag(el.parent as DomNode) ? findFirst(el.parent as DomElement, "figcaption") : null);
  return node("core.table", {
    caption: caption ? text(caption) : "",
    rows: rows.map((row) => elementChildren(row).filter((cell) => cell.name === "td" || cell.name === "th").slice(0, 20).map((cell) => text(cell))),
    header,
    footer,
    striped: true,
    borders: true,
    fixedLayout: false,
    align: "left",
    cellPadding: 12,
  });
}

function codeBlock(el: DomElement): JfBlock {
  const code = findFirst(el, "code");
  const language = /(?:language|lang)-([\w+#-]+)/.exec(`${classOf(el)} ${code ? classOf(code) : ""}`)?.[1] ?? "";
  return node("core.code", { code: DomUtils.textContent(code ?? el).replace(/^\n/, ""), language });
}

function galleryFromIds(ids: string[], columns: number, ctx?: MapContext): JfBlock[] {
  const images = ids
    .map((id) => ctx?.attachment(id.trim()))
    .filter((found): found is { url: string; alt: string; caption: string } => !!found)
    .map((found) => node("core.image", { src: found.url, alt: found.alt, caption: found.caption, width: 0, height: 0 }));
  return galleryRows(images, columns);
}

/** A gallery becomes rows of columns, one image per column. */
function galleryRows(images: JfBlock[], columns: number): JfBlock[] {
  if (!images.length) return [];
  if (images.length === 1) return images;
  const perRow = Math.min(4, images.length, Math.max(2, columns || 3));
  const rows: JfBlock[] = [];
  for (let at = 0; at < images.length; at += perRow) {
    const row = images.slice(at, at + perRow);
    while (row.length < perRow) row.push(node("core.spacer", { height: 0 }));
    rows.push(node("core.columns", { columns: perRow, gap: "md" }, row.map((image) => node("core.column", {}, [image]))));
  }
  return rows.length === 1 ? rows : [node("core.group", {}, rows)];
}

function figureBlocks(el: DomElement, ctx?: MapContext): JfBlock[] {
  const table = findFirst(el, "table");
  if (table) return [tableBlock(table)];
  const images = DomUtils.findAll((candidate) => candidate.name === "img", el.children);
  const figcaption = elementChildren(el).find((child) => child.name === "figcaption");
  if (images.length === 1) {
    return [imageBlock(images[0]!, figcaption ? text(figcaption) : "", ctx)];
  }
  if (images.length > 1) {
    const figures = DomUtils.findAll((candidate) => candidate.name === "figure", el.children);
    const blocks = (figures.length ? figures : images).map((item) => {
      const img = item.name === "img" ? item : findFirst(item, "img");
      const caption = item.name === "figure" ? elementChildren(item).find((child) => child.name === "figcaption") : undefined;
      return img ? imageBlock(img, caption ? text(caption) : "", ctx) : null;
    }).filter((block): block is JfBlock => !!block);
    const columns = Number(/columns-(\d)/.exec(classOf(el))?.[1]) || 3;
    return galleryRows(blocks, columns);
  }
  const video = findFirst(el, "video");
  if (video) return [node("core.video", { src: ctx ? ctx.mediaUrl(video.attribs["src"] ?? "") : video.attribs["src"] ?? "", caption: figcaption ? text(figcaption) : "" })];
  const audio = findFirst(el, "audio");
  if (audio) return [node("core.audio", { src: ctx ? ctx.mediaUrl(audio.attribs["src"] ?? "") : audio.attribs["src"] ?? "", caption: figcaption ? text(figcaption) : "" })];
  const quote = findFirst(el, "blockquote");
  if (quote) return [quoteBlock(quote)];
  return htmlBlock(DomUtils.getOuterHTML(el));
}

/**
 * Map an HTML fragment to blocks. Top-level block elements map one to one;
 * runs of inline content become paragraphs, split on blank lines the way
 * classic WordPress content is written.
 */
export function htmlToBlocks(html: string, unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  const doc = parseDocument(expandClassicShortcodes(html), { decodeEntities: true });
  const blocks: JfBlock[] = [];
  let inline = "";
  const flush = () => {
    if (inline.trim()) blocks.push(...paragraphsFromInline(inline, ctx));
    inline = "";
  };

  for (const child of doc.children) {
    if (!isTag(child) || !BLOCK_TAGS.has(child.name)) {
      inline += DomUtils.getOuterHTML(child);
      continue;
    }
    flush();
    const el = child;
    switch (el.name) {
      case "p":
        blocks.push(...paragraphOrImage(inner(el), ctx));
        break;
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": {
        const value = text(el);
        if (value) blocks.push(node("core.heading", { text: value, level: Number(el.name.slice(1)) }));
        break;
      }
      case "ul": case "ol":
        blocks.push(listBlock(el, ctx));
        break;
      case "blockquote":
        blocks.push(quoteBlock(el));
        break;
      case "pre":
        blocks.push(codeBlock(el));
        break;
      case "hr":
        blocks.push(node("core.divider", {}));
        break;
      case "table":
        blocks.push(tableBlock(el));
        break;
      case "figure":
        blocks.push(...figureBlocks(el, ctx));
        break;
      case "jf-gallery":
        blocks.push(...galleryFromIds((el.attribs["data-ids"] ?? "").split(",").filter(Boolean), Number(el.attribs["data-columns"]) || 3, ctx));
        break;
      case "jf-embed": {
        const url = el.attribs["data-url"] ?? "";
        if (url) blocks.push(node("core.embed", { url, caption: "" }));
        break;
      }
      case "jf-shortcode":
        count(unmapped, `shortcode:${el.attribs["data-name"] ?? "unknown"}`);
        blocks.push(...htmlBlock(`<p>${inner(el)}</p>`));
        break;
      case "script": case "style": case "noscript":
        break;
      case "iframe": {
        /** HTML blocks never keep iframes; known players become embeds, the rest are reported. */
        const src = el.attribs["src"] ?? "";
        const player = /(?:youtube(?:-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/)([\w-]+)/.exec(src);
        if (player) {
          const url = src.includes("vimeo") ? `https://vimeo.com/${player[1]}` : `https://www.youtube.com/watch?v=${player[1]}`;
          blocks.push(node("core.embed", { url, caption: "" }));
        } else {
          count(unmapped, "iframe");
        }
        break;
      }
      case "div": case "section": case "article": {
        const nested = htmlToBlocks(inner(el), unmapped, ctx);
        if (nested.every((block) => block.type !== "core.html")) blocks.push(...nested);
        else blocks.push(...htmlBlock(DomUtils.getOuterHTML(el)));
        break;
      }
      default:
        blocks.push(...htmlBlock(DomUtils.getOuterHTML(el)));
    }
  }
  flush();
  return blocks;
}

/* ------------------------------ block editor ------------------------------ */

function mapChildren(blocks: GutenbergBlock[], unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  return blocks.flatMap((block) => mapGutenbergBlock(block, unmapped, ctx));
}

function firstElement(html: string, name: string): DomElement | null {
  return DomUtils.findOne((candidate) => candidate.name === name, parseDocument(html).children, true);
}

function columnBlocks(block: GutenbergBlock, unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  const columns = block.innerBlocks.filter((child) => child.name === "core/column");
  if (columns.length < 2 || columns.length > 4) return [node("core.group", {}, mapChildren(block.innerBlocks.flatMap((child) => child.name === "core/column" ? child.innerBlocks : [child]), unmapped, ctx))];
  return [node("core.columns", { columns: columns.length, gap: "md" }, columns.map((column) => node("core.column", styleProps(column, ctx), mapChildren(column.innerBlocks, unmapped, ctx))))];
}

function buttonBlock(block: GutenbergBlock, ctx?: MapContext): JfBlock | null {
  const link = firstElement(blockHtml(block), "a");
  const label = link ? text(link) : str(block.attrs["text"]);
  if (!label) return null;
  const href = link?.attribs["href"] ?? str(block.attrs["url"]);
  const outline = /is-style-outline/.test(str(block.attrs["className"]) + " " + ownHtml(block));
  return node("core.button", { label, url: ctx ? ctx.mediaUrl(href) : href, variant: outline ? "outline" : "primary" });
}

function mediaSrc(block: GutenbergBlock, key: string, tag: string, ctx?: MapContext): string {
  const fromAttrs = str(block.attrs[key]);
  const el = firstElement(ownHtml(block), tag);
  const src = fromAttrs || el?.attribs["src"] || "";
  return ctx ? ctx.mediaUrl(src) : src;
}

/** `{ style }` for a block whose WordPress styling carries over, otherwise `{}`. */
function styleProps(block: GutenbergBlock, ctx?: MapContext): Record<string, unknown> {
  if (!block.name || !STYLED_BLOCKS.has(block.name)) return {};
  const { style } = wpBlockStyle(block.name, block.attrs, ctx?.presetColor);
  return style ? { style } : {};
}

/** Map one block-editor block (and its inner blocks) to Justflows blocks, with the block's own styling. */
export function mapGutenbergBlock(block: GutenbergBlock, unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  const mapped = mapBlock(block, unmapped, ctx);
  const { style } = styleProps(block, ctx);
  if (!style) return mapped;
  for (const item of mapped) {
    if (item.type === "core.html") continue;
    const own = item.props["style"];
    item.props["style"] = own && typeof own === "object" ? { ...(style as object), ...(own as object) } : style;
  }
  return mapped;
}

/** Blocks with theme colours the palette could not resolve, in a parsed block tree. */
function countThemeColors(blocks: GutenbergBlock[], ctx?: MapContext): number {
  let total = 0;
  for (const block of blocks) {
    if (block.name && STYLED_BLOCKS.has(block.name) && wpBlockStyle(block.name, block.attrs, ctx?.presetColor).unresolvedColors) total++;
    total += countThemeColors(block.innerBlocks, ctx);
  }
  return total;
}

function mapBlock(block: GutenbergBlock, unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  const html = blockHtml(block);
  switch (block.name) {
    case null:
    case "core/freeform":
    case "core/paragraph":
    case "core/heading":
    case "core/list":
    case "core/quote":
    case "core/pullquote":
    case "core/table":
    case "core/code":
    case "core/preformatted":
    case "core/separator":
      return htmlToBlocks(html, unmapped, ctx);
    case "core/verse": {
      const pre = firstElement(html, "pre");
      const lines = sanitizeRichText((pre ? inner(pre) : html).trim().replace(/\r?\n/g, "<br>")).trim();
      return lines ? [node("core.paragraph", { text: lines })] : [];
    }
    case "core/image": {
      const mapped = htmlToBlocks(html, unmapped, ctx);
      const id = str(block.attrs["id"]);
      const attachment = id ? ctx?.attachment(id) : undefined;
      for (const item of mapped) {
        if (item.type === "core.image" && attachment) {
          if (!item.props["src"]) item.props["src"] = attachment.url;
          if (!item.props["alt"]) item.props["alt"] = attachment.alt;
        }
      }
      return mapped;
    }
    case "core/gallery": {
      const inner = block.innerBlocks.filter((child) => child.name === "core/image");
      const columns = Number(block.attrs["columns"]) || 3;
      if (inner.length) return galleryRows(mapChildren(inner, unmapped, ctx).filter((child) => child.type === "core.image"), columns);
      const ids = Array.isArray(block.attrs["ids"]) ? (block.attrs["ids"] as unknown[]).map(str) : [];
      const fromIds = galleryFromIds(ids, columns, ctx);
      return fromIds.length ? fromIds : htmlToBlocks(html, unmapped, ctx);
    }
    case "core/columns":
      return columnBlocks(block, unmapped, ctx);
    case "core/column":
    case "core/group":
    case "core/row":
    case "core/stack": {
      const children = mapChildren(block.innerBlocks, unmapped, ctx);
      return children.length ? [node("core.group", {}, children)] : [];
    }
    case "core/buttons": {
      const buttons = block.innerBlocks.map((child) => buttonBlock(child, ctx)).filter((child): child is JfBlock => !!child);
      const layout = block.attrs["layout"] as { justifyContent?: string } | undefined;
      const align = layout?.justifyContent === "center" ? "center" : layout?.justifyContent === "right" ? "right" : layout?.justifyContent === "space-between" ? "between" : "left";
      return buttons.length ? [node("core.buttons", { align, direction: "row", gap: 12, wrap: true }, buttons)] : [];
    }
    case "core/button": {
      const button = buttonBlock(block, ctx);
      return button ? [button] : [];
    }
    case "core/embed": {
      const url = str(block.attrs["url"]) || text(parseDocument(html)).split(/\s/)[0] || "";
      const caption = firstElement(html, "figcaption");
      return url ? [node("core.embed", { url, caption: caption ? text(caption) : "" })] : [];
    }
    case "core/spacer": {
      const height = parseInt(str(block.attrs["height"]) || "100", 10);
      return [node("core.spacer", { height: Number.isFinite(height) ? Math.min(400, Math.max(0, height)) : 100 })];
    }
    case "core/video": {
      const caption = firstElement(html, "figcaption");
      return [node("core.video", { src: mediaSrc(block, "src", "video", ctx), caption: caption ? text(caption) : "" })];
    }
    case "core/audio": {
      const caption = firstElement(html, "figcaption");
      return [node("core.audio", { src: mediaSrc(block, "src", "audio", ctx), caption: caption ? text(caption) : "" })];
    }
    case "core/file": {
      const link = firstElement(html, "a");
      const href = str(block.attrs["href"]) || link?.attribs["href"] || "";
      return href ? [node("core.file", { src: ctx ? ctx.mediaUrl(href) : href, label: link ? text(link) : "", caption: "", download: true })] : [];
    }
    case "core/cover": {
      const url = str(block.attrs["url"]);
      const dim = Number(block.attrs["dimRatio"]);
      const minHeight = Number(block.attrs["minHeight"]);
      return [node("core.cover", {
        mediaType: block.attrs["backgroundType"] === "video" ? "video" : "image",
        src: ctx ? ctx.mediaUrl(url) : url,
        alt: str(block.attrs["alt"]),
        minHeight: Number.isFinite(minHeight) && minHeight > 0 ? Math.min(2000, minHeight) : 400,
        overlayOpacity: Number.isFinite(dim) ? Math.min(100, Math.max(0, dim)) : 50,
      }, mapChildren(block.innerBlocks, unmapped, ctx))];
    }
    case "core/media-text": {
      const url = str(block.attrs["mediaUrl"]) || firstElement(ownHtml(block), "img")?.attribs["src"] || "";
      const width = Number(block.attrs["mediaWidth"]);
      return [node("core.media-text", {
        mediaType: block.attrs["mediaType"] === "video" ? "video" : "image",
        src: ctx ? ctx.mediaUrl(url) : url,
        alt: str(block.attrs["mediaAlt"]) || firstElement(ownHtml(block), "img")?.attribs["alt"] || "",
        mediaSide: block.attrs["mediaPosition"] === "right" ? "right" : "left",
        mediaWidth: Number.isFinite(width) && width > 0 ? Math.min(90, Math.max(10, width)) : 50,
      }, mapChildren(block.innerBlocks, unmapped, ctx))];
    }
    case "core/details": {
      const summary = firstElement(ownHtml(block), "summary");
      return [node("core.details", { summary: summary ? text(summary) : "Details", open: block.attrs["showContent"] === true, marker: "arrow" }, mapChildren(block.innerBlocks, unmapped, ctx))];
    }
    case "core/html":
      return htmlBlock(html);
    case "core/shortcode":
      return htmlToBlocks(html, unmapped, ctx);
    case "core/more":
    case "core/nextpage":
      return [];
    case "core/site-logo":
      return [node("core.site-logo", {})];
    case "core/site-title": {
      const level = Number(block.attrs["level"]);
      return [node("core.site-title", level >= 1 && level <= 6 ? { level } : {})];
    }
    case "core/site-tagline":
      return [node("core.site-tagline", {})];
    case "core/navigation": {
      if (!ctx?.menuSlug) break;
      const key = str(block.attrs["justflowsMenu"]);
      const slug = key ? ctx.menuSlug(key) : null;
      if (!slug) return [];
      const layout = block.attrs["layout"] as { orientation?: string } | undefined;
      return [node("core.navigation", {
        menuSlug: slug,
        label: str(block.attrs["ariaLabel"]) || "Navigation",
        ...(layout?.orientation === "vertical" ? { menuLayout: "vertical" } : {}),
      })];
    }
  }
  return unknownBlock(block, html, unmapped, ctx);
}

/** A block without a counterpart: its inner blocks when it only wraps them, else an HTML block. */
function unknownBlock(block: GutenbergBlock, html: string, unmapped: Map<string, number>, ctx?: MapContext): JfBlock[] {
  count(unmapped, block.name ?? "html");
  /** A third-party container whose own markup is only wrappers keeps its inner blocks native. */
  const own = ownHtml(block);
  if (block.innerBlocks.length && !text(parseDocument(own)) && !/<(?:img|video|audio|iframe)\b/i.test(own)) {
    return mapChildren(block.innerBlocks, unmapped, ctx);
  }
  return htmlBlock(html);
}

/** Top-level blocks that already span the page and set their own width. */
const FULL_WIDTH_BLOCKS = new Set(["core.section", "core.cover"]);

/**
 * Lay out a page's top-level blocks the way Justflows pages are built. A
 * theme renders pages edge to edge and expects sections, so each run of other
 * blocks goes into a section with a container: text keeps the theme's content
 * width and side padding. Blocks of a type in `wide` get a wide container of
 * their own, such as a post list.
 */
export function pageSections(blocks: JfBlock[], wide: ReadonlySet<string> = new Set()): JfBlock[] {
  const out: JfBlock[] = [];
  let run: JfBlock[] = [];
  let runWide = false;
  const flush = () => {
    if (!run.length) return;
    out.push(node("core.section", { background: "default", padding: "md", align: "left" }, [
      node("core.container", { width: runWide ? "wide" : "default" }, run),
    ]));
    run = [];
  };
  for (const block of blocks) {
    if (FULL_WIDTH_BLOCKS.has(block.type)) {
      flush();
      out.push(block);
      continue;
    }
    const isWide = wide.has(block.type);
    if (run.length && isWide !== runWide) flush();
    runWide = isWide;
    run.push(block);
  }
  flush();
  return out;
}

/** Convert a post's content, written in either editor, to blocks. */
export function contentToBlocks(content: string, ctx?: MapContext): MapResult {
  const unmapped = new Map<string, number>();
  if (!isBlockContent(content)) return { blocks: htmlToBlocks(content, unmapped, ctx), unmapped, themeColors: 0 };
  const parsed = parseGutenberg(content);
  const blocks = parsed.flatMap((block) => mapGutenbergBlock(block, unmapped, ctx));
  return { blocks, unmapped, themeColors: countThemeColors(parsed, ctx) };
}
