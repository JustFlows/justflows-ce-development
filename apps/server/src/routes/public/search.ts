// SPDX-License-Identifier: MIT
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { SearchQuerySchema } from "@justflows/content";
import { requireCapability, requireSession } from "../../middleware/auth.js";
import { getEffectiveAccess } from "../../lib/auth/access-policy.js";
import { canCreateHere, capabilityReach, draftReach, editorialListFilter } from "../../lib/content/content-visibility.js";
import { readerVisibilityFilter } from "../../lib/content/reader-visibility.js";
import {
  getSearchSettings,
  saveSearchSettings,
  rebuildSearchIndex,
  searchContent,
  SearchSettingsSchema,
} from "../../lib/search/search-db.js";
import { sendServerError } from "../../lib/http/send-error.js";

const router = Router();
router.get(
  "/",
  requireSession,
  rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }),
  async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const parsed = SearchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid search parameters" });
      return;
    }
    try {
      const session = req.session!;
      const access = await getEffectiveAccess(session.userId, session.siteId, session.role);
      if (!access.capabilities.includes("content:read")) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const scope = access.policy.scopes?.["content:read"];
      if (scope?.siteIds?.length && !scope.siteIds.includes(session.siteId)) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const status = req.query.status;
      if (
        status !== undefined &&
        (typeof status !== "string" ||
          !["draft", "published", "scheduled", "private", "archived"].includes(status))
      ) {
        res.status(400).json({ error: "Invalid status" });
        return;
      }
      /**
       * The same reach as the content list: drafts and other unpublished rows
       * only for whoever may update them or wrote them, and the visibility
       * rules for anyone who cannot update every entry.
       */
      const visibilityRequest = { siteId: session.siteId, contentType: parsed.data.type, locale: parsed.data.locale };
      const reach = draftReach(
        capabilityReach(access, "content:update", visibilityRequest),
        canCreateHere(access, visibilityRequest),
      );
      const listed = editorialListFilter({
        reach,
        status: typeof status === "string" ? status : undefined,
        actorId: session.userId,
      });
      if ("error" in listed) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const reader = await readerVisibilityFilter({ access, request: visibilityRequest, reader: session, reach });
      res.json(
        await searchContent(session.siteId, parsed.data, {
          admin: {
            ...(scope?.ownership === "self" ? { ownerId: session.userId } : {}),
            ...(scope?.contentTypes?.length ? { types: scope.contentTypes } : {}),
            ...(scope?.locales?.length ? { locales: scope.locales } : {}),
            ...(typeof status === "string" ? { status } : {}),
            editorial: { sql: listed.sql + reader.sql, params: [...listed.params, ...reader.params] },
          },
        }),
      );
    } catch (err) {
      sendServerError(res, "search", err);
    }
  },
);
router.get("/settings", requireCapability("settings:manage"), async (req, res) => {
  try {
    res.json(await getSearchSettings(req.session!.siteId));
  } catch (err) {
    sendServerError(res, "search", err);
  }
});
router.put("/settings", requireCapability("settings:manage"), async (req, res) => {
  const parsed = SearchSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid search settings" });
    return;
  }
  try {
    res.json(await saveSearchSettings(req.session!.siteId, parsed.data));
  } catch (err) {
    sendServerError(res, "search", err);
  }
});
router.post(
  "/rebuild",
  requireCapability("settings:manage"),
  rateLimit({ windowMs: 60_000, limit: 2, standardHeaders: "draft-8", legacyHeaders: false }),
  async (req, res) => {
    try {
      res.json({ ok: true, indexed: await rebuildSearchIndex(req.session!.siteId) });
    } catch (err) {
      sendServerError(res, "search", err);
    }
  },
);
export default router;
