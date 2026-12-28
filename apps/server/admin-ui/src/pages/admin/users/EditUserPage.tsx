import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Link, Navigate, useNavigate } from "../../../admin-router";
import { useCapability, useSession } from "@components/SessionProvider";
import { useT } from "../../../i18n/I18nProvider";
import PersonalDataPanel from "./PersonalDataPanel";
import { AccountSecuritySections } from "../security/AccountSecurityPage";

/** A guest made without an email has a placeholder on the reserved `.invalid` domain: show it as empty. */
function shownEmail(value: string): string {
  return value.toLowerCase().endsWith("@guest.invalid") ? "" : value.toLowerCase();
}

interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  firstName: string;
  lastName: string;
  birthDate: string;
  role: string;
  createdAt: string;
  roleId: string;
  additionalRoles: string[];
  grants: string[];
  denies: string[];
  effectiveCapabilities: string[];
  scopes: Record<string, { contentTypes?: string[]; locales?: string[]; ownership?: "any" | "self" }>;
  updatedAt: string | null;
  twoFactorEnabled: boolean;
  passkeys: number;
  /** Where the account stands with "Members confirm their email". */
  emailConfirmation: {
    status: "unconfirmed" | "confirmed" | "not_required";
    confirmedAt: string | null;
    linkSentAt: string | null;
    linkExpiresAt: string | null;
  };
  content: {
    total: number;
    byStatus: Record<string, number>;
    recent: Array<{ id: string; type: string; title: string; status: string; updatedAt: string | null }>;
  };
  /** Present only for administrators — the server omits it for everyone else. */
  recentActivity?: Array<{ id: string; occurredAt: string; action: string; outcome: string; target: string | null; ip: string | null }>;
}

const STATUS_BADGE: Record<string, string> = {
  published: " jf-badge--published",
  archived: " jf-badge--archived",
};

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

const ROLES = ["administrator", "editor", "author", "contributor", "subscriber"];

function fromApi(user: Record<string, any>): User {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    displayName: user.display_name,
    firstName: user.first_name ?? "",
    lastName: user.last_name ?? "",
    birthDate: user.birth_date ?? "",
    role: user.role,
    createdAt: user.created_at,
    roleId: user.roleId ?? user.role,
    additionalRoles: user.additionalRoles ?? [],
    grants: user.accessPolicy?.grants ?? [],
    denies: user.accessPolicy?.denies ?? [],
    effectiveCapabilities: user.effectiveCapabilities ?? [],
    scopes: user.accessPolicy?.scopes ?? {},
    updatedAt: user.updated_at ?? null,
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
    passkeys: Number(user.passkeys ?? 0),
    emailConfirmation: {
      status: user.emailConfirmation?.status ?? "not_required",
      confirmedAt: user.emailConfirmation?.confirmedAt ?? null,
      linkSentAt: user.emailConfirmation?.linkSentAt ?? null,
      linkExpiresAt: user.emailConfirmation?.linkExpiresAt ?? null,
    },
    content: {
      total: Number(user.content?.total ?? 0),
      byStatus: user.content?.byStatus ?? {},
      recent: user.content?.recent ?? [],
    },
    recentActivity: user.recentActivity,
  };
}

