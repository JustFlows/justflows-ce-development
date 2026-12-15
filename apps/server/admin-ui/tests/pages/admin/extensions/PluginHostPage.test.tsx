import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { setAdminSsrPayload } from "../../../../src/ssr-data";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../../src/i18n/I18nProvider";
import { PluginMenuProvider } from "@components/PluginMenuProvider";
import { SessionProvider } from "@components/SessionProvider";
import PluginHostPage from "../../../../src/pages/admin/extensions/PluginHostPage";

/**
 * PluginMenuProvider only fetches the admin menu once SessionProvider
 * resolves a real session — wrap every test's own fetch mock so
 * `/api/auth/me` resolves to one, instead of falling through to that mock's
 * generic `{}` fallback (which is a valid 200 but not a valid SessionInfo,
 * and would leave the menu fetch — and every assertion below — never firing).
 */
function withSession(
  handler: (path: string) => Promise<Response>,
): (input: RequestInfo | URL) => Promise<Response> {
  return (input) => {
    const path = String(input);
    if (path.includes("/api/auth/me")) {
      return jsonResponse({ id: "u1", email: "admin@example.com", role: "administrator" });
    }
    return handler(path);
  };
}

const shopMenu = [
  {
    pluginId: "justflows.store",
    id: "shop",
    label: "Store",
    labelKey: "nav.shop",
    path: "/admin/plugins/justflows.store",
    icon: "🛍",
    domain: "commerce",
    end: true,
    setupPath: "/admin/plugins/justflows.store",
  },
  {
    pluginId: "justflows.store",
    id: "products",
    label: "Products",
    labelKey: "nav.shopProducts",
    path: "/admin/plugins/justflows.store/products",
    icon: "📦",
    domain: "commerce",
    setupPath: "/admin/plugins/justflows.store",
    contentType: "product",
  },
  {
    pluginId: "justflows.store",
    id: "orders",
    label: "Orders",
    labelKey: "nav.shopOrders",
    path: "/admin/plugins/justflows.store/orders",
    icon: "🧾",
    domain: "commerce",
    setupPath: "/admin/plugins/justflows.store",
  },
];

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => body,
  } as unknown as Response);
}

