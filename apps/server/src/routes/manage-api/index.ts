// SPDX-License-Identifier: MIT

import { Router } from "express";
import { FEATURES, manageFeature, manageFeatures } from "../../lib/tenancy/feature-registry.js";
import accessRoutes from "./access.js";
import commentsRoutes from "./comments.js";
import contentRoutes from "./content.js";
import eventsRoutes from "./events.js";
import mediaRoutes from "./media.js";
import openapiRoutes from "./openapi.js";
import designRoutes from "./design.js";
import settingsRoutes from "./settings.js";
import siteAdminRoutes from "./site-admin.js";
import systemRoutes from "./system.js";
import tenantsRoutes, { siteQuotaRoutes } from "./tenants.js";
import taxonomyRoutes from "./taxonomy.js";
import webhooksRoutes from "./webhooks.js";
import { requireMultisite } from "../../lib/tenancy/multisite.js";
import { ensureSiteFeature } from "./envelope.js";

/**
 * Plan features that guard whole groups of operations, the same switches the
 * admin API checks for its own routes (see `register-routes.ts`). A website
 * with the feature off gets `403` (`feature_disabled`) here too, whether the
 * call comes from a key, an OAuth client or an MCP tool.
 */
export const MANAGE_API_FEATURES: ReadonlyArray<{ prefix: string; feature: string; methods?: readonly string[] }> = FEATURES.flatMap((feature) =>
  (feature.manage ?? []).map((route) => ({ prefix: route.prefix, feature: feature.key, ...(route.methods ? { methods: route.methods } : {}) })),
);

/** The plan feature a management request needs, if any. */
export function manageApiFeature(method: string, path: string): string | null {
  return manageFeature(method, path);
}

/**
 * `/api/manage/v1` — the federated management API (#135).
 *
 * Mounted in `register-routes.ts` behind `apiKeyAuth` (Bearer key → synthetic
 * session), `manageApiRateLimit` (per key + per IP, express-rate-limit) and
 * `manageApiCors` (explicit-origin echo only, never `*`). Every handler runs
 * `ensureKeyCan` for the same capability its cookie-authenticated counterpart
 * requires and calls the shared service layer — no parallel business logic.
 */
const router = Router();

router.get("/", (_req, res) => {
  res.json({
    name: "Justflows Federated Management API",
    version: "manage/v1",
    documentation: "/api/manage/v1/openapi.json",
  });
});

/** Every switch that covers the operation must be on (#408). */
router.use((req, res, next) => {
  const features = manageFeatures(req.method, req.path);
  if (features.length === 0) {
    next();
    return;
  }
  void (async () => {
    for (const feature of features) {
      if (!(await ensureSiteFeature(req, res, feature))) return;
    }
    next();
  })().catch(next);
});

router.use("/openapi.json", openapiRoutes);
router.use("/events", eventsRoutes);
router.use("/content", contentRoutes);
router.use("/media", mediaRoutes);
router.use("/comments", commentsRoutes);
router.use("/settings", settingsRoutes);
router.use("/", designRoutes);
router.use("/", siteAdminRoutes);
router.use("/tenants", requireMultisite, tenantsRoutes);
router.use("/sites/:id/quotas", requireMultisite);
router.use("/sites", siteQuotaRoutes);
router.use("/webhooks", webhooksRoutes);
// Flat sub-paths (menus, content-types, languages, redirects / users, roles /
// plugins, themes, cache, static-export, diagnostics, health).
router.use("/", taxonomyRoutes);
router.use("/", accessRoutes);
router.use("/", systemRoutes);

export default router;
