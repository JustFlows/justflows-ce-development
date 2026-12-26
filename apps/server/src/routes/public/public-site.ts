import { renderSiteBuildingBlocks } from "../../lib/rendering/site-building-blocks.js";
import { enterPreviewScope, inPreviewScope } from "../../lib/rendering/render-scope.js";
import { isAccountPath } from "../../middleware/account-cache.js";
import { getContentTypeSettings } from "../../lib/content/content-types-db.js";
import { verifyContentPreview } from "../../lib/content/content-preview.js";
import { serializeContentRow } from "../../lib/content/content-api.js";
import { rateLimit } from "express-rate-limit";
import { resolveEntryIndexing, SearchQuerySchema } from "@justflows/content";
import { errorPageMatcher } from "../../lib/rendering/error-pages.js";
import { searchContent } from "../../lib/search/search-db.js";
import { renderSearchPage } from "../../lib/search/search-render.js";
import { esc } from "@justflows/blocks";
import type { ContentResponse } from "../../lib/content/content-api.js";
import { createPermalinkRouter } from "../settings/permalinks.js";
import { Router, type Request, type Response } from "express";
import ejs from "ejs";
import path from "node:path";
import {
  getPublishedContentBySlug,
  getTranslationAlternates,
  wasPermanentlyRemoved,
} from "../../lib/content/content-public.js";
import {
  getActiveLocaleCodes,
  getDefaultLocale,
  listLanguages,
  resolveContentLocale,
} from "../../lib/i18n/languages-db.js";
import {
  localePath,
  localizeHtmlLinks,
  matchActiveLocale,
  UNLOCALIZED_PATH_SEGMENTS,
  displayLocaleCode,
  localePresentation,
} from "../../lib/i18n/locales.js";
import { formatContentDate, getGeneralSettings } from "../../lib/settings/general-settings.js";
import { hydrateSiteWidgets } from "../../lib/rendering/site-widgets.js";
import { applyContentBlocks, applyContentRender, applyFootnotes } from "../../lib/content/content-render.js";
import { defaultBlocksForContentType, isEmptyBlockDocument } from "../../lib/content/default-content-blocks.js";
import {
  withImagePlaceholders,
  withResponsiveImages,
} from "../../lib/rendering/responsive-blocks.js";
import { primePlaceholders, resolvePlaceholder } from "../../lib/media/placeholders.js";
import { upgradeResponsiveHtml } from "../../lib/media/responsive-html.js";
import { createTranslator, type MessageCatalog } from "../../lib/i18n/translate.js";
import {
  defaultModsFromSchema,
  getNavigationMenuSlugs,
  getSiteIdentity,
  getThemeMods,
  layoutScopeCss,
  mergeMods,
  schemaWithThemeControls,
} from "../../lib/themes/theme-customize.js";
import { listLayoutScopes } from "../../lib/themes/layout-scopes.js";
import {
  getEffectiveMenuDesign,
  getEffectiveMenuItems,
  getMenuBySlug,
  getNavItemsForMenuSlug,
  menuHasVisibilityRules,
  type MenuDesign,
  type MenuVisibilityContext,
  type ResolvedNavItem,
} from "../../lib/navigation/menus-db.js";
import { getEffectiveHomeBlocks } from "../../lib/themes/theme-home-blocks.js";
import { getHomeContent, getVisibleHomeContent, isHomeContentSlug } from "../../lib/content/home-page.js";
import {
  getErrorPageConfig,
  getErrorPageSource,
  resolveErrorPageContent,
  type MaintenanceConfig,
} from "../../lib/rendering/error-pages.js";
import { getSiteSetting } from "../../lib/settings/site-settings.js";
import { detectStaticErrorLocale, renderStaticErrorPage } from "../../lib/rendering/static-error-page.js";
import {
  headerBrandFlags,
  headerRefFromContentFields,
  resolveHeaderMenuSlug,
  SITE_DEFAULT_HEADER_REF,
  type PageHeaderConfig,
} from "../../lib/rendering/page-header.js";
import {
  emptyLibrary,
  getEffectiveSiteHeaderLibrary,
  type SiteHeaderLibrary,
} from "../../lib/rendering/site-header.js";
import { resolveHeaderConfig } from "../../lib/rendering/header-resolve.js";
import { ensureCssProvidersTable, getActiveCssProvider } from "../../lib/extensions/css-providers-db.js";
import { resolveProviderAssets } from "../../lib/extensions/css-providers-files.js";
import {
  ensureThemesTable,
  getActiveTheme,
  getSiteId,
  themeInstalledPath,
} from "../../lib/themes/themes-db.js";
import { getDb } from "../../lib/database/db.js";
import { viewsDir } from "../../lib/runtime/jf-root.js";
import { getJustflowsVersion } from "../../lib/runtime/version.js";
import { parseLocalePrefix, setLocaleCookie, LOCALE_COOKIE } from "../../middleware/locale.js";
import { isPreviewAllowed, resolveSession } from "../../lib/auth/auth-session.js";
import { userCan } from "../../lib/auth/access-policy.js";
import { sessionMatchesRequestSite } from "../../lib/tenancy/access.js";
import {
  canViewUnpublishedSite,
  isSitePublic,
  shouldDiscourageSearchEngines,
} from "../../lib/settings/site-visibility.js";
import { getPluginLoader, getRuntimeHooks } from "../../lib/plugins/plugin-runtime.js";
import type { HtmlAlternate, PublicPageContext } from "@justflows/sdk";
import { buildSitemapXml } from "../../lib/rendering/sitemap.js";
import { SITEMAP_FILE_ROUTE } from "../../lib/rendering/sitemap-route.js";
import { SITEMAP_XSL, SITEMAP_XSL_PATH, SITEMAP_XSL_TYPE } from "../../lib/rendering/sitemap-xsl.js";
import { SITEMAP_SCRIPT, SITEMAP_SCRIPT_PATH, SITEMAP_SCRIPT_TYPE } from "../../lib/rendering/sitemap-view.js";
import { siteOrigin } from "../../lib/rendering/site-origin.js";
import {
  CSS_PROVIDER_PREFIX,
  getCachedPageHtml,
  MENUS_PREFIX,
  rememberPublic,
  SITE_CTX_PREFIX,
  THEME_MODS_PREFIX,
} from "../../lib/cache/public-cache.js";
import { cacheSiteId } from "../../lib/cache/site-cache-key.js";
import { getJfCache } from "../../lib/cache/jf-cache.js";
import { getRuntimeBlockRegistry } from "../../lib/rendering/runtime-blocks.js";
import type { BlockNode } from "../../lib/runtime/types.js";
import { applyTemplateDefaults, BLOCK_DOCUMENT_MAX_DEPTH, textDirection, withBlockChrome } from "@justflows/blocks";
import {
  BLOG_POST_LIST_BLOCK_TYPE,
  pagerHtml,
  registerBlogPostListBlock,
  renderBlogPostListBlockHtml,
  type BlogPostListRenderContext,
} from "../../lib/content/blog-public.js";
import {
  COMMENTS_BLOCK_TYPE,
  registerCommentsBlock,
  renderCommentsBlockHtml,
  type CommentsBannerState,
  type CommentsRenderContext,
} from "../../lib/comments/comments-public.js";
import {
  registerTemplateBlocks,
  renderTemplateBlockHtml,
  TEMPLATE_BLOCK_TYPES,
  type TemplateBlockContext,
} from "../../lib/rendering/template-blocks.js";
import { resolvePublicTemplate, resolveThemePartBlocks } from "../../lib/rendering/template-render.js";
import { registerCoreWidgets, withCoreWidgetData, type WidgetMenuItem } from "../../lib/rendering/core-widgets.js";
import { listPublishedPostsPage } from "../../lib/content/content-public.js";
import { getVisibilityScope } from "../../lib/content/visibility-scope.js";
import { contentPermalinks } from "../../lib/navigation/permalinks-db.js";
import {
  blocksPlaceWidgetArea,
  getWidgetLayout,
  layoutForContentType,
  listWidgetAreas,
  resolveWidgetArea,
  widgetAreaHtml,
  withWidgetLayout,
  type WidgetArea,
  type WidgetLayoutRule,
} from "../../lib/rendering/widget-areas.js";
import type { TemplateQuery } from "../../lib/rendering/template-hierarchy.js";
import { getSession } from "../../lib/auth/session.js";
import { buildFaviconHeadHtml } from "../../lib/media/favicon.js";
import { currentRequestTrace, debugMode, recordCompletedRequestTrace } from "../../lib/runtime/diagnostics.js";
import { formatCacheSummary, getRequestCacheEvents, pageCacheStatus } from "../../lib/cache/cache-trace.js";
import { getAdminPathConfig, toPublicAdminPath } from "../../lib/admin/admin-path.js";
import { applyPageScripts, publicScriptUrl } from "../../lib/rendering/page-scripts.js";
import { themeCssVersion, themeScriptsVersion } from "../../lib/themes/theme-asset-versions.js";
import { activeThemeBlockAssets, themeBlockAssetTags } from "../../lib/themes/theme-block-assets.js";
import { EXPORT_DEPS_HEADER, exportDepsFor, isOnDemandRenderRequest } from "../../lib/static-export/render-request.js";

import { publicThemeGate } from "../../lib/tenancy/public-theme.js";

const templateDir = viewsDir();
const router = Router();

/**
 * The public website switch (#408): with it off, visitors get the 404 page for
 * every themed page, preview links included. Plugin routes run before this
 * router, so a plugin's own pages stay open; staff who may browse an
 * unpublished site still see it, so the builder preview keeps working.
 */
router.use(publicThemeGate({ canView: canViewUnpublishedSite, notFound: (req, res) => sendPublicNotFound(req, res) }));

router.get("/preview/:token", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false, identifier: "preview" }), async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("Referrer-Policy", "no-referrer");
  const preview = verifyContentPreview(req.params.token);
  if (!preview || preview.siteId !== await getSiteId()) { res.status(404).send("Preview unavailable"); return; }
  try {
    const db = await getDb();
    const [row] = await db.query<Record<string, unknown>>(
      "SELECT * FROM content WHERE id = ? AND site_id = ? AND version = ? AND trashed_at IS NULL LIMIT 1",
      [preview.contentId, preview.siteId, preview.version],
    );
    if (!row || !(await getContentTypeSettings(preview.siteId, String(row.type))).preview) { res.status(404).send("Preview unavailable"); return; }
    const content = serializeContentRow(row);
    // Only this row is previewed; menus, templates and all other content stay public.
    const locale = await getDefaultLocale(content.siteId);
    const publicPath = localePath(content.locale, `/${content.slug}`, locale);
    res.type("html").send(await renderSinglePageHtml(req, res, publicPath, content.slug, content.locale, false, [], 1, publicPath, content, true));
  } catch { res.status(500).send("Preview unavailable"); }
});

const blockRegistry = getRuntimeBlockRegistry();
registerBlogPostListBlock();
registerCommentsBlock();
registerTemplateBlocks();
registerCoreWidgets();

const RESERVED = new Set([
  "admin",
  "api",
  "install",
  "login",
  "account",
  "platform-account",
  "register",
  "uploads",
  "assets",
  "css-providers",
  "favicon.ico",
]);

async function loadCatalog(locale: string): Promise<MessageCatalog> {
  const base = locale.split("-")[0] ?? locale;
  for (const code of [locale, base, "en"]) {
    try {
      return (await import(`../../lib/i18n/site-catalogs/${code}.json`, { with: { type: "json" } }))
        .default as MessageCatalog;
    } catch {
      // try next
    }
  }
  return {};
}

async function layoutForContent(content: { type: string; slug: string; siteId: string }, preview: boolean): Promise<{
  bodyClass?: string;
  layoutCss?: string;
}> {
  const scopes = await listLayoutScopes(content.siteId);
  const match = scopes.find(
    (scope) =>
      scope.id === content.type ||
      (scope.index?.type === content.type && scope.index.slug === content.slug),
  );
  if (!match) return {};
  const css = layoutScopeCss(await loadThemeMods(preview), match.id);
  if (!css) return {};
  return { bodyClass: `jf-layout-${match.id}`, layoutCss: css };
}

async function loadThemeMods(preview = false): Promise<ReturnType<typeof mergeMods>> {
  return rememberPublic(
    `${THEME_MODS_PREFIX}${cacheSiteId()}:${preview ? "preview" : "live"}`,
    async () => {
      await ensureThemesTable();
      const siteId = await getSiteId();
      if (!siteId) return defaultModsFromSchema();

      const theme = await getActiveTheme(siteId);
      const themeId = theme?.theme_id ?? "justflows.default";
      const defaults = defaultModsFromSchema(
        schemaWithThemeControls(theme?.manifest),
        theme?.css_variables,
      );
      const published = (await getThemeMods(themeId, false)) ?? {};
      const draft = preview ? ((await getThemeMods(themeId, true)) ?? {}) : {};
      return mergeMods(mergeMods(defaults, published), draft);
    },
    preview,
  );
}

async function loadIdentity(
  preview = false,
  locale?: string,
): Promise<{ siteTitle: string; tagline: string; logoUrl: string; faviconUrl: string }> {
  const mods = await loadThemeMods(preview);
  const identity = await getSiteIdentity(mods, { preview });
  const siteId = await getSiteId();
  const hooks = getRuntimeHooks();
  if (!siteId || !hooks.has("site.identity")) return identity;

  /** A plugin (an SEO plugin, say) may supply its own site title and tagline per locale. */
  const named = await hooks
    .applyFilter(
      "site.identity",
      { siteTitle: identity.siteTitle, tagline: identity.tagline },
      { siteId, locale: locale ?? "" },
      { siteId, source: "http" },
    )
    .catch(() => null);
  return {
    ...identity,
    siteTitle: typeof named?.siteTitle === "string" && named.siteTitle.trim() ? named.siteTitle : identity.siteTitle,
    tagline: typeof named?.tagline === "string" ? named.tagline : identity.tagline,
  };
}