function renderHost(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <SessionProvider>
          <PluginMenuProvider>
            <PluginHostPage />
          </PluginMenuProvider>
        </SessionProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe("PluginHostPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setAdminSsrPayload(null);
  });

  it.each(["payments", "payments/settings", "payments/settings/mollie", "shipping"])(
    "delivers context to an already-loaded SSR frame on %s without ready or load events",
    async (page) => {
      const path = `/admin/plugins/justflows.store/${page}`;
      const section = page.split("/")[0];
      const catalogs = { en: "/ext/justflows.store/admin/locales/en.json", nl: "/ext/justflows.store/admin/locales/nl.json" };
      const items = [{ ...shopMenu[2], id: section, path: `/admin/plugins/justflows.store/${section}`,
        adminAppUrl: `/ext/justflows.store/admin/${section}.html`, adminCatalogs: catalogs }];
      setAdminSsrPayload({ url: path, locale: "nl", adminBasePath: "/admin", responses: {
        "/api/plugins/admin-menu": { status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ items }) },
        "/api/auth/me": { status: 200, statusText: "OK", headers: {}, body: JSON.stringify({ id: "u1", email: "admin@example.com", role: "administrator" }) },
      } });
      vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
      const ui = <MemoryRouter initialEntries={[path]}><I18nProvider><SessionProvider><PluginMenuProvider>
        <PluginHostPage />
      </PluginMenuProvider></SessionProvider></I18nProvider></MemoryRouter>;
      const container = document.createElement("div");
      document.body.append(container);
      container.innerHTML = renderToString(ui);
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      render(ui, { container, hydrate: true });
      await waitFor(() => expect(post).toHaveBeenCalledWith({
        source: "justflows-admin-host", type: "context",
        context: { locale: "nl", adminBase: "/admin", routePath: path, theme: "light", catalogs },
      }, window.location.origin));
      expect(container.querySelector("iframe")).toBe(frame);
    },
  );

  it("renders the plugin page declared on the admin menu", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({
              items: [
                {
                  pluginId: "acme.reports",
                  id: "reports",
                  label: "Reports",
                  path: "/admin/reports",
                  icon: "🛍",
                  domain: "extensions",
                },
              ],
            });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/reports");

    expect(await screen.findByRole("heading", { name: "Reports" })).toBeInTheDocument();
    expect(screen.getByText("acme.reports")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/admin/plugins/acme.reports/settings",
    );
    expect(await screen.findByText("This plugin is active")).toBeInTheDocument();
  });

  it("does not link to an empty Settings page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({
              items: [
                {
                  pluginId: "acme.reports",
                  id: "reports",
                  label: "Reports",
                  path: "/admin/reports",
                  icon: "🛍",
                  domain: "extensions",
                  hasSettings: false,
                },
              ],
            });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/reports");

    expect(await screen.findByRole("heading", { name: "Reports" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("renders a first-run setup wizard from GET /ext/{id}/setup", async () => {
    const fetchMock = vi.fn(
      withSession((path) => {
        if (path.includes("/api/plugins/admin-menu")) {
          return jsonResponse({ items: shopMenu });
        }
        if (path.includes("/ext/justflows.store/setup")) {
          return jsonResponse({
            kind: "setup",
            complete: false,
            title: "Commerce database",
            description: "Choose a topology.",
            step: 1,
            steps: [
              { id: "welcome", label: "Welcome" },
              { id: "topology", label: "Database" },
              { id: "probe", label: "Health check" },
            ],
            fields: [
              {
                name: "topology",
                label: "Storage topology",
                type: "select",
                options: [
                  { value: "shared", label: "Use the current Justflows database" },
                  { value: "separate", label: "Use a separate commerce database" },
                ],
              },
            ],
            values: { topology: "shared" },
            envManaged: false,
            passwordConfigured: false,
            readOnly: false,
            canContinue: true,
            canFinish: false,
          });
        }
        return jsonResponse({});
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store");

    expect(await screen.findByRole("heading", { name: "Commerce database" })).toBeInTheDocument();
    expect(screen.getByLabelText("Storage topology")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    expect(screen.queryByText("This plugin is active")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
  });

  it("does not mount the setup wizard on a nested shop page", async () => {
    const fetchMock = vi.fn(
      withSession((path) => {
        if (path.includes("/api/plugins/admin-menu")) {
          return jsonResponse({ items: shopMenu });
        }
        if (path.includes("/api/content-types")) {
          return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
        }
        if (path.includes("/api/content?")) {
          return jsonResponse({
            items: [
              {
                id: "prod-1",
                type: "product",
                title: "Canvas tote",
                slug: "canvas-tote",
                locale: "en-US",
                status: "published",
                updatedAt: "2026-08-28T00:00:00.000Z",
              },
              {
                id: "prod-2",
                type: "product",
                title: "Draft mug",
                slug: "draft-mug",
                locale: "nl-NL",
                status: "draft",
                updatedAt: "2026-08-27T00:00:00.000Z",
              },
            ],
          });
        }
        return jsonResponse({});
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store/products");

    expect(await screen.findByRole("heading", { name: "Products" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Canvas tote" })).toHaveAttribute(
      "href",
      "/admin/content/prod-1",
    );
    expect(screen.getByText("Draft mug")).toBeInTheDocument();
    expect(screen.getByText("en-US")).toBeInTheDocument();
    expect(screen.getByText("nl-NL")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New product" })).toHaveAttribute(
      "href",
      "/admin/content/new?type=product",
    );
    expect(screen.queryByText("Commerce database")).not.toBeInTheDocument();
    expect(screen.queryByText(/Products will appear here/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Import" })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/setup"))).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) => String(input) === "/api/content?page=1&pageSize=50&group=1&type=product"),
    ).toBe(true);
  });

  it("lists what the server groups: one row per translation group", async () => {
    const fetchMock = vi.fn(
      withSession((path) => {
        if (path.includes("/api/plugins/admin-menu")) return jsonResponse({ items: shopMenu });
        if (path.includes("/api/content-types")) {
          return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
        }
        if (path.includes("/api/content?")) {
          /** `group=1`: the server already picked the default-language entry of each group. */
          return jsonResponse({
            items: [
              {
                id: "prod-en",
                type: "product",
                title: "Kids raincoat",
                slug: "kids-raincoat",
                locale: "en-US",
                translationGroupId: "prod-en",
                status: "published",
                updatedAt: "2026-09-24T00:00:00.000Z",
              },
              {
                id: "prod-only-nl",
                type: "product",
                title: "Alleen Nederlands",
                slug: "alleen-nederlands",
                locale: "nl-NL",
                translationGroupId: "prod-only-nl",
                status: "draft",
                updatedAt: "2026-09-23T00:00:00.000Z",
              },
            ],
            total: 2,
            page: 1,
            pageSize: 50,
          });
        }
        return jsonResponse({});
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store/products");

    expect(await screen.findByRole("link", { name: "Kids raincoat" })).toHaveAttribute(
      "href",
      "/admin/content/prod-en",
    );
    expect(screen.getAllByText("/kids-raincoat")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Alleen Nederlands" })).toHaveAttribute(
      "href",
      "/admin/content/prod-only-nl",
    );
    const contentCalls = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes("/api/content?"));
    expect(contentCalls.every((url) => url.includes("group=1"))).toBe(true);
    /** The server picks the default language; the page no longer reads the language list. */
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/languages/active"))).toBe(false);
  });

  it("links the product list to a separate import page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({
              items: [
                ...shopMenu,
                {
                  pluginId: "justflows.store",
                  id: "import",
                  label: "Import",
                  path: "/admin/plugins/justflows.store/products/import",
                  icon: "📥",
                  domain: "commerce",
                  listed: false,
                  adminAppUrl: "/ext/justflows.store/admin/products.html",
                },
              ],
            });
          }
          if (path.includes("/api/content-types")) {
            return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
          }
          if (path.includes("/api/content?")) return jsonResponse({ items: [] });
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/plugins/justflows.store/products");

    expect(await screen.findByRole("link", { name: "Import" })).toHaveAttribute(
      "href",
      "/admin/plugins/justflows.store/products/import",
    );
    expect(screen.queryByTitle("Import products")).not.toBeInTheDocument();
    expect(await screen.findByText("No Products yet")).toBeInTheDocument();
  });

  it("moves the selected products to trash together", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const fetchMock = vi.fn(
      withSession((path) => {
        if (path.includes("/api/plugins/admin-menu")) return jsonResponse({ items: shopMenu });
        if (path.includes("/api/content-types")) {
          return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
        }
        if (path.includes("/api/content/prod-1") || path.includes("/api/content/prod-2")) {
          return jsonResponse({ ok: true });
        }
        if (path.includes("/api/content?")) {
          return jsonResponse({
            items: [
              {
                id: "prod-1",
                type: "product",
                title: "Canvas tote",
                slug: "canvas-tote",
                locale: "en-US",
                status: "published",
                updatedAt: "2026-08-28T00:00:00.000Z",
              },
              {
                id: "prod-2",
                type: "product",
                title: "Draft mug",
                slug: "draft-mug",
                locale: "nl-NL",
                status: "draft",
                updatedAt: "2026-08-27T00:00:00.000Z",
              },
            ],
          });
        }
        return jsonResponse({});
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store/products");

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2" }));

    expect(confirm).toHaveBeenCalled();
    await waitFor(() => {
      const deleted = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE").map(([input]) => String(input));
      expect(deleted.some((url) => url.includes("/api/content/prod-1"))).toBe(true);
      expect(deleted.some((url) => url.includes("/api/content/prod-2"))).toBe(true);
    });
    confirm.mockRestore();
  });

  it("keeps trashing after a refused entry and shows the plugin's reason", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const trashed = new Set<string>();
    const reason = "This product has active subscriptions. Cancel them before deleting it.";
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.includes("/api/auth/me")) return jsonResponse({ id: "u1", email: "admin@example.com", role: "administrator" });
      if (path.includes("/api/plugins/admin-menu")) return jsonResponse({ items: shopMenu });
      if (path.includes("/api/content-types")) return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
      if (init?.method === "DELETE") {
        if (path.includes("/api/content/prod-1")) {
          return Promise.resolve({ ok: false, status: 403, statusText: "Forbidden", json: async () => ({ error: reason }) } as unknown as Response);
        }
        trashed.add("prod-2");
        return jsonResponse({ ok: true });
      }
      if (path.includes("/api/content?")) {
        const rows = [
          { id: "prod-1", type: "product", title: "Basic", slug: "basic", locale: "en-US", status: "published" },
          { id: "prod-2", type: "product", title: "Draft mug", slug: "draft-mug", locale: "en-US", status: "draft" },
        ].filter((row) => !trashed.has(row.id));
        return jsonResponse({ items: rows });
      }
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store/products");

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Some entries were not moved to trash");
    expect(alert.textContent).toContain(`Basic: ${reason}`);
    expect(trashed.has("prod-2")).toBe(true);
    await waitFor(() => expect(screen.queryByText("Draft mug")).toBeNull());
    expect(screen.getByRole("link", { name: "Basic" })).toBeTruthy();
    expect(screen.queryByText("Could not load Products.")).toBeNull();
    confirm.mockRestore();
  });

  it("hands the selected products to the plugin bulk edit page", async () => {
    sessionStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({
              items: [
                ...shopMenu,
                {
                  pluginId: "justflows.store",
                  id: "plugins-justflows-shop-products-bulk-edit",
                  label: "Bulk edit products",
                  path: "/admin/plugins/justflows.store/products/bulk-edit",
                  icon: "📦",
                  domain: "commerce",
                  listed: false,
                  adminAppUrl: "/ext/justflows.store/admin/bulk-edit.html",
                },
              ],
            });
          }
          if (path.includes("/api/content-types")) {
            return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
          }
          if (path.includes("/api/content?")) {
            return jsonResponse({
              items: [
                {
                  id: "prod-1",
                  type: "product",
                  title: "Canvas tote",
                  slug: "canvas-tote",
                  locale: "en-US",
                  translationGroupId: "group-1",
                  status: "published",
                  updatedAt: "2026-08-28T00:00:00.000Z",
                },
              ],
            });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/plugins/justflows.store/products");

    expect(screen.queryByRole("button", { name: "Bulk edit 1" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Canvas tote" }));
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit 1" }));

    expect(JSON.parse(sessionStorage.getItem("jf.admin.bulkSelection") ?? "null")).toEqual({
      type: "product",
      items: [{ id: "prod-1", translationGroupId: "group-1", title: "Canvas tote" }],
    });
    expect(await screen.findByTitle("Bulk edit products")).toHaveAttribute(
      "src",
      "/ext/justflows.store/admin/bulk-edit.html",
    );
  });

  it("numbers the product pages with the total and asks the server for each page", async () => {
    const fetchMock = vi.fn(
      withSession((path) => {
        if (path.includes("/api/plugins/admin-menu")) {
          return jsonResponse({ items: shopMenu });
        }
        if (path.includes("/api/content-types")) {
          return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
        }
        if (path.includes("/api/content?")) {
          const page = Number(new URL(path, "http://admin.test").searchParams.get("page"));
          return jsonResponse({
            items: [
              {
                id: `prod-${page}`,
                type: "product",
                title: `Product on page ${page}`,
                slug: `p${page}`,
                locale: "en-US",
                status: "published",
                updatedAt: "2026-08-28T00:00:00.000Z",
              },
            ],
            total: 120,
            page,
            pageSize: 50,
          });
        }
        return jsonResponse({});
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHost("/admin/plugins/justflows.store/products");

    expect(await screen.findByRole("link", { name: "Product on page 1" })).toBeInTheDocument();
    expect(screen.getByText("1–50 of 120")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
    expect(await screen.findByRole("link", { name: "Product on page 2" })).toBeInTheDocument();
    expect(screen.getByText("51–100 of 120")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("page=2&pageSize=50&group=1&type=product"))).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("cursor="))).toBe(false);
  });

  it("shows an empty catalog when there are no product entries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({ items: shopMenu });
          }
          if (path.includes("/api/content-types")) {
            return jsonResponse({ types: [{ slug: "product", label: "Product" }] });
          }
          if (path.includes("/api/content?")) {
            return jsonResponse({ items: [] });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/plugins/justflows.store/products");

    expect(await screen.findByText("No Products yet")).toBeInTheDocument();
    expect(screen.getByText("Create the first product to get started.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New product" })).toHaveAttribute(
      "href",
      "/admin/content/new?type=product",
    );
  });

  it("keeps a placeholder on nested pages that do not list a content type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({ items: shopMenu });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/plugins/justflows.store/orders");

    expect(await screen.findByRole("heading", { name: "Orders" })).toBeInTheDocument();
    expect(screen.getByText(/Orders will appear here/)).toBeInTheDocument();
  });

  it("shows shop landing tiles after setup is complete", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        withSession((path) => {
          if (path.includes("/api/plugins/admin-menu")) {
            return jsonResponse({ items: shopMenu });
          }
          if (path.includes("/ext/justflows.store/setup")) {
            return jsonResponse({
              kind: "setup",
              complete: true,
              title: "Store settings",
              description: "Using the current Justflows database.",
              step: 5,
              steps: [
                { id: "welcome", label: "Welcome" },
                { id: "review", label: "Review" },
              ],
              fields: [
                { name: "storeName", label: "Store name", type: "text" },
                { name: "address", label: "Business address", type: "text" },
                { name: "sandbox", label: "Sandbox / test mode", type: "checkbox" },
              ],
              values: { storeName: "JS store", address: "Keizersgracht 1", sandbox: false },
              envManaged: false,
              passwordConfigured: false,
              readOnly: false,
              canContinue: false,
              canFinish: false,
            });
          }
          return jsonResponse({});
        }),
      ),
    );

    renderHost("/admin/plugins/justflows.store");

    expect(await screen.findByRole("link", { name: "Products" })).toHaveAttribute(
      "href",
      "/admin/plugins/justflows.store/products",
    );
    expect(screen.getByRole("heading", { name: "Store" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/admin/plugins/justflows.store/settings",
    );
    expect(screen.queryByRole("heading", { name: "Store settings" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Store name")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Setup steps")).not.toBeInTheDocument();
  });
});
