import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useT } from "../../../i18n/I18nProvider";
import { useFeatureEnabled } from "../../../components/SessionProvider";
import ConnectAgentCard from "../../../components/ai/ConnectAgentCard";
import ConnectedAppsCard from "../../../components/ai/ConnectedAppsCard";
import AiErrorBoundary from "../../../components/ai/AiErrorBoundary";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";

type Scope = {
  contentTypes?: string[];
  locales?: string[];
  ownership?: "any" | "self";
};
type ApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  capabilities: string[];
  scope: Scope;
  allowedIps: string[];
  allowedOrigins: string[];
  rateLimitPerMin: number | null;
  mcpUserTools: boolean;
  /** A frontend client: signs shoppers in from a headless frontend's server (docs/AUTH.md). */
  frontendShoppers?: boolean;
  frontendAccountUrl?: string | null;
  frontendStaff?: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  requestCount: number;
};
/** Who may read the public content API (justflows-ce#406). */
type PublicApiMode = "off" | "restricted" | "public";
type Settings = {
  publicApiEnabled: boolean;
  publicApiMode: PublicApiMode;
  publicApiAllowedIps: string[];
  publicApiAllowedOrigins: string[];
  publicApiTokenRateLimit: number;
  enabled: boolean;
  rateLimitPerMin: number;
  allowedOrigins: string[];
};
type FormState = {
  name: string;
  capabilities: string[];
  ownership: "any" | "self";
  contentTypes: string;
  locales: string;
  allowedIps: string;
  allowedOrigins: string;
  rateLimitPerMin: string;
  mcpUserTools: boolean;
  frontendShoppers: boolean;
  frontendAccountUrl: string;
  expiresAt: string;
};

const EMPTY: FormState = {
  name: "",
  capabilities: [],
  ownership: "any",
  contentTypes: "",
  locales: "",
  allowedIps: "",
  allowedOrigins: "",
  rateLimitPerMin: "",
  mcpUserTools: false,
  frontendShoppers: false,
  frontendAccountUrl: "",
  expiresAt: "",
};

/** The only capability a frontend client key may carry, besides signing shoppers in. */
const FRONTEND_CLIENT_CAPABILITY = "content:read";



