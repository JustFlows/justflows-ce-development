// SPDX-License-Identifier: MIT

import { useEffect, useState } from "react";
import { useT } from "../../i18n/I18nProvider";
import { useBusy } from "../../lib/busy";

/** Work shorter than this never shows the loader, so quick saves do not flash it. */
export const LOADER_DELAY_MS = 250;

/**
 * The admin's global loader: a thin moving bar along the top of the page and
 * a small label at the bottom while anything started with `startBusy` runs,
 * including plugin screens that report work through `bridge.busy()`. Mounted
 * once, in the admin shell. Screen readers hear the label through a polite
 * status region.
 */
export function GlobalLoader({ delayMs = LOADER_DELAY_MS }: { delayMs?: number }) {
  const { t } = useT();
  const busy = useBusy();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!busy.active) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [busy.active, delayMs]);

  const label = busy.label || t("shell.busy");
  return (
    <>
      <div className="jf-global-loader" data-active={shown} aria-hidden="true">
        <div className="jf-global-loader__bar" />
      </div>
      <div className="jf-global-loader__status" role="status" aria-live="polite" data-active={shown}>
        {shown ? (
          <>
            <span className="jf-global-loader__spinner" aria-hidden="true" />
            <span>{label}</span>
          </>
        ) : null}
      </div>
    </>
  );
}
