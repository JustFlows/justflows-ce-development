import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ApiKeysPage from "../../../../src/pages/admin/settings/ApiKeysPage";

vi.mock("../../../../src/i18n/I18nProvider", () => ({
  useT: () => ({ t: (key: string) => key }),
}));

let disabledFeatures: string[] = [];
vi.mock("../../../../src/components/SessionProvider", () => ({
  useFeatureEnabled: (key: string) => !disabledFeatures.includes(key),
}));

const calls: { url: string; method: string; body: unknown }[] = [];
let manageEnabled = false;
/** A frontend client key in the list, when a test adds one. */
let storefrontKey: Record<string, unknown> | null = null;

beforeEach(() => {
  calls.length = 0;
  manageEnabled = false;
  disabledFeatures = [];
  storefrontKey = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/api/api-keys") && method === "GET") {
        return new Response(
          JSON.stringify({
            keys: [
              {
                id: "k1",
                name: "CI",
                keyPrefix: "jfk_abcd1234",
                capabilities: ["content:read"],
                scope: {},
                allowedIps: [],
                allowedOrigins: [],
                rateLimitPerMin: null,
                expiresAt: null,
                revokedAt: null,
                lastUsedAt: null,
                requestCount: 5,
              },
              ...(storefrontKey ? [storefrontKey] : []),
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/capabilities")) {
        return new Response(
          JSON.stringify({ capabilities: ["content:read", "content:create", "media:read"] }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/api-keys/settings") && method === "GET") {
        return new Response(
          JSON.stringify({
            publicApiEnabled: false,
            publicApiMode: "off",
            publicApiAllowedIps: [],
            publicApiAllowedOrigins: [],
            publicApiTokenRateLimit: 600,
            enabled: manageEnabled,
            rateLimitPerMin: 120,
            allowedOrigins: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/ai/settings") && method === "GET") {
        return new Response(
          JSON.stringify({
            mcpEnabled: true,
            assistantEnabled: false,
            allowPrivateEndpoints: false,
            userDailyLimit: null,
            mcpRateLimit: null,
            mcpUrl: "http://localhost:3000/api/mcp",
            origin: "http://localhost:3000",
            publicHttps: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/oauth/grants")) {
        return new Response(
          JSON.stringify({
            grants: [
              {
                id: "g1",
                clientId: "jfc_x",
                clientName: "Claude",
                userId: "u1",
                userEmail: "a@example.com",
                userName: "Ada",
                capabilities: ["content:read"],
                userTools: false,
                createdAt: "2026-10-01T10:00:00.000Z",
                lastUsedAt: null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/api-keys/settings") && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, publicApiEnabled: body["publicApiMode"] !== "off" }), { status: 200 });
      }
      if (url.endsWith("/api/api-keys") && method === "POST") {
        return new Response(JSON.stringify({ key: "jfk_secret_shown_once", record: {} }), {
          status: 201,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
});

describe("ApiKeysPage", () => {
  it("lists existing keys with prefix and usage", async () => {
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    expect(screen.getByText("CI")).toBeInTheDocument();
    expect(screen.getByText(/jfk_abcd1234/)).toBeInTheDocument();
  });

  it("creates a scoped key and reveals the secret once", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });

    await user.type(screen.getByLabelText("apiKeys.name"), "Reader");
    await user.click(screen.getByText("apiKeys.chooseCapabilities"));
    await user.click(screen.getByRole("checkbox", { name: "content:read" }));
    await user.click(screen.getByRole("button", { name: "apiKeys.add" }));

    await waitFor(() => expect(screen.getByText("jfk_secret_shown_once")).toBeInTheDocument());
    const post = calls.find((c) => c.url.endsWith("/api/api-keys") && c.method === "POST");
    expect(post?.body).toMatchObject({ name: "Reader", capabilities: ["content:read"] });
  });

  it("creates a frontend client key: content:read only, from named server addresses", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });

    await user.type(screen.getByLabelText("apiKeys.name"), "Storefront");
    await user.click(screen.getByRole("checkbox", { name: "apiKeys.frontendShoppers" }));
    expect(screen.getByRole("alert")).toHaveTextContent("apiKeys.frontendShoppersNeeds");
    expect(screen.getByRole("button", { name: "apiKeys.add" })).toBeDisabled();

    await user.type(screen.getByLabelText("apiKeys.allowedIps"), "10.0.0.5");
    expect(screen.getByRole("button", { name: "apiKeys.add" })).toBeDisabled();
    await user.type(screen.getByLabelText("apiKeys.frontendAccountUrl"), "https://shop.example/account");
    await user.click(screen.getByRole("button", { name: "apiKeys.add" }));

    await waitFor(() => expect(screen.getByText("jfk_secret_shown_once")).toBeInTheDocument());
    const post = calls.find((c) => c.url.endsWith("/api/api-keys") && c.method === "POST");
    expect(post?.body).toMatchObject({
      name: "Storefront",
      capabilities: ["content:read"],
      allowedIps: ["10.0.0.5"],
      frontendShoppers: true,
      frontendAccountUrl: "https://shop.example/account",
    });
  });

  it("turns recognising staff on for a frontend client key only after confirming, and off at once", async () => {
    const user = userEvent.setup();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    storefrontKey = {
      id: "k2", name: "Storefront", keyPrefix: "jfk_store", capabilities: ["content:read"], scope: {}, allowedIps: ["10.0.0.5"],
      allowedOrigins: [], rateLimitPerMin: null, expiresAt: null, revokedAt: null, lastUsedAt: null, requestCount: 0,
      frontendShoppers: true, frontendAccountUrl: "https://shop.example/account", frontendStaff: false,
    };
    const patches = () => calls.filter((c) => c.method === "PATCH");
    render(<ApiKeysPage />);
    /** Only the frontend client has the button, not the other key. */
    const on = await screen.findByRole("button", { name: "apiKeys.frontendStaffOn" });
    await user.click(on);
    expect(confirm).toHaveBeenCalledWith("apiKeys.frontendStaffConfirm");
    expect(patches()).toHaveLength(0);

    confirm.mockReturnValue(true);
    storefrontKey = { ...storefrontKey, frontendStaff: true };
    await user.click(on);
    expect(patches()[0]).toMatchObject({ url: "/api/api-keys/k2", body: { frontendStaff: true } });
    expect(await screen.findByText("apiKeys.frontendStaffBadge")).toBeInTheDocument();

    confirm.mockClear();
    await user.click(screen.getByRole("button", { name: "apiKeys.frontendStaffOff" }));
    await waitFor(() => expect(patches()[1]?.body).toEqual({ frontendStaff: false }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not submit a frontend client key with more than content:read", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    await user.type(screen.getByLabelText("apiKeys.name"), "Storefront");
    await user.click(screen.getByRole("checkbox", { name: "apiKeys.frontendShoppers" }));
    await user.type(screen.getByLabelText("apiKeys.allowedIps"), "10.0.0.5");
    await user.type(screen.getByLabelText("apiKeys.frontendAccountUrl"), "https://shop.example/account");
    await user.click(screen.getByText("apiKeys.selectedCapabilities"));
    await user.click(screen.getByRole("checkbox", { name: "media:read" }));
    expect(screen.getByRole("button", { name: "apiKeys.add" })).toBeDisabled();
  });

  it("does not submit without a capability selected", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    await user.type(screen.getByLabelText("apiKeys.name"), "Empty");
    expect(screen.getByRole("button", { name: "apiKeys.add" })).toBeDisabled();
  });

  it("shows the MCP URL and warns about non-public HTTPS", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    expect(await screen.findByDisplayValue("http://localhost:3000/api/mcp")).toBeInTheDocument();
    expect(screen.getByText("ai.connect.httpsTitle")).toBeInTheDocument();
    expect(await screen.findByText("Claude")).toBeInTheDocument();
    // MCP needs the management API too: until it is on, no key can be made here.
    expect(screen.getByRole("button", { name: "ai.connect.createKey" })).toBeDisabled();
    expect(screen.getByText("ai.connect.needsManageApi")).toBeInTheDocument();
  });

  it("hides MCP setup and connected apps when the plan turns MCP off", async () => {
    disabledFeatures = ["feature.mcp"];
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    expect(screen.queryByText("ai.connect.mcpTitle")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ai.apps.revoke" })).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.includes("/api/ai/settings"))).toBe(false);
  });

  it("creates a preset key for the chosen client once MCP and the management API are on", async () => {
    manageEnabled = true;
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByDisplayValue("http://localhost:3000/api/mcp");
    await waitFor(() => expect(screen.getByRole("button", { name: "ai.connect.createKey" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "ai.connect.createKey" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/api-keys") && c.method === "POST")).toBe(true));
    const created = calls.find((c) => c.url.endsWith("/api/api-keys") && c.method === "POST")!.body as {
      name: string;
      capabilities: string[];
    };
    // Content editor preset, limited to what this admin can grant.
    expect(created.capabilities).toEqual(["content:read", "content:create", "media:read"]);
    expect(created.name).toMatch(/^Cursor/);
  });

  it("revokes a connected app", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("confirm", () => true);
    render(<ApiKeysPage />);
    await screen.findByText("Claude");
    await user.click(screen.getByRole("button", { name: "ai.apps.revoke" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/oauth/grants/g1") && c.method === "DELETE")).toBe(true));
  });

  it("restricts the public API to read tokens from listed addresses (justflows-ce#406)", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    expect(screen.getByText(/apiKeys.publicApiModeOffHint/)).toBeInTheDocument();
    expect(screen.queryByLabelText("apiKeys.publicApiAllowedIps")).toBeNull();
    expect(screen.queryByLabelText("apiKeys.publicApiAllowedOrigins")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "apiKeys.publicApiModeRestricted" }));
    expect(screen.getByText(/apiKeys.publicApiModeRestrictedHint/)).toBeInTheDocument();
    expect(screen.getByText("apiKeys.publicApiToken")).toBeInTheDocument();
    await user.type(screen.getByLabelText("apiKeys.publicApiAllowedIps"), "198.51.100.0/24, 2001:db8::/32,");
    await user.type(screen.getByLabelText("apiKeys.publicApiAllowedOrigins"), "https://shop.example.com");
    await user.click(screen.getByRole("button", { name: "apiKeys.saveSettings" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/api/api-keys/settings") && call.method === "PUT")).toBe(true));
    const saved = calls.find((call) => call.url.endsWith("/api/api-keys/settings") && call.method === "PUT")!.body as Record<string, unknown>;
    expect(saved).toMatchObject({
      publicApiMode: "restricted",
      publicApiAllowedIps: ["198.51.100.0/24", "2001:db8::/32"],
      publicApiAllowedOrigins: ["https://shop.example.com"],
      publicApiTokenRateLimit: 600,
    });
    expect(saved).not.toHaveProperty("publicApiEnabled");
    await waitFor(() => expect(screen.getByLabelText("apiKeys.publicApiAllowedIps")).toHaveValue("198.51.100.0/24, 2001:db8::/32"));
  });

  it("shows only the origin list when the public API is public", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPage />);
    await screen.findByRole("heading", { name: "apiKeys.title" });
    await user.click(screen.getByRole("radio", { name: "apiKeys.publicApiModePublic" }));
    expect(screen.getByText(/apiKeys.publicApiModePublicHint/)).toBeInTheDocument();
    expect(screen.getByLabelText("apiKeys.publicApiAllowedOrigins")).toBeInTheDocument();
    expect(screen.queryByLabelText("apiKeys.publicApiAllowedIps")).toBeNull();
  });
});

