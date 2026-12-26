import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "../../../admin-router";
import { useCapability } from "@components/SessionProvider";
import { useT } from "../../../i18n/I18nProvider";
import RolesPanel from "./RolesPanel";
import { Switch } from "@components/ui/Switch";
import { Pagination } from "@components/ui/Pagination";

/** Users per page. Guests, search and paging all run on the server (`GET /api/users?page=`). */
const PAGE_SIZE = 50;

type UserRow = Record<string, string> & { additionalRoles?: string[]; emailUnconfirmed?: boolean };

interface UsersAnswer {
  users?: UserRow[];
  total?: number;
  page?: number;
  pageSize?: number;
  /** Guest accounts matching the search, shown or not. */
  guests?: number;
  /** Accounts still waiting for their confirm link, shown or not. */
  unconfirmed?: number;
  error?: string;
}

interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: string;
  additionalRoles: string[];
  createdAt: string;
  /** Registered but has not opened the confirm link yet. */
  emailUnconfirmed: boolean;
}

const ROLES = ["administrator", "editor", "author", "contributor", "subscriber"];

type InviteRole = { id: string; name: string; builtIn?: boolean; pluginId?: string | null };

export default function UsersPage() {
  // Inviting, editing and removing are all administrator-only on the server;
  // an editor can only read this list, so those controls simply aren't here
  // for them rather than failing when clicked.
  const { t } = useT();
  const navigate = useNavigate();
  const canManage = useCapability("users:manage");
  const [users, setUsers] = useState<User[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [guestCount, setGuestCount] = useState(0);
  const [unconfirmedCount, setUnconfirmedCount] = useState(0);
  /** Only accounts that have not confirmed their email yet. */
  const [onlyUnconfirmed, setOnlyUnconfirmed] = useState(false);
  const [search, setSearch] = useState("");
  /** Bumped to load the current page again after an invite or a removal. */
  const [reload, setReload] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [invite, setInvite] = useState({ email: "", role: "subscriber" });
  /** Guests are hidden by default: they are not people who sign in. */
  const [showGuests, setShowGuests] = useState(false);
  const [inviteRoles, setInviteRoles] = useState<InviteRole[]>(ROLES.map((id) => ({ id, name: id, builtIn: true })));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/roles")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json() as { roles?: InviteRole[] };
        const assignable = (data.roles ?? []).filter((role) => role.builtIn || role.pluginId);
        if (assignable.length > 0) setInviteRoles(assignable);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (showGuests) params.set("guests", "1");
    if (onlyUnconfirmed) params.set("unconfirmed", "1");
    if (search.trim()) params.set("q", search.trim());
    setLoading(true);
    /** A short pause while typing, so every keystroke is not a request. */
    const timer = setTimeout(() => {
      fetch(`/api/users?${params}`)
        .then(async (res) => {
          const data = await res.json() as UsersAnswer;
          if (!res.ok) throw new Error(data.error ?? t("users.failedToLoadUsers"));
          if (cancelled) return;
          setTotal(data.total ?? data.users?.length ?? 0);
          setGuestCount(data.guests ?? 0);
          setUnconfirmedCount(data.unconfirmed ?? 0);
          if (data.page && data.page !== page) setPage(data.page);
          setUsers((data.users ?? []).map((user) => ({
            id: user.id,
            email: user.email,
            username: user.username,
            displayName: user.display_name,
            role: user.role,
            additionalRoles: user.additionalRoles ?? [],
            createdAt: user.created_at,
            emailUnconfirmed: user.emailUnconfirmed === true,
          })));
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, search ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, showGuests, onlyUnconfirmed, search, reload]);

  function goTo(next: number) {
    setPage(next);
    listRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }

  async function sendInvite(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/users/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(invite),
      });
      const data = await res.json() as { user?: User; error?: string; warning?: string };
      if (!res.ok || !data.user) throw new Error(data.error ?? t("users.failedToInviteUser"));
      setReload((n) => n + 1);
      setInvite({ email: "", role: "subscriber" });
      setShowInvite(false);
      setNotice(data.warning ?? t("users.invitationSent"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function removeUser(user: User) {
    if (!window.confirm(t("users.deleteUserConfirm", { name: user.displayName || user.email }))) return;
    setRemovingId(user.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? t("users.failedToRemoveUser"));
      setUsers((current) => current.filter((u) => u.id !== user.id));
      setReload((n) => n + 1);
      setNotice(t("users.userRemoved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="jf-page">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{t("users.title")}</h1>
          <p>{t("users.subtitle")}</p>
        </div>
        {canManage && (
          <div className="jf-pagehead__actions">
            <button className="jf-btn jf-btn--primary" onClick={() => setShowInvite(true)}>
              + {t("users.inviteUser")}
            </button>
          </div>
        )}
      </header>

      {canManage && showInvite && (
        <form className="jf-card" onSubmit={sendInvite}>
          <div className="jf-card__head">
            <h2 className="jf-card__title">{t("users.inviteAUser")}</h2>
          </div>
          <div className="jf-card__body jf-stack">
            <div className="jf-grid jf-grid--2">
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-invite-email">{t("users.emailAddress")}</label>
                <input
                  id="jf-invite-email"
                  className="jf-input"
                  type="email"
                  required
                  placeholder="user@example.com"
                  value={invite.email}
                  onChange={(e) => setInvite((i) => ({ ...i, email: e.target.value }))}
                />
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="jf-invite-role">{t("users.role")}</label>
                <select
                  id="jf-invite-role"
                  className="jf-input"
                  value={invite.role}
                  onChange={(e) => setInvite((i) => ({ ...i, role: e.target.value }))}
                >
                  {inviteRoles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
            </div>
            <div className="jf-row">
              <button className="jf-btn jf-btn--primary" type="submit" disabled={saving}>
                {saving ? t("users.sending") : t("users.sendInvite")}
              </button>
              <button className="jf-btn jf-btn--ghost" type="button" onClick={() => setShowInvite(false)} disabled={saving}>{t("common.cancel")}</button>
            </div>
          </div>
        </form>
      )}

      {canManage && <RolesPanel />}

      {error && <div className="jf-alert jf-alert--error" role="alert">{error}</div>}
      {notice && <div className="jf-alert jf-alert--success" role="status">{notice}</div>}

      <div className="jf-field">
        <input
          className="jf-input"
          type="search"
          aria-label={t("users.searchPlaceholder")}
          placeholder={t("users.searchPlaceholder")}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
      </div>

      {(guestCount > 0 || showGuests) && (
        <Switch
          checked={showGuests}
          onChange={(on) => {
            setShowGuests(on);
            setPage(1);
          }}
          label={t("users.showGuests", { count: guestCount })}
          hint={t("users.guestsHint")}
        />
      )}

      {(unconfirmedCount > 0 || onlyUnconfirmed) && (
        <Switch
          checked={onlyUnconfirmed}
          onChange={(on) => {
            setOnlyUnconfirmed(on);
            setPage(1);
          }}
          label={t("users.onlyUnconfirmed", { count: unconfirmedCount })}
          hint={t("users.unconfirmedHint")}
        />
      )}

      <div className="jf-card" ref={listRef}>
        <div className="jf-tablewrap">
          <table className="jf-table jf-table--cards">
            <thead>
              <tr>
                <th>{t("users.name")}</th>
                <th>{t("users.email")}</th>
                <th>{t("users.username")}</th>
                <th>{t("users.role")}</th>
                <th>{t("users.joined")}</th>
                {canManage && <th><span className="jf-sr-only">{t("common.actions")}</span></th>}
              </tr>
            </thead>
            <tbody>
              {loading && users.length === 0 && <tr><td colSpan={canManage ? 6 : 5}>{t("users.loadingUsers")}</td></tr>}
              {!loading && users.length === 0 && <tr><td colSpan={canManage ? 6 : 5}>{t("users.noUsersFound")}</td></tr>}
              {users.map((u) => (
                <tr
                  key={u.id}
                  className="jf-tr--clickable"
                  onClick={(event) => {
                    // The name link is the accessible target; the rest of the
                    // row is a pointer convenience that leaves its own buttons alone.
                    if ((event.target as HTMLElement).closest("a, button")) return;
                    navigate(`/admin/users/${u.id}`);
                  }}
                >
                  <td className="jf-td--strong">
                    <Link to={`/admin/users/${u.id}`}>{u.displayName || u.email}</Link>
                  </td>
                  <td data-label={t("users.email")}>
                    {u.email}
                    {u.emailUnconfirmed && (
                      <>
                        {" "}
                        <span className="jf-badge jf-badge--warn">{t("users.unconfirmed")}</span>
                      </>
                    )}
                  </td>
                  <td className="jf-td--mono" data-label={t("users.username")}>@{u.username}</td>
                  <td data-label={t("users.role")}>
                    <div className="jf-row">
                      <span className={`jf-badge${u.role === "administrator" ? " jf-badge--info" : ""}`}>
                        {u.role}
                      </span>
                      {u.additionalRoles.map((extra) => (
                        <span key={extra} className="jf-badge">{extra}</span>
                      ))}
                    </div>
                  </td>
                  <td className="jf-td--muted" data-label={t("users.joined")}>{u.createdAt.slice(0, 10)}</td>
                  {canManage && (
                    <td className="jf-td--actions">
                      <Link className="jf-btn jf-btn--quiet" to={`/admin/users/${u.id}`}>{t("users.editUser")}</Link>
                      {u.role !== "administrator" && (
                        <button
                          className="jf-btn jf-btn--ghost"
                          disabled={removingId === u.id}
                          onClick={() => removeUser(u)}
                        >
                          {removingId === u.id ? t("users.removing") : t("users.remove")}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={goTo} label={t("users.title")} disabled={loading} />
    </div>
  );
}
