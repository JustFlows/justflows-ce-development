import { Router } from "express";
import { z } from "zod";
import { getDb } from "../../lib/database/db.js";
import { getSiteId } from "../../lib/settings/site-settings.js";
import { revalidateOnUpdate } from "../../lib/cache/cache-revalidate.js";
import { requireCapability, requireRole, requireSession } from "../../middleware/auth.js";
import { setHomePageId } from "../../lib/content/home-page.js";
import { setBlogPageId } from "../../lib/content/blog-page.js";
import { setPrivacyPageId } from "../../lib/content/privacy-page.js";
import {
  sendTestMail,
  listEmailDeliveries,
  retryEmailDelivery,
  addEmailSuppression,
  listEmailSuppressions,
  removeEmailSuppression,
} from "../../lib/email/mail.js";
import { auditFromRequest } from "../../lib/security/audit-log.js";
import { clearSessionCookie } from "../../lib/auth/session.js";
import { revokeDeviceSession } from "../../lib/auth/device-sessions.js";
import { deleteCustomerSite } from "../../lib/tenancy/provision.js";
import { sendServerError } from "../../lib/http/send-error.js";
import type { CommentSettings } from "../../lib/comments/comments-settings.js";

import { PermalinkSettingsSchema, PERMALINK_PRESETS } from "../../lib/navigation/permalinks.js";
import { getPermalinkState, savePermalinks, PermalinkConflictError } from "../../lib/navigation/permalinks-db.js";
import { listContentTypes } from "../../lib/content/content-types-db.js";
import {
  applySettingsChange,
  getSettingsPayload,
  SettingsSchema,
} from "../../lib/settings/settings-admin.js";

const router = Router();

router.get("/permalinks", requireSession, requireRole("administrator"), async (req, res) => {
  try {
    const siteId = req.session!.siteId;
    const state = await getPermalinkState(siteId);
    const db = await getDb();
    const taxonomies = await db.query<{ slug: string; name: string }>("SELECT slug, name FROM taxonomies WHERE site_id = ? ORDER BY slug", [siteId]);
    res.json({ ...state, presets: PERMALINK_PRESETS, types: await listContentTypes(siteId), taxonomies });
  } catch (err) { sendServerError(res, "permalinks", err); }
});
router.put("/permalinks", requireSession, requireRole("administrator"), async (req, res) => {
  const parsed = PermalinkSettingsSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message }); return; }
  try {
    const redirectsCreated = await savePermalinks(req.session!.siteId, parsed.data);
    auditFromRequest(req, "settings.changed", { detail: "permalinks" });
    res.json({ ok: true, redirectsCreated });
  } catch (err) {
    if (err instanceof PermalinkConflictError) { res.status(409).json({ error: err.message }); return; }
    sendServerError(res, "permalinks", err);
  }
});

router.get("/", requireSession, async (req, res) => {
  try {
    res.json(await getSettingsPayload({ isAdmin: req.session?.role === "administrator" }));
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

router.post("/", requireRole("administrator"), async (req, res) => {
  const body = SettingsSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid settings" });
    return;
  }
  try {
    const session = req.session!;
    const result = await applySettingsChange(body.data, {
      siteId: session.siteId,
      userId: session.userId,
      role: session.role,
      ip: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
    });
    res.status(result.status).json(result.body);
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

const HomePageSchema = z.object({
  contentId: z.string().uuid().nullable(),
});

router.put("/home-page", requireCapability("design:manage"), async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    const body = HomePageSchema.parse(req.body);
    const homePageId = await setHomePageId(siteId, body.contentId);
    res.json({ ok: true, homePageId });
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid home page" });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    const status = message === "Page not found" || message === "Home must be a page" ? 400 : 500;
    res.status(status).json({ error: message });
  }
});

const BlogPageSchema = z.object({
  contentId: z.string().uuid().nullable(),
});

router.put("/blog-page", requireCapability("design:manage"), async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    const body = BlogPageSchema.parse(req.body);
    const blogPageId = await setBlogPageId(siteId, body.contentId);
    res.json({ ok: true, blogPageId });
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid blog page" });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    const status =
      message === "Page not found" || message === "Blog page must be a page" ? 400 : 500;
    res.status(status).json({ error: message });
  }
});

/** The page plugins link to as the privacy policy, next to consent checkboxes (justflows-ce#371). */
router.put("/privacy-page", requireCapability("design:manage"), async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    const body = BlogPageSchema.parse(req.body);
    const privacyPageId = await setPrivacyPageId(siteId, body.contentId);
    res.json({ ok: true, privacyPageId });
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid privacy page" });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    const status = message === "Page not found" || message === "Privacy policy must be a page" ? 400 : 500;
    res.status(status).json({ error: message });
  }
});

const CommentSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  requireModeration: z.boolean().optional(),
  closeAfterDays: z.coerce.number().int().min(0).max(3650).optional(),
  allowUrls: z.boolean().optional(),
  notifyModerator: z.boolean().optional(),
  maxLength: z.coerce.number().int().min(200).max(20_000).optional(),
  threadMaxDepth: z.coerce.number().int().min(1).max(10).optional(),
  pageSize: z.coerce.number().int().min(5).max(200).optional(),
  captchaProvider: z
    .enum(["none", "turnstile", "hcaptcha", "recaptcha", "recaptcha-v3"])
    .optional(),
  captchaSiteKey: z.string().max(200).optional(),
  captchaScoreThreshold: z.coerce.number().min(0).max(1).optional(),
  // Write-only. An empty string leaves the stored secret untouched.
  captchaSecretKey: z.string().max(200).optional(),
  spamHoldThreshold: z.coerce.number().int().min(0).max(100).optional(),
  spamRejectThreshold: z.coerce.number().int().min(0).max(100).optional(),
  minRenderAgeSeconds: z.coerce.number().int().min(0).max(60).optional(),
  linkThreshold: z.coerce.number().int().min(1).max(20).optional(),
  firstCommentHold: z.boolean().optional(),
  autoApprovePreviouslyApproved: z.boolean().optional(),
  spamRetentionDays: z.coerce.number().int().min(1).max(3650).optional(),
});

router.get("/comments", requireRole("administrator"), async (_req, res) => {
  try {
    const { getCommentSettings, toPublicCommentSettings } =
      await import("../../lib/comments/comments-settings.js");
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    res.json(toPublicCommentSettings(await getCommentSettings(siteId)));
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

router.put("/comments", requireRole("administrator"), async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(503).json({ error: "No site found" });
      return;
    }
    const body = CommentSettingsSchema.parse(req.body);
    const { saveCommentSettings, toPublicCommentSettings } =
      await import("../../lib/comments/comments-settings.js");
    const patch: Partial<CommentSettings> = { ...body };
    // An omitted or blank secret means "keep the current one".
    if (!body.captchaSecretKey) delete patch.captchaSecretKey;
    const saved = await saveCommentSettings(siteId, patch);
    auditFromRequest(req, "settings.changed", { detail: "comments" });
    await revalidateOnUpdate("settings");
    const { invalidatePublicPages } = await import("../../lib/cache/public-cache.js");
    await invalidatePublicPages();
    res.json(toPublicCommentSettings(saved));
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid comment settings" });
      return;
    }
    sendServerError(res, "settings", e);
  }
});

const PlaceholderSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  images: z
    .record(
      z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/).max(120),
      z.object({ url: z.string().max(2048) }).nullable(),
    )
    .optional(),
});