async function loadCssProviderAssets(): Promise<ReturnType<typeof resolveProviderAssets>> {
  return rememberPublic(`${CSS_PROVIDER_PREFIX}${cacheSiteId()}:active`, async () => {
    await ensureCssProvidersTable();
    const siteId = await getSiteId();
    if (!siteId) return { stylesheets: [] };
    const provider = await getActiveCssProvider(siteId);
    return resolveProviderAssets(provider);
  });
}

/**
 * The form handler redirects back with ?submitted=<formId> so the confirmation
 * renders instead of the form. Any visitor can append it to any URL, so it is
 * constrained to a plausible form id and only honoured when the request also
 * carries a same-origin Referer — otherwise it is a free cache-bypass lever on
 * every page of the site.
 */
const FORM_ID_RE = /^[a-z0-9-]{1,40}$/i;

function submittedFormIdFrom(req: Request): string | undefined {
  const value = req.query.submitted;
  if (typeof value !== "string" || !FORM_ID_RE.test(value)) return undefined;
  return value;
}

function isFormConfirmation(req: Request): boolean {
  if (!submittedFormIdFrom(req)) return false;
  const referer = req.get("referer");
  if (!referer) return false;
  try {
    const host = new URL(referer).host;
    return host === req.get("host");
  } catch {
    return false;
  }
}

async function renderBlockTree(
  blocks: BlockNode[],
  submittedFormId?: string,
  blogCtx?: BlogPostListRenderContext,
  commentCtx?: CommentsRenderContext,
  templateCtx?: TemplateBlockContext,
  depth = 1,
): Promise<string> {
  /** Past the document ceiling nothing more is rendered, so no document can exhaust the stack (justflows-ce#309). */
  if (depth > BLOCK_DOCUMENT_MAX_DEPTH) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    if (templateCtx && TEMPLATE_BLOCK_TYPES.has(block.type)) {
      try {
        parts.push(
          withBlockChrome(
            await renderTemplateBlockHtml(block.type, block.props ?? {}, templateCtx),
            block,
          ),
        );
      } catch {
        parts.push("");
      }
      continue;
    }
    if (block.type === BLOG_POST_LIST_BLOCK_TYPE && blogCtx) {
      try {
        parts.push(
          withBlockChrome(await renderBlogPostListBlockHtml(block.props ?? {}, blogCtx), block),
        );
      } catch {
        parts.push("");
      }
      continue;
    }
    if (block.type === COMMENTS_BLOCK_TYPE && commentCtx) {
      try {
        parts.push(
          withBlockChrome(await renderCommentsBlockHtml(block.props ?? {}, commentCtx), block),
        );
      } catch (err) {
        console.error("[justflows] comments block render failed:", err);
        parts.push("");
      }
      continue;
    }
    const def = blockRegistry.get(block.type);
    const children = Array.isArray(block.children) ? block.children : [];
    if (def?.supportsChildren && children.length > 0) {
      try {
        const childHtml = await renderBlockTree(
          children,
          submittedFormId,
          blogCtx,
          commentCtx,
          templateCtx,
          depth + 1,
        );
        /** Stored props from an older block version are upgraded first, as `renderNode` does (justflows-ce#305). */
        const current = blockRegistry.migrateNode(block);
        parts.push(withBlockChrome(def.render(def.validateProps(current.props), childHtml), block));
      } catch {
        parts.push("");
      }
      continue;
    }
    try {
      parts.push(blockRegistry.renderNode(block));
    } catch {
      parts.push("");
    }
  }
  return parts.join("\n");
}

/**
 * Swap reusable references for their content before anything is rendered.
 *
 * Done here rather than at insert time so editing a saved block updates every
 * page that uses it, which is the only reason to have them.
 */
async function withReusables(blocks: BlockNode[]): Promise<BlockNode[]> {
  if (!containsReusable(blocks)) return blocks;
  const siteId = await getSiteId();
  if (!siteId) return blocks;
  const { listReusableBlocks, resolveReusableBlocks } = await import("../../lib/rendering/reusable-blocks.js");
  /** An editor's preview renders reusable block drafts and skips the shared cache (justflows-ce#304). */
  const preview = inPreviewScope();
  // Cached as an array: a Map does not survive a serializing cache backend.
  const saved = preview
    ? await listReusableBlocks(siteId)
    : await rememberPublic(`reusable-blocks:${siteId}`, () => listReusableBlocks(siteId), false);
  return resolveReusableBlocks(blocks, new Map(saved.map((item) => [item.id, item])), 0, { preview });
}

function containsReusable(blocks: BlockNode[]): boolean {
  return blocks.some(
    (block) =>
      block.type === "core.reusable" ||
      (block.children?.length ? containsReusable(block.children) : false),
  );
}

async function renderBlocksHtml(
  blocks: BlockNode[],
  submittedFormId?: string,
  blogCtx?: BlogPostListRenderContext,
  commentCtx?: CommentsRenderContext,
  templateCtx?: TemplateBlockContext,
): Promise<string> {
  const siteId = await getSiteId();
  // Plugin block render() is sync; warm the settings its placeholder lookups read.
  await primePlaceholders(siteId);
  const resolved = withImagePlaceholders(
    await withResponsiveImages(await withReusables(blocks), siteId),
    siteId,
  );
  let html: string;
  try {
    html = await renderBlockTree(resolved, submittedFormId, blogCtx, commentCtx, templateCtx);
  } catch {
    html = await renderBlockTree(resolved, submittedFormId, blogCtx, commentCtx, templateCtx);
  }
  // Plugin blocks and theme HTML emit their own <img> tags. Upgrade those to
  // the same <picture>/srcset (and hero background image-set) as core.image.
  return upgradeResponsiveHtml(html, siteId);
}

