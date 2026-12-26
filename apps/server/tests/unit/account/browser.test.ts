// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import ejs from "ejs";
import { resolve } from "node:path";

async function accountDom(workspaces: object[], sections: object[], answer: (url: string) => unknown = () => ({ meters: [] })) {
  const data = { workspaces, siteDomain: "example.com" };
  const html = await ejs.renderFile(resolve("src/views/account-sections.ejs"), {
    ...data, initialAccount: JSON.stringify(data), workspace: workspaces[0] ?? null,
    email: "owner@example.com", meters: [], sections,
  });
  document.body.innerHTML = `<button id="sign-out">Sign out</button><p id="account-message"></p>${html}<script id="initial-account" type="application/json">${JSON.stringify(data)}</script>`;
  const dom = { window };
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => ({ ok: true, status: 200, json: async () => answer(String(url)) }));
  vi.stubGlobal("fetch", fetch);
  vi.resetModules();
  const accountScript = "../../../public-scripts/src/account.ts";
  await import(accountScript);
  return { dom, fetch };
}

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("account browser enhancement", () => {
  it("does not make startup requests for an account without workspaces", async () => {
    const { dom, fetch } = await accountDom([], [{ id: "profile", title: "Profile", cards: [] }]);
    expect(fetch).not.toHaveBeenCalled();
    expect(dom.window.document.getElementById("sign-out")?.onclick).toBeTypeOf("function");

  });
  it("uses initial workspace data and fetches limits only after a selection change", async () => {
    const { dom, fetch } = await accountDom([{ id: "workspace", name: "Demo", status: "active", sites: [] }], [{ id: "workspaces", title: "Workspaces", cards: [] }]);
    expect(fetch).not.toHaveBeenCalled();
    const selector = dom.window.document.getElementById("workspace-select")!;
    selector.dispatchEvent(new dom.window.Event("change"));
    expect(fetch).toHaveBeenCalledWith("/api/account/workspaces/workspace/limits", expect.objectContaining({ credentials: "same-origin" }));
    await vi.waitFor(() => expect(dom.window.document.getElementById("resource-list")!.textContent).not.toContain("Loading"));

  });
  it("initializes actions independently when the workspace section is removed", async () => {
    const { dom, fetch } = await accountDom([{ id: "workspace", name: "Demo", status: "active", sites: [] }], [{ id: "example.account", title: "Example", cards: [{ title: "Plan", actions: [{ label: "Pause", endpoint: "/ext/example/account/plan/pause", confirm: "Pause?" }] }] }]);
    expect(fetch).not.toHaveBeenCalled();
    const confirm = vi.fn().mockReturnValue(false); vi.stubGlobal("confirm", confirm);
    (dom.window.document.querySelector("[data-account-action]") as HTMLButtonElement).click();
    expect(confirm).toHaveBeenCalledWith("Pause?"); expect(fetch).not.toHaveBeenCalled();

  });
  it("lists connected accounts and starts a link with the account page as the way back", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, search: "", pathname: "/account", hash: "" });
    const { dom, fetch } = await accountDom([], [{ id: "connected-accounts", title: "Connected accounts", cards: [] }], (url) => url.endsWith("/start")
      ? { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }
      : { providers: [{ id: "google", name: "Google", linked: null }, { id: "apple", name: "Apple", linked: { identityId: "i-1", email: "a@privaterelay.example", createdAt: "2026-12-22" } }] });
    const host = dom.window.document.querySelector("[data-jf-connected]")!;
    await vi.waitFor(() => expect(host.textContent).toContain("Connected as a@privaterelay.example"));
    expect(host.textContent).toContain("Not connected");
    const [connect, disconnect] = Array.from(host.querySelectorAll("button"));
    expect(connect!.textContent).toBe("Connect");
    expect(disconnect!.textContent).toBe("Disconnect");
    connect!.click();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1"));
    const start = fetch.mock.calls.find(([url]) => String(url).endsWith("/google/start"))!;
    expect(JSON.parse(String(start[1]!.body))).toEqual({ intent: "link", returnTo: "/account#connected-accounts" });
  });
});
