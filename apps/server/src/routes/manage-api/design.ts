// SPDX-License-Identifier: MIT

import { getEffectiveAccess } from "../../lib/auth/access-policy.js";
import { STYLE_PRESET_NAME_MAX } from "@justflows/blocks";
import {
  deleteStylePreset,
  discardStylePresetDraft,
  listStylePresets,
  publishStylePresets,
  saveStylePreset,
  stylePresetUsage,
  stylePresetsHaveDraft,
} from "../../lib/themes/style-presets.js";
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { sanitizeBlockDocument } from "@justflows/blocks";
import { PatternSetSchema } from "@justflows/sdk";
import { revalidateOnUpdate } from "../../lib/cache/cache-revalidate.js";
import { getDb } from "../../lib/database/db.js";
import { listContentTypes } from "../../lib/content/content-types-db.js";
import { getBlogPageId, setBlogPageId } from "../../lib/content/blog-page.js";
import { getHomePageId, setHomePageId } from "../../lib/content/home-page.js";
import { normalizeBlocks } from "../../lib/content/content-api.js";
import { describeZodError, sendInputOrServerError, sendServerError } from "../../lib/http/send-error.js";
import { param } from "../../lib/http/params.js";
import { getActiveLocaleCodes, getDefaultLocale } from "../../lib/i18n/languages-db.js";
import {
  PermalinkConflictError,
  getPermalinkState,
  savePermalinks,
} from "../../lib/navigation/permalinks-db.js";
import { PERMALINK_PRESETS, PermalinkSettingsSchema } from "../../lib/navigation/permalinks.js";
import { getPluginLoader } from "../../lib/plugins/plugin-runtime.js";
import { listHeaderTemplates } from "../../lib/rendering/header-templates.js";
import {
  ErrorPageConfigSchema,
  getErrorPageConfig,
  listErrorPagePickerOptions,
  PICKER_ERROR_CLASSES,
  setErrorPageConfig,
} from "../../lib/rendering/error-pages.js";
import {
  deleteReusableBlock,
  listReusableBlocks,
  saveReusableBlock,
  ReusableSaveError,
  asReusableId,
  discardReusableDraft,
  getReusableBlock,
  publishReusableDraft,
} from "../../lib/rendering/reusable-blocks.js";
import { reusableUsageFor } from "../../lib/rendering/reusable-usage.js";
import {
  deleteSitePattern,
  exportPatternSet,
  importPatternSet,
  listSitePatterns,
  saveSitePattern,
} from "../../lib/rendering/site-patterns.js";
import {
  getSiteHeaderLibrary,
  hasSiteHeaderLibraryDraft,
  listSiteHeaderOptions,
  parseSiteHeaderLibrary,
  publishSiteHeaderLibrary,
  saveSiteHeaderLibrary,
  type SiteHeaderLibrary,
} from "../../lib/rendering/site-header.js";
import {
  getTemplatePart,
  isTemplatePart,
  publishTemplatePart,
  saveTemplatePart,
} from "../../lib/rendering/template-parts.js";
import {
  clearWidgetAreaDraft,
  createSiteWidgetArea,
  deleteSiteWidgetArea,
  WidgetAreaError,
  getWidgetLayout,
  readWidgetAreaForEditor,
  saveWidgetAreaDoc,
  saveWidgetLayout,
  summarizeWidgetAreas,
  widgetAreaExists,
  WIDGET_AREA_POSITIONS,
} from "../../lib/rendering/widget-areas.js";
import { listLayoutScopes } from "../../lib/themes/layout-scopes.js";
import { loadThemeDemoFooter, listThemePatterns, loadThemePattern, loadThemeTemplateDoc } from "../../lib/themes/theme-files.js";
import {
  clearThemeBlogDraft,
  defaultBlogBlocksFromTheme,
  getEffectiveBlogBlocks,
  getThemeBlogBlocks,
  publishThemeBlogBlocks,
  saveThemeBlogBlocks,
} from "../../lib/themes/theme-blog-blocks.js";
import {
  clearThemeDraft,
  defaultModsFromSchema,
  getCustomizeSchema,
  getSiteIdentity,
  getThemeMods,
  mergeMods,
  publishThemeMods,
  saveThemeMods,
  schemaWithThemeControls,
  type ThemeMods,
} from "../../lib/themes/theme-customize.js";
import {
  clearThemeHomeDraft,
  defaultHomeBlocksFromTheme,
  getEffectiveHomeBlocks,
  getThemeHomeBlocks,
  publishThemeHomeBlocks,
  saveThemeHomeBlocks,
} from "../../lib/themes/theme-home-blocks.js";
import {
  ensureThemesTable,
  getActiveTheme,
  syncBundledThemes,
  themeInstalledPath,
} from "../../lib/themes/themes-db.js";
import {
  clearStoredTemplateDraft,
  getStoredTemplateDocs,
  isTemplateSlug,
  listTemplateSlots,
  publishStoredTemplate,
  resetStoredTemplate,
  saveStoredTemplate,
  writeStoredTemplate,
} from "../../lib/themes/theme-templates-store.js";
import { TEMPLATE_SLOTS } from "../../lib/rendering/template-hierarchy.js";
import { validateTemplateBlocks } from "../../lib/rendering/template-validate.js";
import { auditFromRequest, auditLog } from "../../lib/security/audit-log.js";
import { clientIp } from "../../lib/security/rate-limit.js";
import { badRequest, ensureKeyCan, sendJson, notFound } from "./envelope.js";
import { accessibilityReport } from "../../lib/content/accessibility-report.js";