/** Posts-per-page fallback for `justflows.blog.postList` blocks that don't override it. */
async function defaultPostsPerPage(): Promise<number> {
  const siteId = await getSiteId();
  if (!siteId) return 10;
  const stored = await getSiteSetting<number>(siteId, "posts_per_page");
  const n = Number(stored);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

async function buildBlogRenderContext(
  locale: string,
  page: number,
  basePath: string,
): Promise<BlogPostListRenderContext> {
  const [siteId, defaultLocale, postsPerPageDefault] = await Promise.all([
    getSiteId(),
    getDefaultLocale(),
    defaultPostsPerPage(),
  ]);
  return {
    siteId: siteId ?? "",
    locale,
    defaultLocale,
    page,
    basePath,
    postsPerPageDefault,
  };
}

const COMMENT_BANNERS = new Set<CommentsBannerState>([
  "posted",
  "pending",
  "error",
  "captcha",
  "rate_limited",
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sameOriginReferer(req: Request): boolean {
  const referer = req.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).host === req.get("host");
  } catch {
    return false;
  }
}

/**
 * Per-request context for a `justflows.comments.thread` block. Built only for
 * single-content renders; the block itself resolves whether comments are on.
 */
async function buildCommentContext(
  req: Request,
  content: {
    id: string;
    type: string;
    slug?: string;
    publishedAt: Date | string | null;
    fields: unknown;
    translationGroupId?: string | null;
  },
  pageCtx: { locale: string; t: (key: string) => string },
  basePath: string,
): Promise<CommentsRenderContext> {
  const siteId = (await getSiteId()) ?? "";
  const session = getSession(req);
  let currentUser: CommentsRenderContext["currentUser"] = null;
  if (session?.userId && siteId) {
    try {
      const db = await getDb();
      const rows = await db.query<{ display_name: string; username: string; email: string }>(
        "SELECT display_name, username, email FROM users WHERE id = ? AND site_id = ? LIMIT 1",
        [session.userId, siteId],
      );
      const u = rows[0];
      if (u)
        currentUser = { id: session.userId, name: u.display_name || u.username, email: u.email };
    } catch {
      currentUser = null;
    }
  }

  const bannerRaw =
    typeof req.query.comment === "string" ? (req.query.comment as CommentsBannerState) : null;
  const banner =
    bannerRaw && COMMENT_BANNERS.has(bannerRaw) && sameOriginReferer(req) ? bannerRaw : null;
  const replyRaw = typeof req.query.reply === "string" ? req.query.reply : "";
  const replyTo = UUID_RE.test(replyRaw) ? replyRaw : null;
  const pageRaw = Number(req.query["comment-page"]);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.min(Math.trunc(pageRaw), 10_000) : 1;

  return {
    siteId,
    content,
    currentUser,
    banner,
    replyTo,
    page,
    basePath,
    locale: pageCtx.locale,
    t: pageCtx.t,
  };
}

/** True when this request must skip the shared page cache for comment state. */
function pageCacheBypassReason(req: Request, preview: boolean): string | null {
  if (isAccountPath(req.path)) return "private account";
  /** An on-demand export render must see the current page, not a cached copy. */
  if (isOnDemandRenderRequest(req)) return "static export render";
  if (Object.keys(req.query).some(key => /^[a-z][a-z0-9-]{0,30}-page$/.test(key))) return "block pagination";
  if (preview) return "preview";
  if (isFormConfirmation(req)) return "form confirmation";
  if (getSession(req)) return "authenticated session";
  if (
    typeof req.query.comment === "string" ||
    typeof req.query.reply === "string" ||
    typeof req.query["comment-page"] === "string"
  )
    return "comment interaction";
  if (!getJfCache().enabled) return "page cache disabled";
  return null;
}

function withSiteWidgets(
  html: string,
  ctx: {
    languageLinks: Array<{
      code: string;
      name: string;
      href: string;
      current: boolean;
      displayCode?: string;
    }>;
    usersCanRegister: boolean;
    t: (key: string) => string;
  },
): string {
  html = html.replace(/<span data-jf-search-text="([a-z]+)">[^<]*<\/span>/g, (markup, key: string) =>
    ["type", "taxonomy", "term", "after", "before", "submit"].includes(key) ? `<span>${esc(ctx.t(`search.${key}`))}</span>` : markup);
  const searchLocale = ctx.languageLinks.find(link => link.current)?.code;
  if (searchLocale) html = html.replaceAll('action="/search"', `action="/${esc(searchLocale)}/search"`);
  return hydrateSiteWidgets(html, {
    languageLinks: ctx.languageLinks,
    usersCanRegister: ctx.usersCanRegister,
    labels: {
      login: ctx.t("auth.login"),
      register: ctx.t("auth.register"),
      language: ctx.t("language.label"),
      account: ctx.t("auth.myAccount"),
      signOut: ctx.t("auth.signOut"),
    },
  });
}

async function renderUnderConstruction(req: Request): Promise<string> {
  const activeLocales = await getActiveLocaleCodes();
  const defaultLocale = await getDefaultLocale();
  const { locale: prefixLocale } = parseLocalePrefix(req.path, activeLocales);
  const locale = await resolveContentLocale(prefixLocale ?? defaultLocale);
  const t = createTranslator(await loadCatalog(locale), await loadCatalog("en"));
  const siteId = (await getSiteId()) ?? "";
  const identity = await loadIdentity(false, locale);
  const hookContext = { siteId, siteTitle: identity.siteTitle, tagline: identity.tagline };

  let html = await ejs.renderFile(path.join(templateDir, "under-construction.ejs"), {
    locale,
    t,
    siteTitle: identity.siteTitle,
    tagline: identity.tagline,
    faviconHead: buildFaviconHeadHtml(identity.faviconUrl),
    justflowsVersion: getJustflowsVersion(),
  });

  const hooks = getRuntimeHooks();
  if (hooks.has("site.underConstruction.render")) {
    html = hooks.applyFilterSync("site.underConstruction.render", html, hookContext, {
      siteId,
      source: "http",
    });
  }

  if (siteId) {
    void hooks.dispatchAction(
      "site.underConstruction.viewed",
      { siteId },
      { siteId, source: "http" },
    );
  }

  return html;
}

/**
 * True operator-chosen maintenance mode (justflows-ce#92) — distinct from the
 * "site is live" / under-construction gate below, which assumes the database
 * is healthy and just hasn't launched yet. This one renders through the
 * dependency-free static page and is checked first, so it wins even during a
 * partial outage the rest of the DB-backed pipeline could still limp through.
 * A read failure (including the database being genuinely down) is treated as
 * "not configured" — an actual outage belongs to the 500 backstop, not here.
 */
async function ensureNotInMaintenance(req: Request, res: Response): Promise<boolean> {
  let maintenance: MaintenanceConfig | undefined;
  try {
    const siteId = await getSiteId();
    if (siteId) maintenance = (await getErrorPageConfig(siteId)).maintenance;
  } catch {
    return true;
  }
  if (!maintenance?.enabled) return true;
  if (await canViewUnpublishedSite(req, res)) return true;

  res.setHeader("Cache-Control", "private, no-store");
  res
    .status(503)
    .type("html")
    .send(
      renderStaticErrorPage("maintenance", {
        heading: maintenance.heading,
        message: maintenance.message,
        locale: detectStaticErrorLocale(req.path, req.get("accept-language")),
      }),
    );
  return false;
}

/**
 * Answer a visitor with the maintenance or under-construction page while the
 * site is closed. Exported for the routes outside the public pipeline that must
 * close with it: the member auth pages and the account pages.
 */
export async function ensureSiteIsPublic(req: Request, res: Response): Promise<boolean> {
  if (!(await ensureNotInMaintenance(req, res))) return false;
  if (await isSitePublic()) return true;
  if (await canViewUnpublishedSite(req, res)) return true;

  const html = await renderUnderConstruction(req);
  res.setHeader("Cache-Control", "private, no-store");
  res.status(503).type("html").send(html);
  return false;
}

/** The visitor's admin-session state, for the (opt-in) role/auth menu-item visibility rules.
 * The public site has no separate front-end membership system — "authenticated" here means
 * "signed into the admin panel", the same signal `canViewUnpublishedSite`/`?preview=1` already use. */
async function resolvePublicMenuVisibility(
  req: Request,
  res: Response,
): Promise<MenuVisibilityContext> {
  const session = await resolveSession(req, res);
  if (!session) return { authState: "guest" };
  /** Additional roles (for example a plugin's membership roles) open role-gated items too. */
  const { visibilityViewerFor } = await import("../../lib/content/visibility-viewer.js");
  const viewer = await visibilityViewerFor(session.userId, session.siteId, session.role);
  return { authState: "authenticated", role: session.role, roles: viewer.roles };
}

/** Whether a menu's *published* items are safe to serve from the shared public cache. A menu using
 * role/auth visibility rules is never cached — every request needs this visitor's real session — but
 * the answer itself is cached (under the same menus prefix, invalidated by every menu save) so the
 * common case (no visibility rules) still costs zero extra DB reads once warm. */
async function menuIsCacheable(siteId: string, menuSlug: string): Promise<boolean> {
  return rememberPublic(`${MENUS_PREFIX}${siteId}:${menuSlug}:cacheable`, async () => {
    const menu = await getMenuBySlug(siteId, menuSlug);
    return !menu || !menuHasVisibilityRules(getEffectiveMenuItems(menu, false));
  });
}

/** A resolved mega-menu region, its blocks already rendered to safe HTML for the template. */
export interface RenderableMegaRegion {
  id: string;
  heading?: string;
  span?: number;
  renderedHtml: string;
}

/** `ResolvedNavItem`, ready for `nav-menu.ejs`: mega-menu regions carry rendered HTML, not block JSON. */
export interface RenderableNavItem extends Omit<ResolvedNavItem, "children" | "megaMenu"> {
  megaMenu?: { regions: RenderableMegaRegion[] };
  children?: RenderableNavItem[];
}

/** Render each mega-menu region's sanitized block tree to HTML via the same pipeline (reusable-block
 * resolution included) page content uses, so menu content can never diverge from that safety net. */
async function withRenderedMegaMenus(items: ResolvedNavItem[]): Promise<RenderableNavItem[]> {
  const out: RenderableNavItem[] = [];
  for (const item of items) {
    const { megaMenu, children, ...rest } = item;
    const next: RenderableNavItem = { ...rest };
    if (megaMenu?.regions?.length) {
      next.megaMenu = {
        regions: await Promise.all(
          megaMenu.regions.map(async (region) => ({
            id: region.id,
            heading: region.heading,
            span: region.span,
            renderedHtml: await renderBlocksHtml(region.blocks),
          })),
        ),
      };
    }
    if (children?.length) {
      next.children = await withRenderedMegaMenus(children);
    }
    out.push(next);
  }
  return out;
}

async function loadNavItems(
  req: Request,
  res: Response,
  menuSlug: string,
  locale: string,
  defaultLocale: string,
  preview: boolean,
): Promise<RenderableNavItem[]> {
  const siteId = await getSiteId();
  let resolved: ResolvedNavItem[];
  /** A menu links content, so with rules on the site its items can differ per visitor. */
  const perVisitor = siteId ? (await getVisibilityScope(siteId)).restricted : false;
  if (!preview && siteId && (perVisitor || !(await menuIsCacheable(siteId, menuSlug)))) {
    const visibility = await resolvePublicMenuVisibility(req, res);
    resolved = await getNavItemsForMenuSlug(menuSlug, locale, defaultLocale, preview, visibility);
  } else {
    resolved = await rememberPublic(
      `${MENUS_PREFIX}${cacheSiteId(siteId)}:${menuSlug}:${locale}:${defaultLocale}:${preview ? "preview" : "live"}`,
      () => getNavItemsForMenuSlug(menuSlug, locale, defaultLocale, preview),
      preview,
    );
  }
  return withRenderedMegaMenus(resolved);
}

/** The menu design for the menu `loadNavItems` just resolved — a separate, tiny cached read
 * (same prefix, same invalidation) so the common request path stays a cache-only lookup. */
async function loadMenuDesign(
  siteId: string,
  menuSlug: string,
  preview: boolean,
): Promise<MenuDesign | null> {
  return rememberPublic(
    `${MENUS_PREFIX}${siteId}:${menuSlug}:design:${preview ? "preview" : "live"}`,
    async () => {
      const menu = await getMenuBySlug(siteId, menuSlug);
      return menu ? getEffectiveMenuDesign(menu, preview) : null;
    },
    preview,
  );
}

/**
 * Keep visitors in the language they picked: on a `/nl-NL/...` page, internal
 * links emitted by blocks, themes and plugins (`/shop`, `/product/x`) get the
 * `/nl-NL` prefix here, so extension authors never build locale URLs.
 * Plugin HTTP routes and the configurable admin path are app routes, not pages.
 */
async function localizePageLinks(reqPath: string, html: string): Promise<string> {
  const activeLocales = await getActiveLocaleCodes();
  if (activeLocales.length < 2) return html;
  const { locale } = parseLocalePrefix(reqPath, activeLocales);
  const defaultLocale = await getDefaultLocale();
  if (!locale || locale === defaultLocale) return html;
  const router = getPluginLoader()?.httpRouter;
  const adminPath = (await getAdminPathConfig()).path.replace(/\/+$/, "");
  const localized = localizeHtmlLinks(html, {
    locale,
    defaultLocale,
    activeLocales,
    isAppRoute: (pathname) =>
      (adminPath !== "" && (pathname === adminPath || pathname.startsWith(`${adminPath}/`))) ||
      Boolean(router && (router.match("GET", pathname) || router.match("POST", pathname))),
  });
  // Links a script adds after load (a cart drawer, a fetched product grid) are
  // localized in the browser by /js/locale-links.js with the same rules.
  const adminSegment = adminPath.split("/").filter(Boolean)[0];
  const config = JSON.stringify({
    locale,
    locales: activeLocales,
    skip: [...new Set([...UNLOCALIZED_PATH_SEGMENTS, ...(adminSegment ? [adminSegment] : [])])],
  }).replace(/</g, "\\u003c");
  const tail =
    `<script type="application/json" id="jf-locale-links">${config}</script>` +
    `<script src="${publicScriptUrl("locale-links")}" defer></script>`;
  const bodyEnd = localized.lastIndexOf("</body>");
  return bodyEnd === -1
    ? localized
    : `${localized.slice(0, bodyEnd)}${tail}${localized.slice(bodyEnd)}`;
}

async function sendPublicHtml(
  req: Request,
  res: Response,
  pageKey: string,
  preview: boolean,
  render: () => Promise<string>,
  status = 200,
): Promise<void> {
  /** Only the debug toolbar reads these totals, and listing every handler costs on each page. */
  const hooksBefore = debugMode().enabled ? getRuntimeHooks().inspect() : [];
  const hookRunsBefore = hooksBefore.reduce((sum, hook) => sum + hook.runs, 0);
  const hookErrorsBefore = hooksBefore.reduce((sum, hook) => sum + hook.errors, 0);
  const bypassReason = res.locals.jfContentCacheBypass ? "content-type" : pageCacheBypassReason(req, preview);
  const bypass = bypassReason !== null;
  if (bypassReason === "block pagination") {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("CDN-Cache-Control", "no-store");
  }
  if (bypass || !getJfCache().enabled) {
    res.locals.jfPageCache = "BYPASS";
  }
  let html = await getCachedPageHtml(pageKey, bypass, async () =>
    localizePageLinks(req.path, await render()),
    res.locals.jfContentCacheTtl,
  );
  if (debugMode().enabled) {
    const session = await resolveSession(req, res);
    if (session?.role === "administrator") {
      const hookState = getRuntimeHooks().inspect();
      const trace = currentRequestTrace();
      const events = getRequestCacheEvents(req);
      const siteId = await getSiteId();
      const theme = siteId ? await getActiveTheme(siteId) : null;
      const adminPath = (await getAdminPathConfig()).path;
      const toolbarData = {
        requestId: req.requestId ?? "unknown",
        path: req.path,
        durationMs: trace ? performance.now() - trace.startedAt : 0,
        pageCache: String(res.locals.jfPageCache ?? pageCacheStatus(events) ?? "BYPASS"),
        pageCacheReason: bypassReason,
        objectCache: formatCacheSummary(events),
        databaseQueries: trace?.databaseQueries ?? 0,
        databaseMs: trace?.databaseMs ?? 0,
        hookRuns: hookState.reduce((sum, hook) => sum + hook.runs, 0) - hookRunsBefore,
        hookErrors: hookState.reduce((sum, hook) => sum + hook.errors, 0) - hookErrorsBefore,
        theme: theme?.theme_id ?? "justflows.default",
        template: pageKey,
        diagnosticsUrl: `${toPublicAdminPath("/admin/settings/diagnostics", adminPath)}?requestId=${encodeURIComponent(req.requestId ?? "")}`,
      };
      recordCompletedRequestTrace({
        requestId: toolbarData.requestId,
        timestamp: new Date().toISOString(),
        path: toolbarData.path,
        durationMs: toolbarData.durationMs,
        pageCache: toolbarData.pageCache,
        pageCacheReason: toolbarData.pageCacheReason,
        objectCache: toolbarData.objectCache,
        databaseQueries: toolbarData.databaseQueries,
        databaseMs: toolbarData.databaseMs,
        hookRuns: toolbarData.hookRuns,
        hookErrors: toolbarData.hookErrors,
        theme: toolbarData.theme,
        template: toolbarData.template,
      });
      html = injectDebugToolbar(html, toolbarData);
      res.setHeader("Cache-Control", "private, no-store");
    }
  }
  // Error pages must never be privately cached by a browser or proxy — the
  // configured source (or the site itself) can change at any time.
  if (status >= 400) {
    res.setHeader("Cache-Control", "private, no-store");
  }
  res.status(status).type("html").send(html);
  /**
   * Plugins that count visits listen here. The exporter's crawl is not a visit,
   * and neither is a preview or an error page.
   */
  if (!preview && status < 400 && !req.headers["x-jf-static-export"]) {
    void getSiteId()
      .then((siteId) => {
        if (!siteId) return;
        const referrer = typeof req.headers.referer === "string" ? req.headers.referer : undefined;
        return getRuntimeHooks().dispatchAction(
          "page.viewed",
          {
            siteId,
            path: req.path || "/",
            userAgent: String(req.headers["user-agent"] ?? ""),
            ...(referrer ? { referrer } : {}),
            host: String(req.headers.host ?? ""),
          },
          { siteId, source: "http" },
        );
      })
      .catch(() => undefined);
  }
}

function escapeDebugText(value: unknown): string {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );
}

function injectDebugToolbar(
  html: string,
  data: {
    requestId: string;
    path: string;
    durationMs: number;
    pageCache: string;
    pageCacheReason: string | null;
    objectCache: string;
    databaseQueries: number;
    databaseMs: number;
    hookRuns: number;
    hookErrors: number;
    theme: string;
    template: string;
    diagnosticsUrl: string;
  },
): string {
  const payload = escapeDebugText(JSON.stringify(data));
  const toolbar =
    `<jf-debug-toolbar data-payload="${payload}"></jf-debug-toolbar>` +
    `<script src="${publicScriptUrl("debug-toolbar")}" defer></script>`;
  const bodyEnd = html.lastIndexOf("</body>");
  return bodyEnd === -1
    ? `${html}${toolbar}`
    : `${html.slice(0, bodyEnd)}${toolbar}${html.slice(bodyEnd)}`;
}

/**
 * Render one published page in the active theme, while the browser stays on
 * the plugin route that asked for it. Used for a ticket address such as
 * `/support/tickets/:id`, whose canvas is still an editable page.
 */
export async function renderPluginThemedPage(req: Request, res: Response, slug: string): Promise<boolean> {
  if (!(await ensureSiteIsPublic(req, res))) return true;
  const content = await getPublishedContentBySlug(slug);
  if (!content || content.type !== "page") return false;
  res.locals.jfContentCacheBypass = true;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("CDN-Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  await sendPublicHtml(req, res, `plugin-page:${slug}`, false, () =>
    renderSinglePageHtml(
      req,
      res,
      req.path,
      String(content.slug),
      content.locale,
      false,
      [],
      1,
      req.path,
      content,
      false,
      req.path.split("?")[0],
    ),
  );
  return true;
}

/** A page a plugin route builds itself: already validated by `plugin-http.ts`. */
export interface PluginBlocksPage {
  title: string;
  description: string;
  blocks: BlockNode[];
  status: 200 | 404 | 410;
  /** Theme template hint: `page-<template>.json` is tried before `page.json`. */
  template: string | null;
  noindex: boolean;
  canonicalPath: string | null;
}

/**
 * Render blocks a plugin route returned (`PluginHttpResponse.page`) as a page of the active
 * theme, at the URL the visitor asked for: header, template, widgets, footer, SEO head. There is
 * no content row, so the page is not in the page cache: its contents can depend on the query
 * string and on live data the plugin reads on every request.
 */
