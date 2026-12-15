import { useEffect, useRef, useState } from "react";
import { useSessionRole } from "@components/SessionProvider";
import { Pagination } from "@components/ui/Pagination";
import { useT } from "../../../i18n/I18nProvider";

type TrashItem = {
  id: string;
  type: "content" | "media" | "comment" | "menu";
  label: string;
  detail: string | null;
  trashedAt: string;
  referenced?: boolean;
};

/** Trash items per page. */
const PAGE_SIZE = 50;

export default function TrashPage() {
  const { t } = useT();
  const canPurge = useSessionRole() === "administrator";
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  /** Trashed media still in use, across the whole trash. */
  const [referencedTotal, setReferencedTotal] = useState(0);
  const pageRef = useRef(1);
  const tableRef = useRef<HTMLDivElement>(null);

  /** Load one numbered page; after a restore or delete the same page reloads (or the last one, when it emptied). */
  async function load(toPage = pageRef.current, initial = false) {
    if (initial) setLoading(true);
    try {
      const res = await fetch(`/api/trash?page=${toPage}&pageSize=${PAGE_SIZE}`);
      const data = (await res.json()) as {
        items?: TrashItem[];
        total?: number;
        page?: number;
        referencedTotal?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? t("trash.loadFailed"));
      setItems(data.items ?? []);
      setTotal(data.total ?? data.items?.length ?? 0);
      setReferencedTotal(data.referencedTotal ?? 0);
      pageRef.current = data.page ?? toPage;
      setPage(pageRef.current);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (initial) setLoading(false);
    }
  }
  useEffect(() => {
    void load(1, true);
  }, []);

  async function goToPage(next: number) {
    await load(next);
    tableRef.current?.scrollIntoView?.({ block: "start" });
  }

  async function restore(item: TrashItem) {
    setError("");
    const res = await fetch(`/api/trash/${item.type}/${item.id}/restore`, { method: "POST" });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? t("trash.restoreFailed"));
      return;
    }
    await load();
  }

  async function purge(item: TrashItem) {
    const warning = item.referenced
      ? t("trash.referencedWarning")
      : t("trash.deleteConfirm", { label: item.label });
    if (!confirm(warning)) return;
    const suffix = item.referenced ? "?confirmReferenced=true" : "";
    const res = await fetch(`/api/trash/${item.type}/${item.id}${suffix}`, { method: "DELETE" });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? t("trash.deleteFailed"));
      return;
    }
    await load();
  }

  async function emptyTrash() {
    const referenced = referencedTotal;
    const confirmMessage =
      t("trash.emptyConfirm", { count: total }) +
      (referenced ? t("trash.emptyConfirmReferencedSuffix", { count: referenced }) : "");
    if (!confirm(confirmMessage)) return;
    const res = await fetch(`/api/trash?confirmReferenced=true`, { method: "DELETE" });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? t("trash.emptyFailed"));
      return;
    }
    await load(1);
  }

  return (
    <div className="jf-page">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{t("trash.heading")}</h1>
          <p>{t("trash.subtitle")}</p>
        </div>
        <div className="jf-pagehead__actions">
          {canPurge && (
            <button
              type="button"
              className="jf-btn jf-btn--danger"
              disabled={!items.length}
              onClick={() => void emptyTrash()}
            >
              {t("trash.emptyTrash")}
            </button>
          )}
        </div>
      </header>
      {error && (
        <div className="jf-alert jf-alert--error" role="alert">
          {error}
        </div>
      )}
      {loading ? (
        <p>{t("common.loading")}</p>
      ) : items.length === 0 ? (
        <div className="jf-card">
          <div className="jf-empty">
            <span className="jf-empty__icon" aria-hidden="true">
              ♻
            </span>
            <span className="jf-empty__title">{t("trash.emptyState")}</span>
          </div>
        </div>
      ) : (
        <div className="jf-card" ref={tableRef}>
          <div className="jf-tablewrap">
            <table className="jf-table jf-table--cards">
              <thead>
                <tr>
                  <th>{t("trash.colItem")}</th>
                  <th>{t("trash.colType")}</th>
                  <th>{t("trash.colTrashed")}</th>
                  <th>{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={`${item.type}:${item.id}`}>
                    <td>
                      <strong>{item.label}</strong>
                      {item.detail && <div className="jf-meta">{item.detail}</div>}
                      {item.referenced && (
                        <div className="jf-status jf-status--warning">{t("trash.referencedByContent")}</div>
                      )}
                    </td>
                    <td data-label={t("trash.colType")}>{item.type}</td>
                    <td data-label={t("trash.colTrashed")}>{new Date(item.trashedAt).toLocaleString()}</td>
                    <td>
                      <div className="jf-row">
                        <button
                          type="button"
                          className="jf-btn jf-btn--sm"
                          onClick={() => void restore(item)}
                        >
                          {t("trash.restore")}
                        </button>
                        {canPurge && (
                          <button
                            type="button"
                            className="jf-btn jf-btn--danger jf-btn--sm"
                            onClick={() => void purge(item)}
                          >
                            {t("trash.deletePermanently")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={(next) => void goToPage(next)} />
    </div>
  );
}