/**
 * Site chrome the admin edits outside a content entry: the header library,
 * the footer and other template parts, page templates, theme appearance,
 * reusable blocks, patterns, error pages, and permalinks.
 *
 * Each handler calls the same service the cookie route uses. The key's site
 * is `req.apiKeyOwner.siteId` (the dispatch also re-enters that site's
 * database, which the theme services read through `getSiteId()`).
 */

const router = Router();

/** Theme files are read off disk; CodeQL only treats express-rate-limit as a limiter. */
const fileLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `manage-design:${req.apiKey?.id ?? clientIp(req)}`,
});

function siteId(req: Request): string {
  return req.apiKeyOwner!.siteId;
}

const LibrarySchema = z.object({
  library: z.record(z.string(), z.unknown()),
  draft: z.boolean().default(false),
});

const PartSchema = z.object({
  blocks: z.array(z.record(z.string(), z.unknown())),
  draft: z.boolean().default(false),
});

const TemplateSaveSchema = z.object({
  blocks: z.array(z.record(z.string(), z.unknown())),
  draft: z.boolean().default(false),
  /** Style defaults for the content this template wraps, by block type (justflows-ce#301). Omitted keeps the stored ones; null clears them. */
  templateDefaults: z.record(z.string(), z.unknown()).nullable().optional(),
});

const StylePresetSaveSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(STYLE_PRESET_NAME_MAX),
  style: z.record(z.string(), z.unknown()),
});

const ReusableSaveSchema = z.object({
  id: z.string().max(64).optional(),
  name: z.string().max(120).optional(),
  blocks: z.array(z.record(z.string(), z.unknown())),
  /** Save the draft of an existing entry instead of publishing (justflows-ce#304). */
  draft: z.boolean().optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

const PatternSaveSchema = z.object({ synced: z.boolean().default(false) }).catchall(z.unknown());

const ModSection = z.record(z.string(), z.union([z.string(), z.number()])).optional();
const ModsSchema = z
  .object({
    identity: ModSection,
    colors: ModSection,
    colorsDark: ModSection,
    typography: ModSection,
    headings: ModSection,
    spacing: ModSection,
    radius: ModSection,
    shadow: ModSection,
    layout: ModSection,
    navigation: ModSection,
    advanced: ModSection,
  })
  .catchall(z.record(z.string(), z.union([z.string(), z.number()])));

const BlockDocumentSchema = z.object({
  version: z.literal(1).default(1),
  blocks: z.array(z.record(z.string(), z.unknown())),
});

const CustomizePatchSchema = z.object({
  mods: ModsSchema.optional(),
  blocks: BlockDocumentSchema.optional(),
  homePageId: z.string().uuid().nullable().optional(),
  blogBlocks: BlockDocumentSchema.optional(),
  blogPageId: z.string().uuid().nullable().optional(),
  draft: z.boolean().default(true),
  publish: z.boolean().default(false),
});

async function sanitizeLibrary(input: unknown, id: string): Promise<SiteHeaderLibrary> {
  const active = new Set(await getActiveLocaleCodes(id));
  const lib = parseSiteHeaderLibrary(input);
  for (const entry of lib.entries) {
    for (const locale of Object.keys(entry.overrides)) {
      if (!active.has(locale)) delete entry.overrides[locale];
    }
  }
  return lib;
}

async function activeTheme(id: string): Promise<{
  themeId: string;
  installedPath: string | null;
} | null> {
  const theme = await getActiveTheme(id);
  if (!theme && !id) return null;
  return {
    themeId: theme?.theme_id ?? "justflows.default",
    installedPath: theme ? themeInstalledPath(theme) : null,
  };
}

function localeQuery(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value) ? value : undefined;
}

/* -------------------------------- headers ------------------------------- */

router.get("/headers", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    sendJson(req, res, {
      library: await getSiteHeaderLibrary(id, false),
      draft: (await hasSiteHeaderLibraryDraft(id)) ? await getSiteHeaderLibrary(id, true) : null,
    });
  } catch (err) {
    sendServerError(res, "manage.headers", err);
  }
});