export async function renderPluginBlocksPage(req: Request, res: Response, pluginId: string, page: PluginBlocksPage): Promise<void> {
  if (!(await ensureSiteIsPublic(req, res))) return;
  res.locals.jfContentCacheBypass = true;
  res.setHeader("Cache-Control", "no-cache");
  if (page.noindex || page.status !== 200) res.setHeader("X-Robots-Tag", "noindex");
  await sendPublicHtml(
    req,
    res,
    `plugin-blocks:${pluginId}:${req.originalUrl}`,
    false,
    async () => {
      const ctx = await buildPageContext(req, res, req.path);
      const withHeader = await applyPageHeader(req, res, ctx, undefined, false);
      const bodyHtml = withSiteWidgets(applyFootnotes(await renderBlocksHtml(page.blocks)), withHeader);
      const viewData: Record<string, unknown> = {
        title: page.title,
        seoDescription: page.description,
        mainClass: "site-main site-main--page",
        ...(page.canonicalPath ? { canonicalPath: page.canonicalPath } : {}),
        ...(page.noindex || page.status !== 200 ? { discourageSearchEngines: true } : {}),
      };
      const themed = await renderThemeTemplateHtml(
        { kind: "singular", contentType: "page", slug: page.template ?? "" },
        withHeader,
        templateBlockContext({ content: null, formattedDate: null, contentBodyHtml: bodyHtml }, withHeader),
        viewData,
      );
      return themed ?? (await renderPage("template", { ...withHeader, ...viewData, bodyHtml }));
    },
    page.status,
  );
}

/** Render the site's normal themed 404 for routes intercepted before this router. */
export async function sendPublicNotFound(req: Request, res: Response): Promise<void> {
  if (!(await ensureSiteIsPublic(req, res))) return;
  await sendPublicHtml(
    req,
    res,
    `${req.path}:404`,
    false,
    async () => {
      const ctx = await buildPageContext(req, res, req.path, false);
      return renderNotFoundHtml(ctx, req, res, req.path);
    },
    404,
  );
}

/** Render the site's themed 403 (blocked request) for callers that need one. */
export async function sendPublicForbidden(req: Request, res: Response): Promise<void> {
  if (!(await ensureSiteIsPublic(req, res))) return;
  await sendPublicHtml(
    req,
    res,
    `${req.path}:403`,
    false,
    async () => {
      const ctx = await buildPageContext(req, res, req.path, false);
      return renderConfiguredErrorHtml("403", ctx, req, res, req.path);
    },
    403,
  );
}

/** Render the site's themed 410 (permanently removed) for callers that need one. */
export async function sendPublicGone(req: Request, res: Response): Promise<void> {
  if (!(await ensureSiteIsPublic(req, res))) return;
  await sendPublicHtml(
    req,
    res,
    `${req.path}:410`,
    false,
    async () => {
      const ctx = await buildPageContext(req, res, req.path, false);
      return renderConfiguredErrorHtml("410", ctx, req, res, req.path);
    },
    410,
  );
}

/** Render the site's themed 429 (rate-limited) for callers that need one. */
export async function sendPublicRateLimited(
  req: Request,
  res: Response,
  retryAfterSeconds?: number,
): Promise<void> {
  if (typeof retryAfterSeconds === "number" && retryAfterSeconds > 0) {
    res.setHeader("Retry-After", String(Math.ceil(retryAfterSeconds)));
  }
  if (!(await ensureSiteIsPublic(req, res))) return;
  await sendPublicHtml(
    req,
    res,
    `${req.path}:429`,
    false,
    async () => {
      const ctx = await buildPageContext(req, res, req.path, false);
      return renderConfiguredErrorHtml("429", ctx, req, res, req.path);
    },
    429,
  );
}

/**
 * The dependency-free 500 fallback (justflows-ce#92) for a route handler's own
 * catch block. Never touches anything but a best-effort settings read, and
 * that read is itself wrapped so a database outage — quite possibly the
 * reason the caller is here — cannot turn this into a second failure.
 */
async function sendPublicServerError(req: Request, res: Response): Promise<void> {
  let heading: string | undefined;
  let message: string | undefined;
  try {
    const siteId = await getSiteId();
    if (siteId) {
      const config = await getErrorPageConfig(siteId);
      heading = config["500"]?.heading;
      message = config["500"]?.message;
    }
  } catch {
    // Fall back to the static page's own generic copy below.
  }
  res.setHeader("Cache-Control", "private, no-store");
  res
    .status(500)
    .type("html")
    .send(
      renderStaticErrorPage("500", {
        heading,
        message,
        locale: detectStaticErrorLocale(req.path, req.get("accept-language")),
      }),
    );
}

/**
 * hreflang alternates for a public page: one entry per active locale, plus an
 * `x-default` pointing at the default language. Every active locale is listed —
 * even one without its own translated row — because the site still serves that
 * locale's URL (falling back to the default language) and a page must always
 * reference itself. When a locale has a real translation, its own permalink
 * (`href`, with type base and locale prefix) is used, else `/{slug}` under that
 * locale's prefix; otherwise the current locale-stripped path is reused under
 * that locale's prefix. With `origin` every href is absolute. Returns `[]` for
 * single-language sites.
 */
export function hreflangAlternates(opts: {
  activeLocales: string[];
  defaultLocale: string;
  currentPath: string;
  translations: Array<{ locale: string; slug: string; href?: string }>;
  origin?: string;
}): HtmlAlternate[] {
  const { activeLocales, defaultLocale, translations } = opts;
  if (activeLocales.length < 2) return [];
  const origin = (opts.origin ?? "").replace(/\/+$/, "");
  const currentPath = opts.currentPath.startsWith("/") ? opts.currentPath : `/${opts.currentPath}`;
  const byLocale = new Map(translations.map((t) => [t.locale, t]));
  const links = activeLocales.map((locale) => {
    const translation = byLocale.get(locale);
    const permalink = translation?.href;
    const href = isSiteRootPath(permalink)
      ? permalink
      : localePath(locale, translation?.slug ? `/${translation.slug}` : currentPath, defaultLocale);
    return { locale, href: `${origin}${href}` };
  });
  const canonical = links.find((l) => l.locale === defaultLocale) ?? links[0];
  if (canonical) links.push({ locale: "x-default", href: canonical.href });
  return links;
}

/** A path on this site (`/…`), not a protocol-relative URL (`//host`). */
function isSiteRootPath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}

/** `x-default`, or a BCP 47 style language tag such as `nl`, `en-US`, or `zh-Hant-TW`. */
const HREFLANG_LOCALE = /^(?:x-default|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*)$/;

/**
 * What a plugin returned from `html.alternates`, made safe to print: entries
 * need a valid language tag and an absolute http(s) URL (a site-root path gets
 * the site origin), and only the first entry per language is kept, so a page
 * never lists two URLs for one language.
 */
export function sanitizeHtmlAlternates(value: unknown, origin: string): HtmlAlternate[] {
  if (!Array.isArray(value)) return [];
  const base = origin.replace(/\/+$/, "");
  const seen = new Set<string>();
  const out: HtmlAlternate[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { locale, href } = entry as { locale?: unknown; href?: unknown };
    if (typeof locale !== "string" || !HREFLANG_LOCALE.test(locale) || typeof href !== "string") continue;
    const raw = href.trim();
    let absolute: string;
    if (isSiteRootPath(raw)) {
      if (!base) continue;
      absolute = `${base}${raw}`;
    } else {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        continue;
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      absolute = url.href;
    }
    const key = locale.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ locale, href: absolute });
  }
  return out;
}

/**
 * `og:image` for a page: its own image, else the site logo (crawlers skip SVG),
 * else the `og` placeholder. `""` when placeholders are off and nothing else fits.
 */
