import express from "express";
import { rateLimit } from "express-rate-limit";
import { isInstalled, requireInstalled, blockIfInstalled } from "./middleware/install-guard.js";
import { publicApiGuard } from "./middleware/public-api.js";
import { publicApiCors } from "./middleware/public-api-cors.js";
import { upgradeBlocksOnRead } from "./lib/rendering/editor-block-upgrade.js";
import { rejectOversizedDocuments } from "./lib/rendering/block-document-limits.js";
import { publicApiRateLimit } from "./middleware/public-api-rate-limit.js";
import { publicPageRateLimit } from "./middleware/public-page-rate-limit.js";
import { logSafe } from "./lib/security/log-safe.js";
import { SITEMAP_FILE_ROUTE } from "./lib/rendering/sitemap-route.js";
import { SITEMAP_XSL, SITEMAP_XSL_PATH, SITEMAP_XSL_TYPE } from "./lib/rendering/sitemap-xsl.js";
import { SITEMAP_SCRIPT, SITEMAP_SCRIPT_PATH, SITEMAP_SCRIPT_TYPE } from "./lib/rendering/sitemap-view.js";
import { requestBodyError, requestBodyErrorMessage } from "./lib/http/request-body-error.js";
import { detectStaticErrorLocale, renderStaticErrorPage } from "./lib/rendering/static-error-page.js";
import { adminClientDir, adminClientIndex, redirectToSettingsPath, renderAdminPage } from "./lib/admin/admin-ssr.js";
import { adminAssetsStatic } from "./lib/admin/admin-assets.js";
import { currentSettingsPath } from "./lib/admin/settings-paths.js";
import { setCsrfCookie } from "./lib/auth/session.js";
import { adminAccessGate } from "./middleware/admin-access.js";
import { getAdminPathConfig, toInternalAdminPath } from "./lib/admin/admin-path.js";
import { requireSiteFeature } from "./lib/tenancy/site-features.js";
import { requireMultisite } from "./lib/tenancy/multisite.js";

/** Admin SPA document routes, including the common trailing-slash root. */
export const ADMIN_PAGE_PATH_RE = /^\/admin(?:\/.*)?$/;

/**
 * Admin URLs that are real files, not documents. A plugin id can contain a
 * dot (`acme.forms`), so `/admin/plugins/acme.forms` must still be a
 * document — a bare trailing dot-segment is not an asset.
 */
const ADMIN_STATIC_EXT_RE =
  /\.(?:js|mjs|css|map|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|txt|html?)$/i;

export function isAdminSpaDocument(pathname: string): boolean {
  return ADMIN_PAGE_PATH_RE.test(pathname) && !ADMIN_STATIC_EXT_RE.test(pathname);
}