router.get("/headers/options", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    const preview = req.query.preview === "1" || req.query.preview === "true";
    const [own, defaultLocale] = await Promise.all([
      listSiteHeaderOptions(id, preview),
      getDefaultLocale(id),
    ]);
    const templates = await listHeaderTemplates(id, defaultLocale, defaultLocale);
    sendJson(req, res, { ...own, templates });
  } catch (err) {
    sendServerError(res, "manage.headers", err);
  }
});

router.put("/headers", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = LibrarySchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid header library");
  try {
    const id = siteId(req);
    const lib = await sanitizeLibrary(body.data.library, id);
    const library = body.data.draft
      ? await saveSiteHeaderLibrary(id, lib, true)
      : await publishSiteHeaderLibrary(id, lib);
    if (!body.data.draft) await revalidateOnUpdate("theme");
    res.json({ library });
  } catch (err) {
    sendInputOrServerError(res, "manage.design", err);
  }
});

/* ----------------------------- template parts --------------------------- */

router.get("/template-parts/:part", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const part = param(req.params.part);
  if (!isTemplatePart(part)) {
    res.status(404).json({ error: "Unknown template part" });
    return;
  }
  try {
    const id = siteId(req);
    const blocks = await getTemplatePart(id, part, false);
    const draft = await getTemplatePart(id, part, true);
    if (part === "footer" && blocks.length === 0 && draft.length === 0) {
      const theme = await getActiveTheme(id);
      const themeFooter = theme ? loadThemeDemoFooter(theme.theme_id, themeInstalledPath(theme)) : null;
      if (themeFooter?.length) {
        const seeded = sanitizeBlockDocument({ version: 1, blocks: themeFooter }).blocks;
        sendJson(req, res, { blocks: seeded, draft: [], fromThemeDefault: true });
        return;
      }
    }
    sendJson(req, res, { blocks, draft });
  } catch (err) {
    sendServerError(res, "manage.template-parts", err);
  }
});

/** Which copy of a site-wide document the checks read: the draft when there is one, unless the caller asks. */
function pickVersion(req: import("express").Request, draft: unknown[] | null | undefined, published: unknown[] | null | undefined): { version: "draft" | "published"; blocks: unknown[] } {
  const asked = req.query.version === "draft" || req.query.version === "published" ? req.query.version : null;
  if (asked === "draft" || (!asked && draft?.length)) return { version: "draft", blocks: draft ?? [] };
  return { version: "published", blocks: published ?? [] };
}

function reportLang(req: import("express").Request): string {
  return typeof req.query.lang === "string" ? req.query.lang : "en";
}

/** The builder's accessibility checks for a template part (justflows-ce#313). */
router.get("/template-parts/:part/accessibility", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const part = param(req.params.part);
  if (!isTemplatePart(part)) {
    res.status(404).json({ error: "Unknown template part" });
    return;
  }
  try {
    const id = siteId(req);
    const picked = pickVersion(req, await getTemplatePart(id, part, true), await getTemplatePart(id, part, false));
    sendJson(req, res, { part, version: picked.version, ...(await accessibilityReport(picked.blocks, reportLang(req))) });
  } catch (err) {
    sendServerError(res, "manage.template-parts", err);
  }
});

router.put("/template-parts/:part", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const part = param(req.params.part);
  if (!isTemplatePart(part)) {
    res.status(404).json({ error: "Unknown template part" });
    return;
  }
  const body = PartSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid template part");
  try {
    const id = siteId(req);
    const blocks = body.data.draft
      ? await saveTemplatePart(id, part, body.data.blocks, true)
      : await publishTemplatePart(id, part, body.data.blocks);
    if (!body.data.draft) await revalidateOnUpdate("theme");
    res.json({ blocks });
  } catch (err) {
    sendInputOrServerError(res, "manage.design", err);
  }
});

/* ------------------------------ widget areas ----------------------------- */

const WidgetBlocksSchema = z.array(z.record(z.string(), z.unknown()));

const WidgetAreaSaveSchema = z.object({
  blocks: WidgetBlocksSchema,
  locales: z.record(z.string().max(35), WidgetBlocksSchema).default({}),
  width: z.number().int().min(160).max(640).nullable().default(null),
  draft: z.boolean().default(false),
});

const WidgetLayoutSchema = z.object({
  layout: z.record(
    z.string().max(60),
    z.object({
      area: z.string().max(32).nullable(),
      position: z.enum(WIDGET_AREA_POSITIONS as [string, ...string[]]),
    }),
  ),
});

