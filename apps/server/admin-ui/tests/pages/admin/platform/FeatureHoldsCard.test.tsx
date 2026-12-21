import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../../src/i18n/I18nProvider", () => ({ useT: () => ({ t: (key: string) => key, locale: "en" }) }));
import FeatureHoldsCard from "../../../../src/pages/admin/platform/FeatureHoldsCard";

afterEach(() => vi.unstubAllGlobals());

describe("FeatureHoldsCard (#408)", () => {
  it("lists each held feature with the plugin that set it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      holds: [{ tenantId: "ws-a", feature: "feature.publicTheme", label: "Public website", pluginId: "justflows.marketplace", reason: "Sells through the marketplace", createdAt: "2026-12-21T10:00:00.000Z" }],
    }))));
    render(<FeatureHoldsCard workspaceId="ws-a" />);
    await waitFor(() => expect(screen.getByText("Public website")).toBeTruthy());
    expect(screen.getByText("feature.publicTheme")).toBeTruthy();
    expect(screen.getByText("justflows.marketplace")).toBeTruthy();
    expect(screen.getByText("Sells through the marketplace")).toBeTruthy();
  });

  it("says when nothing is held", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ holds: [] }))));
    render(<FeatureHoldsCard workspaceId="ws-a" />);
    await waitFor(() => expect(screen.getByText("platform.featureHolds.none")).toBeTruthy());
  });
});
