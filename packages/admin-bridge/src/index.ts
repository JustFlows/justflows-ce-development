// SPDX-License-Identifier: MIT

/**
 * `@justflows/admin-bridge`
 *
 * A plugin's admin app (`manifest.adminApp`) runs in a same-origin `<iframe>`
 * inside the Justflows admin shell. This is the whole contract between the two:
 * a small `postMessage` protocol, no shared framework, no host globals. Import
 * it from your admin build and never reach for `window.parent` directly.
 *
 * ```ts
 * import { createAdminBridge } from "@justflows/admin-bridge";
 *
 * const bridge = createAdminBridge();
 * bridge.onContext((ctx) => renderApp(ctx));   // locale, routePath, theme, …
 * bridge.onRoute((routePath) => router.go(routePath));
 * bridge.autoResize();                          // keep the iframe sized to content
 * bridge.ready();                               // ask the host for context
 * ```
 *
 * The frame is same-origin, so read the CSRF cookie yourself and call your
 * plugin's own `ctx.http` routes for data — nothing is proxied through core.
 */

const PLUGIN_SOURCE = "justflows-admin-plugin";
const HOST_SOURCE = "justflows-admin-host";

/** Everything the host tells the plugin about where it is running. */
export interface AdminContext {
  /** Admin UI locale, e.g. `"en"` or `"nl"`. */
  locale: string;
  /** Internal admin base path, e.g. `"/admin"` (may be customised by the site). */
  adminBase: string;
  /** The admin path the frame should show right now, e.g. `"/admin/forms/submissions"`. */
  routePath: string;
  /**
   * `"dark"` or `"light"`. The admin resolves its System choice before sending
   * it; older hosts sent `""` for System.
   */
  theme: string;
  /**
   * Locale code → catalog URL from the plugin manifest `adminApp.locales`.
   * Absent when the plugin did not declare locale files.
   */
  catalogs?: Record<string, string>;
  /**
   * Content row this frame is editing, when the host embeds the app inside the
   * content editor. Absent on a plugin's own admin screen.
   */
  contentId?: string;
  /** Translation group for that row. Defaults to `contentId` when omitted. */
  translationGroupId?: string;
  /**
   * Workspace this frame configures, when the host embeds the app as a
   * Platform → Workspace card (`workspacePanels`).
   */
  workspaceId?: string;
  /**
   * Editor menu section the host is showing, when this frame is embedded in
   * the content editor and has published sections with `reportSections`.
   */
  sectionId?: string;
  /**
   * Where the host shows the frame. `sidebar`: the narrow entry sidebar
   * beside the block canvas, where sections read best as collapsible rows
   * (see `accordionSection`). `card`: a card on the admin Home page
   * (`dashboardPanels`), where the host draws the card and its title, so the
   * app shows only its summary (see `homeCard`). Absent or `page` on a full
   * admin screen.
   */
  surface?: "page" | "sidebar" | "card";
}

/** One content-editor menu entry a plugin publishes for the row it is editing. */
export interface AdminEditorSection {
  id: string;
  label: string;
}

type ContextListener = (context: AdminContext) => void;
type RouteListener = (routePath: string) => void;
type SaveListener = (requestId: string) => void;
type SectionListener = (sectionId: string) => void;

