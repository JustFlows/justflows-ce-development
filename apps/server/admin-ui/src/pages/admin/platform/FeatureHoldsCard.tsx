// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useT } from "../../../i18n/I18nProvider";

/** One hold, as `GET /api/platform/tenants/:id/feature-holds` returns it. */
export interface FeatureHoldRow {
  tenantId: string;
  feature: string;
  /** The switch's label, such as "Public website"; null for one the host no longer knows. */
  label: string | null;
  pluginId: string;
  reason: string | null;
  createdAt: string;
}

/**
 * Read-only (#408): which website features plugins hold off on every site of
 * this workspace, and which plugin set each. The plugin lifts its own hold.
 */
export default function FeatureHoldsCard({ workspaceId }: { workspaceId: string }) {
  const { t, locale } = useT();
  const [holds, setHolds] = useState<FeatureHoldRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/platform/tenants/${encodeURIComponent(workspaceId)}/feature-holds`)
      .then(async (res) => (res.ok ? (((await res.json()) as { holds?: FeatureHoldRow[] }).holds ?? []) : null))
      .then((data) => {
        if (!cancelled) setHolds(data);
      })
      .catch(() => {
        if (!cancelled) setHolds(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  if (!holds) return null;
  const formatDate = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
  };

  return (
    <section className="jf-card">
      <div className="jf-card__head">
        <h2 className="jf-card__title">{t("platform.featureHolds.title")}</h2>
      </div>
      <div className="jf-card__body">
        <p className="jf-meta">{t("platform.featureHolds.intro")}</p>
      </div>
      {holds.length === 0 ? (
        <div className="jf-card__body">
          <p>{t("platform.featureHolds.none")}</p>
        </div>
      ) : (
        <div className="jf-card__body--flush jf-tablewrap">
          <table className="jf-table">
            <thead>
              <tr>
                <th>{t("platform.featureHolds.feature")}</th>
                <th>{t("platform.featureHolds.plugin")}</th>
                <th>{t("platform.featureHolds.reason")}</th>
                <th>{t("platform.featureHolds.since")}</th>
              </tr>
            </thead>
            <tbody>
              {holds.map((hold) => (
                <tr key={`${hold.feature}:${hold.pluginId}`}>
                  <td data-label={t("platform.featureHolds.feature")}>
                    {hold.label ?? <code>{hold.feature}</code>}
                    {hold.label ? <div className="jf-meta"><code>{hold.feature}</code></div> : null}
                  </td>
                  <td data-label={t("platform.featureHolds.plugin")}><code>{hold.pluginId}</code></td>
                  <td data-label={t("platform.featureHolds.reason")}>{hold.reason ?? "-"}</td>
                  <td data-label={t("platform.featureHolds.since")}>{formatDate(hold.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