router.get("/widgets", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    const [areas, layout, types] = await Promise.all([
      summarizeWidgetAreas(id),
      getWidgetLayout(id),
      listContentTypes(id),
    ]);
    sendJson(req, res, {
      areas,
      layout,
      contentTypes: types.map((type) => ({ slug: type.slug, label: type.label })),
      positions: WIDGET_AREA_POSITIONS,
    });
  } catch (err) {
    sendServerError(res, "manage.widgets", err);
  }
});

router.put("/widgets/layout", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = WidgetLayoutSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid widget layout");
  try {
    const layout = await saveWidgetLayout(siteId(req), body.data.layout);
    await revalidateOnUpdate("theme");
    res.json({ layout });
  } catch (err) {
    sendServerError(res, "manage.widgets.layout", err);
  }
});

const WidgetAreaCreateSchema = z.object({
  key: z.string().max(32),
  label: z.string().max(80),
  description: z.string().max(300).optional(),
});

router.post("/widgets/areas", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = WidgetAreaCreateSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid widget area");
  try {
    res.status(201).json({ area: await createSiteWidgetArea(siteId(req), body.data) });
  } catch (err) {
    if (err instanceof WidgetAreaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    sendServerError(res, "manage.widgets.create", err);
  }
});

router.delete("/widgets/areas/:key", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    await deleteSiteWidgetArea(siteId(req), param(req.params.key));
    await revalidateOnUpdate("theme");
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof WidgetAreaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    sendServerError(res, "manage.widgets.delete", err);
  }
});

router.get("/widgets/areas/:key", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const found = await readWidgetAreaForEditor(siteId(req), param(req.params.key));
    if (!found) {
      res.status(404).json({ error: "Unknown widget area" });
      return;
    }
    sendJson(req, res, found);
  } catch (err) {
    sendServerError(res, "manage.widgets.area", err);
  }
});

router.put("/widgets/areas/:key", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = WidgetAreaSaveSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid widget area");
  try {
    const id = siteId(req);
    const key = param(req.params.key);
    if (!(await widgetAreaExists(id, key))) {
      res.status(404).json({ error: "Unknown widget area" });
      return;
    }
    const { draft, ...doc } = body.data;
    const saved = await saveWidgetAreaDoc(id, key, doc, draft ? "draft" : "publish");
    if (!draft) await revalidateOnUpdate("theme");
    res.json({ doc: saved });
  } catch (err) {
    sendServerError(res, "manage.widgets.area", err);
  }
});

router.post("/widgets/areas/:key/discard-draft", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    const id = siteId(req);
    const key = param(req.params.key);
    if (!(await widgetAreaExists(id, key))) {
      res.status(404).json({ error: "Unknown widget area" });
      return;
    }
    await clearWidgetAreaDraft(id, key);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.widgets.area", err);
  }
});

/* ------------------------------- templates ------------------------------ */

router.get("/templates", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (!theme) {
      sendJson(req, res, { slots: [], creatable: [...TEMPLATE_SLOTS] });
      return;
    }
    const slots = await listTemplateSlots(id, theme.themeId, theme.installedPath);
    const known = new Set(slots.map((slot) => slot.slug));
    sendJson(req, res, {
      themeId: theme.themeId,
      slots,
      creatable: TEMPLATE_SLOTS.filter((slug) => !known.has(slug)),
    });
  } catch (err) {
    sendServerError(res, "manage.templates", err);
  }
});

/** The builder's accessibility checks for a page template (justflows-ce#313). */
router.get("/templates/:slug/accessibility", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const slug = param(req.params.slug);
  if (!isTemplateSlug(slug)) {
    res.status(404).json({ error: "Unknown template slug" });
    return;
  }
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    const stored = theme ? await getStoredTemplateDocs(id, theme.themeId, slug) : null;
    const themeFile = theme && !stored?.published?.length ? loadThemeTemplateDoc(theme.themeId, slug, theme.installedPath)?.blocks : undefined;
    const picked = pickVersion(req, stored?.draft, stored?.published?.length ? stored.published : themeFile);
    sendJson(req, res, { slug, version: picked.version, ...(await accessibilityReport(picked.blocks, reportLang(req))) });
  } catch (err) {
    sendServerError(res, "manage.templates", err);
  }
});

