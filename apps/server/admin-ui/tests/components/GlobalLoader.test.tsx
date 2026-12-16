import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PluginPanelFrame from "../../src/components/PluginPanelFrame";
import { GlobalLoader, LOADER_DELAY_MS } from "../../src/components/ui/GlobalLoader";
import { I18nProvider } from "../../src/i18n/I18nProvider";
import { busyState, resetBusy, startBusy } from "../../src/lib/busy";

function renderLoader() {
  return render(
    <I18nProvider>
      <GlobalLoader />
    </I18nProvider>,
  );
}

/** The global loader's status line (the frame has a loading status of its own). */
function loaderStatus(container: HTMLElement) {
  return container.querySelector(".jf-global-loader__status") as HTMLElement;
}

describe("busy store", () => {
  afterEach(() => resetBusy());

  it("is busy while any work runs, with the newest label", () => {
    const first = startBusy("Importing companies…");
    const second = startBusy();
    expect(busyState()).toEqual({ active: true, label: "Importing companies…" });
    const third = startBusy("Saving…");
    expect(busyState().label).toBe("Saving…");
    third();
    first();
    expect(busyState()).toEqual({ active: true, label: "" });
    second();
    second();
    expect(busyState()).toEqual({ active: false, label: "" });
  });
});

describe("GlobalLoader", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response)));
  });
  afterEach(() => {
    resetBusy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows only for work that takes longer than a moment, with its label", () => {
    const { container } = renderLoader();
    let done = () => {};
    act(() => {
      done = startBusy("Importing companies…");
    });
    expect(loaderStatus(container)).toHaveTextContent("");
    act(() => {
      vi.advanceTimersByTime(LOADER_DELAY_MS);
    });
    expect(loaderStatus(container)).toHaveTextContent("Importing companies…");
    expect(container.querySelector(".jf-global-loader")?.getAttribute("data-active")).toBe("true");
    act(() => done());
    expect(loaderStatus(container)).toHaveTextContent("");
  });

  it("never flashes for quick work, and says Working… without a label", () => {
    const { container } = renderLoader();
    let done = () => {};
    act(() => {
      done = startBusy();
    });
    act(() => {
      vi.advanceTimersByTime(LOADER_DELAY_MS - 50);
    });
    act(() => done());
    act(() => {
      vi.advanceTimersByTime(LOADER_DELAY_MS);
    });
    expect(loaderStatus(container)).toHaveTextContent("");
    act(() => {
      startBusy();
    });
    act(() => {
      vi.advanceTimersByTime(LOADER_DELAY_MS);
    });
    expect(loaderStatus(container)).toHaveTextContent("Working…");
  });

  it("follows a plugin frame's busy reports and ends them when the frame goes away", () => {
    const view = render(
      <MemoryRouter>
        <I18nProvider>
          <PluginPanelFrame pluginId="justflows.customers" app="home" target={{}} title="Customers" surface="card" />
        </I18nProvider>
      </MemoryRouter>,
    );
    const frame = view.container.querySelector("iframe")!;
    const send = (data: Record<string, unknown>) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data: { source: "justflows-admin-plugin", ...data }, origin: window.location.origin, source: frame.contentWindow }));
      });
    send({ type: "busy", busy: true, label: "Checking the file…" });
    expect(busyState()).toEqual({ active: true, label: "Checking the file…" });
    send({ type: "busy", busy: true, label: "Importing…" });
    expect(busyState()).toEqual({ active: true, label: "Importing…" });
    send({ type: "busy", busy: false });
    expect(busyState().active).toBe(false);
    send({ type: "busy", busy: true, label: "Importing…" });
    view.unmount();
    expect(busyState().active).toBe(false);
  });

  it("ignores busy reports from other windows", () => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { source: "justflows-admin-plugin", type: "busy", busy: true }, origin: window.location.origin }));
    });
    expect(busyState().active).toBe(false);
  });
});
