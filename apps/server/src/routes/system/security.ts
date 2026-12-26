// SPDX-License-Identifier: MIT

import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireRole } from "../../middleware/auth.js";
import { auditConfig } from "../../lib/security/security-audit.js";
import { loadSecurityCenter } from "../../lib/security/security-center-load.js";
import { loadWebServerGuide } from "../../lib/security/web-server-guide.js";
import { loadIntegrityOverview } from "../../lib/security/extension-integrity.js";
import { isInstallationRootRequest } from "../../lib/tenancy/access.js";
import { auditFromRequest } from "../../lib/security/audit-log.js";
import {
  SECURITY_HEADER_DEFS,
  defaultConfig,
  getSecurityHeadersConfig,
  normalizeConfig,
  recommendedConfig,
  resolveHeaders,
  saveSecurityHeadersConfig,
  SecurityHeadersConfigSchema,
  type SecurityHeadersConfig,
} from "../../lib/security/security-headers.js";
import { sendServerError } from "../../lib/http/send-error.js";
import { getAdminPathConfig, saveAdminPathConfig, validateAdminPath } from "../../lib/admin/admin-path.js";
import { getSiteId } from "../../lib/settings/site-settings.js";
import {
  PasskeyPolicySchema,
  getPasskeyPolicy,
  hostWithinRpId,
  savePasskeyPolicy,
} from "../../lib/auth/webauthn/passkey-policy.js";
import { relyingPartyFor } from "../../lib/auth/webauthn/ceremonies.js";

const router = Router();

/** Security configuration is an administrator-only surface, read included. */
const adminOnly = requireRole("administrator");

/** Hashing installed trees is filesystem work, so the scan has its own budget. */
const integrityRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  identifier: "integrity",
});