router.get("/templates/:slug", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const slug = param(req.params.slug);
  if (!isTemplateSlug(slug)) {
    res.status(404).json({ error: "Unknown template slug" });
    return;
  }
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (!theme) {
      sendJson(req, res, { blocks: [], draft: [] });
      return;
    }
    const { published, draft, publishedDefaults, draftDefaults } = await getStoredTemplateDocs(id, theme.themeId, slug);
    if (published?.length || draft?.length) {
      sendJson(req, res, {
        blocks: published ?? [],
        draft: draft ?? [],
        templateDefaults: (draft?.length ? draftDefaults : publishedDefaults) ?? {},
        publishedTemplateDefaults: publishedDefaults ?? {},
      });
      return;
    }
    const themeDoc = loadThemeTemplateDoc(theme.themeId, slug, theme.installedPath);
    if (themeDoc?.blocks.length) {
      const seeded = sanitizeBlockDocument({ version: 1, blocks: themeDoc.blocks }).blocks;
      sendJson(req, res, {
        blocks: seeded,
        draft: [],
        fromThemeDefault: true,
        templateDefaults: themeDoc.templateDefaults ?? {},
        publishedTemplateDefaults: themeDoc.templateDefaults ?? {},
      });
      return;
    }
    sendJson(req, res, { blocks: [], draft: [], fromThemeDefault: true, templateDefaults: {}, publishedTemplateDefaults: {} });
  } catch (err) {
    sendServerError(res, "manage.templates", err);
  }
});

router.put("/templates/:slug", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const slug = param(req.params.slug);
  if (!isTemplateSlug(slug)) {
    res.status(404).json({ error: "Unknown template slug" });
    return;
  }
  const body = TemplateSaveSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid template");
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (!theme) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    const { blocks, templateDefaults } = await writeStoredTemplate(id, theme.themeId, slug, body.data.blocks, {
      draft: body.data.draft,
      actorId: req.apiKeyOwner?.userId ?? null,
      /** `null` clears the defaults; omitted keeps them (justflows-ce#301). */
      templateDefaults: body.data.templateDefaults === null ? {} : body.data.templateDefaults,
    });
    if (!body.data.draft) await revalidateOnUpdate("theme");
    const { unknownBlockTypes } = validateTemplateBlocks(blocks);
    res.json({ blocks, unknownBlockTypes, templateDefaults: templateDefaults ?? {} });
  } catch (err) {
    sendInputOrServerError(res, "manage.design", err);
  }
});

router.post("/templates/:slug/discard-draft", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const slug = param(req.params.slug);
  if (!isTemplateSlug(slug)) {
    res.status(404).json({ error: "Unknown template slug" });
    return;
  }
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (!theme) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    await clearStoredTemplateDraft(id, theme.themeId, slug);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.templates", err);
  }
});

router.delete("/templates/:slug", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const slug = param(req.params.slug);
  if (!isTemplateSlug(slug)) {
    res.status(404).json({ error: "Unknown template slug" });
    return;
  }
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (!theme) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    await resetStoredTemplate(id, theme.themeId, slug);
    await revalidateOnUpdate("theme");
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.templates", err);
  }
});

/* ---------------------------- theme customize --------------------------- */

router.get("/themes/customize", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    await ensureThemesTable();
    const id = siteId(req);
    await syncBundledThemes(id);
    const theme = await getActiveTheme(id);
    if (!theme) {
      res.status(404).json({ error: "No active theme — activate a theme first" });
      return;
    }
    const defaults = defaultModsFromSchema(
      schemaWithThemeControls(theme.manifest),
      theme.css_variables,
    );
    const published = (await getThemeMods(theme.theme_id, false)) ?? {};
    const draft = (await getThemeMods(theme.theme_id, true)) ?? {};
    const effective = mergeMods(mergeMods(defaults, published), draft);
    const identity = await getSiteIdentity(effective);
    effective.identity = { ...effective.identity, siteTitle: identity.siteTitle, tagline: identity.tagline };
    const homeDraft = (await getThemeHomeBlocks(theme.theme_id, true)) ?? null;
    const homePublished = (await getThemeHomeBlocks(theme.theme_id, false)) ?? null;
    const blogDraft = (await getThemeBlogBlocks(theme.theme_id, true)) ?? null;
    const blogPublished = (await getThemeBlogBlocks(theme.theme_id, false)) ?? null;
    const db = await getDb();
    const pageRows = await db.query<{ id: string; title: string; slug: string; locale: string; status: string }>(
      "SELECT id, title, slug, locale, status FROM content WHERE site_id = ? AND type = 'page' ORDER BY title ASC",
      [id],
    );
    sendJson(req, res, {
      theme: { id: theme.theme_id, name: theme.name, version: theme.version },
      schema: await getCustomizeSchema(id),
      mods: effective,
      blocks: await getEffectiveHomeBlocks(theme.theme_id, true),
      defaultBlocks: defaultHomeBlocksFromTheme(theme.theme_id),
      published: mergeMods(defaults, published),
      publishedBlocks: homePublished?.blocks.length ? homePublished : null,
      hasDraft: Object.keys(draft).length > 0 || Boolean(homeDraft?.blocks.length) || Boolean(blogDraft?.blocks.length),
      homePageId: await getHomePageId(id),
      blogBlocks: await getEffectiveBlogBlocks(theme.theme_id, true),
      defaultBlogBlocks: defaultBlogBlocksFromTheme(theme.theme_id),
      publishedBlogBlocks: blogPublished?.blocks.length ? blogPublished : null,
      blogPageId: await getBlogPageId(id),
      layoutScopes: await listLayoutScopes(id),
      pages: pageRows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        slug: String(row.slug),
        locale: String(row.locale ?? "en-US"),
        status: String(row.status),
      })),
    });
  } catch (err) {
    sendServerError(res, "manage.themes", err);
  }
});