router.get("/placeholders", requireRole("administrator"), async (_req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const { getPlaceholderAdminState } = await import("../../lib/media/placeholders.js");
    res.json(await getPlaceholderAdminState(siteId));
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

router.put("/placeholders", requireRole("administrator"), async (req, res) => {
  try {
    const body = PlaceholderSettingsSchema.parse(req.body);
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const { getPlaceholderAdminState, savePlaceholderSettings } = await import(
      "../../lib/media/placeholders.js"
    );
    const db = await getDb();
    await savePlaceholderSettings(siteId, body, async (url) => {
      const rows = await db.query<{ width: number | string | null; height: number | string | null }>(
        "SELECT width, height FROM media WHERE site_id = ? AND url = ? AND trashed_at IS NULL LIMIT 1",
        [siteId, url],
      );
      const row = rows[0];
      return row ? { width: Number(row.width) || 0, height: Number(row.height) || 0 } : null;
    });
    auditFromRequest(req, "settings.changed", { detail: "placeholders" });
    await revalidateOnUpdate("settings");
    const { invalidatePublicPages } = await import("../../lib/cache/public-cache.js");
    await invalidatePublicPages();
    res.json(await getPlaceholderAdminState(siteId));
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid placeholder settings" });
      return;
    }
    const { PlaceholderValidationError } = await import("../../lib/media/placeholders.js");
    if (e instanceof PlaceholderValidationError) {
      res.status(400).json({ error: e.message });
      return;
    }
    sendServerError(res, "settings", e);
  }
});

const PwaShortcutSchema = z.object({
  name: z.string().min(1).max(100),
  url: z.string().min(1).max(2048),
  description: z.string().max(300).optional(),
});

const PwaSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  appName: z.string().max(100).optional(),
  shortName: z.string().max(40).optional(),
  description: z.string().max(300).optional(),
  iconUrl: z.string().max(2048).optional(),
  maskableIconUrl: z.string().max(2048).optional(),
  themeColor: z.string().max(9).optional(),
  backgroundColor: z.string().max(9).optional(),
  display: z.enum(["standalone", "fullscreen", "minimal-ui", "browser"]).optional(),
  startUrl: z.string().max(2048).optional(),
  shortcuts: z.array(PwaShortcutSchema).max(4).optional(),
  installUi: z
    .object({
      enabled: z.boolean().optional(),
      label: z.string().max(100).optional(),
      description: z.string().max(300).optional(),
      showLogo: z.boolean().optional(),
    })
    .optional(),
  offline: z
    .object({
      title: z.string().max(150).optional(),
      message: z.string().max(500).optional(),
      imageUrl: z.string().max(2048).optional(),
    })
    .optional(),
  assetCache: z
    .object({
      enabled: z.boolean().optional(),
      maxEntries: z.coerce.number().int().min(10).max(500).optional(),
      maxAgeSeconds: z.coerce.number().int().min(3600).max(90 * 86_400).optional(),
    })
    .optional(),
});