/** The site's share image for pages without their own: the logo (not an SVG), else the `og` placeholder. */
async function shareImageFor(siteId: string, logoUrl: string | undefined): Promise<string> {
  const logo = (logoUrl ?? "").trim();
  if (logo && !/\.svg(?:[?#]|$)/i.test(logo)) return logo;
  return (await resolvePlaceholder("og", siteId))?.src ?? "";
}

async function renderPage(view: string, data: Record<string, unknown>): Promise<string> {
  const pageData = { ...data, localePath, justflowsVersion: getJustflowsVersion() };
  const hooks = getRuntimeHooks();
  const siteId = (await getSiteId()) ?? "";
  const content = data.content as
    { id?: string; type?: string; title?: string; excerpt?: string | null; fields?: Record<string, unknown>; translationGroupId?: string | null } | undefined;
  const typeSettings = siteId && content?.type ? await getContentTypeSettings(siteId, content.type) : null;
  const indexable = typeSettings?.seo !== false;
  /** The entry's own "Search engine indexing", or its type's (justflows-ce: per-page noindex); always for an error page. */
  const noindex = Boolean(
    content &&
      (resolveEntryIndexing(typeSettings, content.fields) === "noindex" ||
        (siteId && content.id && (await errorPageMatcher(siteId))({ id: String(content.id), translationGroupId: content.translationGroupId }))),
  );
  const pageTitle = String(content?.title ?? "").trim() || String(data.title ?? "");
  let headExtra = "";
  let documentTitle = pageTitle;
  const identity = data.identity as Awaited<ReturnType<typeof loadIdentity>> | undefined;
  const origin = siteOrigin();
  const publicPath = String(data.publicPath ?? data.restPath ?? "/");
  const canonicalPath = typeof data.canonicalPath === "string" ? data.canonicalPath : publicPath;
  /** What plugins see of this page in `html.title`, `html.canonical`, `html.alternates`, and `html.head`. */
  const page: PublicPageContext = {
    siteId,
    path: String(data.restPath ?? "/"),
    locale: String(data.locale ?? ""),
    title: pageTitle,
    ...(content?.id ? { contentId: String(content.id) } : {}),
    ...(content?.type ? { contentType: content.type } : {}),
    ...(content?.fields ? { fields: content.fields } : {}),
    description: String(content?.excerpt ?? "").trim() || String(data.seoDescription ?? ""),
    canonical: `${origin}${canonicalPath.startsWith("/") ? canonicalPath : `/${canonicalPath}`}`,
    origin,
    indexable,
    ...(noindex ? { noindex: true } : {}),
  };
  if (siteId && hooks.has("html.head")) page.image = await shareImageFor(siteId, identity?.logoUrl);
  if (siteId && indexable) {
    if (hooks.has("html.title")) {
      const titled = await hooks.applyFilter("html.title", pageTitle, page, { siteId, source: "http" }).catch(() => pageTitle);
      if (typeof titled === "string" && titled.trim()) documentTitle = titled;
    }
    let canonical = page.canonical ?? "";
    if (hooks.has("html.canonical")) {
      const chosen = await hooks.applyFilter("html.canonical", canonical, page, { siteId, source: "http" }).catch(() => canonical);
      canonical = typeof chosen === "string" ? chosen.trim() : canonical;
    }
    if (canonical) headExtra = `<link rel="canonical" href="${esc(canonical)}">`;
  }
  const faviconHead = buildFaviconHeadHtml(identity?.faviconUrl ?? "");
  if (faviconHead) {
    headExtra = headExtra ? `${faviconHead}\n${headExtra}` : faviconHead;
  }
  // Auto-enqueued client assets declared by active plugins (`manifest.assets`).
  const { renderPluginAssetHeadHtml, pluginBlockAssetTags } = await import("../../lib/plugins/plugin-assets.js");
  const pluginAssetHead = await renderPluginAssetHeadHtml();
  if (pluginAssetHead) {
    headExtra = headExtra ? `${headExtra}\n${pluginAssetHead}` : pluginAssetHead;
  }
  const layoutCss = typeof data.layoutCss === "string" ? data.layoutCss : "";
  if (/^body\.jf-layout-[a-z0-9-]+\{(?:--max-width:[0-9]+px;)?(?:--max-width-wide:[0-9]+px;)?\}$/.test(layoutCss)) {
    const style = `<style>${layoutCss}</style>`;
    headExtra = headExtra ? `${headExtra}\n${style}` : style;
  }
  // Plugins ship their own enhancement scripts via `manifest.assets`, so they
  // are already in `pluginAssetHead` above.
  let pwaBody = "";
  if (siteId && !data.preview) {
    const { getPwaSettings } = await import("../../lib/pwa/pwa-settings.js");
    const { buildPwaHeadHtml, buildPwaBodyHtml } = await import("../../lib/pwa/pwa-public.js");
    const pwaSettings = await getPwaSettings(siteId);
    // A theme or plugin may already emit its own manifest link; never duplicate it.
    if (!headExtra.includes('rel="manifest"')) {
      const pwaHead = buildPwaHeadHtml(pwaSettings);
      if (pwaHead) headExtra = headExtra ? `${headExtra}\n${pwaHead}` : pwaHead;
    }
    const pwaTranslate = typeof data.t === "function"
      ? data.t as (key: string) => string
      : createTranslator(await loadCatalog(String(data.locale ?? "en")));
    pwaBody = buildPwaBodyHtml(pwaSettings, pwaTranslate);
  }
  if (hooks.has("html.head")) {
    headExtra = await hooks.applyFilter("html.head", headExtra, page, { siteId, source: "http" });
  }
  /** Custom code (justflows-ce#94), after plugins so a plugin cannot rewrite it. */
  let customBodyEnd = "";
  if (siteId) {
    const { renderCustomCode } = await import("../../lib/custom-code/custom-code.js");
    const custom = await renderCustomCode(siteId, {
      contentId: content?.id ? String(content.id) : undefined,
      preview: Boolean(data.preview),
      privateAccount: Boolean(data.privateAccount),
    }).catch(() => ({ head: "", bodyStart: "", bodyEnd: "" }));
    if (custom.head) headExtra = headExtra ? `${headExtra}\n${custom.head}` : custom.head;
    if (custom.bodyStart) pwaBody = `${custom.bodyStart}${pwaBody}`;
    customBodyEnd = custom.bodyEnd;
  }
  const body = await ejs.renderFile(path.join(templateDir, `${view}.ejs`), pageData);
  let analyticsHead = "";
  /**
   * Tracking markup comes from plugins: a tag provider appends at a low
   * priority and a consent plugin gates the result. Never on a preview or a
   * private account page. Sync — this is a render path.
   */
  if (!data.preview && !data.privateAccount && siteId && hooks.has("analytics.head")) {
    /**
     * A consent plugin reports whether this site will rewrite the tag.
     * The host passes that on; a tag plugin does not look up a consent plugin by id.
     */
    const gated = hooks.has("analytics.consentGate")
      ? hooks.applyFilterSync<boolean>("analytics.consentGate", false, { siteId }, { siteId, source: "http" }) === true
      : false;
    analyticsHead = hooks.applyFilterSync(
      "analytics.head",
      analyticsHead,
      { siteId, path: String(data.restPath ?? "/"), gated },
      { siteId, source: "http" },
    );
  }
  const rawTranslations = Array.isArray(data.alternates)
    ? (data.alternates as Array<{ locale?: unknown; slug?: unknown; href?: unknown }>).flatMap((t) =>
        t && typeof t.locale === "string"
          ? [{
              locale: t.locale,
              slug: typeof t.slug === "string" ? t.slug : "",
              ...(typeof t.href === "string" ? { href: t.href } : {}),
            }]
          : [],
      )
    : [];
  /** A noindex page is not advertised as any language's version either. */
  const hreflangAllowed = view !== "404" && data.discourageSearchEngines !== true && !noindex;
  let hreflangLinks: HtmlAlternate[] =
    !hreflangAllowed ||
    /**
     * An untranslated entry shown under another locale's URL canonicalises to
     * the original, so it must not advertise itself as that locale's version.
     */
    typeof data.canonicalPath === "string" ||
    !Array.isArray(data.activeLocales)
      ? []
      : hreflangAlternates({
          activeLocales: data.activeLocales as string[],
          defaultLocale: String(data.defaultLocale ?? ""),
          currentPath: String(data.restPath ?? "/"),
          translations: rawTranslations,
          origin,
        });
  if (siteId && hreflangAllowed && hooks.has("html.alternates")) {
    const seed = hreflangLinks.map((link) => ({ ...link }));
    const chosen = await hooks
      .applyFilter("html.alternates", seed, page, { siteId, source: "http" })
      .catch(() => hreflangLinks);
    hreflangLinks = sanitizeHtmlAlternates(chosen, origin);
  }

  const [themeCssHref, themeJsVersion] = await Promise.all([
    data.preview ? "/theme.css?preview=1" : themeCssVersion().then((v) => `/theme.css?v=${v}`, () => "/theme.css"),
    themeScriptsVersion().catch(() => ""),
  ]);
  const documentHtml = await ejs.renderFile(path.join(templateDir, "layout.ejs"), {
    ...pageData,
    /** Writing direction of the page's language, for `<html dir>` (justflows-ce#307). */
    dir: textDirection(String((pageData as { locale?: unknown }).locale ?? data.locale ?? "en")),
    body,
    headExtra,
    analyticsHead,
    pwaBody,
    hreflangLinks,
    noindex,
    title: documentTitle,
    themeCssHref,
  });
  const html = await renderSiteBuildingBlocks(documentHtml, {
    siteId, locale: String(data.locale ?? "en"),
    homePath: localePath(String(data.locale ?? "en"), "/", String(data.defaultLocale ?? "en")),
    path: String(data.publicPath ?? data.restPath ?? "/"), query: String(data.blockQuery ?? ""),
    title: String(content?.title ?? data.title ?? ""),
    identity: identity ?? { siteTitle: "", tagline: "", logoUrl: "" },
    renderNavigation: typeof data.renderBlockNavigation === "function" ? data.renderBlockNavigation as NonNullable<Parameters<typeof renderSiteBuildingBlocks>[1]["renderNavigation"]> : undefined,
    loadNavigation: typeof data.loadBlockNavigation === "function" ? data.loadBlockNavigation as (slug: string) => Promise<RenderableNavItem[]> : undefined,
    primary: Array.isArray(data.navItems) ? data.navItems as RenderableNavItem[] : [],
    footer: Array.isArray(data.footerNavItems) ? data.footerNavItems as RenderableNavItem[] : [],
  });
  /** Scripts are picked from the finished page, header and footer included. */
  const [pluginAssets, themeAssets] = await Promise.all([pluginBlockAssetTags(html), themeBlockAssetTags(html)]);
  return applyPageScripts(html, {
    styles: [...pluginAssets.styles, ...themeAssets.styles],
    body: [
      ...pluginAssets.body,
      ...themeAssets.body,
      ...(themeJsVersion ? [`<script src="/theme.js?v=${themeJsVersion}" defer></script>`] : []),
      ...(customBodyEnd ? [customBodyEnd] : []),
    ],
  });
}

type SiteWidgetCtx = Parameters<typeof withSiteWidgets>[1];

interface TemplateRenderOpts {
  submittedFormId?: string;
  blogCtx?: BlogPostListRenderContext;
  commentCtx?: CommentsRenderContext;
  preview?: boolean;
  /**
   * The content's own blocks and how to render them, so a template's style
   * defaults can be applied beneath their values (justflows-ce#301). The body
   * is rendered again only when the template actually has defaults.
   */
  contentBlocks?: BlockNode[];
  renderContent?: (blocks: BlockNode[]) => Promise<string>;
}

/** The page context fields widget areas need: the site, its locale, and preview. */
type WidgetPageCtx = SiteWidgetCtx & { siteId: string; locale: string; defaultLocale?: string };

function widgetMenuItems(items: Array<{ label: string; url: string; target?: string; children?: unknown[] }>): WidgetMenuItem[] {
  return items.map((item) => ({
    label: item.label,
    url: item.url,
    ...(item.target ? { target: item.target } : {}),
    ...(Array.isArray(item.children) && item.children.length
      ? { children: widgetMenuItems(item.children as typeof items) }
      : {}),
  }));
}

/** Menus, recent posts, and the search URL for the core widgets in an area. */
function coreWidgetSource(page: WidgetPageCtx, preview: boolean) {
  const defaultLocale = page.defaultLocale ?? page.locale;
  return {
    menu: async (slug: string) =>
      widgetMenuItems(await getNavItemsForMenuSlug(slug, page.locale, defaultLocale, preview)),
    recentPosts: async (limit: number) => {
      const { items } = await listPublishedPostsPage(page.siteId, page.locale, { limit, offset: 0 });
      const [hrefs, dates] = await Promise.all([
        contentPermalinks(items),
        Promise.all(items.map((post) => (post.publishedAt ? formatContentDate(post.publishedAt) : Promise.resolve("")))),
      ]);
      return items.map((post, i) => ({ title: post.title, href: hrefs[i] ?? "#", date: dates[i] ?? "" }));
    },
    searchAction: () => localePath(page.locale, "/search", defaultLocale),
  };
}

/** The site's widget areas and per-type layout, cached with the theme layer. */
async function loadWidgetSetup(
  siteId: string,
  preview: boolean,
): Promise<{ areas: WidgetArea[]; rules: Record<string, WidgetLayoutRule> }> {
  return rememberPublic(
    `${THEME_MODS_PREFIX}widget-setup:${siteId}`,
    async () => ({ areas: await listWidgetAreas(siteId), rules: await getWidgetLayout(siteId) }),
    preview,
  );
}

/**
 * One widget area as `<aside>` markup for this request's locale ("" when
 * empty), plus the area's own width.
 */
async function renderWidgetAreaForPage(
  area: WidgetArea,
  page: WidgetPageCtx,
  opts: TemplateRenderOpts,
): Promise<{ html: string; width: number | null }> {
  const preview = opts.preview ?? false;
  const resolved = await rememberPublic(
    `${THEME_MODS_PREFIX}widget-area:${page.siteId}:${area.key}:${page.locale}`,
    () => resolveWidgetArea(page.siteId, area, page.locale, preview),
    preview,
  );
  if (!resolved.blocks.length) return { html: "", width: resolved.width };
  const blocks = await withCoreWidgetData(resolved.blocks, coreWidgetSource(page, preview));
  const html = withSiteWidgets(
    await renderBlocksHtml(blocks, opts.submittedFormId, opts.blogCtx, opts.commentCtx),
    page,
  );
  return { html: widgetAreaHtml(area, html, resolved.width), width: resolved.width };
}

/**
 * Wrap a content type's page body in the widget layout assigned to that type
 * (Appearance → Widgets). Unchanged when the type has no area or
 * the area is empty.
 */
async function applyContentTypeWidgets(
  bodyHtml: string,
  contentType: string,
  page: WidgetPageCtx,
  opts: TemplateRenderOpts,
): Promise<string> {
  if (!page.siteId) return bodyHtml;
  const { areas, rules } = await loadWidgetSetup(page.siteId, opts.preview ?? false);
  const layout = layoutForContentType(contentType, areas, rules);
  if (!layout) return bodyHtml;
  const rendered = await renderWidgetAreaForPage(layout.area, page, opts);
  return withWidgetLayout(bodyHtml, layout.position, rendered.html, rendered.width);
}

/**
 * Build the {@link TemplateBlockContext} for a request, wiring `core.template-part`
 * to render the active theme's `parts/<slug>.json` through the same header ctx
 * and widgets as the rest of the page, and `core.widget-area` to the site's
 * widget areas.
 */
function templateBlockContext(
  base: Omit<TemplateBlockContext, "renderPart" | "renderWidgetArea">,
  withHeader: WidgetPageCtx,
  opts: TemplateRenderOpts = {},
): TemplateBlockContext {
  return {
    ...base,
    renderPart: async (slug) => {
      const partBlocks = await resolveThemePartBlocks(slug, opts.preview ?? false);
      if (!partBlocks?.length) return "";
      return withSiteWidgets(
        await renderBlocksHtml(partBlocks, opts.submittedFormId, opts.blogCtx, opts.commentCtx),
        withHeader,
      );
    },
    renderWidgetArea: async (key) => {
      if (!withHeader.siteId) return "";
      const { areas } = await loadWidgetSetup(withHeader.siteId, opts.preview ?? false);
      const area = areas.find((row) => row.key === key);
      return area ? (await renderWidgetAreaForPage(area, withHeader, opts)).html : "";
    },
  };
}

/**
 * When the active theme ships a `templates/<slug>.json` for this request, render
 * it through the block tree (context blocks resolving `templateCtx`) into the
 * `template` view. Returns `null` when the theme has no matching template, so
 * the caller falls back to its built-in EJS view (`single` / `home` / `404`).
 */
async function renderThemeTemplateHtml(
  query: TemplateQuery,
  withHeader: WidgetPageCtx & Record<string, unknown>,
  templateCtx: TemplateBlockContext,
  viewData: Record<string, unknown>,
  opts: TemplateRenderOpts = {},
): Promise<string | null> {
  const tpl = await resolvePublicTemplate(query, opts.preview ?? false);
  if (!tpl) return null;
  let ctxForTemplate = templateCtx;
  if (tpl.templateDefaults && opts.contentBlocks?.length && opts.renderContent) {
    const styled = applyTemplateDefaults(opts.contentBlocks, tpl.templateDefaults);
    if (styled !== opts.contentBlocks) ctxForTemplate = { ...templateCtx, contentBodyHtml: await opts.renderContent(styled) };
  }
  let bodyHtml = withSiteWidgets(
    await renderBlocksHtml(
      tpl.blocks,
      opts.submittedFormId,
      opts.blogCtx,
      opts.commentCtx,
      ctxForTemplate,
    ),
    withHeader,
  );
  // A template that places its own widget area owns the layout.
  if (query.kind === "singular" && !blocksPlaceWidgetArea(tpl.blocks)) {
    bodyHtml = await applyContentTypeWidgets(bodyHtml, query.contentType, withHeader, opts);
  }
  return renderPage("template", { ...withHeader, ...viewData, bodyHtml });
}

type PageCtx = Awaited<ReturnType<typeof buildPageContext>>;

type ErrorClass = "404" | "403" | "410" | "429";

const ERROR_TEMPLATE_QUERY: Record<ErrorClass, TemplateQuery> = {
  "404": { kind: "notFound" },
  "403": { kind: "forbidden" },
  "410": { kind: "gone" },
  "429": { kind: "rateLimited" },
};

const ERROR_TITLE_KEY: Record<ErrorClass, string> = {
  "404": "404.title",
  "403": "errors.403.title",
  "410": "errors.410.title",
  "429": "errors.429.title",
};

/**
 * The themed page for one of the four DB-backed error classes, honoring the
 * admin's chosen source: a specific published page, the theme's own template
 * (`templates/403.json`, …, or the shared `templates/error.json` fallback),
 * or the built-in default. Falls through gracefully at every step — a
 * deleted/unpublished chosen page, or a theme with no matching template, never
 * fails the response, it just resolves to the next source.
 */
async function renderConfiguredErrorHtml(
  errorClass: ErrorClass,
  ctx: PageCtx,
  req: Request,
  res: Response,
  reqPath: string,
): Promise<string> {
  const entry = ctx.siteId
    ? await getErrorPageSource(ctx.siteId, errorClass)
    : { source: "theme" as const };

  if (entry.source === "page" && entry.pageId && ctx.siteId) {
    const resolved = await resolveErrorPageContent(ctx.siteId, ctx.locale, entry.pageId);
    if (resolved) {
      return renderSinglePageHtml(
        req,
        res,
        reqPath,
        resolved.slug,
        resolved.locale,
        false,
        [],
        1,
        reqPath,
        resolved,
      );
    }
  }

  if (entry.source !== "builtin") {
    const opts: TemplateRenderOpts = { preview: ctx.preview };
    const templateHtml = await renderThemeTemplateHtml(
      ERROR_TEMPLATE_QUERY[errorClass],
      ctx,
      templateBlockContext(
        { content: null, formattedDate: null, contentBodyHtml: "" },
        ctx,
        opts,
      ),
      { title: ctx.t(ERROR_TITLE_KEY[errorClass]), mainClass: "site-main" },
      opts,
    );
    if (templateHtml) return templateHtml;
  }

  if (errorClass === "404") return renderPage("404", { ...ctx, title: ctx.t("404.title") });
  return renderPage("error", {
    ...ctx,
    errorClass,
    title: ctx.t(ERROR_TITLE_KEY[errorClass]),
    body: ctx.t(`errors.${errorClass}.body`),
  });
}

/** The themed 404 — see {@link renderConfiguredErrorHtml}. */
async function renderNotFoundHtml(
  ctx: PageCtx,
  req: Request,
  res: Response,
  reqPath: string,
): Promise<string> {
  return renderConfiguredErrorHtml("404", ctx, req, res, reqPath);
}

/** Render the root site's editable system page for an unknown multisite hostname. */
export async function renderMultisiteNotFoundPage(req: Request, res: Response): Promise<void> {
  const siteId = await getSiteId();
  const config = siteId ? await getErrorPageConfig(siteId) : {};
  const pageId = config.websiteNotFound?.source === "page"
    ? config.websiteNotFound.pageId
    : null;
  const page = pageId && siteId
    ? await resolveErrorPageContent(siteId, await getDefaultLocale(siteId), pageId)
    : null;
  let html: string;
  if (page) {
    html = await renderSinglePageHtml(req, res, req.path || "/", page.slug, page.locale, false, [], 1, "/", page);
    html = rootSiteNavigationUrls(html, siteOrigin());
  } else {
    html = await ejs.renderFile(path.join(templateDir, "multisite-not-found.ejs"), {
      locale: "en",
      title: "Website not found",
      bodyHtml: "<h1>Website not found</h1><p>This website does not exist, is no longer available, or the address was entered incorrectly.</p>",
    });
  }
  res
    .status(404)
    .set("Cache-Control", "public, max-age=60")
    .set("X-Robots-Tag", "noindex, nofollow, noarchive")
    .type("html")
    .send(html);
}

/** Assets stay same-origin through the fallback asset proxy; navigation and forms leave the unknown host for the root site. */
function rootSiteNavigationUrls(html: string, origin: string): string {
  const escapedOrigin = origin.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return html.replace(/(<(?:a|form)\b[^>]*?\b(?:href|action))=(['"])\/(?!\/)/gi, `$1=$2${escapedOrigin}/`);
}

function languageLinksFor(
  languages: Array<{ code: string; nativeName: string }>,
  currentLocale: string,
  restPath: string,
  defaultLocale: string,
  translations: Array<{ locale: string; slug: string; href?: string }> = [],
): Array<{
  code: string;
  name: string;
  href: string;
  current: boolean;
  displayCode: string;
  shortCode: string;
  flag: string;
  countryName: string;
}> {
  const slugByLocale = new Map(translations.map((tr) => [tr.locale, tr.slug]));
  return languages.map((lang) => {
    const translatedSlug = slugByLocale.get(lang.code);
    const path = translatedSlug ? `/${translatedSlug}` : restPath;
    return {
      code: lang.code,
      name: lang.nativeName,
      href:
        translations.find((tr) => tr.locale === lang.code)?.href ??
        localePath(lang.code, path, defaultLocale),
      current: lang.code === currentLocale,
      displayCode: displayLocaleCode(lang.code),
      ...localePresentation(lang.code),
    };
  });
}

async function buildPageContext(req: Request, res: Response, reqPath: string, preview = false) {
  /** Before any block renders, so the theme's per-block asset types are marked. */
  await activeThemeBlockAssets();
  const activeLocales = await getActiveLocaleCodes();
  const defaultLocale = await getDefaultLocale();
  const languages = await listLanguages(undefined, true);
  const { locale: prefixLocale, restPath } = parseLocalePrefix(reqPath, activeLocales);

  let locale = prefixLocale ?? defaultLocale;
  locale = await resolveContentLocale(locale);

  const catalog = await loadCatalog(locale);
  const t = createTranslator(catalog);
  const identity = await loadIdentity(preview, locale);
  const cssProviderAssets = await loadCssProviderAssets();
  const mods = await loadThemeMods(preview);
  const discourageSearchEngines = await shouldDiscourageSearchEngines();
  const { header: headerMenuSlug, footer: footerMenuSlug } = getNavigationMenuSlugs(mods);
  const navMenuSlug = headerMenuSlug ?? "primary";
  const navFooterMenuSlug = footerMenuSlug ?? "footer";
  const navItems = await loadNavItems(req, res, navMenuSlug, locale, defaultLocale, preview);
  const footerNavItems = await loadNavItems(
    req,
    res,
    navFooterMenuSlug,
    locale,
    defaultLocale,
    preview,
  );
  const menuDesignSiteId = await getSiteId();
  const menuDesign = menuDesignSiteId
    ? await loadMenuDesign(menuDesignSiteId, navMenuSlug, preview)
    : null;
  const footerMenuDesign = menuDesignSiteId
    ? await loadMenuDesign(menuDesignSiteId, navFooterMenuSlug, preview)
    : null;

  const languageLinks = languageLinksFor(languages, locale, restPath, defaultLocale);
  const publicPath = localePath(locale, restPath, defaultLocale);
  const general = await getGeneralSettings();

  // Site-wide chrome edited as blocks. Empty means the site never customised
  // one, so the layout keeps its built-in footer rather than rendering nothing.
  const siteId = await getSiteId();

  // The site header library. A page without its own ref renders the library
  // default; pages resolve their chosen entry in applyPageHeader below.
  const headerLib: SiteHeaderLibrary = siteId
    ? await rememberPublic(
        `${SITE_CTX_PREFIX}${siteId}:header:lib:${preview ? "preview" : "live"}`,
        () => getEffectiveSiteHeaderLibrary(siteId, preview),
        preview,
      )
    : emptyLibrary();
  const header = await resolveHeaderConfig({
    siteId: siteId ?? "",
    library: headerLib,
    ref: SITE_DEFAULT_HEADER_REF,
    locale,
    defaultLocale,
  });
  const headerBlocksHtml = header.blocks.length
    ? withSiteWidgets(await renderBlocksHtml(header.blocks), {
        languageLinks,
        usersCanRegister: general.usersCanRegister,
        t,
      })
    : "";

  const activeTheme = siteId ? await getActiveTheme(siteId) : null;
  const footerBlocks = siteId
    ? await rememberPublic(
        `template-part:footer:${siteId}:${activeTheme?.theme_id ?? "none"}:${preview ? "preview" : "live"}`,
        async () => {
          const { getEffectiveTemplatePart } = await import("../../lib/rendering/template-parts.js");
          const stored = await getEffectiveTemplatePart(siteId, "footer", preview);
          if (stored.length > 0) return stored;
          // Site never customised a footer — fall back to the active theme's
          // default (`demo/footer.json`), like the homepage falls back to
          // `demo/home.json`. Empty here means the layout keeps its built-in footer.
          if (!activeTheme) return [];
          const { loadThemeDemoFooter } = await import("../../lib/themes/theme-files.js");
          return loadThemeDemoFooter(activeTheme.theme_id, themeInstalledPath(activeTheme)) ?? [];
        },
        preview,
      )
    : [];
  const footerBlocksHtml =
    footerBlocks.length > 0
      ? withSiteWidgets(await renderBlocksHtml(footerBlocks), {
          languageLinks: languageLinksFor(languages, locale, restPath, defaultLocale),
          usersCanRegister: general.usersCanRegister,
          t,
        })
      : "";

  return {
    locale,
    defaultLocale,
    restPath,
    publicPath,
    activeLocales,
    languages,
    languageLinks,
    identity,
    navItems,
    menuDesign,
    footerNavItems,
    footerMenuDesign,
    footerBlocksHtml,
    headerMenuSlug,
    footerMenuSlug,
    t,
    title: identity.siteTitle,
    preview,
    discourageSearchEngines: res.locals.jfPrivateContent === true || discourageSearchEngines,
    privateAccount: res.locals.jfPrivateContent === true,
    blockQuery: req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?") + 1) : "",
    loadBlockNavigation: (menuSlug: string) => loadNavItems(req, res, menuSlug, locale, defaultLocale, preview),
    renderBlockNavigation: (items: RenderableNavItem[], props: Record<string, unknown>, id: string) => ejs.renderFile(path.join(templateDir, "partials", "nav-menu.ejs"), {
      items, menuId: id, currentPath: publicPath, collapseMenu: props.mobileCollapse,
      menuDesign: {
        ...(props.source === "footer" ? footerMenuDesign : menuDesign),
        layout: props.menuLayout === "inherit" ? (props.source === "footer" ? footerMenuDesign?.layout : menuDesign?.layout) || "horizontal" : props.menuLayout,
        activation: props.activation === "inherit" ? (props.source === "footer" ? footerMenuDesign?.activation : menuDesign?.activation) || "click" : props.activation,
        breakpoint: props.breakpoint, mobilePattern: props.mobilePattern,
      },
      t: (key: string) => key === "menus.toggleMenu" ? String(props.menuLabel) : t(key),
    }),
    cssProviderStylesheets: cssProviderAssets.stylesheets,
    header,
    headerBrand: headerBrandFlags(header, identity.logoUrl),
    headerBlocksHtml,
    headerLib,
    siteId: siteId ?? "",
    usersCanRegister: general.usersCanRegister,
  };
}

async function applyPageHeader<T extends Awaited<ReturnType<typeof buildPageContext>>>(
  req: Request,
  res: Response,
  ctx: T,
  fields: Record<string, unknown> | undefined,
  preview: boolean,
  submittedFormId?: string,
  content?: { id?: string; type?: string },
): Promise<T & { header: PageHeaderConfig; headerBlocksHtml: string }> {
  const header = await resolveHeaderConfig({
    siteId: ctx.siteId,
    library: ctx.headerLib,
    ref: headerRefFromContentFields(fields),
    locale: ctx.locale,
    defaultLocale: ctx.defaultLocale,
    content,
  });
  const menuSlug = resolveHeaderMenuSlug(header, ctx.headerMenuSlug);
  const navItems = menuSlug
    ? await loadNavItems(req, res, menuSlug, ctx.locale, ctx.defaultLocale, preview)
    : [];
  const menuDesign =
    menuSlug && ctx.siteId ? await loadMenuDesign(ctx.siteId, menuSlug, preview) : null;
  const withHeader = {
    ...ctx,
    header,
    headerBrand: headerBrandFlags(header, ctx.identity.logoUrl),
    navItems,
    menuDesign,
    headerMenuSlug: menuSlug,
  };
  const headerBlocksHtml = header.blocks.length
    ? withSiteWidgets(await renderBlocksHtml(header.blocks, submittedFormId), withHeader)
    : "";
  return { ...withHeader, headerBlocksHtml };
}

function previewQuery(req: Request): string {
  return req.query.preview === "1" ? "?preview=1" : "";
}

/**
 * Send /nl-nl/about-us to /nl-NL/about-us when casing differs from the stored tag.
 *
 * The result is never attacker-steerable into an open redirect: `parseLocalePrefix`
 * splits `reqPath` on "/" and drops empty segments, so a crafted `//evil.com/x`
 * collapses to `["evil.com", "x"]` — "evil.com" cannot match a real locale code in
 * `activeLocales`, so `locale` comes back null and this returns null before
 * `localePath` ever runs. When it does match, `localePath` rebuilds the path as
 * `/${locale}` + the filtered, re-joined rest segments, which can never contain a
 * leading "//" or a scheme. Every caller appends only the fixed `previewQuery()`
 * literal, never anything else from the request.
 */
function canonicalLocaleRedirect(
  reqPath: string,
  activeLocales: string[],
  defaultLocale: string,
): string | null {
  const { locale, restPath } = parseLocalePrefix(reqPath, activeLocales);
  if (!locale) return null;
  const canonical = localePath(locale, restPath, defaultLocale);
  const current = reqPath.replace(/\/+$/, "") || "/";
  const target = canonical.replace(/\/+$/, "") || "/";
  return current !== target ? canonical : null;
}

/** If this URL used another locale's slug, send the visitor to the translation's own slug. */
function translatedSlugPath(
  content: { locale: string; slug: string },
  requestedSlug: string,
  requestedLocale: string,
  defaultLocale: string,
): string | null {
  if (content.locale !== requestedLocale || content.slug === requestedSlug) return null;
  return localePath(content.locale, `/${content.slug}`, defaultLocale);
}

async function renderHomeHtml(
  req: Request,
  res: Response,
  reqPath: string,
  preview: boolean,
): Promise<string> {
  const ctx = await buildPageContext(req, res, reqPath, preview);
  const siteId = await getSiteId();
  const home = siteId ? await getVisibleHomeContent(siteId, ctx.locale, preview) : null;
  const withHeader = await applyPageHeader(
    req,
    res,
    ctx,
    home?.fields,
    preview,
    submittedFormIdFrom(req),
    {
      id: home ? String(home.id) : undefined,
      type: home ? String(home.type) : undefined,
    },
  );
  const blogCtx = await buildBlogRenderContext(ctx.locale, 1, reqPath);

  let bodyHtml: string | undefined;
  if (home) {
    bodyHtml = withSiteWidgets(
      applyFootnotes(
        await applyContentRender(
          await renderBlocksHtml(
            await applyContentBlocks(home.blocks.blocks, home, ctx.locale),
            submittedFormIdFrom(req),
            blogCtx,
          ),
          home,
        ),
      ),
      withHeader,
    );
  } else {
    const demoBlocks = await loadHomeDemoBlocks(preview);
    bodyHtml = demoBlocks?.length
      ? withSiteWidgets(
          await renderBlocksHtml(demoBlocks, submittedFormIdFrom(req), blogCtx),
          withHeader,
        )
      : undefined;
  }

  const templateOpts: TemplateRenderOpts = {
    submittedFormId: submittedFormIdFrom(req),
    blogCtx,
    preview,
    ...(home
      ? {
          contentBlocks: home.blocks.blocks,
          renderContent: async (blocks: BlockNode[]) =>
            withSiteWidgets(
              applyFootnotes(
                await applyContentRender(
                  await renderBlocksHtml(await applyContentBlocks(blocks, home, ctx.locale), submittedFormIdFrom(req), blogCtx),
                  home,
                ),
              ),
              withHeader,
            ),
        }
      : {}),
  };
  const templateHtml = await renderThemeTemplateHtml(
    {
      kind: "home",
      frontPageKind: home ? "page" : "posts",
      slug: home ? String(home.slug) : undefined,
    },
    withHeader,
    templateBlockContext(
      {
        content: home
          ? {
              id: String(home.id),
              type: String(home.type),
              title: home.title,
              slug: String(home.slug),
              excerpt: home.excerpt ?? null,
              fields: home.fields,
              publishedAt: home.publishedAt ?? null,
            }
          : null,
        formattedDate: null,
        contentBodyHtml: bodyHtml ?? "",
      },
      withHeader,
      templateOpts,
    ),
    {
      content: home ?? undefined,
      seoDescription: ctx.identity.tagline,
      title: home ? home.title : String(withHeader.title ?? ""),
      mainClass: home ? "site-main site-main--page" : "site-main",
    },
    templateOpts,
  );
  if (templateHtml) return templateHtml;

  return renderPage("home", {
    ...withHeader,
    ...(home ? { content: home, title: home.title } : {}),
    bodyHtml,
    seoDescription: ctx.identity.tagline,
  });
}

async function loadHomeDemoBlocks(preview = false): Promise<BlockNode[] | null> {
  await ensureThemesTable();
  const siteId = await getSiteId();
  const themeId = siteId
    ? ((await getActiveTheme(siteId))?.theme_id ?? "justflows.default")
    : "justflows.default";
  const doc = await getEffectiveHomeBlocks(themeId, preview);
  return doc.blocks.length ? doc.blocks : null;
}

router.get("/favicon.ico", async (_req, res) => {
  try {
    const identity = await loadIdentity(false);
    if (!identity.faviconUrl) {
      res.status(404).end();
      return;
    }
    res.redirect(302, identity.faviconUrl);
  } catch {
    res.status(404).end();
  }
});

router.get("/robots.txt", async (_req, res) => {
  try {
    const { buildRobotsTxt } = await import("../../lib/rendering/robots-txt.js");
    const body = await buildRobotsTxt({
      siteId: (await getSiteId()) ?? null,
      origin: siteOrigin(),
      discouraged: await shouldDiscourageSearchEngines(),
    });
    res.type("text/plain").send(body);
  } catch {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
  }
});

router.get("/sitemap.xml", async (_req, res, next) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) {
      next();
      return;
    }
    const xml = await buildSitemapXml(siteId);
    res.type("application/xml").send(xml);
  } catch (err) {
    console.error("[justflows] sitemap render failed:", err);
    res.status(500).type("text/plain").send("Internal server error");
  }
});

/** The stylesheet sitemaps name, so a browser shows them as a table. */
router.get(SITEMAP_XSL_PATH, (_req, res) => {
  res.type(SITEMAP_XSL_TYPE).set("Cache-Control", "public, max-age=3600").send(SITEMAP_XSL);
});

/** The script sitemaps load, so a browser without XSLT shows them as a table too. */
router.get(SITEMAP_SCRIPT_PATH, (_req, res) => {
  res.type(SITEMAP_SCRIPT_TYPE).set("Cache-Control", "public, max-age=3600").send(SITEMAP_SCRIPT);
});

/** Files of a sitemap index: numbered above 50,000 URLs, or one per language or type when split. */
router.get(SITEMAP_FILE_ROUTE, async (req, res, next) => {
  try {
    const siteId = await getSiteId();
    const xml = siteId ? await buildSitemapXml(siteId, String(req.params[0])) : null;
    if (xml === null) {
      next();
      return;
    }
    res.type("application/xml").send(xml);
  } catch (err) {
    console.error("[justflows] sitemap render failed:", err);
    res.status(500).type("text/plain").send("Internal server error");
  }
});

router.get(["/search", "/:locale/search"], rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  identifier: "search",
  handler: (req, res, next) => {
    void sendPublicRateLimited(req, res).catch(next);
  },
}), async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, follow");
  if (!(await ensureSiteIsPublic(req, res))) return;
  const parsed = SearchQuerySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).type("text/plain").send("Invalid search parameters"); return; }
  try {
    const ctx = await buildPageContext(req, res, req.path);
    if (ctx.restPath !== "/search" && ctx.restPath !== "/search/") { res.status(404).type("text/plain").send("Not found"); return; }
    const query = { ...parsed.data, locale: ctx.locale };
    const result = await searchContent(ctx.siteId, query);
    const bodyHtml = renderSearchPage(query, result, ctx.publicPath, ctx.t);
    const viewData = { title: ctx.t("search.title"), discourageSearchEngines: true };
    const themed = await renderThemeTemplateHtml({ kind: "search" }, ctx,
      templateBlockContext({ content: null, formattedDate: null, contentBodyHtml: bodyHtml }, ctx, {}), viewData);
    res.type("html").send(themed ?? await renderPage("template", { ...ctx, ...viewData, bodyHtml }));
  } catch (err) {
    console.error("[justflows] search render failed:", err);
    await sendPublicServerError(req, res);
  }
});

