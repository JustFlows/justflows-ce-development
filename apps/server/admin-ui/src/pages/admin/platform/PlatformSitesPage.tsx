import { useEffect, useRef, useState } from "react";
import { Link } from "../../../admin-router";
import { useT } from "../../../i18n/I18nProvider";
import { initialJson } from "../../../ssr-data";
import { Pagination } from "@components/ui/Pagination";

/** Sites per page; the first page's URL is also seeded by the server render. */
const PAGE_SIZE = 50;

interface SitesPage {
  sites: Array<{ id: string; tenant_id: string; tenant_name: string | null; name: string; hostname: string | null; status: string }>;
  total: number;
  page: number;
  pageSize: number;
}

/** The paged list endpoint for one page. */
function sitesUrl(page: number): string {
  return `/api/platform/sites?page=${page}&pageSize=${PAGE_SIZE}`;
}

export default function PlatformSitesPage() {
  const { t } = useT();
  const seeded = initialJson<SitesPage>(sitesUrl(1));
  const [list, setList] = useState<SitesPage | null>(seeded ?? null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const tableRef = useRef<HTMLElement>(null);
  const firstLoad = useRef(true);

  useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false;
      if (seeded) return;
    }
    setLoading(true);
    void fetch(sitesUrl(page))
      .then(async (res) => {
        if (res.status === 403) {
          setError(t("platform.forbidden"));
          return;
        }
        if (!res.ok) throw new Error("Could not load sites");
        setList(await res.json() as SitesPage);
      })
      .catch(() => setError(t("platform.forbidden")))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  function goTo(next: number) {
    setPage(next);
    tableRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }

  const sites = list?.sites ?? [];

  return (
    <div className="jf-page">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{t("platform.sites")}</h1>
          <p>{t("platform.sitesIntro")}</p>
        </div>
      </header>
      {error ? <div className="jf-alert jf-alert--error" role="alert">{error}</div> : null}
      {list && list.total === 0 ? (
        <div className="jf-empty">
          <div className="jf-empty__title">{t("platform.sitesEmpty")}</div>
        </div>
      ) : list ? (
        <section className="jf-card" ref={tableRef}>
          <div className="jf-card__body--flush jf-tablewrap">
            <table className="jf-table">
              <thead>
                <tr>
                  <th>{t("platform.sitePage")}</th>
                  <th>{t("platform.hostname")}</th>
                  <th>{t("platform.workspace")}</th>
                  <th>{t("platform.status")}</th>
                </tr>
              </thead>
              <tbody>
                {sites.map((site) => (
                  <tr key={site.id}>
                    <td className="jf-td--strong">
                      <Link to={`/admin/platform/sites/${site.id}`}>{site.name}</Link>
                    </td>
                    <td>{site.hostname ?? "—"}</td>
                    <td>
                      <Link to={`/admin/platform/workspaces/${site.tenant_id}`}>{site.tenant_name ?? site.tenant_id}</Link>
                    </td>
                    <td>
                      <span className={`jf-badge ${site.status === "suspended" ? "jf-badge--warn" : site.status === "active" ? "jf-badge--ok" : ""}`}>
                        {site.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {list ? (
        <Pagination
          page={list.page}
          pageSize={list.pageSize}
          total={list.total}
          onPage={goTo}
          label={t("platform.sites")}
          disabled={loading}
        />
      ) : null}
    </div>
  );
}
