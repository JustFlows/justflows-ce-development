import { describe, expect, it } from "vitest";
import { restrictionLinkShown } from "../../src/components/AdminShell";

describe("a restricted workspace's notice", () => {
  it("links to the restricting plugin's screen everywhere but on that screen", () => {
    const url = "/admin/plugins/justflows.kyc/verify";
    expect(restrictionLinkShown("/admin/content/page", url)).toBe(true);
    expect(restrictionLinkShown("/admin/plugins/justflows.kyc/verifyx", url)).toBe(true);
    expect(restrictionLinkShown(url, url)).toBe(false);
    expect(restrictionLinkShown(`${url}/documents`, url)).toBe(false);
  });
});
