// SPDX-License-Identifier: MIT
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireRole } from "../../middleware/auth.js";
import {
  listRedirects,
  saveRedirects,
  listNotFound,
  countNotFound,
  clearNotFound,
  redirectContext,
} from "../../lib/navigation/redirects-db.js";
import {
  exportRedirectCsv,
  importRedirectCsv,
  RedirectValidationError,
  validateRedirect,
} from "../../lib/navigation/redirects.js";
import { auditFromRequest } from "../../lib/security/audit-log.js";
import { sendServerError } from "../../lib/http/send-error.js";

const router = Router();

/** `page` (from 1) and `pageSize` for numbered pages; both optional. */
const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/** The page clamped to the last one that has rows (page 1 when there are none). */
function clampPage(page: number, pageSize: number, total: number): number {
  return Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
}
router.use(
  requireRole("administrator"),
  rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }),
);
router.get("/", async (req, res) => {
  const paging = PageQuery.safeParse(req.query);
  if (!paging.success) {
    res.status(400).json({ error: "Invalid page." });
    return;
  }
  try {
    const rules = await listRedirects(req.session!.siteId);
    const context = await redirectContext(req.session!.siteId);
    /**
     * With `page`, `rules` holds that page only and `total`, `page` and
     * `pageSize` are added. A site has at most 1000 rules and suggestions
     * check every rule, so the full list is read either way.
     */
    let shown: { rules: typeof rules; total?: number; page?: number; pageSize?: number } = { rules };
    if (paging.data.page !== undefined) {
      const pageSize = paging.data.pageSize ?? 50;
      const page = clampPage(paging.data.page, pageSize, rules.length);
      shown = { rules: rules.slice((page - 1) * pageSize, page * pageSize), total: rules.length, page, pageSize };
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      ...shown,
      content: context.content,
      suggestions: context.history.filter(
        (h) => !rules.some((r) => r.source === h.source && r.kind === "exact"),
      ),
    });
  } catch (err) {
    sendServerError(res, "redirects", err);
  }
});
router.get("/export", async (req, res) => {
  try {
    res.setHeader("Cache-Control", "private, no-store");
    res
      .attachment("redirects.csv")
      .type("text/csv")
      .send(exportRedirectCsv(await listRedirects(req.session!.siteId)));
  } catch (err) {
    sendServerError(res, "redirects", err);
  }
});
router.get("/not-found", async (req, res) => {
  const query = z
    .object({ offset: z.coerce.number().int().min(0).max(10000).default(0) })
    .merge(PageQuery)
    .safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "Invalid offset." });
    return;
  }
  try {
    res.setHeader("Cache-Control", "private, no-store");
    const siteId = req.session!.siteId;
    /** Without `page` the old answer stays: 100 rows after `offset`. */
    if (query.data.page === undefined) {
      res.json({ entries: await listNotFound(siteId, query.data.offset) });
      return;
    }
    const pageSize = query.data.pageSize ?? 50;
    const total = await countNotFound(siteId);
    const page = clampPage(query.data.page, pageSize, total);
    res.json({ entries: await listNotFound(siteId, (page - 1) * pageSize, pageSize), total, page, pageSize });
  } catch (err) {
    sendServerError(res, "redirects", err);
  }
});
router.delete("/not-found", async (req, res) => {
  try {
    await clearNotFound(req.session!.siteId);
    auditFromRequest(req, "redirect.logs_cleared");
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "redirects", err);
  }
});
router.post("/import", async (req, res) => {
  try {
    if (typeof req.body?.csv !== "string") throw new RedirectValidationError("Provide CSV text.");
    const rules = await saveRedirects(req.session!.siteId, importRedirectCsv(req.body.csv));
    auditFromRequest(req, "redirect.imported", { detail: `${rules.length} redirects` });
    res.status(201).json({ rules });
  } catch (err) {
    if (err instanceof RedirectValidationError) res.status(400).json({ error: err.message });
    else sendServerError(res, "redirects", err);
  }
});
router.post("/", async (req, res) => {
  try {
    const [rule] = await saveRedirects(req.session!.siteId, [validateRedirect(req.body)]);
    auditFromRequest(req, "redirect.created", { target: rule!.id });
    res.status(201).json({ rule });
  } catch (err) {
    if (err instanceof RedirectValidationError) res.status(400).json({ error: err.message });
    else sendServerError(res, "redirects", err);
  }
});
router.put("/:id", async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    res.status(400).json({ error: "Invalid redirect ID." });
    return;
  }
  try {
    const [rule] = await saveRedirects(
      req.session!.siteId,
      [validateRedirect(req.body)],
      req.params.id as string,
    );
    auditFromRequest(req, "redirect.updated", { target: rule!.id });
    res.json({ rule });
  } catch (err) {
    if (err instanceof RedirectValidationError)
      res.status(err.message === "Redirect not found." ? 404 : 400).json({ error: err.message });
    else sendServerError(res, "redirects", err);
  }
});
export default router;