export interface AdminBridge {
  /** Tell the host the app has mounted. The host replies by delivering `context`. */
  ready(): void;
  /** The most recent context the host delivered, or `null` before the first one. */
  context(): AdminContext | null;
  /** Subscribe to context (fires on the first delivery and on any later refresh). */
  onContext(listener: ContextListener): () => void;
  /**
   * Subscribe to host-driven navigation under the plugin's own path subtree —
   * the admin URL changed and the frame's router should follow without a reload.
   */
  onRoute(listener: RouteListener): () => void;
  /**
   * The host asked this frame to persist. Call `reportSaved` when the write
   * finishes. `requestId` pairs the reply with that request.
   */
  onSave(listener: SaveListener): () => void;
  /** Reply to `onSave`. `error` is a short message the host can show. */
  reportSaved(requestId: string, ok: boolean, error?: string): void;
  /** Tell the host the frame has unsaved edits. */
  reportDirty(dirty: boolean): void;
  /**
   * Publish content-editor menu entries. The host lists them as tabs and
   * tells the frame which one is selected via `onSection`. Pass
   * `{ inline: true }` when the frame shows every section itself (as
   * collapsible rows in the sidebar); the host then shows no tabs for them.
   */
  reportSections(sections: AdminEditorSection[], options?: { inline?: boolean }): void;
  /** The host selected one of the sections published with `reportSections`. */
  onSection(listener: SectionListener): () => void;
  /** Ask the host to navigate elsewhere (`/admin/…` path, or an absolute URL → new tab). */
  navigate(path: string): void;
  /**
   * Ask the host to give this frame the admin content area (`fill`) or return
   * it to the normal page (`default`). The sidebar and section tabs stay.
   */
  setLayout(mode: "default" | "fill"): void;
  /** Report the content height so the host can size the iframe. */
  reportHeight(pixels: number): void;
  /**
   * Show or hide this frame's card (a Home card). A Home card with
   * `placement: "top"` stays hidden until the app shows it. Hosts that
   * predate it ignore the message.
   */
  setVisible(visible: boolean): void;
  /**
   * Tell the admin that work the user waits on is running, such as an import
   * or a long save, or that it is over. The admin shows its global loader
   * (a bar along the top and `label`, or "Working…") for work that takes
   * longer than a moment. Each call replaces this frame's previous report;
   * the loader also stops when the frame reloads or closes. Hosts that
   * predate it ignore the message.
   */
  busy(busy: boolean, label?: string): void;
  /**
   * Report `busy` while `work` runs and end it however the work ends, with
   * work started elsewhere still counted. Returns what the work returns.
   *
   * ```ts
   * const result = await bridge.track(api("import", body), "Importing companies…");
   * ```
   */
  track<T>(work: Promise<T> | (() => Promise<T>), label?: string): Promise<T>;
  /**
   * Observe an element (default: the document element) and report its height to
   * the host whenever it changes. Returns a function that stops observing.
   */
  autoResize(element?: Element): () => void;
  /** Remove every listener and observer this bridge installed. */
  destroy(): void;
}

/**
 * The page's content height. The document element's `scrollHeight` is never
 * smaller than the frame itself, so a page that gets shorter (a long list, then
 * a short tab) would keep its old height and show empty space below. Its box
 * height and the body's `scrollHeight` follow the content both ways, margins
 * and overflowing popovers included.
 */
function currentHeight(element: Element): number {
  const rect = element.getBoundingClientRect();
  return Math.max(
    Math.ceil(rect.height),
    element === document.documentElement ? 0 : element.scrollHeight,
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime guard: `document.body` is null while a script in <head> runs
    document.body ? document.body.scrollHeight : 0,
  );
}