/** Register heavy routes (dynamic import — keeps Passenger startup fast). */
export async function registerDeferredRoutes(app: express.Application): Promise<void> {
  // .env can be lost (an ephemeral container, a botched restore) while the
  // database is intact. Confirm against the schema so the install wizard cannot
  // reopen on a live site.
  const { confirmInstalledFromDatabase } = await import("./middleware/install-guard.js");
  await confirmInstalledFromDatabase();

  if (isInstalled()) {
    try {
      const { applyPendingMigrations } = await import("./lib/database/run-migrations.js");
      await applyPendingMigrations();
    } catch (err) {
      // A half-migrated schema must not serve traffic. Surface the failure so the
      // worker refuses to finish booting instead of running against stale tables.
      console.error("[justflows] Pending migrations failed:", err);
      throw err instanceof Error ? err : new Error(String(err));
    }
    const { warnIfMultisiteDataDisabled } = await import("./lib/tenancy/multisite.js");
    await warnIfMultisiteDataDisabled();
    const { startRevisionJobs } = await import("./lib/content/revision-jobs.js");
    startRevisionJobs();
    const { startCoreAutoUpdateJob } = await import("./lib/updates/core-auto-update.js");
    startCoreAutoUpdateJob();
    const { startExtensionAutoUpdateJob } = await import("./lib/extensions/extension-updates.js");
    startExtensionAutoUpdateJob();
    const { startAdvisoryRefreshJob } = await import("./lib/security/security-advisories.js");
    await startAdvisoryRefreshJob();
    const { startJustflowsNewsJob } = await import("./lib/admin/justflows-news.js");
    await startJustflowsNewsJob();
    const { startPluginTrustJobs } = await import("./lib/extensions/plugin-trust.js");
    await startPluginTrustJobs();
    const { startTrashPurgeJob } = await import("./lib/content/trash.js");
    startTrashPurgeJob();
    const { startInboundMailJob } = await import("./lib/email/inbound-imap.js");
    startInboundMailJob();
    const { multisiteEnabled } = await import("./lib/tenancy/multisite.js");
    if (multisiteEnabled()) {
      const { startDeletedSitePurgeJob } = await import("./lib/tenancy/purge-deleted-job.js");
      startDeletedSitePurgeJob();
      const { startPendingSignupPurgeJob } = await import("./lib/tenancy/pending-signups.js");
      startPendingSignupPurgeJob();
    }
    const { startCommentSpamPurgeJob } = await import("./lib/comments/comments-spam-purge.js");
    startCommentSpamPurgeJob();
    const { startUnconfirmedPurgeJob } = await import("./lib/auth/unconfirmed-purge.js");
    startUnconfirmedPurgeJob();
    const { startCachePurgeJob } = await import("./lib/cache/cache-purge-job.js");
    startCachePurgeJob();
    const { startDomainCheckJob } = await import("./lib/domains/custom-domains.js");
    startDomainCheckJob();
    const { startPrivateFilesCopyJob } = await import("./lib/files/private-files-job.js");
    startPrivateFilesCopyJob();
    const { startScheduledBackupJobs } = await import("./lib/backup/scheduled-backups.js");
    startScheduledBackupJobs();
    const { startMediaVariantJobs } = await import("./lib/media/media-variant-jobs.js");
    await startMediaVariantJobs();
    try {
      const { getSiteId } = await import("./lib/settings/site-settings.js");
      const siteId = await getSiteId();
      if (siteId) {
        const { migrateTemplatePartsFromSettings } =
          await import("./lib/rendering/template-parts-migrate.js");
        await migrateTemplatePartsFromSettings(siteId);
        const { migrateThemeDesignsFromSettings } = await import("./lib/themes/theme-designs-migrate.js");
        await migrateThemeDesignsFromSettings(siteId);
        const { backfillSiteHeaderLibrary } = await import("./lib/rendering/site-header-backfill.js");
        await backfillSiteHeaderLibrary(siteId);
      }
    } catch (err) {
      console.error("[justflows] template-part / theme-design / header backfill failed:", err);
    }
    // Refresh the site-root .htaccess so existing installs pick up hardening
    // changes on their next boot (fresh installs get it from markInstalled()).
    try {
      const { writeRootHtaccess } = await import("./lib/security/root-htaccess.js");
      await writeRootHtaccess();
    } catch {
      // Non-fatal: read-only filesystem, nginx host, or a hand-edited file.
    }
  }

  const { ensurePluginRuntime } = await import("./lib/plugins/plugin-runtime.js");
  const { beginCoreUpdateSubsiteKeep, finishCoreUpdateSubsiteKeep } = await import("./lib/plugins/subsite-activation.js");
  const subsiteKeep = isInstalled() ? await beginCoreUpdateSubsiteKeep().catch(() => null) : null;
  try {
    await ensurePluginRuntime();
  } finally {
    if (subsiteKeep) await finishCoreUpdateSubsiteKeep(subsiteKeep).catch(() => undefined);
  }
  if (isInstalled()) {
    const { getSiteId: getSearchSiteId } = await import("./lib/settings/site-settings.js");
    const searchSiteId = await getSearchSiteId();
    if (searchSiteId) await (await import("./lib/search/search-db.js")).startSearchIndex(searchSiteId);
    const { startWebhookJobs } = await import("./lib/http/webhooks.js");
    await startWebhookJobs();
    const { installStaticExportAutoRebuild } = await import("./lib/static-export/auto.js");
    installStaticExportAutoRebuild();
    const { startContentScheduleJobs } = await import("./lib/content/content-scheduling-db.js");
    startContentScheduleJobs();
  }

  const [
    { default: contentRoutes },
    { default: mediaRoutes },
    { default: commentsRoutes },
    { default: commentRulesRoutes },
    { default: commentSpamTermsRoutes },
    { default: usersRoutes },
    { default: privacyRequestRoutes },
    { default: settingsRoutes },
    { default: securityRoutes },
    { default: themesRoutes },
    { default: cssProvidersRoutes, cssProviderAssetsRouter },
    { default: pluginsRoutes },
    { default: marketplaceRoutes },
    { default: publicApiRoutes, healthRouter },
    { default: updatesRoutes, dbRouter },
    { default: cacheRoutes },
    { default: performanceRoutes },
    { default: importRoutes },
    { default: siteRoutes, serveThemeBlockAsset, serveThemeCss, serveThemeScripts },
    { default: publicSiteRoutes, sendPublicNotFound },
    { default: languagesRoutes },
    { default: menusRoutes },
    { default: blocksRoutes },
    { default: contentTypesRoutes },
    { default: reusableBlocksRoutes, templatePartsRouter },
    { default: siteHeaderRoutes },
    { default: auditRoutes },
    { default: webhooksRoutes },
    { default: preferencesRoutes },
    { default: diagnosticsRoutes },
    { default: backupRoutes },
    { default: cookiesRoutes },
    { default: rolesRoutes },
    { default: trashRoutes },
    { default: emailsRoutes },
    { default: templatesRoutes },
    { default: errorPagesRoutes },
    { default: patternsRoutes },
    { default: staticExportRoutes },
    { default: apiKeysRoutes },
    { default: manageApiRoutes },
    { default: pwaPublicRoutes },
  ] = await Promise.all([
    import("./routes/content/content.js"),
    import("./routes/media/media.js"),
    import("./routes/comments/comments.js"),
    import("./routes/comments/comment-rules.js"),
    import("./routes/comments/comment-spam-terms.js"),
    import("./routes/auth/users.js"),
    import("./routes/auth/privacy-requests.js"),
    import("./routes/settings/settings.js"),
    import("./routes/system/security.js"),
    import("./routes/design/themes.js"),
    import("./routes/design/css-providers.js"),
    import("./routes/extensions/plugins.js"),
    import("./routes/extensions/marketplace.js"),
    import("./routes/public/public-api.js"),
    import("./routes/system/updates.js"),
    import("./routes/system/cache.js"),
    import("./routes/system/performance.js"),
    import("./routes/content/import.js"),
    import("./routes/design/site.js"),
    import("./routes/public/public-site.js"),
    import("./routes/settings/languages.js"),
    import("./routes/design/menus.js"),
    import("./routes/content/blocks.js"),
    import("./routes/content/content-types.js"),
    import("./routes/content/reusable-blocks.js"),
    import("./routes/design/site-header.js"),
    import("./routes/system/audit.js"),
    import("./routes/settings/webhooks.js"),
    import("./routes/auth/preferences.js"),
    import("./routes/system/diagnostics.js"),
    import("./routes/system/backups.js"),
    import("./routes/settings/cookies.js"),
    import("./routes/auth/roles.js"),
    import("./routes/content/trash.js"),
    import("./routes/settings/emails.js"),
    import("./routes/design/templates.js"),
    import("./routes/settings/error-pages.js"),
    import("./routes/design/patterns.js"),
    import("./routes/system/static-export.js"),
    import("./routes/auth/api-keys.js"),
    import("./routes/manage-api/index.js"),
    import("./routes/public/pwa-public.js"),
  ]);

  const { apiKeyAuth } = await import("./middleware/api-key-auth.js");
  const { manageApiRateLimit } = await import("./middleware/manage-api-rate-limit.js");
  const { manageApiCors, manageApiPreflight } = await import("./middleware/manage-api-cors.js");

  app.use(blockIfInstalled);

  app.use("/api/search", requireInstalled, (await import("./routes/public/search.js")).default);
  app.use("/api/content", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, contentRoutes);
  app.use("/api/content-visibility", requireInstalled, (await import("./routes/content/visibility.js")).default);
  app.use("/api/trash", requireInstalled, requireSiteFeature("feature.trash"), trashRoutes);
  app.use("/api/media", requireInstalled, mediaRoutes);
  app.use("/api/comments", requireInstalled, requireSiteFeature("feature.comments"), commentsRoutes);
  app.use("/api/comment-rules", requireInstalled, requireSiteFeature("feature.comments"), commentRulesRoutes);
  app.use("/api/comment-spam-terms", requireInstalled, requireSiteFeature("feature.comments"), commentSpamTermsRoutes);
  app.use("/api/users", requireInstalled, usersRoutes);
  app.use("/api/privacy-requests", requireInstalled, privacyRequestRoutes);
  app.use("/api/platform/custom-domains", requireInstalled, requireMultisite, (await import("./routes/platform/custom-domains.js")).default);
  app.use("/api/platform", requireInstalled, requireMultisite, (await import("./routes/platform/tenants.js")).default);
  app.use("/api/signup", requireInstalled, requireMultisite, (await import("./routes/public/signup.js")).default);
  const account = await import("./routes/public/account.js");
  app.use("/api/account", requireInstalled, account.apiRouter);
  app.use("/api/platform-account", requireInstalled, account.apiRouter);
  app.use("/account", requireInstalled, account.pageRouter);
  app.use("/platform-account", requireInstalled, (_req, res) => {
    res.set({ "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store" });
    res.redirect(302, "/account");
  });
  app.use("/api/settings", requireInstalled, settingsRoutes);
  app.use("/api/emails", requireInstalled, requireSiteFeature("feature.emails"), emailsRoutes);
  app.use("/api/mail", requireInstalled, (await import("./routes/public/inbound-mail.js")).default);
  app.use("/api/security", requireInstalled, securityRoutes);
  app.use("/api/themes", requireInstalled, themesRoutes);
  app.use("/api/css-providers", requireInstalled, requireSiteFeature("feature.design"), cssProvidersRoutes);
  app.use("/css-providers", requireInstalled, cssProviderAssetsRouter);
  app.use("/api/plugins", requireInstalled, requireSiteFeature("feature.plugins"), pluginsRoutes);
  app.use("/api/marketplace", requireInstalled, marketplaceRoutes);
  app.use("/api/health", requireInstalled, healthRouter);
  app.use("/api/updates", requireInstalled, updatesRoutes);
  app.use("/api/cache", requireInstalled, cacheRoutes);
  app.use("/api/performance", requireInstalled, performanceRoutes);
  app.use("/api/db", requireInstalled, dbRouter);
  /** Importing is part of Settings → Tools, so a plan without Tools cannot reach it through the API either. */
  app.use("/api/import", requireInstalled, requireSiteFeature("feature.tools"), importRoutes);
  /** Static export lives on Settings → Tools, so it follows the Tools plan feature. */
  app.use("/api/static-export", requireInstalled, requireSiteFeature("feature.tools"), staticExportRoutes);
  app.use("/api/languages", requireInstalled, requireSiteFeature("feature.languages"), languagesRoutes);
  app.use("/api/menus", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, menusRoutes);
  app.use("/api/reusable-blocks", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, reusableBlocksRoutes);
  app.use("/api/template-parts", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, templatePartsRouter);
  app.use("/api/widgets", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, (await import("./routes/design/widgets.js")).default);
  app.use("/api/templates", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, templatesRoutes);
  app.use("/api/error-pages", requireInstalled, errorPagesRoutes);
  app.use("/api/patterns", requireInstalled, rejectOversizedDocuments, patternsRoutes);
  app.use("/api/headers", requireInstalled, rejectOversizedDocuments, upgradeBlocksOnRead, siteHeaderRoutes);
  app.use("/api/document-history", requireInstalled, upgradeBlocksOnRead, (await import("./routes/design/document-history.js")).default);
  app.use("/api/style-presets", requireInstalled, (await import("./routes/design/style-presets.js")).default);
  app.use("/api/blocks", requireInstalled, blocksRoutes);
  app.use("/api/content-types", requireInstalled, contentTypesRoutes);
  app.use("/api/taxonomies", requireInstalled, (await import("./routes/content/taxonomies.js")).default);
  app.use("/api/audit", requireInstalled, auditRoutes);
  app.use("/api/redirects", requireInstalled, requireSiteFeature("feature.redirects"), (await import("./routes/settings/redirects.js")).default);
  app.use("/api/webhooks", requireInstalled, requireSiteFeature("feature.webhooks"), webhooksRoutes);
  app.use("/api/preferences", requireInstalled, preferencesRoutes);
  app.use("/api/dashboard", requireInstalled, (await import("./routes/system/dashboard.js")).default);
  app.use("/api/diagnostics", requireInstalled, diagnosticsRoutes);
  app.use("/api/backups", requireInstalled, backupRoutes);
  app.use("/api/cookies", requireInstalled, cookiesRoutes);
  app.use("/api/custom-code", requireInstalled, requireSiteFeature("feature.customCode"), (await import("./routes/settings/custom-code.js")).default);
  app.use("/api/roles", requireInstalled, rolesRoutes);
  app.use("/api/cdn", requireInstalled, requireSiteFeature("feature.cdn"), (await import("./routes/settings/cdn.js")).default);
  app.use("/api/storage", requireInstalled, (await import("./routes/settings/storage.js")).default);
  // `/api/domains/tls-allowed` has no session or site, so the feature check lets it through.
  app.use("/api/domains", requireInstalled, requireSiteFeature("feature.customDomains"), (await import("./routes/settings/domains.js")).default);

  // Cookie-authenticated management of API keys (Admin → Settings → API).
  app.use("/api/api-keys", requireInstalled, requireSiteFeature("feature.api"), apiKeysRoutes);
  // The federated management API (#135): Bearer-key auth, per-key + per-IP rate
  // limiting, and explicit-origin CORS (never `*`). Preflight runs before auth
  // because a browser sends no Authorization on OPTIONS.
  app.use(
    "/api/manage/v1",
    requireInstalled,
    manageApiPreflight,
    apiKeyAuth,
    ...manageApiRateLimit,
    manageApiCors,
    rejectOversizedDocuments,
    manageApiRoutes,
  );

  // Bring your own AI (#159): the MCP endpoint (API key or OAuth bearer, its own
  // switch and rate limits), the cookie-authenticated assistant, provider and
  // consent APIs, and the OAuth 2.1 authorization server at the site root.
  app.use("/api/mcp", requireInstalled, (await import("./routes/ai/mcp.js")).default);
  app.use("/api/ai", requireInstalled, (await import("./routes/ai/ai.js")).default);
  app.use("/api/oauth", requireInstalled, (await import("./routes/ai/oauth-consent.js")).default);
  // Root-level paths (/.well-known/oauth-*, /oauth/*); every handler answers
  // 404 unless the site is installed and MCP is on (isMcpEnabled fails closed).
  app.use((await import("./routes/ai/oauth.js")).default);

  // Everything below is public-facing: one switch (Settings → Public API) takes
  // the whole surface offline. Mounted on the prefix so future public routes
  // inherit the guard automatically.
  app.use("/api/v1", publicApiGuard, publicApiCors, publicApiRateLimit);
  app.use("/api/site", publicApiGuard);

  app.use("/api/v1", publicApiRoutes);
  app.use("/api/site", siteRoutes);
  app.get("/theme.css", serveThemeCss);
  app.get("/theme.js", rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: "draft-8", legacyHeaders: false }), serveThemeScripts);
  app.get(/^\/theme-assets\/(.+)$/, rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: "draft-8", legacyHeaders: false }), serveThemeBlockAsset);

  // A statically-exported page submits comments back to this
  // origin. Answer the CORS preflight for vouched-for origins so that works.
  const { applyFormCors } = await import("./lib/static-export/cors.js");
  const submitPreflight = (req: express.Request, res: express.Response) => {
    if (applyFormCors(req.get("origin"), (n, v) => res.setHeader(n, v))) {
      res.status(204).end();
    } else {
      res.status(403).end();
    }
  };
  // Comments are the only host-level submit endpoint.
  app.options("/justflows-comments/submit", submitPreflight);

  app.post("/justflows-comments/submit", requireInstalled, async (req, res) => {
    applyFormCors(req.get("origin"), (n, v) => res.setHeader(n, v));
    try {
      const { acceptCommentSubmission } = await import("./lib/comments/comments-public.js");
      const { clientIp } = await import("./lib/security/rate-limit.js");
      const { getSession } = await import("./lib/auth/session.js");
      const session = getSession(req);
      const result = await acceptCommentSubmission({
        body: (req.body ?? {}) as Record<string, unknown>,
        host: req.get("host") ?? undefined,
        origin: req.get("origin") ?? undefined,
        referer: req.get("referer") ?? undefined,
        clientIp: clientIp(req),
        userAgent: req.get("user-agent") ?? undefined,
        session: session
          ? { userId: session.userId, siteId: session.siteId, email: session.email }
          : null,
      });
      if (result.location) {
        res.status(303).location(result.location).end();
        return;
      }
      res
        .status(result.status)
        .type("text/plain")
        .send(result.error ?? "Unable to submit");
    } catch (err) {
      console.error("[justflows] comment submission failed:", err);
      res.status(500).type("text/plain").send("Internal server error");
    }
  });

  app.get("/justflows-comments/unsubscribe", requireInstalled, async (req, res) => {
    try {
      const { clearCommentNotify } = await import("./lib/comments/comments-public.js");
      const token = typeof req.query.token === "string" ? req.query.token : "";
      const ok = await clearCommentNotify(token);
      res
        .status(ok ? 200 : 400)
        .type("text/html")
        .send(
          `<!doctype html><meta charset="utf-8"><title>Comment notifications</title>` +
            `<div style="font:16px/1.5 system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
            (ok
              ? `<h1>Unsubscribed</h1><p>You will no longer receive email about replies to that comment.</p>`
              : `<h1>Link not recognised</h1><p>This unsubscribe link is invalid or has already been used.</p>`) +
            `</div>`,
        );
    } catch (err) {
      console.error("[justflows] comment unsubscribe failed:", err);
      res.status(500).type("text/plain").send("Internal server error");
    }
  });

  // RFC 9116. Served from both the well-known location and the legacy root path.
  const { buildSecurityTxt, securityTxtOrigin } = await import("./lib/security/security-txt.js");
  for (const route of ["/.well-known/security.txt", "/security.txt"]) {
    app.get(route, (_req, res) => {
      // Built per request so Expires cannot go stale on a long-lived process.
      res.type("text/plain").send(buildSecurityTxt(securityTxtOrigin()));
    });
  }

  app.use(requireInstalled, pwaPublicRoutes);

  app.get("/sitemap.xml", requireInstalled, async (_req, res, next) => {
    try {
      const { buildSitemapXml } = await import("./lib/rendering/sitemap.js");
      const { getSiteId } = await import("./lib/themes/themes-db.js");
      const siteId = await getSiteId();
      if (!siteId) {
        next();
        return;
      }
      res.type("application/xml").send(await buildSitemapXml(siteId));
    } catch (err) {
      console.error("[justflows] sitemap build failed:", err);
      res.status(500).type("text/plain").send("Internal server error");
    }
  });

  /** The stylesheet sitemaps name, so a browser shows them as a table. */
  app.get(SITEMAP_XSL_PATH, requireInstalled, (_req, res) => {
    res.type(SITEMAP_XSL_TYPE).set("Cache-Control", "public, max-age=3600").send(SITEMAP_XSL);
  });

  /** The script sitemaps load, so a browser without XSLT shows them as a table too. */
  app.get(SITEMAP_SCRIPT_PATH, requireInstalled, (_req, res) => {
    res.type(SITEMAP_SCRIPT_TYPE).set("Cache-Control", "public, max-age=3600").send(SITEMAP_SCRIPT);
  });

  /** Files of a sitemap index: numbered above 50,000 URLs, or one per language or type when split. */
  app.get(SITEMAP_FILE_ROUTE, requireInstalled, async (req, res, next) => {
    try {
      const { buildSitemapXml } = await import("./lib/rendering/sitemap.js");
      const { getSiteId } = await import("./lib/themes/themes-db.js");
      const siteId = await getSiteId();
      const xml = siteId ? await buildSitemapXml(siteId, String(req.params[0])) : null;
      if (xml === null) {
        next();
        return;
      }
      res.type("application/xml").send(xml);
    } catch (err) {
      console.error("[justflows] sitemap build failed:", err);
      res.status(500).type("text/plain").send("Internal server error");
    }
  });

  // Map the configurable public entry path to the stable internal /admin route.
  // APIs stay fixed so a bad proxy rule can always be rolled back safely.
  app.use(async (req, res, next) => {
    try {
      const config = await getAdminPathConfig();
      if (config.path === "/admin") return next();
      if (req.path === "/admin" || req.path.startsWith("/admin/")) {
        if (config.oldPathBehavior === "redirect") {
          res.redirect(302, `${config.path}${req.path.slice("/admin".length)}`);
        } else {
          await sendPublicNotFound(req, res);
        }
        return;
      }
      const internal = toInternalAdminPath(req.path, config.path);
      if (internal) req.url = `${internal}${req.url.slice(req.path.length)}`;
      next();
    } catch (e) {
      next(e);
    }
  });

  app.use("/admin/assets", adminAssetsStatic(`${adminClientDir()}/assets`));

  // The staff auth pages — sign in, forgot password, reset password — in the
  // admin's own design. They sit behind the path rewrite above, so they are only
  // reachable under the configured admin path (`/admin/login` is a 404 once the
  // path is moved), and the members' themed pages never link to them. Staff are
  // invited, so there is no admin registration page.
  const adminLoginLimit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: "Too many requests",
  });
  const ADMIN_AUTH_PAGES = ["login", "forgot-password", "reset-password"].flatMap((page) => [`/admin/${page}`, `/admin/${page}/`]);
  app.get(ADMIN_AUTH_PAGES, requireInstalled, adminLoginLimit, (req, res) => {
    // Never cached at an edge, and the hidden path never leaves in a Referer;
    // the reset page's token never leaves at all.
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", req.path.startsWith("/admin/reset-password") ? "no-referrer" : "same-origin");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    if (!req.cookies?.jf_csrf) setCsrfCookie(res);
    res.sendFile(adminClientIndex(), (err) => {
      if (!err || res.headersSent) return;
      res.status(503).send("Admin UI not built.");
    });
  });

  app.use("/admin", requireInstalled, adminAccessGate);

  app.get(ADMIN_PAGE_PATH_RE, requireInstalled, (req, res, next) => {
    if (!isAdminSpaDocument(req.path)) {
      next();
      return;
    }
    /** A Settings page's old address (`/admin/languages`) moves to its place under `/admin/settings`. */
    const settingsPath = currentSettingsPath(req.path);
    if (settingsPath) {
      void redirectToSettingsPath(req, res, settingsPath);
      return;
    }
    void renderAdminPage(req, res);
  });

  app.use(requireInstalled, (await import("./lib/plugins/plugin-http.js")).dispatchPluginHttp);

  // Static assets a plugin ships in its package (`manifest.assets`). Runs after
  // the dynamic `ctx.http` routes so a plugin can still override a path.
  const { resolvePluginAssetFile, getPluginBundle, clearPluginAssetsCache } =
    await import("./lib/plugins/plugin-assets.js");
  const { resolvePluginAdminFile, clearPluginAdminAppCache } =
    await import("./lib/plugins/plugin-admin-app.js");
  const { clearPluginTemplatesCache } = await import("./lib/plugins/plugin-templates.js");
  const pluginAssetLimit = rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many asset requests" },
  });

  // A plugin admin app is an admin-only surface. Its build files (HTML, JS,
  // source maps, JSON config) must not be readable anonymously — unlike the
  // public `/ext/<id>/**` asset route below. Mirrors `adminAccessGate` but
  // gates every file, not just pages, and answers JSON rather than redirecting.
  const { getSession } = await import("./lib/auth/session.js");
  const { getEffectiveAccess } = await import("./lib/auth/access-policy.js");
  const requirePluginAdminAccess = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void => {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (session.role !== "subscriber") {
      next();
      return;
    }
    getEffectiveAccess(session.userId, session.siteId, session.role)
      .then((access) => {
        if (access.capabilities.some((capability) => capability !== "content:read")) next();
        else res.status(403).json({ error: "Forbidden" });
      })
      .catch(() => res.status(403).json({ error: "Forbidden" }));
  };

  // The concatenated plugin bundle: /jf-plugins.<hash>.js  /  .css
  app.get(
    /^\/jf-plugins\.([0-9a-f]{6,40})\.(js|css)$/,
    requireInstalled,
    pluginAssetLimit,
    async (req, res, next) => {
      try {
        // Express 5 exposes RegExp captures as an object ({ "0": …, "1": … }),
        // not an array — index it like the sibling /ext handlers below.
        const params = req.params as unknown as string[];
        const hash = params[0] ?? "";
        const ext = (params[1] ?? "js") as "js" | "css";
        const bundle = await getPluginBundle(ext, hash);
        if (!bundle) {
          next();
          return;
        }
        res.type(bundle.contentType);
        res.setHeader(
          "Cache-Control",
          bundle.immutable
            ? "public, max-age=31536000, immutable"
            : "public, max-age=0, must-revalidate",
        );
        res.send(bundle.code);
      } catch {
        next();
      }
    },
  );

  // A plugin's self-contained admin app (`manifest.adminApp`), served under the
  // reserved `admin/` sub-namespace. HTML is same-origin-frameable only
  // (`frame-ancestors 'self'`) and never cached; other build files get a short
  // TTL. Registered before the generic asset route so `admin/**` always wins.
  app.get(
    /^\/ext\/([a-z0-9]+(?:\.[a-z0-9-]+)+)\/admin\/(.+)$/,
    requireInstalled,
    requirePluginAdminAccess,
    pluginAssetLimit,
    async (req, res, next) => {
      try {
        const params = req.params as unknown as string[];
        const file = await resolvePluginAdminFile(params[0] ?? "", params[1] ?? "");
        if (!file) {
          next();
          return;
        }
        res.type(file.contentType);
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", file.isHtml ? "private, no-store" : "public, max-age=300");
        res.sendFile(file.absPath, (err) => {
          if (err && !res.headersSent) next();
        });
      } catch {
        next();
      }
    },
  );

  app.get(
    /^\/ext\/([a-z0-9]+(?:\.[a-z0-9-]+)+)\/(.+)$/,
    requireInstalled,
    pluginAssetLimit,
    async (req, res, next) => {
      try {
        const params = req.params as unknown as string[];
        const file = await resolvePluginAssetFile(params[0] ?? "", params[1] ?? "");
        if (!file) {
          next();
          return;
        }
        res.type(file.contentType);
        /** A per-block asset linked with its content version never changes under that URL. */
        res.setHeader(
          "Cache-Control",
          file.version && req.query.v === file.version ? "public, max-age=31536000, immutable" : "public, max-age=300",
        );
        if (file.contentType.startsWith("image/svg")) {
          // An SVG opened directly runs as a document on this origin; keep it inert.
          res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        }
        res.sendFile(file.absPath, (err) => {
          if (err && !res.headersSent) next();
        });
      } catch {
        next();
      }
    },
  );
  if (isInstalled()) {
    const { getRuntimeHooks } = await import("./lib/plugins/plugin-runtime.js");
    const hooks = getRuntimeHooks();
    for (const hook of ["plugin.activated", "plugin.deactivated", "plugin.uninstalled"] as const) {
      hooks.action(hook, () => {
        clearPluginAssetsCache();
        clearPluginAdminAppCache();
        clearPluginTemplatesCache();
      });
    }
  }

  /** Anything under /api or /ext that reached here matched no route: an uncached JSON 404. */
  app.use((await import("./middleware/api-not-found.js")).apiNotFound);

  // Managed rules override public content, but never platform or plugin routes.
  app.use(
    requireInstalled,
    publicPageRateLimit,
    (await import("./middleware/redirects.js")).managedRedirects,
  );
  app.use(
    requireInstalled,
    publicPageRateLimit,
    (await import("./lib/static-export/serve-object-storage.js"))
      .serveStaticExportFromObjectStorage,
  );
  app.use(
    requireInstalled,
    publicPageRateLimit,
    (await import("./lib/static-export/serve-on-demand.js")).serveOnDemandStaticExport,
  );
  app.use(requireInstalled, publicSiteRoutes);

  // Backstop. Express's default handler prints the stack into the response body
  // in development, and any handler that throws without its own catch would
  // otherwise leak internals to an anonymous caller.
  app.use(
    async (
      err: unknown,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      /** A rejected body is logged by type only; the error holds what the client sent. */
      const bodyError = requestBodyError(err);
      if (bodyError) {
        console.warn(
          "[justflows] rejected request body",
          JSON.stringify({
            method: logSafe(req.method),
            path: logSafe(req.path),
            type: bodyError.type,
            status: bodyError.status,
          }),
        );
        if (res.headersSent) return;
        const message = requestBodyErrorMessage(bodyError);
        if (req.path.startsWith("/api/") || req.path.startsWith("/ext/")) {
          res.status(bodyError.status).json({ error: message });
        } else {
          res.status(bodyError.status).type("text/plain").send(message);
        }
        return;
      }
      console.error(
        "[justflows] unhandled error",
        JSON.stringify({ method: logSafe(req.method), path: logSafe(req.path) }),
        err,
      );
      if (res.headersSent) return;
      if (req.path.startsWith("/api/") || req.path.startsWith("/ext/")) {
        res.status(500).json({ error: "Internal server error" });
        return;
      }
      // Best-effort: the error that landed us here may itself be a database
      // outage, so this must never fail a second time trying to brand the page.
      let heading: string | undefined;
      let message: string | undefined;
      try {
        const { getSiteId } = await import("./lib/settings/site-settings.js");
        const { getErrorPageConfig } = await import("./lib/rendering/error-pages.js");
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
    },
  );
}