router.use(
  createPermalinkRouter({
    canView: ensureSiteIsPublic,
    previewAllowed: isPreviewAllowed,
    async renderContent(req, res, { content, path, basePath, pageNumber, alternates, canonicalPath }) {
      const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
      await sendPublicHtml(req, res, path, preview, () =>
        renderSinglePageHtml(
          req,
          res,
          path,
          content.slug,
          content.locale,
          preview,
          alternates,
          pageNumber,
          basePath,
          content,
          false,
          canonicalPath,
        ),
      );
    },
    async renderArchive(req, res, { path, name, items, pageNumber, totalPages, pagePath }) {
      await sendPublicHtml(req, res, path, false, async () => {
        const ctx = await buildPageContext(req, res, path);
        const bodyHtml = `<h1>${esc(name)}</h1><ul>${items.map((item) => `<li><a href="${esc(item.path)}">${esc(item.title)}</a></li>`).join("")}</ul>${pagerHtml(pageNumber, totalPages, pagePath, "Archive pagination")}`;
        return renderPage("template", { ...ctx, publicPath: path, title: name, bodyHtml });
      });
    },
  }),
);

router.get("/", async (req, res, next) => {
  if (req.path !== "/") {
    next();
    return;
  }

  try {
    if (!(await ensureSiteIsPublic(req, res))) return;
    const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
    await sendPublicHtml(req, res, req.path || "/", preview, () =>
      renderHomeHtml(req, res, "/", preview),
    );
  } catch (err) {
    console.error("[justflows] home render failed:", err);
    await sendPublicServerError(req, res);
  }
});