const csv = (value: string): string[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export default function ApiKeysPage() {
  const { t } = useT();
  const mcpAllowed = useFeatureEnabled("feature" + ".mcp");

  async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error((body as { error?: string } | null)?.error ?? t("common.requestFailed"));
    return body as T;
  }

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings>({
    publicApiEnabled: false,
    publicApiMode: "off",
    publicApiAllowedIps: [],
    publicApiAllowedOrigins: [],
    publicApiTokenRateLimit: 600,
    enabled: false,
    rateLimitPerMin: 120,
    allowedOrigins: [],
  });
  /** The public API's lists as typed, so a trailing comma survives until save. */
  const [publicLists, setPublicLists] = useState({ ips: "", origins: "" });
  const [form, setForm] = useState<FormState>(EMPTY);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  async function load() {
    const [keyList, caps, cfg] = await Promise.all([
      json<{ keys: ApiKey[] }>("/api/api-keys"),
      json<{ capabilities: string[] }>("/api/api-keys/capabilities"),
      json<Settings>("/api/api-keys/settings"),
    ]);
    setKeys(keyList.keys);
    setCapabilities(caps.capabilities);
    setSettings(cfg);
    setPublicLists({ ips: cfg.publicApiAllowedIps.join(", "), origins: cfg.publicApiAllowedOrigins.join(", ") });
  }
  useEffect(() => {
    void load()
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  function toggleCap(cap: string) {
    setForm((old) => ({
      ...old,
      capabilities: old.capabilities.includes(cap)
        ? old.capabilities.filter((c) => c !== cap)
        : [...old.capabilities, cap],
    }));
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const scope: Scope = {};
      if (form.ownership === "self") scope.ownership = "self";
      if (csv(form.contentTypes).length) scope.contentTypes = csv(form.contentTypes);
      if (csv(form.locales).length) scope.locales = csv(form.locales);
      const created = await json<{ key: string }>("/api/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          capabilities: form.capabilities,
          scope,
          allowedIps: csv(form.allowedIps),
          allowedOrigins: csv(form.allowedOrigins),
          rateLimitPerMin: form.rateLimitPerMin ? Number(form.rateLimitPerMin) : null,
          mcpUserTools: form.mcpUserTools && form.capabilities.includes("users:manage"),
          frontendShoppers: form.frontendShoppers,
          ...(form.frontendShoppers ? { frontendAccountUrl: form.frontendAccountUrl.trim() } : {}),
          expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
        }),
      });
      setSecret(created.key);
      setForm(EMPTY);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function rotate(id: string) {
    if (!confirm(t("apiKeys.rotateConfirm"))) return;
    try {
      const res = await json<{ key: string }>(`/api/api-keys/${id}/rotate`, { method: "POST" });
      setSecret(res.key);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    }
  }
  /** Turn the session handoff for staff on or off for a frontend client key. */
  async function setFrontendStaff(id: string, on: boolean) {
    if (on && !confirm(t("apiKeys.frontendStaffConfirm"))) return;
    try {
      await json(`/api/api-keys/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frontendStaff: on }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    }
  }
  async function revoke(id: string) {
    if (!confirm(t("apiKeys.revokeConfirm"))) return;
    try {
      await json(`/api/api-keys/${id}/revoke`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    }
  }
  async function remove(id: string) {
    if (!confirm(t("apiKeys.deleteConfirm"))) return;
    try {
      await json(`/api/api-keys/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    setSavingSettings(true);
    setError("");
    try {
      const { publicApiEnabled: _legacy, ...patch } = settings;
      const saved = await json<Settings>("/api/api-keys/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...patch, publicApiAllowedIps: csv(publicLists.ips), publicApiAllowedOrigins: csv(publicLists.origins) }),
      });
      setSettings(saved);
      setPublicLists({ ips: saved.publicApiAllowedIps.join(", "), origins: saved.publicApiAllowedOrigins.join(", ") });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.apiKeysPage.requestFailed"));
    } finally {
      setSavingSettings(false);
    }
  }

  /**
   * A frontend client may only read public content and must name the server
   * addresses it calls from; the server refuses anything else too.
   */
  const frontendClientValid =
    !form.frontendShoppers ||
    (csv(form.allowedIps).length > 0 &&
      /^https?:\/\/\S+$/.test(form.frontendAccountUrl.trim()) &&
      form.capabilities.every((cap) => cap === FRONTEND_CLIENT_CAPABILITY));
  const canSubmit = useMemo(
    () => form.name.trim().length > 0 && form.capabilities.length > 0 && frontendClientValid && !saving,
    [form, saving, frontendClientValid],
  );

  if (loading) return <p>{t("common.loading")}</p>;

  return (
    <div className="jf-page">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{t("apiKeys.title")}</h1>
          <p>{t("apiKeys.description")}</p>
        </div>
      </header>

      {error && (
        <div className="jf-alert jf-alert--error" role="alert">
          {error}
        </div>
      )}
      {secret && (
        <div className="jf-alert jf-alert--success" role="status">
          <span>{t("apiKeys.secretOnce")}</span>
          <code>{secret}</code>
          <button
            className="jf-btn jf-btn--sm"
            type="button"
            onClick={() => void navigator.clipboard.writeText(secret)}
          >
            {t("apiKeys.copy")}
          </button>
        </div>
      )}

      <section className="jf-card">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{t("apiKeys.globalTitle")}</h2>
        </div>
        <form className="jf-card__body jf-grid" onSubmit={saveSettings}>
          <div className="jf-field">
            <span className="jf-field__label">{t("apiKeys.publicApiMode")}</span>
            <SegmentedControl<PublicApiMode>
              label={t("apiKeys.publicApiMode")}
              value={settings.publicApiMode}
              options={[
                { value: "off", label: t("apiKeys.publicApiModeOff") },
                { value: "restricted", label: t("apiKeys.publicApiModeRestricted") },
                { value: "public", label: t("apiKeys.publicApiModePublic") },
              ]}
              onChange={(mode) => setSettings({ ...settings, publicApiMode: mode, publicApiEnabled: mode !== "off" })}
            />
            <p className="jf-field__hint">
              {t(
                settings.publicApiMode === "off"
                  ? "apiKeys.publicApiModeOffHint"
                  : settings.publicApiMode === "restricted"
                    ? "apiKeys.publicApiModeRestrictedHint"
                    : "apiKeys.publicApiModePublicHint",
              )}{" "}
              {t("apiKeys.publicApiHint")}
            </p>
          </div>
          {settings.publicApiMode === "restricted" && (
            <>
              <p className="jf-field__hint">{t("apiKeys.publicApiToken")}</p>
              <div className="jf-grid jf-grid--2">
                <label className="jf-field">
                  <span className="jf-field__label">{t("apiKeys.publicApiAllowedIps")}</span>
                  <input
                    className="jf-input"
                    value={publicLists.ips}
                    onChange={(e) => setPublicLists({ ...publicLists, ips: e.target.value })}
                  />
                </label>
                <label className="jf-field">
                  <span className="jf-field__label">{t("apiKeys.publicApiTokenRateLimit")}</span>
                  <input
                    className="jf-input"
                    type="number"
                    min={1}
                    value={settings.publicApiTokenRateLimit}
                    onChange={(e) => setSettings({ ...settings, publicApiTokenRateLimit: Number(e.target.value) || 1 })}
                  />
                </label>
              </div>
            </>
          )}
          {settings.publicApiMode !== "off" && (
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="public-api-origins">
                {t("apiKeys.publicApiAllowedOrigins")}
              </label>
              <input
                id="public-api-origins"
                className="jf-input"
                aria-describedby="public-api-origins-hint"
                value={publicLists.origins}
                onChange={(e) => setPublicLists({ ...publicLists, origins: e.target.value })}
              />
              <p className="jf-field__hint" id="public-api-origins-hint">
                {t("apiKeys.publicApiOriginsHint")}
              </p>
            </div>
          )}
          <label className="jf-checkrow">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
            />
            <span>{t("apiKeys.enabled")}</span>
          </label>
          <p className="jf-field__hint">{t("apiKeys.enabledHint")}</p>
          <div className="jf-grid jf-grid--2">
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.globalRateLimit")}</span>
              <input
                className="jf-input"
                type="number"
                min={1}
                value={settings.rateLimitPerMin}
                onChange={(e) =>
                  setSettings({ ...settings, rateLimitPerMin: Number(e.target.value) || 1 })
                }
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.globalOrigins")}</span>
              <input
                className="jf-input"
                value={settings.allowedOrigins.join(", ")}
                onChange={(e) => setSettings({ ...settings, allowedOrigins: csv(e.target.value) })}
              />
            </label>
          </div>
          <div>
            <button className="jf-btn jf-btn--primary" type="submit" disabled={savingSettings}>
              {savingSettings ? t("common.saving") : t("apiKeys.saveSettings")}
            </button>
          </div>
        </form>
      </section>

      {mcpAllowed && (
        <AiErrorBoundary>
          <ConnectAgentCard manageApiEnabled={settings.enabled} grantable={capabilities} onKeyCreated={load} />
        </AiErrorBoundary>
      )}

      <section className="jf-card jf-card--overflow-visible">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{t("apiKeys.add")}</h2>
        </div>
        <form className="jf-card__body jf-grid" onSubmit={create}>
          <label className="jf-field">
            <span className="jf-field__label">{t("apiKeys.name")}</span>
            <input
              className="jf-input"
              required
              maxLength={120}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>

          <fieldset className="jf-field jf-multiselect-field">
            <legend className="jf-field__label">{t("apiKeys.capabilities")}</legend>
            <details className="jf-multiselect">
              <summary className="jf-input" aria-label={t("apiKeys.capabilities")}>
                <span>
                  {form.capabilities.length === 0
                    ? t("apiKeys.chooseCapabilities")
                    : t("apiKeys.selectedCapabilities", { count: form.capabilities.length })}
                </span>
              </summary>
              <div
                className="jf-multiselect__menu"
                role="group"
                aria-label={t("apiKeys.capabilities")}
              >
                <div className="jf-multiselect__actions">
                  <button
                    type="button"
                    className="jf-btn jf-btn--quiet jf-btn--sm"
                    onClick={() => setForm({ ...form, capabilities: [...capabilities] })}
                  >
                    {t("apiKeys.selectAll")}
                  </button>
                  <button
                    type="button"
                    className="jf-btn jf-btn--quiet jf-btn--sm"
                    onClick={() => setForm({ ...form, capabilities: [] })}
                  >
                    {t("apiKeys.clear")}
                  </button>
                </div>
                {capabilities.map((cap) => (
                  <label className="jf-multiselect__option" key={cap}>
                    <input
                      type="checkbox"
                      checked={form.capabilities.includes(cap)}
                      onChange={() => toggleCap(cap)}
                    />
                    <span>{cap}</span>
                  </label>
                ))}
              </div>
            </details>
            {form.capabilities.length > 0 && (
              <div className="jf-multiselect__selected">
                {form.capabilities.map((cap) => (
                  <button
                    type="button"
                    className="jf-chip"
                    key={cap}
                    onClick={() => toggleCap(cap)}
                    title={t("apiKeys.removeCapability", { capability: cap })}
                  >
                    {cap} ×
                  </button>
                ))}
              </div>
            )}
            <p className="jf-field__hint">{t("apiKeys.capabilitiesHint")}</p>
          </fieldset>

          <div className="jf-grid jf-grid--2">
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.ownership")}</span>
              <select
                className="jf-input"
                value={form.ownership}
                onChange={(e) => setForm({ ...form, ownership: e.target.value as "any" | "self" })}
              >
                <option value="any">{t("apiKeys.ownershipAny")}</option>
                <option value="self">{t("apiKeys.ownershipSelf")}</option>
              </select>
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.contentTypes")}</span>
              <input
                className="jf-input"
                value={form.contentTypes}
                onChange={(e) => setForm({ ...form, contentTypes: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.locales")}</span>
              <input
                className="jf-input"
                value={form.locales}
                onChange={(e) => setForm({ ...form, locales: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.allowedIps")}</span>
              <input
                className="jf-input"
                value={form.allowedIps}
                onChange={(e) => setForm({ ...form, allowedIps: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.allowedOrigins")}</span>
              <input
                className="jf-input"
                value={form.allowedOrigins}
                onChange={(e) => setForm({ ...form, allowedOrigins: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.rateLimit")}</span>
              <input
                className="jf-input"
                type="number"
                min={1}
                value={form.rateLimitPerMin}
                onChange={(e) => setForm({ ...form, rateLimitPerMin: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("apiKeys.expiresAt")}</span>
              <input
                className="jf-input"
                type="datetime-local"
                value={form.expiresAt}
                onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
              />
            </label>
          </div>

          <div className="jf-field">
            <label className="jf-checkrow">
              <input
                type="checkbox"
                checked={form.frontendShoppers}
                onChange={(e) =>
                  setForm({
                    ...form,
                    frontendShoppers: e.target.checked,
                    ...(e.target.checked ? { capabilities: [FRONTEND_CLIENT_CAPABILITY], mcpUserTools: false } : {}),
                  })
                }
              />
              <span>{t("apiKeys.frontendShoppers")}</span>
            </label>
            <p className="jf-field__hint">{t("apiKeys.frontendShoppersHint")}</p>
            {form.frontendShoppers && (
              <>
                <label className="jf-field">
                  <span className="jf-field__label">{t("apiKeys.frontendAccountUrl")}</span>
                  <input
                    className="jf-input"
                    type="url"
                    required
                    maxLength={500}
                    placeholder="https://"
                    aria-describedby="api-key-account-url-hint"
                    value={form.frontendAccountUrl}
                    onChange={(e) => setForm({ ...form, frontendAccountUrl: e.target.value })}
                  />
                </label>
                <p className="jf-field__hint" id="api-key-account-url-hint">{t("apiKeys.frontendAccountUrlHint")}</p>
              </>
            )}
            {form.frontendShoppers && !frontendClientValid && (
              <p className="jf-field__hint" role="alert">{t("apiKeys.frontendShoppersNeeds")}</p>
            )}
          </div>

          {mcpAllowed && !form.frontendShoppers && form.capabilities.includes("users:manage") && (
            <label className="jf-checkrow">
              <input
                type="checkbox"
                checked={form.mcpUserTools}
                onChange={(e) => setForm({ ...form, mcpUserTools: e.target.checked })}
              />
              <span>{t("ai.connect.userTools")}</span>
            </label>
          )}

          <div>
            <button className="jf-btn jf-btn--primary" type="submit" disabled={!canSubmit}>
              {saving ? t("common.saving") : t("apiKeys.add")}
            </button>
          </div>
        </form>
      </section>

      <section className="jf-card">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{t("apiKeys.list")}</h2>
        </div>
        <div className="jf-card__body--flush jf-tablewrap">
          <table className="jf-table">
            <thead>
              <tr>
                <th>{t("apiKeys.name")}</th>
                <th>{t("apiKeys.prefix")}</th>
                <th>{t("apiKeys.capabilities")}</th>
                <th>{t("apiKeys.lastUsed")}</th>
                <th>{t("apiKeys.requests")}</th>
                <th>{t("apiKeys.expires")}</th>
                <th>{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={7}>{t("apiKeys.empty")}</td>
                </tr>
              ) : (
                keys.map((key) => (
                  <tr key={key.id}>
                    <td className="jf-td--strong">
                      {key.name}{" "}
                      {key.revokedAt && (
                        <span className="jf-badge jf-badge--warn">{t("apiKeys.revoked")}</span>
                      )}
                      {key.mcpUserTools && <span className="jf-badge">{t("ai.apps.userTools")}</span>}
                      {key.frontendShoppers && <span className="jf-badge">{t("apiKeys.frontendClientBadge")}</span>}
                      {key.frontendStaff && <span className="jf-badge">{t("apiKeys.frontendStaffBadge")}</span>}
                    </td>
                    <td className="jf-td--mono">{key.keyPrefix}…</td>
                    <td>{key.capabilities.length}</td>
                    <td className="jf-td--muted">{key.lastUsedAt ?? "—"}</td>
                    <td>{key.requestCount}</td>
                    <td className="jf-td--muted">
                      {key.revokedAt ? "—" : (key.expiresAt ?? t("apiKeys.never"))}
                    </td>
                    <td className="jf-td--actions">
                      {key.frontendShoppers && (
                        <>
                          <button
                            className="jf-btn jf-btn--sm"
                            type="button"
                            disabled={Boolean(key.revokedAt)}
                            onClick={() => void setFrontendStaff(key.id, !key.frontendStaff)}
                          >
                            {t(key.frontendStaff ? "apiKeys.frontendStaffOff" : "apiKeys.frontendStaffOn")}
                          </button>{" "}
                        </>
                      )}
                      <button
                        className="jf-btn jf-btn--sm"
                        type="button"
                        disabled={Boolean(key.revokedAt)}
                        onClick={() => void rotate(key.id)}
                      >
                        {t("apiKeys.rotate")}
                      </button>{" "}
                      <button
                        className="jf-btn jf-btn--sm"
                        type="button"
                        disabled={Boolean(key.revokedAt)}
                        onClick={() => void revoke(key.id)}
                      >
                        {t("apiKeys.revoke")}
                      </button>{" "}
                      <button
                        className="jf-btn jf-btn--danger jf-btn--sm"
                        type="button"
                        onClick={() => void remove(key.id)}
                      >
                        {t("common.delete")}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {mcpAllowed && (
        <AiErrorBoundary>
          <ConnectedAppsCard all />
        </AiErrorBoundary>
      )}
    </div>
  );
}