router.patch("/themes/customize", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = CustomizePatchSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid theme settings");
  try {
    await ensureThemesTable();
    const id = siteId(req);
    const theme = await getActiveTheme(id);
    if (!theme) {
      res.status(404).json({ error: "No active theme" });
      return;
    }
    const defaults = defaultModsFromSchema(
      schemaWithThemeControls(theme.manifest),
      theme.css_variables,
    );
    const published = (await getThemeMods(theme.theme_id, false)) ?? {};
    const base = mergeMods(defaults, published);
    const currentMods = mergeMods(base, (await getThemeMods(theme.theme_id, true)) ?? {});
    const mods = body.data.mods ? mergeMods(base, body.data.mods as ThemeMods) : currentMods;
    const blocks = body.data.blocks ? normalizeBlocks(body.data.blocks) : await getEffectiveHomeBlocks(theme.theme_id, true);
    const homePageId =
      body.data.homePageId !== undefined ? await setHomePageId(id, body.data.homePageId) : await getHomePageId(id);
    const blogBlocks = body.data.blogBlocks
      ? normalizeBlocks(body.data.blogBlocks)
      : await getEffectiveBlogBlocks(theme.theme_id, true);
    const blogPageId =
      body.data.blogPageId !== undefined ? await setBlogPageId(id, body.data.blogPageId) : await getBlogPageId(id);
    if (body.data.publish) {
      await publishThemeMods(theme.theme_id, mods);
      await publishThemeHomeBlocks(theme.theme_id, blocks);
      await publishThemeBlogBlocks(theme.theme_id, blogBlocks);
      await revalidateOnUpdate("theme");
      res.json({ ok: true, published: true, mods, blocks, homePageId, blogBlocks, blogPageId });
      return;
    }
    await saveThemeMods(theme.theme_id, mods, body.data.draft);
    await saveThemeHomeBlocks(theme.theme_id, blocks, body.data.draft);
    await saveThemeBlogBlocks(theme.theme_id, blogBlocks, body.data.draft);
    await revalidateOnUpdate("theme");
    res.json({ ok: true, published: false, mods, blocks, homePageId, blogBlocks, blogPageId });
  } catch (err) {
    sendInputOrServerError(res, "manage.themes.customize", err);
  }
});

router.delete("/themes/customize", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    const id = siteId(req);
    const theme = await getActiveTheme(id);
    if (!theme) {
      res.status(404).json({ error: "No active theme" });
      return;
    }
    await clearThemeDraft(theme.theme_id);
    await clearThemeHomeDraft(theme.theme_id);
    await clearThemeBlogDraft(theme.theme_id);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.themes", err);
  }
});

/* ---------------------------- reusable blocks --------------------------- */

router.get("/reusable-blocks", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    sendJson(req, res, { items: await listReusableBlocks(siteId(req)) });
  } catch (err) {
    sendServerError(res, "manage.reusable-blocks", err);
  }
});

router.put("/reusable-blocks", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = ReusableSaveSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid reusable block");
  try {
    const item = await saveReusableBlock(siteId(req), body.data, {
      draft: body.data.draft,
      expectedRevision: body.data.expectedRevision,
      actorId: req.apiKeyOwner?.userId ?? null,
    });
    if (!(body.data.draft && item.draft)) await revalidateOnUpdate("content");
    res.json({ item });
  } catch (err) {
    sendReusableError(res, err);
  }
});

router.get("/reusable-blocks/:id/usage", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const id = asReusableId(param(req.params.id));
  if (!id) return notFound(res);
  try {
    const owner = req.apiKeyOwner!;
    const access = await getEffectiveAccess(owner.userId, owner.siteId, owner.role);
    sendJson(req, res, await reusableUsageFor(siteId(req), id, { userId: owner.userId, access }));
  } catch (err) {
    sendServerError(res, "manage.reusable-blocks", err);
  }
});

router.post("/reusable-blocks/:id/publish", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    const expectedRevision = typeof req.body?.expectedRevision === "number" ? req.body.expectedRevision : undefined;
    const item = await publishReusableDraft(siteId(req), param(req.params.id), { expectedRevision, actorId: req.apiKeyOwner?.userId ?? null });
    if (!item) {
      res.status(409).json({ error: "Nothing to publish", code: "no_draft" });
      return;
    }
    await revalidateOnUpdate("content");
    res.json({ item });
  } catch (err) {
    sendReusableError(res, err);
  }
});