router.get("/center", adminOnly, async (_req, res) => {
  try {
    res.json(await loadSecurityCenter());
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.get("/web-server", adminOnly, async (_req, res) => {
  try {
    res.json(await loadWebServerGuide());
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.get("/integrity", adminOnly, integrityRateLimit, async (_req, res) => {
  if (!isInstallationRootRequest()) {
    res.json({
      installationRoot: false,
      core: "absent",
      verified: 0,
      unverifiable: 0,
      failed: 0,
      packages: [],
    });
    return;
  }
  try {
    res.json({ installationRoot: true, ...(await loadIntegrityOverview(false)) });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.post("/integrity/scan", adminOnly, integrityRateLimit, async (req, res) => {
  if (!isInstallationRootRequest()) {
    res.status(403).json({ error: "File integrity is checked on the platform site." });
    return;
  }
  try {
    const overview = await loadIntegrityOverview(true);
    const paths = overview.packages
      .filter((item) => item.status !== "verified" && item.status !== "unverifiable")
      .flatMap((item) => [item.packageId, ...item.modified, ...item.missing, ...item.unexpected])
      .slice(0, 20);
    auditFromRequest(req, "integrity.scanned", {
      outcome: overview.failed > 0 || overview.core === "failed" ? "failure" : "success",
      detail: `core ${overview.core}; failed ${overview.failed}; ${paths.join(", ")}`.replace(/[\r\n]/g, " ").slice(0, 500),
    });
    res.json({ installationRoot: true, ...overview });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.get("/admin-path", adminOnly, async (_req, res) => {
  try {
    const config = await getAdminPathConfig();
    res.json({ config, recoveryOverride: Boolean(process.env.JF_ADMIN_PATH_RECOVERY) });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.post("/admin-path/preview", adminOnly, (req, res) => {
  try {
    const path = req.body?.path === "/admin" ? "/admin" : validateAdminPath(req.body?.path);
    res.json({ ok: true, path, loginUrl: `${path}/settings/security/admin-path` });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Invalid admin path." });
  }
});

router.put("/admin-path", adminOnly, async (req, res) => {
  try {
    if (process.env.JF_ADMIN_PATH_RECOVERY) {
      res.status(409).json({ error: "Remove JF_ADMIN_PATH_RECOVERY before saving this setting." });
      return;
    }
    const previous = await getAdminPathConfig();
    const config = await saveAdminPathConfig({
      path: req.body?.path,
      oldPathBehavior: req.body?.oldPathBehavior,
    });
    auditFromRequest(req, "security.admin_path_changed", {
      target: "security.admin_path",
      detail: `${previous.path} -> ${config.path}`,
    });
    res.json({ ok: true, config, previous });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Invalid admin path.";
    if (/path|reserved|allowed|trailing/i.test(message)) {
      res.status(400).json({ error: message });
      return;
    }
    sendServerError(res, "security", e);
  }
});

/** Policy writes are rare; the budget only stops a script hammering them. */
const passkeyPolicyRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  identifier: "passkey-policy",
});

/** Roles the policy can name: built-in and plugin roles, which is what `users.role` holds. */
async function passkeyRoles(siteId: string) {
  const { listRoles } = await import("../../lib/auth/roles-admin.js");
  const { roles } = await listRoles(siteId);
  return (roles as Array<{ id: string; name: string; builtIn?: boolean; pluginId?: string }>)
    .filter((role) => role.builtIn || role.pluginId)
    .map((role) => ({ id: role.id, name: role.name, builtIn: Boolean(role.builtIn) }));
}

router.get("/passkeys", adminOnly, passkeyPolicyRateLimit, async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) { res.status(404).json({ error: "Site is not installed." }); return; }
    const policy = await getPasskeyPolicy(siteId);
    const rp = relyingPartyFor(req, policy);
    res.json({ policy, roles: await passkeyRoles(siteId), relyingParty: { rpId: rp.rpId, origins: rp.origins, hostname: req.hostname } });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.put("/passkeys", adminOnly, passkeyPolicyRateLimit, async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) { res.status(404).json({ error: "Site is not installed." }); return; }
    const parsed = PasskeyPolicySchema.safeParse(req.body?.policy);
    if (!parsed.success) {
      res.status(400).json({ error: zodMessage(parsed.error) ?? "Invalid passkey policy." });
      return;
    }
    /**
     * An RP ID the current address is not within would be ignored at sign-in;
     * refusing it here tells the administrator now instead of leaving a setting
     * that silently does nothing.
     */
    if (parsed.data.rpId && !hostWithinRpId(req.hostname.toLowerCase(), parsed.data.rpId)) {
      res.status(400).json({ error: `This site is served at ${req.hostname}, which is not within ${parsed.data.rpId}.` });
      return;
    }
    const previous = await getPasskeyPolicy(siteId);
    const policy = await savePasskeyPolicy(siteId, parsed.data);
    const changed = (Object.keys(policy) as Array<keyof typeof policy>)
      .filter((key) => JSON.stringify(policy[key]) !== JSON.stringify(previous[key]));
    auditFromRequest(req, "security.passkey_policy_changed", {
      target: "security.passkeys",
      detail: (changed.length ? `changed: ${changed.join(", ")}` : "no change") + `; roles: ${JSON.stringify(policy.roles)}`.slice(0, 300),
    });
    const rp = relyingPartyFor(req, policy);
    res.json({ ok: true, policy, relyingParty: { rpId: rp.rpId, origins: rp.origins, hostname: req.hostname } });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

/** What each scope produces, so the admin can see the real headers before saving. */
function effectiveHeaders(config: SecurityHeadersConfig) {
  return {
    publicSecure: resolveHeaders(config, { area: "public", secure: true }),
    publicInsecure: resolveHeaders(config, { area: "public", secure: false }),
    admin: resolveHeaders(config, { area: "admin", secure: true }),
  };
}

function zodMessage(e: unknown): string | null {
  if (!(e instanceof z.ZodError)) return null;
  return e.issues
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

router.get("/headers", adminOnly, async (_req, res) => {
  try {
    const config = await getSecurityHeadersConfig();
    res.json({
      config,
      catalog: SECURITY_HEADER_DEFS,
      defaults: defaultConfig(),
      recommended: recommendedConfig(),
      audit: auditConfig(config),
      effective: effectiveHeaders(config),
      killSwitch: process.env.JF_SECURITY_HEADERS_DISABLED === "1",
    });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

router.put("/headers", adminOnly, async (req, res) => {
  try {
    const config = SecurityHeadersConfigSchema.parse(req.body);
    await saveSecurityHeadersConfig(config);
    // Weakening the header policy is a way to make a later attack work; the
    // change needs to be attributable.
    auditFromRequest(req, "security.headers_changed", {
      target: "security_headers",
      detail: "reset to defaults",
    });
    res.json({
      ok: true,
      config,
      audit: auditConfig(config),
      effective: effectiveHeaders(config),
    });
  } catch (e) {
    const message = zodMessage(e);
    if (message) {
      res.status(400).json({ error: message });
      return;
    }
    sendServerError(res, "security", e);
  }
});

router.post("/headers/reset", adminOnly, async (req, res) => {
  try {
    const config = defaultConfig();
    await saveSecurityHeadersConfig(config);
    // Weakening the header policy is a way to make a later attack work; the
    // change needs to be attributable.
    auditFromRequest(req, "security.headers_changed", {
      target: "security_headers",
      detail: "reset to defaults",
    });
    res.json({
      ok: true,
      config,
      audit: auditConfig(config),
      effective: effectiveHeaders(config),
    });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

/**
 * Grade a draft without saving it, so the editor can show the effect of a
 * change before the site starts sending it. Deliberately lenient: a config
 * being edited is allowed to be half-finished.
 */
router.post("/audit", adminOnly, (req, res) => {
  try {
    const config = normalizeConfig(req.body?.config);
    res.json({ audit: auditConfig(config), effective: effectiveHeaders(config) });
  } catch (e) {
    sendServerError(res, "security", e);
  }
});

/** Members' social sign-in (#175) as the admin edits it: secrets only as "set", and each provider's redirect URI. */
async function socialView(siteId: string, origin: string) {
  const { getSocialSettings, socialProviderView } = await import("../../lib/auth/social-login.js");
  const settings = await getSocialSettings(siteId);
  return {
    createAccounts: settings.createAccounts,
    providers: settings.providers.map((provider) => ({ ...socialProviderView(provider), redirectUri: `${origin}/api/auth/oidc/social/${provider.kind}/callback` })),
  };
}

/**
 * Sign-in settings (justflows-ce#54): the administrator MFA policy and the
 * OpenID Connect providers. Client secrets are write-only.
 */
router.get("/sign-in", adminOnly, passkeyPolicyRateLimit, async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) { res.status(404).json({ error: "Site is not installed." }); return; }
    const { getMfaPolicy } = await import("../../lib/auth/mfa-policy.js");
    const { getOidcProviders, providerView } = await import("../../lib/auth/oidc.js");
    const { getSamlProviders, providerView: samlView } = await import("../../lib/auth/saml.js");
    const { listAssignableRoles } = await import("../../lib/auth/assignable-roles.js");
    const { publicOrigin } = await import("../../lib/ai/ai-settings.js");
    const origin = publicOrigin(req);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      mfa: await getMfaPolicy(siteId),
      providers: (await getOidcProviders(siteId)).map(providerView),
      samlProviders: (await getSamlProviders(siteId)).map(samlView),
      roles: (await listAssignableRoles()).map((role) => ({ id: role.id, name: role.label })),
      callbackBase: `${origin}/api/auth/oidc/`,
      samlMetadataBase: `${origin}/api/auth/saml/`,
      social: await socialView(siteId, origin),
    });
  } catch (err) {
    sendServerError(res, "security", err);
  }
});

router.put("/sign-in", adminOnly, passkeyPolicyRateLimit, async (req, res) => {
  try {
    const siteId = await getSiteId();
    if (!siteId) { res.status(404).json({ error: "Site is not installed." }); return; }
    const body = (req.body ?? {}) as { mfa?: unknown; providers?: unknown; samlProviders?: unknown; social?: unknown };
    const { getMfaPolicy, saveMfaPolicy } = await import("../../lib/auth/mfa-policy.js");
    const { getOidcProviders, providerView, saveOidcProviders } = await import("../../lib/auth/oidc.js");
    const { getSamlProviders, providerView: samlView, saveSamlProviders } = await import("../../lib/auth/saml.js");
    if (body.mfa !== undefined) {
      const before = await getMfaPolicy(siteId);
      const after = await saveMfaPolicy(siteId, body.mfa);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        auditFromRequest(req, "security.mfa_policy_changed", { detail: `required for: ${after.requiredRoles.join(", ") || "nobody"}` });
      }
    }
    if (body.providers !== undefined) {
      const before = (await getOidcProviders(siteId)).map((provider) => provider.id).join(", ");
      const after = await saveOidcProviders(siteId, body.providers);
      auditFromRequest(req, "security.oidc_providers_changed", { detail: `before: ${before || "none"}; after: ${after.map((provider) => `${provider.id}${provider.enabled ? "" : " (off)"}`).join(", ") || "none"}` });
    }
    if (body.samlProviders !== undefined) {
      const before = (await getSamlProviders(siteId)).map((provider) => provider.id).join(", ");
      const after = await saveSamlProviders(siteId, body.samlProviders);
      auditFromRequest(req, "security.saml_providers_changed", { detail: `before: ${before || "none"}; after: ${after.map((provider) => `${provider.id}${provider.enabled ? "" : " (off)"}`).join(", ") || "none"}` });
    }
    if (body.social !== undefined) {
      const { getSocialSettings, saveSocialSettings } = await import("../../lib/auth/social-login.js");
      const describe = (value: Awaited<ReturnType<typeof getSocialSettings>>) => `${value.providers.filter((provider) => provider.enabled).map((provider) => provider.kind).join(", ") || "none"}; accounts ${value.createAccounts ? "created" : "not created"}`;
      const before = describe(await getSocialSettings(siteId));
      const after = describe(await saveSocialSettings(siteId, body.social));
      if (before !== after) auditFromRequest(req, "security.social_sign_in_changed", { detail: `before: ${before}; after: ${after}` });
    }
    const { publicOrigin } = await import("../../lib/ai/ai-settings.js");
    res.json({
      mfa: await getMfaPolicy(siteId),
      providers: (await getOidcProviders(siteId)).map(providerView),
      samlProviders: (await getSamlProviders(siteId)).map(samlView),
      social: await socialView(siteId, publicOrigin(req)),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Invalid sign-in settings" });
  }
});

export default router;