/**
 * Render a resolved page's own body — shared by the plain single-page routes
 * and the `/page/:num` pagination routes so a `justflows.blog.postList`
 * block embedded in the page's own blocks (not just a theme-provided "blog
 * page") can page through posts no matter which page it lives on.
 */
export async function renderSinglePageHtml(
  req: Request,
  res: Response,
  reqPath: string,
  slug: string,
  locale: string,
  preview: boolean,
  alternates: Array<{ locale: string; slug: string; href: string }>,
  pageNumber: number,
  basePath: string,
  resolvedContent?: ContentResponse,
  scopedPreview = false,
  canonicalPath?: string,
): Promise<string> {
  const pageCtx = {
    ...(await buildPageContext(req, res, reqPath, preview)),
    publicPath: reqPath,
    ...(canonicalPath ? { canonicalPath } : {}),
  };
  let pageContent = resolvedContent ?? (await getPublishedContentBySlug(slug, locale, preview));
  if (resolvedContent) {
    const { getDb } = await import("../../lib/database/db.js");
    const { serializeContentRow } = await import("../../lib/content/content-api.js");
    const { overlayWorkingOnRow } = await import("../../lib/content/content-revisions.js");
    const rows = await (
      await getDb()
    ).query<Record<string, unknown>>(
      `SELECT * FROM content WHERE id = ? AND site_id = ? AND trashed_at IS NULL AND ${preview || scopedPreview ? "status IN ('published', 'draft', 'scheduled')" : "status = 'published'"}`,
      [resolvedContent.id, resolvedContent.siteId],
    );
    const session = rows[0] && (preview || scopedPreview) ? await resolveSession(req, res) : null;
    const showWorking = Boolean(
      session &&
      sessionMatchesRequestSite(session.siteId) &&
      rows[0] &&
      (await userCan(session, "content:revisions:read", {
        contentType: String(rows[0].type),
        locale: String(rows[0].locale),
        ownerId: rows[0].author_id as string | null,
      })),
    );
    pageContent = rows[0]
      ? serializeContentRow(showWorking ? await overlayWorkingOnRow(rows[0], true) : rows[0])
      : null;
  }
  /** An editor's preview and a signed preview link are editorial views. Everyone else is checked. */
  if (pageContent && !preview && !scopedPreview && !(await getVisibilityScope(pageContent.siteId)).allows(pageContent)) {
    pageContent = null;
  }
  if (!pageContent) {
    return renderNotFoundHtml(pageCtx, req, res, reqPath);
  }
  /** Tell the on-demand exporter which entry this page shows, so an edit can mark it stale. */
  if (isOnDemandRenderRequest(req)) res.setHeader(EXPORT_DEPS_HEADER, exportDepsFor(pageContent));
  /** LiteSpeed Cache tags the page with its entry and type (see middleware/litespeed-cache.ts). */
  res.locals.jfLiteSpeedEntry = { id: String(pageContent.id), type: String(pageContent.type) };
  // Rows saved without a body (seeds, imports, older installs) render the
  // type's starting pattern — the same canvas the editor seeds on open —
  // instead of an empty page. Translations stay empty, matching the editor.
  const isOriginal = !pageContent.translationGroupId || pageContent.translationGroupId === pageContent.id;
  if (isOriginal && isEmptyBlockDocument(pageContent.blocks)) {
    const fallback = await defaultBlocksForContentType(String(pageContent.type));
    if (!isEmptyBlockDocument(fallback)) {
      pageContent = { ...pageContent, blocks: fallback as ContentResponse["blocks"] };
    }
  }
  const layout = await layoutForContent(
    { type: String(pageContent.type), slug: String(pageContent.slug ?? slug), siteId: pageContent.siteId },
    preview,
  );
  const withTranslations = {
    ...pageCtx,
    ...layout,
    languageLinks: languageLinksFor(
      pageCtx.languages,
      pageCtx.locale,
      pageCtx.restPath,
      pageCtx.defaultLocale,
      alternates,
    ),
  };
  const withHeader = await applyPageHeader(
    req,
    res,
    withTranslations,
    pageContent.fields,
    preview,
    submittedFormIdFrom(req),
    { id: String(pageContent.id), type: String(pageContent.type) },
  );
  const blogCtx = await buildBlogRenderContext(pageCtx.locale, pageNumber, basePath);
  const commentCtx = pageContent.type === "account" || pageContent.type === "auth" ? undefined : await buildCommentContext(
    req,
    {
      id: String(pageContent.id),
      type: String(pageContent.type),
      slug: String(pageContent.slug ?? slug),
      publishedAt: pageContent.publishedAt ?? null,
      fields: pageContent.fields,
      translationGroupId: pageContent.translationGroupId,
    },
    pageCtx,
    reqPath,
  );
  let bodyHtml = withSiteWidgets(
    applyFootnotes(
      await applyContentRender(
        await renderBlocksHtml(
          await applyContentBlocks(pageContent.blocks.blocks, pageContent, pageCtx.locale),
          submittedFormIdFrom(req),
          blogCtx,
          commentCtx,
        ),
        pageContent,
      ),
    ),
    withHeader,
  );
  if (pageContent.type === "account") {
    if (!req.session) throw new Error("Account rendering requires an authenticated session");
    const { renderAccountBlocks } = await import("../../lib/account/render.js");
    bodyHtml = await renderAccountBlocks(bodyHtml, req.session);
    withHeader.discourageSearchEngines = true;
    Object.assign(withHeader, { privateAccount: true });
  }
  if (pageContent.type === "auth") {
    const { renderAuthBlocks } = await import("../../lib/auth/auth-render.js");
    bodyHtml = await renderAuthBlocks(bodyHtml);
    withHeader.discourageSearchEngines = true;
  }
  const formattedDate = pageContent.publishedAt
    ? await formatContentDate(pageContent.publishedAt)
    : null;

  const templateOpts: TemplateRenderOpts = {
    submittedFormId: submittedFormIdFrom(req),
    blogCtx,
    commentCtx,
    preview,
    /** Account and auth pages post-process their body, so they keep the first render. */
    ...(pageContent.type !== "account" && pageContent.type !== "auth"
      ? {
          contentBlocks: pageContent.blocks.blocks,
          renderContent: async (blocks: BlockNode[]) =>
            withSiteWidgets(
              applyFootnotes(
                await applyContentRender(
                  await renderBlocksHtml(
                    await applyContentBlocks(blocks, pageContent, pageCtx.locale),
                    submittedFormIdFrom(req),
                    blogCtx,
                    commentCtx,
                  ),
                  pageContent,
                ),
              ),
              withHeader,
            ),
        }
      : {}),
  };
  const templateHtml = await renderThemeTemplateHtml(
    {
      kind: "singular",
      contentType: String(pageContent.type),
      slug: String(pageContent.slug ?? slug),
    },
    withHeader,
    templateBlockContext(
      {
        content: {
          id: String(pageContent.id),
          type: String(pageContent.type),
          title: pageContent.title,
          slug: String(pageContent.slug ?? slug),
          excerpt: pageContent.excerpt ?? null,
          fields: pageContent.fields,
          publishedAt: pageContent.publishedAt ?? null,
        },
        formattedDate,
        contentBodyHtml: bodyHtml,
      },
      withHeader,
      templateOpts,
    ),
    {
      content: pageContent,
      alternates,
      formattedDate,
      title: pageContent.title,
      mainClass: ["page", "account", "auth"].includes(String(pageContent.type)) ? "site-main site-main--page" : "site-main",
    },
    templateOpts,
  );
  if (templateHtml) return templateHtml;

  return renderPage("single", {
    ...withHeader,
    content: pageContent,
    bodyHtml: await applyContentTypeWidgets(bodyHtml, String(pageContent.type), withHeader, templateOpts),
    alternates,
    formattedDate,
    title: pageContent.title,
  });
}

