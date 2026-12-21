import type { NextFunction, Request, Response } from "express";
import { keyCan, recordApiKeyUse, type ApiKeyRecord } from "../lib/auth/api-keys.js";
import { canUsePublicApiWhileOff, getPublicApiPolicy, type PublicApiPolicy } from "../lib/http/public-api-access.js";
import { auditLog } from "../lib/security/audit-log.js";
import { ipOnAllowlist } from "../lib/security/ip-allowlist.js";
import { clientIp } from "../lib/security/rate-limit.js";
import { sessionMatchesRequestSite } from "../lib/tenancy/access.js";
import { enforceQuota } from "../lib/tenancy/quotas.js";
import { bearerToken, ipAllowed, keyCallerIp, originAllowed, verifyRequestApiKey } from "./api-key-auth.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The read token a restricted public API request was admitted with (justflows-ce#406). */
      publicApiKey?: ApiKeyRecord;
      /** The site's public API policy, read once per request by the guard. */
      publicApiPolicy?: PublicApiPolicy;
    }
  }
}

/**
 * A read token for the restricted public API may carry a site scope, which is
 * checked. Content-type, locale, and ownership scopes cannot be enforced on
 * the public routes, so a key with one is refused rather than widened.
 */
function unenforceableScope(record: ApiKeyRecord): boolean {
  const scope = record.scope ?? {};
  return Boolean(scope.contentTypes?.length || scope.locales?.length || scope.ownership === "self");
}

async function auditRefusedToken(req: Request, siteId: string, keyId: string | null): Promise<void> {
  if (!siteId) return;
  await auditLog({
    siteId,
    action: "apikey.auth_failed",
    outcome: "failure",
    target: keyId,
    ip: clientIp(req),
    userAgent: req.get("user-agent") ?? null,
    detail: `public api: ${req.method} ${String(req.path).replace(/[\r\n]/g, "")}`.slice(0, 200),
  }).catch(() => undefined);
}

/**
 * The read token on a restricted request, or null when there is none or it
 * may not be used here. A refused token is audited against its key; the
 * caller only ever sees the same 404 as an API that is off.
 */
export async function admitReadToken(req: Request, policy: PublicApiPolicy): Promise<ApiKeyRecord | null> {
  const token = bearerToken(req);
  if (!token) return null;
  const verified = await verifyRequestApiKey(req, token).catch(() => null);
  if (!verified) {
    await auditRefusedToken(req, "", null);
    return null;
  }
  const { record, owner, rejection } = verified;
  const ip = keyCallerIp(req);
  const refused =
    rejection !== null ||
    !sessionMatchesRequestSite(owner.siteId) ||
    unenforceableScope(record) ||
    !ipAllowed(record, ip) ||
    !originAllowed(record, req.get("origin") ?? undefined) ||
    !ipOnAllowlist(policy.allowedIps, ip) ||
    (await enforceQuota("feature.api", owner.siteId, 0)) !== null ||
    !(await keyCan(record, owner, "content:read"));
  if (refused) {
    await auditRefusedToken(req, owner.siteId, record.id);
    return null;
  }
  await recordApiKeyUse(record.id, ip);
  return record;
}

/**
 * Whether the request may use the public API; sets `req.publicApiPolicy` and,
 * for a restricted request admitted by token, `req.publicApiKey`. Preflight
 * requests pass while the API is open in any way, so browsers can send the
 * token; they carry no data.
 */
export async function admitPublicApi(req: Request, res: Response): Promise<boolean> {
  const policy = await getPublicApiPolicy();
  req.publicApiPolicy = policy;
  if (policy.mode === "public") return true;
  if (policy.mode === "restricted" && req.method === "OPTIONS") return true;
  if (policy.mode === "restricted") {
    const key = await admitReadToken(req, policy);
    if (key) {
      req.publicApiKey = key;
      return true;
    }
  }
  return canUsePublicApiWhileOff(req, res);
}

/**
 * Guards every public-facing API route. Off: anonymous callers get 404, exactly
 * as if the routes were never mounted. Restricted: only a valid read token (or
 * a staff session) gets through; anything else gets the same 404, so the
 * surface is not disclosed. Administrators and editors keep working in every mode.
 */
export function publicApiGuard(req: Request, res: Response, next: NextFunction): void {
  admitPublicApi(req, res)
    .then((admitted) => {
      if (admitted) {
        next();
        return;
      }
      res.status(404).json({ error: "Not found" });
    })
    .catch(next);
}