router.post("/reusable-blocks/:id/discard", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    await discardReusableDraft(siteId(req), param(req.params.id));
    res.json({ item: await getReusableBlock(siteId(req), param(req.params.id)) });
  } catch (err) {
    sendServerError(res, "manage.reusable-blocks", err);
  }
});

/** A block still in use needs `?confirm=1`, since deleting it empties it on every page that uses it. */
router.delete("/reusable-blocks/:id", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    const id = param(req.params.id);
    if (req.query.confirm !== "1" && (req.body as { confirm?: unknown } | undefined)?.confirm !== "1") {
      const owner = req.apiKeyOwner!;
      const access = await getEffectiveAccess(owner.userId, owner.siteId, owner.role);
      const usage = await reusableUsageFor(siteId(req), asReusableId(id) || "-", { userId: owner.userId, access });
      if (usage.total > 0) {
        res.status(409).json({ error: "This reusable block is still used; repeat with confirm=1 to delete it anyway", code: "in_use", usage });
        return;
      }
    }
    await deleteReusableBlock(siteId(req), id);
    await revalidateOnUpdate("content");
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.reusable-blocks", err);
  }
});

function sendReusableError(res: import("express").Response, err: unknown): void {
  if (err instanceof ReusableSaveError) {
    const status = err.code === "revision_conflict" ? 409 : err.code === "not_found" ? 404 : 400;
    res.status(status).json({ error: err.message, code: err.code });
    return;
  }
  sendInputOrServerError(res, "manage.reusable-blocks", err);
}

/* ----------------------------- style presets ----------------------------- */

router.get("/style-presets", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    const [items, published, hasDraft] = await Promise.all([
      listStylePresets(id, { draft: true }),
      listStylePresets(id),
      stylePresetsHaveDraft(id),
    ]);
    sendJson(req, res, { items, published, hasDraft });
  } catch (err) {
    sendServerError(res, "manage.style-presets", err);
  }
});

router.put("/style-presets", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = StylePresetSaveSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid style preset");
  try {
    res.json({ item: await saveStylePreset(siteId(req), body.data) });
  } catch (err) {
    sendInputOrServerError(res, "manage.design", err);
  }
});

router.delete("/style-presets/:id", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    await deleteStylePreset(siteId(req), param(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.style-presets", err);
  }
});

router.get("/style-presets/:id/usage", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const id = param(req.params.id);
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) return notFound(res);
  try {
    sendJson(req, res, await stylePresetUsage(siteId(req), id));
  } catch (err) {
    sendServerError(res, "manage.style-presets", err);
  }
});

router.post("/style-presets/publish", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    const items = await publishStylePresets(siteId(req));
    await revalidateOnUpdate("theme");
    void auditLog({
      siteId: siteId(req),
      action: "design.presets_published",
      actorId: req.apiKeyOwner!.userId,
      actorRole: req.apiKeyOwner!.role,
      target: "style-presets",
      detail: `count=${items.length}`,
    });
    res.json({ items, published: items, hasDraft: false });
  } catch (err) {
    sendServerError(res, "manage.style-presets", err);
  }
});

router.post("/style-presets/discard", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    await discardStylePresetDraft(siteId(req));
    const items = await listStylePresets(siteId(req));
    res.json({ items, published: items, hasDraft: false });
  } catch (err) {
    sendServerError(res, "manage.style-presets", err);
  }
});

/* -------------------------------- patterns ------------------------------ */

router.get("/patterns", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  try {
    const id = siteId(req);
    const locale = localeQuery(req.query.locale);
    const theme = await activeTheme(id);
    const themePatterns = listThemePatterns(theme?.themeId ?? "justflows.default", theme?.installedPath ?? null, locale);
    const sitePatterns = await listSitePatterns(id, locale);
    const pluginPatterns = (getPluginLoader()?.patternRegistry.all() ?? []).map((registered) => {
      const { blocks: _blocks, locales: _locales, pluginId: _pluginId, registryId, ...meta } = registered;
      return { ...meta, id: registryId, source: "plugin" as const };
    });
    sendJson(req, res, {
      patterns: [
        ...sitePatterns.map(({ blocks: _blocks, locales: _locales, ...meta }) => meta),
        ...themePatterns,
        ...pluginPatterns,
      ],
    });
  } catch (err) {
    sendServerError(res, "manage.patterns", err);
  }
});

router.get("/patterns/export", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    sendJson(req, res, await exportPatternSet(siteId(req)));
  } catch (err) {
    sendServerError(res, "manage.patterns", err);
  }
});