router.get("/pwa", requireRole("administrator"), async (req, res) => {
  try {
    const { getPwaSettings } = await import("../../lib/pwa/pwa-settings.js");
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const settings = await getPwaSettings(siteId);
    res.json({
      ...settings,
      diagnostics: {
        https: req.secure || req.get("x-forwarded-proto") === "https",
        manifestUrl: "/manifest.webmanifest",
        serviceWorkerUrl: "/sw.js",
      },
    });
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

router.put("/pwa", requireRole("administrator"), async (req, res) => {
  try {
    const body = PwaSettingsSchema.parse(req.body);
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const session = req.session!;
    const actor = {
      siteId,
      userId: session.userId,
      role: session.role,
      ip: req.ip ?? null,
      userAgent: req.get("user-agent") ?? null,
    };

    const { getPwaSettings, savePwaSettings, isSafePublicPath } = await import(
      "../../lib/pwa/pwa-settings.js"
    );
    const { generatePwaIconPair } = await import("../../lib/pwa/pwa-icons.js");

    if (body.startUrl !== undefined && !isSafePublicPath(body.startUrl)) {
      res.status(400).json({ error: "Start URL must be a public path outside /admin, /api, /login, and /install" });
      return;
    }
    const badShortcut = body.shortcuts?.find((s) => !isSafePublicPath(s.url));
    if (badShortcut) {
      res.status(400).json({ error: `Shortcut URL "${badShortcut.url}" is not a public path` });
      return;
    }

    const current = await getPwaSettings(siteId);
    const patch: Record<string, unknown> = { ...body };

    if (body.iconUrl !== undefined && body.iconUrl !== current.iconUrl) {
      const { url512, url192 } = await generatePwaIconPair(siteId, actor, body.iconUrl, "icon");
      patch.icon512Url = url512;
      patch.icon192Url = url192;
      patch.appleTouchIconUrl = url192;
    }
    if (body.maskableIconUrl !== undefined && body.maskableIconUrl !== current.maskableIconUrl) {
      const { url512, url192 } = await generatePwaIconPair(
        siteId,
        actor,
        body.maskableIconUrl,
        "maskable-icon",
      );
      patch.maskableIcon512Url = url512;
      patch.maskableIcon192Url = url192;
    }

    const saved = await savePwaSettings(siteId, patch);
    auditFromRequest(req, "settings.changed", { detail: "pwa" });
    await revalidateOnUpdate("settings");
    const { invalidatePublicPages } = await import("../../lib/cache/public-cache.js");
    await invalidatePublicPages();
    res.json(saved);
  } catch (e) {
    if (e instanceof z.ZodError) {
      res.status(400).json({ error: e.issues[0]?.message ?? "Invalid PWA settings" });
      return;
    }
    const { PwaValidationError } = await import("../../lib/pwa/pwa-settings.js");
    const { PwaIconError } = await import("../../lib/pwa/pwa-icons.js");
    if (e instanceof PwaValidationError || e instanceof PwaIconError) {
      res.status(400).json({ error: e.message });
      return;
    }
    sendServerError(res, "settings", e);
  }
});

router.post("/test-mail", requireCapability("mail:manage"), async (_req, res) => {
  try {
    const result = await sendTestMail();
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  } catch (e) {
    sendServerError(res, "settings", e);
  }
});

router.get("/email/logs", requireCapability("mail:read"), async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const status = z
      .enum(["queued", "sent", "deferred", "failed", "bounced"])
      .optional()
      .parse(
        typeof req.query.status === "string" && req.query.status ? req.query.status : undefined,
      );
    res.json({ deliveries: await listEmailDeliveries(siteId, status) });
  } catch (e) {
    if (e instanceof z.ZodError)
      return void res.status(400).json({ error: "Invalid email status" });
    sendServerError(res, "email logs", e);
  }
});

router.post("/email/logs/:id/retry", requireCapability("mail:manage"), async (req, res) => {
  try {
    const parsed = z.string().uuid().safeParse(req.params.id);
    if (!parsed.success) return void res.status(400).json({ error: "Invalid delivery id" });
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    const result = await retryEmailDelivery(siteId, parsed.data);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    sendServerError(res, "email retry", e);
  }
});

const SuppressionSchema = z.object({
  email: z.string().email(),
  messageType: z.string().min(1).max(80).default("*"),
  reason: z.string().max(500).optional(),
});
router.get("/email/suppressions", requireCapability("mail:read"), async (_req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    res.json({ suppressions: await listEmailSuppressions(siteId) });
  } catch (e) {
    sendServerError(res, "email suppressions", e);
  }
});
router.post("/email/suppressions", requireCapability("mail:manage"), async (req, res) => {
  try {
    const body = SuppressionSchema.parse(req.body);
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    await addEmailSuppression(siteId, body.email, body.messageType, body.reason);
    res.status(201).json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError)
      return void res.status(400).json({ error: e.issues[0]?.message ?? "Invalid suppression" });
    sendServerError(res, "email suppression", e);
  }
});
router.delete("/email/suppressions/:id", requireCapability("mail:manage"), async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const siteId = await getSiteId();
    if (!siteId) return void res.status(503).json({ error: "No site found" });
    await removeEmailSuppression(siteId, id);
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError)
      return void res.status(400).json({ error: "Invalid suppression id" });
    sendServerError(res, "email suppression", e);
  }
});

router.post("/delete-website", requireRole("administrator"), async (req, res) => {
  const parsed = z.object({ hostname: z.string().trim().min(1).max(253) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Type this site's hostname to confirm." });
    return;
  }
  try {
    const session = req.session!;
    const result = await deleteCustomerSite(session.siteId, parsed.data.hostname, session.userId);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    try {
      if (session.sid) await revokeDeviceSession(session.sid, session.userId, session.siteId);
    } catch {
      // The site is already removed from routing. Signing out still happens below.
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "delete website", err);
  }
});

export default router;