/** Parses a `/page/:num` segment, rejecting anything but a plain positive integer. */
function parsePageNumber(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

router.get("/:segment", async (req, res, next) => {
  const segment = req.params.segment!;
  if (RESERVED.has(segment)) {
    next();
    return;
  }

  try {
    if (!(await ensureSiteIsPublic(req, res))) return;
    const activeLocales = await getActiveLocaleCodes();
    const defaultLocale = await getDefaultLocale();
    const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
    const canonical = canonicalLocaleRedirect(req.path, activeLocales, defaultLocale);
    if (canonical) {
      // codeql[js/server-side-unvalidated-url-redirection]: canonical is built by
      // canonicalLocaleRedirect(), which only ever returns "/" + a validated
      // locale code + sanitized rest segments — see that function's comment.
      res.redirect(302, canonical + previewQuery(req));
      return;
    }
    const ctx = await buildPageContext(req, res, req.path, preview);

    if (matchActiveLocale(segment, activeLocales) && req.path === `/${segment}`) {
      await sendPublicHtml(req, res, req.path, preview, () =>
        renderHomeHtml(req, res, req.path, preview),
      );
      return;
    }

    const slug = matchActiveLocale(segment, activeLocales) ? "" : segment;
    if (!slug) {
      next();
      return;
    }

    const content = await getPublishedContentBySlug(slug, ctx.locale, preview);
    if (!content) {
      if (ctx.siteId && (await wasPermanentlyRemoved(ctx.siteId, slug, ctx.locale))) {
        await sendPublicGone(req, res);
        return;
      }
      await sendPublicHtml(
        req,
        res,
        `${req.path}:404`,
        preview,
        async () => {
          const ctx404 = await buildPageContext(req, res, req.path, preview);
          return renderNotFoundHtml(ctx404, req, res, req.path);
        },
        404,
      );
      return;
    }

    const translatedPath = translatedSlugPath(content, slug, ctx.locale, defaultLocale);
    if (translatedPath) {
      res.redirect(302, translatedPath + previewQuery(req));
      return;
    }

    const siteId = await getSiteId();
    const home = siteId ? await getHomeContent(siteId, ctx.locale, preview) : null;
    if (home && isHomeContentSlug(content, home) && !preview) {
      res.redirect(302, localePath(ctx.locale, "/", defaultLocale) + previewQuery(req));
      return;
    }

    let alternates: Array<{ locale: string; slug: string; href: string }> = [];
    if (content.translationGroupId) {
      const translations = await getTranslationAlternates(content.translationGroupId);
      alternates = translations.map((tr) => ({
        ...tr,
        href: localePath(tr.locale, `/${tr.slug}`, defaultLocale),
      }));
    }

    await sendPublicHtml(req, res, req.path, preview, () =>
      renderSinglePageHtml(req, res, req.path, slug, ctx.locale, preview, alternates, 1, req.path),
    );
  } catch (err) {
    console.error("[justflows] page render failed:", err);
    await sendPublicServerError(req, res);
  }
});

router.get("/:segment/page/:num", async (req, res, next) => {
  const segment = req.params.segment!;
  const num = parsePageNumber(req.params.num!);
  if (RESERVED.has(segment) || num === null) {
    next();
    return;
  }

  try {
    if (!(await ensureSiteIsPublic(req, res))) return;
    const activeLocales = await getActiveLocaleCodes();
    if (matchActiveLocale(segment, activeLocales)) {
      next();
      return;
    }
    const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
    const ctx = await buildPageContext(req, res, req.path, preview);
    const basePath = `/${segment}`;

    const content = await getPublishedContentBySlug(segment, ctx.locale, preview);
    if (!content) {
      if (ctx.siteId && (await wasPermanentlyRemoved(ctx.siteId, segment, ctx.locale))) {
        await sendPublicGone(req, res);
        return;
      }
      await sendPublicHtml(
        req,
        res,
        `${req.path}:404`,
        preview,
        async () => {
          const ctx404 = await buildPageContext(req, res, req.path, preview);
          return renderNotFoundHtml(ctx404, req, res, req.path);
        },
        404,
      );
      return;
    }

    const translatedPath = translatedSlugPath(content, segment, ctx.locale, ctx.defaultLocale);
    if (translatedPath) {
      res.redirect(302, translatedPath + previewQuery(req));
      return;
    }

    if (num === 1) {
      const canonicalPath = localePath(content.locale, `/${content.slug}`, ctx.defaultLocale);
      res.redirect(302, canonicalPath + previewQuery(req));
      return;
    }

    let alternates: Array<{ locale: string; slug: string; href: string }> = [];
    if (content.translationGroupId) {
      const defaultLocale = await getDefaultLocale();
      const translations = await getTranslationAlternates(content.translationGroupId);
      alternates = translations.map((tr) => ({
        ...tr,
        href: localePath(tr.locale, `/${tr.slug}`, defaultLocale),
      }));
    }

    await sendPublicHtml(req, res, req.path, preview, () =>
      renderSinglePageHtml(
        req,
        res,
        req.path,
        segment,
        ctx.locale,
        preview,
        alternates,
        num,
        basePath,
      ),
    );
  } catch (err) {
    console.error("[justflows] paginated page render failed:", err);
    await sendPublicServerError(req, res);
  }
});

router.get("/:locale/:slug", async (req, res, next) => {
  const localeSeg = req.params.locale!;
  const slug = req.params.slug!;

  if (RESERVED.has(localeSeg) || RESERVED.has(slug)) {
    next();
    return;
  }

  const activeLocales = await getActiveLocaleCodes();
  const locale = matchActiveLocale(localeSeg, activeLocales);
  if (!locale) {
    next();
    return;
  }

  try {
    if (!(await ensureSiteIsPublic(req, res))) return;
    const defaultLocale = await getDefaultLocale();
    const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
    const canonical = canonicalLocaleRedirect(req.path, activeLocales, defaultLocale);
    if (canonical) {
      // codeql[js/server-side-unvalidated-url-redirection]: canonical is built by
      // canonicalLocaleRedirect(), which only ever returns "/" + a validated
      // locale code + sanitized rest segments — see that function's comment.
      res.redirect(302, canonical + previewQuery(req));
      return;
    }
    const content = await getPublishedContentBySlug(slug, locale, preview);

    if (!content) {
      const siteId404 = await getSiteId();
      if (siteId404 && (await wasPermanentlyRemoved(siteId404, slug, locale))) {
        await sendPublicGone(req, res);
        return;
      }
      await sendPublicHtml(
        req,
        res,
        `${req.path}:404`,
        preview,
        async () => {
          const ctx404 = await buildPageContext(req, res, req.path, preview);
          return renderNotFoundHtml(ctx404, req, res, req.path);
        },
        404,
      );
      return;
    }

    const translatedPath = translatedSlugPath(content, slug, locale, defaultLocale);
    if (translatedPath) {
      res.redirect(302, translatedPath + previewQuery(req));
      return;
    }

    const siteId = await getSiteId();
    const home = siteId ? await getHomeContent(siteId, locale, preview) : null;
    if (home && isHomeContentSlug(content, home) && !preview) {
      res.redirect(302, localePath(locale, "/", defaultLocale) + previewQuery(req));
      return;
    }

    let alternates: Array<{ locale: string; slug: string; href: string }> = [];
    if (content.translationGroupId) {
      const translations = await getTranslationAlternates(content.translationGroupId);
      alternates = translations.map((tr) => ({
        ...tr,
        href: localePath(tr.locale, `/${tr.slug}`, defaultLocale),
      }));
    }

    await sendPublicHtml(req, res, req.path, preview, () =>
      renderSinglePageHtml(req, res, req.path, slug, locale, preview, alternates, 1, req.path),
    );
  } catch (err) {
    console.error("[justflows] localised page render failed:", err);
    await sendPublicServerError(req, res);
  }
});

router.get("/:locale/:slug/page/:num", async (req, res, next) => {
  const localeSeg = req.params.locale!;
  const slug = req.params.slug!;
  const num = parsePageNumber(req.params.num!);

  if (RESERVED.has(localeSeg) || RESERVED.has(slug) || num === null) {
    next();
    return;
  }

  const activeLocales = await getActiveLocaleCodes();
  const locale = matchActiveLocale(localeSeg, activeLocales);
  if (!locale) {
    next();
    return;
  }

  try {
    if (!(await ensureSiteIsPublic(req, res))) return;
    const preview = await isPreviewAllowed(req, res);
    enterPreviewScope(preview);
    const defaultLocale = await getDefaultLocale();
    const canonical = canonicalLocaleRedirect(req.path, activeLocales, defaultLocale);
    if (canonical) {
      // codeql[js/server-side-unvalidated-url-redirection]: canonical is built by
      // canonicalLocaleRedirect(), which only ever returns "/" + a validated
      // locale code + sanitized rest segments — see that function's comment.
      res.redirect(302, canonical + previewQuery(req));
      return;
    }
    const basePath = localePath(locale, `/${slug}`, defaultLocale);
    const content = await getPublishedContentBySlug(slug, locale, preview);

    if (!content) {
      const siteId404 = await getSiteId();
      if (siteId404 && (await wasPermanentlyRemoved(siteId404, slug, locale))) {
        await sendPublicGone(req, res);
        return;
      }
      await sendPublicHtml(
        req,
        res,
        `${req.path}:404`,
        preview,
        async () => {
          const ctx404 = await buildPageContext(req, res, req.path, preview);
          return renderNotFoundHtml(ctx404, req, res, req.path);
        },
        404,
      );
      return;
    }

    const translatedPath = translatedSlugPath(content, slug, locale, defaultLocale);
    if (translatedPath) {
      res.redirect(302, translatedPath + previewQuery(req));
      return;
    }

    if (num === 1) {
      const canonicalPath = localePath(locale, `/${content.slug}`, defaultLocale);
      res.redirect(302, canonicalPath + previewQuery(req));
      return;
    }

    let alternates: Array<{ locale: string; slug: string; href: string }> = [];
    if (content.translationGroupId) {
      const translations = await getTranslationAlternates(content.translationGroupId);
      alternates = translations.map((tr) => ({
        ...tr,
        href: localePath(tr.locale, `/${tr.slug}`, defaultLocale),
      }));
    }

    await sendPublicHtml(req, res, req.path, preview, () =>
      renderSinglePageHtml(req, res, req.path, slug, locale, preview, alternates, num, basePath),
    );
  } catch (err) {
    console.error("[justflows] localised paginated page render failed:", err);
    await sendPublicServerError(req, res);
  }
});

router.post("/set-locale", async (req, res) => {
  const locale = String(req.body?.locale ?? "");
  const resolved = await resolveContentLocale(locale);
  setLocaleCookie(res, resolved);
  res.json({ ok: true, locale: resolved });
});

// Nothing above matched. The single-segment (`/:segment`) and localised
// (`/:locale/:slug`) handlers already answer unknown slugs with the themed 404,
// but a multi-segment path like `/foo/bar` — or a reserved first segment that no
// earlier route claimed — used to fall off the end of the router into Express's
// bare `Cannot GET`. Serve the site's normal 404 instead: the theme's
// `templates/404.json` when it ships one, otherwise the built-in JF `404` view.
router.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    next();
    return;
  }
  void sendPublicNotFound(req, res).catch(next);
});

export { LOCALE_COOKIE };
export default router;