router.post("/patterns/import", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = PatternSetSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, describeZodError(body.error));
  try {
    res.json({ patterns: await importPatternSet(siteId(req), body.data) });
  } catch (err) {
    sendInputOrServerError(res, "manage.patterns.import", err);
  }
});

router.put("/patterns", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  const body = PatternSaveSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Could not save pattern");
  try {
    res.json({ pattern: await saveSitePattern(siteId(req), body.data) });
  } catch (err) {
    sendInputOrServerError(res, "manage.patterns", err);
  }
});

router.get("/patterns/:source/:id", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:read"))) return;
  const source = param(req.params.source);
  const patternId = param(req.params.id);
  const locale = localeQuery(req.query.locale);
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    if (source === "theme" && theme) {
      const pattern = loadThemePattern(theme.themeId, patternId, theme.installedPath, locale);
      if (!pattern) {
        res.status(404).json({ error: "Pattern not found" });
        return;
      }
      sendJson(req, res, { pattern });
      return;
    }
    if (source === "site") {
      const pattern = (await listSitePatterns(id, locale)).find((item) => item.id === patternId);
      if (!pattern) {
        res.status(404).json({ error: "Pattern not found" });
        return;
      }
      sendJson(req, res, { pattern });
      return;
    }
    if (source === "plugin") {
      const registered = getPluginLoader()?.patternRegistry.get(patternId);
      if (!registered) {
        res.status(404).json({ error: "Pattern not found" });
        return;
      }
      sendJson(req, res, {
        pattern: {
          ...registered,
          id: registered.registryId,
          source,
          blocks: sanitizeBlockDocument({ version: 1, blocks: registered.blocks }).blocks,
        },
      });
      return;
    }
    res.status(404).json({ error: "Pattern not found" });
  } catch (err) {
    sendServerError(res, "manage.patterns", err);
  }
});

router.delete("/patterns/:id", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "design:manage"))) return;
  try {
    await deleteSitePattern(siteId(req), param(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "manage.patterns", err);
  }
});

/* ------------------------------ error pages ----------------------------- */

router.get("/error-pages", fileLimit, async (req, res) => {
  if (!(await ensureKeyCan(req, res, "content:read"))) return;
  try {
    const id = siteId(req);
    const theme = await activeTheme(id);
    const config = await getErrorPageConfig(id);
    const slots = theme ? await listTemplateSlots(id, theme.themeId, theme.installedPath) : [];
    const themeSlots = slots
      .filter((slot) => (PICKER_ERROR_CLASSES as readonly string[]).includes(slot.slug) || slot.slug === "error")
      .map((slot) => slot.slug);
    const { isInstallationRootSite } = await import("../../lib/tenancy/registry.js");
    const { multisiteEnabled } = await import("../../lib/tenancy/multisite.js");
    sendJson(req, res, {
      config,
      themeSlots,
      pages: await listErrorPagePickerOptions(id),
      websiteNotFoundAvailable: multisiteEnabled() && await isInstallationRootSite(id),
    });
  } catch (err) {
    sendServerError(res, "manage.error-pages", err);
  }
});

router.put("/error-pages", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "settings:manage"))) return;
  const body = ErrorPageConfigSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid error page settings");
  try {
    const { errorPageChangeBlock } = await import("../../lib/tenancy/site-features.js");
    const block = await errorPageChangeBlock(siteId(req), body.data);
    if (block) return void res.status(block.status).json({ error: block.error, code: block.code, meter: block.meter });
    const config = await setErrorPageConfig(siteId(req), body.data);
    res.json({ ok: true, config });
  } catch (err) {
    sendInputOrServerError(res, "manage.design", err);
  }
});

/* ------------------------------- permalinks ----------------------------- */

router.get("/permalinks", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "settings:read"))) return;
  try {
    const id = siteId(req);
    const state = await getPermalinkState(id);
    const db = await getDb();
    const taxonomies = await db.query<{ slug: string; name: string }>(
      "SELECT slug, name FROM taxonomies WHERE site_id = ? ORDER BY slug",
      [id],
    );
    sendJson(req, res, { ...state, presets: PERMALINK_PRESETS, types: await listContentTypes(id), taxonomies });
  } catch (err) {
    sendServerError(res, "manage.permalinks", err);
  }
});

router.put("/permalinks", async (req, res) => {
  if (!(await ensureKeyCan(req, res, "settings:manage"))) return;
  const body = PermalinkSettingsSchema.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid permalinks");
  try {
    const redirectsCreated = await savePermalinks(siteId(req), body.data);
    auditFromRequest(req, "settings.changed", { detail: "permalinks" });
    res.json({ ok: true, redirectsCreated });
  } catch (err) {
    if (err instanceof PermalinkConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    sendServerError(res, "manage.permalinks", err);
  }
});

export default router;