export function createAdminBridge(): AdminBridge {
  const origin = window.location.origin;
  const host = window.parent;
  /** Work started with `track` that has not ended, oldest first. */
  const tracked: { id: number; label: string }[] = [];
  let trackId = 0;
  let context: AdminContext | null = null;
  const contextListeners = new Set<ContextListener>();
  const routeListeners = new Set<RouteListener>();
  const saveListeners = new Set<SaveListener>();
  const sectionListeners = new Set<SectionListener>();
  let resizeObserver: ResizeObserver | null = null;
  let frame = 0;

  function post(message: Record<string, unknown>): void {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime guard: `host` is absent when the app is opened outside the admin
    if (host && host !== window) {
      host.postMessage({ source: PLUGIN_SOURCE, ...message }, origin);
    }
  }

  function reportBusy(busy: boolean, label: string): void {
    const text = label.trim().slice(0, 120);
    post(busy ? { type: "busy", busy: true, ...(text ? { label: text } : {}) } : { type: "busy", busy: false });
  }

  /** Busy while any tracked work runs, with the label of the newest that has one. */
  function reportTracked(): void {
    const labelled = [...tracked].reverse().find((item) => item.label);
    reportBusy(tracked.length > 0, labelled?.label ?? "");
  }

  function onMessage(event: MessageEvent): void {
    if (event.origin !== origin || event.source !== host) return;
    const data = event.data as {
      source?: string;
      type?: string;
      context?: unknown;
      routePath?: unknown;
      requestId?: unknown;
      sectionId?: unknown;
    };
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/prefer-optional-chain -- runtime guard: messages from other windows are not type-checked
    if (!data || data.source !== HOST_SOURCE) return;

    if (data.type === "context" && data.context && typeof data.context === "object") {
      context = data.context as AdminContext;
      for (const listener of contextListeners) listener(context);
    } else if (data.type === "save" && typeof data.requestId === "string") {
      for (const listener of saveListeners) listener(data.requestId);
    } else if (data.type === "route" && typeof data.routePath === "string") {
      const routePath = data.routePath;
      if (context) context = { ...context, routePath };
      for (const listener of routeListeners) listener(routePath);
    } else if (data.type === "section" && typeof data.sectionId === "string") {
      if (context) context = { ...context, sectionId: data.sectionId };
      for (const listener of sectionListeners) listener(data.sectionId);
    }
  }

  window.addEventListener("message", onMessage);

  return {
    ready() {
      post({ type: "ready" });
    },
    context() {
      return context;
    },
    onContext(listener) {
      contextListeners.add(listener);
      if (context) listener(context);
      return () => contextListeners.delete(listener);
    },
    onRoute(listener) {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
    onSave(listener) {
      saveListeners.add(listener);
      return () => saveListeners.delete(listener);
    },
    reportSaved(requestId, ok, error) {
      if (typeof requestId !== "string" || !requestId) return;
      post({
        type: "saved",
        requestId,
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare -- runtime guard: plain-JavaScript plugins can pass any value
        ok: ok === true,
        ...(typeof error === "string" && error ? { error } : {}),
      });
    },
    reportDirty(dirty) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare -- runtime guard: plain-JavaScript plugins can pass any value
      post({ type: "dirty", dirty: dirty === true });
    },
    reportSections(sections, options) {
      if (!Array.isArray(sections)) return;
      const clean = sections
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime guard: plain-JavaScript plugins can pass null entries
        .filter((section) => section && typeof section.id === "string" && typeof section.label === "string")
        .slice(0, 12)
        .map((section) => ({ id: section.id.slice(0, 40), label: section.label.slice(0, 60) }));
      post({ type: "sections", sections: clean, ...(options?.inline === true ? { inline: true } : {}) });
    },
    onSection(listener) {
      sectionListeners.add(listener);
      return () => sectionListeners.delete(listener);
    },
    navigate(path) {
      if (typeof path === "string" && path) post({ type: "navigate", path });
    },
    setLayout(mode) {
      post({ type: "layout", mode: mode === "fill" ? "fill" : "default" });
    },
    busy(busy, label) {
      tracked.length = 0;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare -- runtime guard: plain-JavaScript plugins can pass anything
      reportBusy(busy === true, typeof label === "string" ? label : "");
    },
    async track(work, label) {
      trackId += 1;
      const entry = { id: trackId, label: typeof label === "string" ? label : "" };
      tracked.push(entry);
      reportTracked();
      try {
        return await (typeof work === "function" ? work() : work);
      } finally {
        const at = tracked.findIndex((item) => item.id === entry.id);
        if (at >= 0) tracked.splice(at, 1);
        reportTracked();
      }
    },
    setVisible(visible) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare -- runtime guard: plain-JavaScript plugins can pass anything
      post({ type: "visibility", visible: visible === true });
    },
    reportHeight(pixels) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion -- runtime guard: plain-JavaScript plugins can pass a string
      const height = Number(pixels);
      if (Number.isFinite(height) && height > 0)
        post({ type: "resize", height: Math.ceil(height) });
    },
    autoResize(element = document.documentElement) {
      let generation = 0;
      const report = () => {
        const ticket = ++generation;
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (ticket !== generation) return;
          post({ type: "resize", height: currentHeight(element) });
        });
      };
      report();
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(report);
        resizeObserver.observe(element);
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime guard: `document.body` is null while a script in <head> runs
        if (document.body && document.body !== element) resizeObserver.observe(document.body);
      }
      window.addEventListener("load", report);
      return () => {
        generation += 1;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        resizeObserver?.disconnect();
        resizeObserver = null;
        window.removeEventListener("load", report);
      };
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      resizeObserver?.disconnect();
      resizeObserver = null;
      contextListeners.clear();
      routeListeners.clear();
      saveListeners.clear();
      sectionListeners.clear();
      if (frame) cancelAnimationFrame(frame);
    },
  };
}

export {
  ADMIN_DESIGN_TOKENS,
  accordionSection,
  applySurface,
  createAccordionMemory,
  homeCard,
  homeCardMessage,
  inSidebar,
  syncHostDesign,
  type AdminSurface,
  type HomeCardOptions,
} from "./design.js";

export { ADMIN_ICONS, icon, iconMarkup, isAdminIconName, lineIconFor, type AdminIconName } from "./icons.js";
export { applyAdminStyles, asCards, button, card, field, pageItems, pagination, pill, table, toast, type ButtonVariant, type PaginationLabels } from "./primitives.js";