export default function EditUserPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useT();
  // Updating, resetting a password and removing are all administrator-only on
  // the server; an editor can reach this page (they can read the list) but
  // gets a read-only profile rather than controls that would 403.
  const canManage = useCapability("users:manage");
  const { session } = useSession();
  const isAdministrator = session?.role === "administrator";
  const canRead = useCapability("users:read");
  /** The signed-in person's own page also holds their password, sessions, passkeys and two-factor. */
  const ownAccount = Boolean(session?.id) && session?.id === id;
  const [resettingFactors, setResettingFactors] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  /** Editable only for an unclaimed guest account; empty for a guest made without one. */
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [role, setRole] = useState("subscriber");
  const [additionalRoles, setAdditionalRoles] = useState<string[]>([]);
  const [roles, setRoles] = useState<Array<{ id: string; name: string; builtIn: boolean; pluginId?: string | null }>>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [grants, setGrants] = useState<string[]>([]);
  const [denies, setDenies] = useState<string[]>([]);
  const [contentTypes, setContentTypes] = useState("");
  const [locales, setLocales] = useState("");
  const [ownOnly, setOwnOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [showPasswordReset, setShowPasswordReset] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);

  useEffect(() => {
    fetch(`/api/users/${encodeURIComponent(id ?? "")}`)
      .then(async (res) => {
        const data = await res.json() as { user?: Record<string, string>; error?: string };
        if (!res.ok || !data.user) throw new Error(data.error ?? t("users.edit.failedToLoadUser"));
        const loaded = fromApi(data.user);
        setUser(loaded);
        setDisplayName(loaded.displayName);
        setFirstName(loaded.firstName);
        setLastName(loaded.lastName);
        setEmail(shownEmail(loaded.email));
        setUsername(loaded.username);
        setBirthDate(loaded.birthDate);
        setRole(loaded.roleId);
        setAdditionalRoles(loaded.additionalRoles);
        setGrants(loaded.grants);
        setDenies(loaded.denies);
        const contentScope = loaded.scopes["content:update"] ?? {};
        setContentTypes((contentScope.contentTypes ?? []).join(", "));
        setLocales((contentScope.locales ?? []).join(", "));
        setOwnOnly(contentScope.ownership === "self");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    fetch("/api/roles").then(async (res) => {
      const data = await res.json() as {
        roles?: Array<{ id: string; name: string; builtIn: boolean; pluginId?: string | null }>;
        capabilities?: Array<string | { id: string }>;
      };
      if (res.ok) {
        setRoles(data.roles ?? []);
        // /api/roles returns capability *definition objects*; this view only
        // needs the ids. RolesPanel does the same normalisation.
        setCapabilities((data.capabilities ?? []).map((c) => (typeof c === "string" ? c : c.id)));
      }
    }).catch(() => undefined);
  }, []);

  function sameMembers(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    const sortedB = [...b].sort();
    return [...a].sort().every((value, index) => value === sortedB[index]);
  }

  function parseList(value: string): string[] {
    return value.split(",").map((entry) => entry.trim()).filter(Boolean);
  }

  /** Staff who manage users change any email; an administrator's only by an administrator or themselves, as on the server. */
  const canEditEmail = Boolean(user) && canManage && (user?.role !== "administrator" || isAdministrator || session?.id === user?.id);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      // Only send access-policy fields that actually changed. The server
      // treats *any* of roleId/grants/denies/scopes being present as "the
      // access policy changed" — sending them unconditionally on every save
      // (even a plain display-name edit) blocks admins from editing their
      // own profile and force-revokes every session on every save.
      const roleChanged = role !== user.roleId;
      // A role picked as primary can't also be additional; the server drops
      // it too, but sending the clean list keeps the change detection honest.
      const nextAdditional = additionalRoles.filter((entry) => entry !== role);
      const additionalChanged = !sameMembers(nextAdditional, user.additionalRoles);
      const grantsChanged = !sameMembers(grants, user.grants);
      const deniesChanged = !sameMembers(denies, user.denies);
      const baselineScope = user.scopes["content:update"] ?? {};
      const scopeChanged =
        !sameMembers(parseList(contentTypes), baselineScope.contentTypes ?? []) ||
        !sameMembers(parseList(locales), baselineScope.locales ?? []) ||
        ownOnly !== (baselineScope.ownership === "self");

      const body: Record<string, unknown> = { displayName };
      if (firstName !== user.firstName || lastName !== user.lastName) Object.assign(body, { firstName, lastName });
      const nextEmail = email.trim().toLowerCase();
      if (canEditEmail && nextEmail && nextEmail !== shownEmail(user.email)) body.email = nextEmail;
      const nextUsername = username.trim().replace(/^@/, "");
      if (canManage && nextUsername && nextUsername !== user.username) body.username = nextUsername;
      if (birthDate !== user.birthDate) body.birthDate = birthDate || null;
      if (roleChanged) {
        const selected = roles.find((entry) => entry.id === role);
        const assignsUserRole = !selected || selected.builtIn || Boolean(selected.pluginId);
        if (assignsUserRole) body.role = role;
        body.roleId = role;
      }
      if (additionalChanged) body.additionalRoles = nextAdditional;
      if (grantsChanged) body.grants = grants;
      if (deniesChanged) body.denies = denies;
      if (scopeChanged) {
        body.scopes = Object.fromEntries(
          ["content:read", "content:create", "content:update", "content:delete", "content:publish"].map((capability) => [capability, {
            contentTypes: parseList(contentTypes),
            locales: parseList(locales),
            ownership: ownOnly ? "self" : "any",
          }]),
        );
      }

      const res = await fetch(`/api/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json() as { ok?: boolean; error?: string; displayName?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? t("users.edit.failedToUpdateUser"));
      /** The display name follows a changed name, unless it was a different one. */
      const shownName = data.displayName ?? displayName;
      setDisplayName(shownName);
      setUser((current) => (current
        ? {
            ...current,
            displayName: shownName,
            firstName,
            lastName,
            ...(typeof body.email === "string" ? { email: body.email } : {}),
            ...(typeof body.username === "string" ? { username: body.username } : {}),
            roleId: role,
            additionalRoles: nextAdditional,
            grants,
            denies,
            scopes: scopeChanged
              ? { ...current.scopes, ...(body.scopes as User["scopes"]) }
              : current.scopes,
          }
        : current));
      setAdditionalRoles(nextAdditional);
      setNotice(t("users.edit.userUpdated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function resetPassword(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setResettingPassword(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id)}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? t("users.edit.failedToResetPassword"));
      setNewPassword("");
      setShowPasswordReset(false);
      setNotice(t("users.edit.passwordResetNotice"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResettingPassword(false);
    }
  }

  /** Remove passkeys, authenticator and recovery codes: the way back in after a lost passkey. */
  async function resetSignInFactors() {
    if (!user) return;
    if (!window.confirm(t("users.edit.resetFactorsConfirm", { name: user.displayName || user.email }))) return;
    setResettingFactors(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id)}/sign-in-factors/reset`, { method: "POST" });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? t("users.edit.resetFactorsFailed"));
      setUser({ ...user, twoFactorEnabled: false, passkeys: 0 });
      setNotice(t("users.edit.resetFactorsNotice"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResettingFactors(false);
    }
  }

  async function removeUser() {
    if (!user) return;
    if (!window.confirm(t("users.edit.removeUserConfirm", { name: user.displayName || user.email }))) return;
    setRemoving(true);
    setError("");
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? t("users.edit.failedToRemoveUser"));
      navigate("/admin/users");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setRemoving(false);
    }
  }

  // Built-in and plugin roles only: a custom access role is the whole policy,
  // not something to stack. Administrator stays primary-only (server rule).
  const additionalChoices = (roles.length ? roles : ROLES.map((id) => ({ id, name: id, builtIn: true, pluginId: null })))
    .filter((entry) => (entry.builtIn || entry.pluginId) && entry.id !== "administrator" && entry.id !== role);

  /** Without access to the user list, your own page is Users → Your account. */
  if (ownAccount && !canRead) return <Navigate to="/admin/settings/account" replace />;

  if (loading) {
    return (
      <>
        <header className="jf-topbar">
          <button className="jf-btn jf-btn--quiet" onClick={() => navigate("/admin/users")}>← {t("common.back")}</button>
        </header>
        <div className="jf-page">{t("users.edit.loadingUser")}</div>
      </>
    );
  }

  if (!user) {
    return (
      <>
        <header className="jf-topbar">
          <button className="jf-btn jf-btn--quiet" onClick={() => navigate("/admin/users")}>← {t("common.back")}</button>
        </header>
        <div className="jf-page">
          <div className="jf-alert jf-alert--error" role="alert">{error || t("users.edit.userNotFound")}</div>
        </div>
      </>
    );
  }

  return (
    <>
      <header className="jf-topbar">
        <button className="jf-btn jf-btn--quiet" onClick={() => navigate("/admin/users")}>← {t("common.back")}</button>
        <div className="jf-topbar__title">
          <span className="jf-topbar__eyebrow">{canManage ? t("users.edit.eyebrow") : t("users.edit.eyebrowView")}</span>
          <h1>{user.displayName || user.email}</h1>
        </div>
        {canManage && (
          <div className="jf-topbar__actions">
            <button className="jf-btn jf-btn--primary" form="jf-edit-user-form" type="submit" disabled={saving}>
              {saving ? t("common.saving") : t("users.edit.saveChanges")}
            </button>
          </div>
        )}
      </header>

      <div className="jf-page">
        {error && <div className="jf-alert jf-alert--error" role="alert">{error}</div>}
        {notice && <div className="jf-alert jf-alert--success" role="status">{notice}</div>}

        <form id="jf-edit-user-form" className="jf-card" onSubmit={save}>
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.profile")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            <div className="jf-grid jf-grid--2">
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-email">{t("users.edit.emailAddress")}</label>
                <input
                  id="jf-edit-email"
                  className="jf-input"
                  type="email"
                  value={canEditEmail ? email : user.email}
                  disabled={!canEditEmail}
                  onChange={(e) => setEmail(e.target.value)}
                />
                {canEditEmail ? (
                  <span className="jf-field__hint">
                    {t(user.role === "guest" ? "users.edit.guestEmailHint" : session?.id === user.id ? "users.edit.ownEmailHint" : "users.edit.emailChangeHint")}
                  </span>
                ) : null}
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-username">{t("users.edit.username")}</label>
                <input
                  id="jf-edit-username"
                  className="jf-input"
                  value={canManage ? username : `@${user.username}`}
                  disabled={!canManage}
                  maxLength={60}
                  autoComplete="off"
                  onChange={(e) => setUsername(e.target.value)}
                />
                {canManage ? <span className="jf-field__hint">{t("users.edit.usernameHint")}</span> : null}
              </div>
            </div>
            <div className="jf-grid jf-grid--2">
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-firstname">{t("users.edit.firstName")}</label>
                <input
                  id="jf-edit-firstname"
                  className="jf-input"
                  maxLength={128}
                  autoComplete="off"
                  disabled={!canManage}
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-lastname">{t("users.edit.lastName")}</label>
                <input
                  id="jf-edit-lastname"
                  className="jf-input"
                  maxLength={128}
                  autoComplete="off"
                  disabled={!canManage}
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-displayname">{t("users.edit.displayName")}</label>
                <input
                  id="jf-edit-displayname"
                  className="jf-input"
                  required
                  disabled={!canManage}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
                <span className="jf-field__hint">{t("users.edit.displayNameHint")}</span>
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-birthdate">{t("users.edit.birthDate")}</label>
                <input
                  id="jf-edit-birthdate"
                  className="jf-input"
                  type="date"
                  min="1900-01-01"
                  max={new Date().toISOString().slice(0, 10)}
                  disabled={!canManage}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
                <span className="jf-field__hint">{t("users.edit.birthDateHint")}</span>
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-edit-role">{t("users.edit.role")}</label>
                <select
                  id="jf-edit-role"
                  className="jf-input"
                  value={role}
                  disabled={!canManage}
                  onChange={(e) => setRole(e.target.value)}
                >
                  {(roles.length ? roles : ROLES.map((id) => ({ id, name: id, builtIn: true }))).map((r) => (
                    <option key={r.id} value={r.id}>{r.name}{r.builtIn ? ` (${t("users.edit.builtIn")})` : ""}</option>
                  ))}
                </select>
              </div>
            </div>
            {additionalChoices.length > 0 && (
              <fieldset className="jf-field" style={{ border: 0, margin: 0, padding: 0 }}>
                <legend className="jf-field__label">{t("users.edit.additionalRoles")}</legend>
                <div className="jf-row">
                  {additionalChoices.map((choice) => (
                    <label key={choice.id}>
                      <input
                        type="checkbox"
                        disabled={!canManage}
                        checked={additionalRoles.includes(choice.id)}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setAdditionalRoles((current) => checked
                            ? [...new Set([...current, choice.id])]
                            : current.filter((entry) => entry !== choice.id));
                        }}
                      />{" "}
                      {choice.name}
                    </label>
                  ))}
                </div>
                <span className="jf-field__hint">{t("users.edit.additionalRolesHint")}</span>
              </fieldset>
            )}
            <span className="jf-field__hint">{t("users.edit.joined", { date: user.createdAt.slice(0, 10) })}</span>
          </div>
        </form>

        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.account")}</h2>
          </div>
          <div className="jf-card__body">
            <dl>
              <div className="jf-meta__row"><dt>{t("users.edit.userId")}</dt><dd>{user.id}</dd></div>
              <div className="jf-meta__row"><dt>{t("users.edit.role")}</dt><dd>{[user.roleId, ...user.additionalRoles].join(", ")}</dd></div>
              <div className="jf-meta__row"><dt>{t("users.edit.createdAt")}</dt><dd>{formatDate(user.createdAt)}</dd></div>
              <div className="jf-meta__row"><dt>{t("users.edit.updatedAt")}</dt><dd>{formatDate(user.updatedAt)}</dd></div>
              {user.emailConfirmation.status !== "not_required" && (
                <div className="jf-meta__row">
                  <dt>{t("users.edit.emailConfirmation")}</dt>
                  <dd>
                    {user.emailConfirmation.status === "confirmed" ? (
                      t("users.edit.emailConfirmedOn", { date: formatDate(user.emailConfirmation.confirmedAt) })
                    ) : (
                      <>
                        <span className="jf-badge jf-badge--warn">{t("users.unconfirmed")}</span>{" "}
                        {t("users.edit.emailLinkSent", {
                          sent: formatDate(user.emailConfirmation.linkSentAt),
                          expires: formatDate(user.emailConfirmation.linkExpiresAt),
                        })}
                      </>
                    )}
                  </dd>
                </div>
              )}
              <div className="jf-meta__row">
                <dt>{t("users.edit.twoFactor")}</dt>
                <dd>{user.twoFactorEnabled ? t("users.edit.twoFactorEnabled") : t("users.edit.twoFactorDisabled")}</dd>
              </div>
              <div className="jf-meta__row">
                <dt>{t("users.edit.passkeys")}</dt>
                <dd>{user.passkeys}</dd>
              </div>
              <div className="jf-meta__row"><dt>{t("users.edit.contentAuthored")}</dt><dd>{user.content.total}</dd></div>
            </dl>
          </div>
        </div>

        {isAdministrator && (
          <div className="jf-card">
            <div className="jf-card__head">
              <h2 className="jf-card__title">{t("privacy.title")}</h2>
            </div>
            <div className="jf-card__body">
              <PersonalDataPanel subject={{ userId: user.id }} label={user.email} />
            </div>
          </div>
        )}

        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.content")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            {user.content.total === 0 ? (
              <p className="jf-field__hint">{t("users.edit.noContent")}</p>
            ) : (
              <>
                <div className="jf-row">
                  {Object.entries(user.content.byStatus).map(([status, count]) => (
                    <span key={status} className={`jf-badge${STATUS_BADGE[status] ?? ""}`}>{status}: {count}</span>
                  ))}
                </div>
                <div className="jf-tablewrap">
                  <table className="jf-table">
                    <thead>
                      <tr>
                        <th>{t("users.edit.contentTitle")}</th>
                        <th>{t("users.edit.contentType")}</th>
                        <th>{t("users.edit.contentStatus")}</th>
                        <th>{t("users.edit.updatedAt")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {user.content.recent.map((item) => (
                        <tr key={item.id}>
                          <td className="jf-td--strong"><Link to={`/admin/content/${item.id}`}>{item.title || item.id}</Link></td>
                          <td className="jf-td--mono">{item.type}</td>
                          <td><span className={`jf-badge${STATUS_BADGE[item.status] ?? ""}`}>{item.status}</span></td>
                          <td className="jf-td--muted">{formatDate(item.updatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.effectiveCapabilities")}</h2>
          </div>
          <div className="jf-card__body">
            {user.effectiveCapabilities.length === 0 ? (
              <p className="jf-field__hint">{t("users.edit.noCapabilities")}</p>
            ) : (
              <div className="jf-row">
                {user.effectiveCapabilities.map((capability) => (
                  <span key={capability} className="jf-badge">{capability}</span>
                ))}
              </div>
            )}
          </div>
        </div>

        {user.recentActivity && (
          <div className="jf-card">
            <div className="jf-card__head">
              <h2 className="jf-card__title">{t("users.edit.recentActivity")}</h2>
            </div>
            <div className="jf-card__body">
              {user.recentActivity.length === 0 ? (
                <p className="jf-field__hint">{t("users.edit.noActivity")}</p>
              ) : (
                <div className="jf-tablewrap">
                  <table className="jf-table">
                    <thead>
                      <tr>
                        <th>{t("users.edit.activityWhen")}</th>
                        <th>{t("users.edit.activityAction")}</th>
                        <th>{t("users.edit.activityOutcome")}</th>
                        <th>{t("users.edit.activityTarget")}</th>
                        <th>{t("users.edit.activityIp")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {user.recentActivity.map((entry) => (
                        <tr key={entry.id}>
                          <td className="jf-td--muted">{formatDate(entry.occurredAt)}</td>
                          <td className="jf-td--mono">{entry.action}</td>
                          <td>{entry.outcome}</td>
                          <td className="jf-td--mono">{entry.target ?? "—"}</td>
                          <td className="jf-td--mono">{entry.ip ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {canManage && capabilities.length > 0 && (
          <div className="jf-card">
            <div className="jf-card__head"><h2 className="jf-card__title">{t("users.edit.individualAccess")}</h2></div>
            <div className="jf-card__body jf-stack">
              <p className="jf-field__hint">{t("users.edit.individualAccessHint")}</p>
              <div className="jf-grid jf-grid--2">
                {capabilities.map((capability) => (
                  <div className="jf-field" key={capability}>
                    <span className="jf-field__label">{capability}</span>
                    <select
                      className="jf-input"
                      aria-label={capability}
                      value={denies.includes(capability) ? "deny" : grants.includes(capability) ? "grant" : "inherit"}
                      onChange={(event) => {
                        const value = event.target.value;
                        setGrants((current) => value === "grant" ? [...new Set([...current, capability])] : current.filter((item) => item !== capability));
                        setDenies((current) => value === "deny" ? [...new Set([...current, capability])] : current.filter((item) => item !== capability));
                      }}
                    >
                      <option value="inherit">{t("users.edit.inherit")}</option>
                      <option value="grant">{t("users.edit.grant")}</option>
                      <option value="deny">{t("users.edit.deny")}</option>
                    </select>
                  </div>
                ))}
              </div>
              <p className="jf-field__hint">{t("users.edit.effectiveAccessPreview", { capabilities: user.effectiveCapabilities.length ? user.effectiveCapabilities.join(", ") : t("users.edit.noCapabilities") })}</p>
              <div className="jf-grid jf-grid--2">
                <label className="jf-field"><span className="jf-field__label">{t("users.edit.contentTypes")}</span><input className="jf-input" placeholder="post, page" value={contentTypes} onChange={(e) => setContentTypes(e.target.value)} /><span className="jf-field__hint">{t("users.edit.contentTypesHint")}</span></label>
                <label className="jf-field"><span className="jf-field__label">{t("users.edit.locales")}</span><input className="jf-input" placeholder="nl-NL, nl-BE" value={locales} onChange={(e) => setLocales(e.target.value)} /><span className="jf-field__hint">{t("users.edit.localesHint")}</span></label>
              </div>
              <label className="jf-field"><span><input type="checkbox" checked={ownOnly} onChange={(e) => setOwnOnly(e.target.checked)} /> {t("users.edit.ownContentOnly")}</span></label>
              <p className="jf-field__hint">{t("users.edit.contentScopePreview", {
                contentTypes: contentTypes || t("users.edit.allContentTypes"),
                locales: locales || t("users.edit.allLocales"),
                ownership: ownOnly ? t("users.edit.ownedContentOnly") : t("users.edit.anyOwner"),
              })}</p>
            </div>
          </div>
        )}

        {ownAccount && <AccountSecuritySections />}

        {canManage && !ownAccount && (
        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.password")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            {!showPasswordReset ? (
              <div className="jf-row">
                <button type="button" className="jf-btn jf-btn--ghost" onClick={() => setShowPasswordReset(true)}>
                  {t("users.edit.resetPassword")}
                </button>
              </div>
            ) : (
              <form className="jf-stack" onSubmit={resetPassword}>
                <div className="jf-field">
                  <label className="jf-field__label" htmlFor="jf-edit-newpassword">{t("users.edit.newPassword")}</label>
                  <input
                    id="jf-edit-newpassword"
                    className="jf-input"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                  <span className="jf-field__hint">{t("users.edit.newPasswordHint")}</span>
                </div>
                <div className="jf-row">
                  <button className="jf-btn jf-btn--primary" type="submit" disabled={resettingPassword}>
                    {resettingPassword ? t("users.edit.resettingPassword") : t("users.edit.setNewPassword")}
                  </button>
                  <button
                    className="jf-btn jf-btn--ghost"
                    type="button"
                    disabled={resettingPassword}
                    onClick={() => { setShowPasswordReset(false); setNewPassword(""); }}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
        )}

        {isAdministrator && session?.id !== user.id && (user.passkeys > 0 || user.twoFactorEnabled) && (
        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.signInFactors")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            <p className="jf-field__hint">{t("users.edit.resetFactorsHint")}</p>
            <div className="jf-row">
              <button type="button" className="jf-btn jf-btn--ghost" disabled={resettingFactors} onClick={() => void resetSignInFactors()}>
                {resettingFactors ? t("users.edit.resettingFactors") : t("users.edit.resetFactors")}
              </button>
            </div>
          </div>
        </div>
        )}

        {canManage && (
        <div className="jf-card">
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.edit.dangerZone")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            <p className="jf-field__hint">{t("users.edit.removeUserHint")}</p>
            <div className="jf-row">
              <button type="button" className="jf-btn jf-btn--danger" disabled={removing} onClick={removeUser}>
                {removing ? t("users.edit.removingUser") : t("users.edit.removeUser")}
              </button>
            </div>
          </div>
        </div>
        )}
      </div>
    </>
  );
}
