import { useEffect, useState, type FormEvent } from "react";
import { useT } from "../../../i18n/I18nProvider";
import { Pagination } from "@components/ui/Pagination";

/** Deliveries per page of the history. */
const PAGE_SIZE = 50;

type Endpoint = { id: string; name: string; url: string; events: string[]; active: boolean };
type Delivery = {
  id: string;
  endpoint_id: string;
  endpoint_name: string;
  event: string;
  status: string;
  attempt_count: number;
  response_status: number | null;
  error: string | null;
  created_at: string;
};
type FormState = { name: string; url: string; events: string[]; active: boolean };
const EMPTY: FormState = { name: "", url: "", events: [], active: true };



export default function WebhooksPage() {
  const { t } = useT();

  async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error((body as { error?: string } | null)?.error ?? t("common.requestFailed"));
    return body as T;
  }

  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [deliveryTotal, setDeliveryTotal] = useState(0);
  const [deliveryPage, setDeliveryPage] = useState(1);
  const [pageLoading, setPageLoading] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  async function loadDeliveries(page: number) {
    const history = await json<{ deliveries: Delivery[]; total?: number; page?: number }>(
      `/api/webhooks/deliveries/history?page=${page}&pageSize=${PAGE_SIZE}`,
    );
    setDeliveries(history.deliveries);
    setDeliveryTotal(history.total ?? history.deliveries.length);
    setDeliveryPage(history.page ?? page);
  }
  /** Endpoints and the current page of the history; a save or redelivery stays on that page. */
  async function load(page = deliveryPage) {
    const [config] = await Promise.all([
      json<{ endpoints: Endpoint[]; eventTypes: string[] }>("/api/webhooks"),
      loadDeliveries(page),
    ]);
    setEndpoints(config.endpoints);
    setEventTypes(config.eventTypes);
  }
  function turnPage(page: number) {
    setPageLoading(true);
    void loadDeliveries(page)
      .catch((err: Error) => setError(err.message))
      .finally(() => setPageLoading(false));
  }
  useEffect(() => {
    void load()
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  function edit(value: Endpoint) {
    setEditing(value.id);
    setForm({ name: value.name, url: value.url, events: value.events, active: value.active });
    setSecret("");
  }
  function reset() {
    setEditing(null);
    setForm(EMPTY);
  }
  function toggleEvent(event: string) {
    setForm((old) => ({
      ...old,
      events: old.events.includes(event)
        ? old.events.filter((item) => item !== event)
        : [...old.events, event],
    }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      if (editing)
        await json(`/api/webhooks/${editing}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(form),
        });
      else {
        const value = await json<{ secret: string }>("/api/webhooks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(form),
        });
        setSecret(value.secret);
      }
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.webhooksPage.requestFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function rotate(id: string) {
    if (!confirm(t("webhooks.rotateConfirm"))) return;
    const value = await json<{ secret: string }>(`/api/webhooks/${id}/rotate-secret`, {
      method: "POST",
    });
    setSecret(value.secret);
  }
  async function remove(id: string) {
    if (!confirm(t("webhooks.deleteConfirm"))) return;
    await json(`/api/webhooks/${id}`, { method: "DELETE" });
    await load();
  }
  async function redeliver(id: string) {
    await json(`/api/webhooks/deliveries/${id}/redeliver`, { method: "POST" });
    await load();
  }

  if (loading) return <p>{t("common.loading")}</p>;
  return (
    <div className="jf-page">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{t("webhooks.title")}</h1>
          <p>{t("webhooks.description")}</p>
        </div>
      </header>
      {error && (
        <div className="jf-alert jf-alert--error" role="alert">
          {error}
        </div>
      )}
      {secret && (
        <div className="jf-alert jf-alert--success" role="status">
          <span>{t("webhooks.secretOnce")}</span>
          <code>{secret}</code>
          <button
            className="jf-btn jf-btn--sm"
            type="button"
            onClick={() => navigator.clipboard.writeText(secret)}
          >
            {t("webhooks.copy")}
          </button>
        </div>
      )}
      <section className="jf-card jf-card--overflow-visible jf-webhook-form-card">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{editing ? t("webhooks.edit") : t("webhooks.add")}</h2>
        </div>
        <form className="jf-card__body jf-grid" onSubmit={save}>
          <div className="jf-grid jf-grid--2">
            <label className="jf-field">
              <span className="jf-field__label">{t("webhooks.name")}</span>
              <input
                className="jf-input"
                required
                maxLength={120}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="jf-field">
              <span className="jf-field__label">{t("webhooks.url")}</span>
              <input
                className="jf-input"
                required
                type="url"
                placeholder="https://example.com/hooks/justflows"
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
            </label>
          </div>
          <fieldset className="jf-field jf-webhook-events">
            <legend className="jf-field__label">{t("webhooks.events")}</legend>
            <details className="jf-multiselect">
              <summary className="jf-input" aria-label={t("webhooks.events")}>
                <span>
                  {form.events.length === 0
                    ? t("webhooks.chooseEvents")
                    : t("webhooks.selectedEvents", { count: form.events.length })}
                </span>
              </summary>
              <div className="jf-multiselect__menu" role="group" aria-label={t("webhooks.events")}>
                <div className="jf-multiselect__actions">
                  <button
                    type="button"
                    className="jf-btn jf-btn--quiet jf-btn--sm"
                    onClick={() => setForm({ ...form, events: eventTypes })}
                  >
                    {t("webhooks.selectAll")}
                  </button>
                  <button
                    type="button"
                    className="jf-btn jf-btn--quiet jf-btn--sm"
                    onClick={() => setForm({ ...form, events: [] })}
                  >
                    {t("webhooks.clear")}
                  </button>
                </div>
                {eventTypes.map((item) => (
                  <label className="jf-multiselect__option" key={item}>
                    <input
                      type="checkbox"
                      checked={form.events.includes(item)}
                      onChange={() => toggleEvent(item)}
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
            </details>
            {form.events.length > 0 && (
              <div className="jf-webhook-events__selected">
                {form.events.map((item) => (
                  <button
                    type="button"
                    className="jf-chip"
                    key={item}
                    onClick={() => toggleEvent(item)}
                    title={t("webhooks.removeEvent", { event: item })}
                  >
                    {item} ×
                  </button>
                ))}
              </div>
            )}
          </fieldset>
          {editing && (
            <label>
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />{" "}
              {t("common.active")}
            </label>
          )}
          <div>
            <button
              className="jf-btn jf-btn--primary"
              disabled={saving || form.events.length === 0}
            >
              {saving ? t("common.saving") : t("common.save")}
            </button>
            {editing && (
              <button className="jf-btn jf-btn--quiet" type="button" onClick={reset}>
                {t("common.cancel")}
              </button>
            )}
          </div>
        </form>
      </section>
      <section className="jf-card">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{t("webhooks.endpoints")}</h2>
        </div>
        <div className="jf-card__body--flush jf-tablewrap">
          <table className="jf-table">
            <thead>
              <tr>
                <th>{t("webhooks.name")}</th>
                <th>{t("webhooks.url")}</th>
                <th>{t("webhooks.events")}</th>
                <th>{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {endpoints.length === 0 ? (
                <tr>
                  <td colSpan={4}>{t("webhooks.empty")}</td>
                </tr>
              ) : (
                endpoints.map((item) => (
                  <tr key={item.id}>
                    <td className="jf-td--strong">
                      {item.name}{" "}
                      {!item.active && <span className="jf-badge">{t("common.inactive")}</span>}
                    </td>
                    <td className="jf-td--mono">{item.url}</td>
                    <td>{item.events.join(", ")}</td>
                    <td className="jf-td--actions">
                      <button className="jf-btn jf-btn--sm" onClick={() => edit(item)}>
                        {t("webhooks.edit")}
                      </button>{" "}
                      <button className="jf-btn jf-btn--sm" onClick={() => void rotate(item.id)}>
                        {t("webhooks.rotate")}
                      </button>{" "}
                      <button
                        className="jf-btn jf-btn--danger jf-btn--sm"
                        onClick={() => void remove(item.id)}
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
      <section className="jf-card">
        <div className="jf-card__head">
          <h2 className="jf-card__title">{t("webhooks.deliveries")}</h2>
        </div>
        <div className="jf-card__body--flush jf-tablewrap">
          <table className="jf-table">
            <thead>
              <tr>
                <th>{t("webhooks.endpoint")}</th>
                <th>{t("webhooks.event")}</th>
                <th>{t("webhooks.status")}</th>
                <th>{t("webhooks.attempts")}</th>
                <th>{t("webhooks.result")}</th>
                <th>{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.length === 0 ? (
                <tr>
                  <td colSpan={6}>{t("webhooks.noDeliveries")}</td>
                </tr>
              ) : (
                deliveries.map((item) => (
                  <tr key={item.id}>
                    <td>{item.endpoint_name}</td>
                    <td className="jf-td--mono">{item.event}</td>
                    <td>
                      <span
                        className={`jf-badge ${item.status === "delivered" ? "jf-badge--published" : ""}`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td>{item.attempt_count}</td>
                    <td title={item.error ?? ""}>{item.response_status ?? item.error ?? "—"}</td>
                    <td>
                      <button className="jf-btn jf-btn--sm" onClick={() => void redeliver(item.id)}>
                        {t("webhooks.redeliver")}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="jf-card__body">
          <Pagination
            page={deliveryPage}
            pageSize={PAGE_SIZE}
            total={deliveryTotal}
            onPage={turnPage}
            label={t("webhooks.deliveries")}
            disabled={pageLoading}
          />
        </div>
      </section>
    </div>
  );
}
