// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";

const {
  FRONTEND_CLIENT_HEADERS,
  SHOPPER_TOKEN_PREFIX,
  createShopperToken,
  forwardedShopperAgent,
  forwardedShopperIp,
  frontendAccountLink,
  frontendAccountUrl,
  frontendShopperLocale,
  forwardedShopperLocale,
  memberMailNames,
  normalizeFrontendAccountUrl,
  runWithFrontendLinks,
  shopperTokenExpiry,
  verifyShopperToken,
} = await import("../../../src/lib/auth/frontend-shoppers.js");
const { createSessionToken, getSession } = await import("../../../src/lib/auth/session.js");

const payload = { sid: "device-1", userId: "user-1", siteId: "site-1", role: "subscriber", email: "s@example.com", tv: 0 };

describe("shopper tokens", () => {
  it("carry the session and the frontend client that signed the shopper in", () => {
    const token = createShopperToken(payload, "key-1");
    expect(token.startsWith(SHOPPER_TOKEN_PREFIX)).toBe(true);
    expect(verifyShopperToken(token, "key-1")).toMatchObject({ ...payload, fc: "key-1" });
  });

  it("are refused with another key, without the prefix, or when tampered with", () => {
    const token = createShopperToken(payload, "key-1");
    expect(verifyShopperToken(token, "key-2")).toBeNull();
    expect(verifyShopperToken(token.slice(SHOPPER_TOKEN_PREFIX.length), "key-1")).toBeNull();
    expect(verifyShopperToken(`${token.slice(0, -2)}xx`, "key-1")).toBeNull();
    /** A browser session token is not a shopper token, even with the prefix added. */
    expect(verifyShopperToken(`${SHOPPER_TOKEN_PREFIX}${createSessionToken(payload)}`, "key-1")).toBeNull();
  });

  it("never count as a session cookie", () => {
    const token = createShopperToken(payload, "key-1").slice(SHOPPER_TOKEN_PREFIX.length);
    const req = { cookies: { jf_session: token } } as unknown as Parameters<typeof getSession>[0];
    expect(getSession(req)).toBeNull();
    const browser = { cookies: { jf_session: createSessionToken(payload) } } as unknown as Parameters<typeof getSession>[0];
    expect(getSession(browser)).toMatchObject({ userId: "user-1" });
  });

  it("last as long as a browser session", () => {
    expect(shopperTokenExpiry(0)).toBe(new Date(14 * 24 * 60 * 60 * 1000).toISOString());
  });
});

describe("forwarded shopper details", () => {
  it("accept only a real IP address", () => {
    expect(forwardedShopperIp(" 203.0.113.9 ")).toBe("203.0.113.9");
    expect(forwardedShopperIp("2001:db8::1")).toBe("2001:db8::1");
    expect(forwardedShopperIp("203.0.113.9, 10.0.0.1")).toBeNull();
    expect(forwardedShopperIp("localhost")).toBeNull();
    expect(forwardedShopperIp(undefined)).toBeNull();
  });

  it("keep a browser name to one line of at most 255 characters", () => {
    expect(forwardedShopperAgent("Browser\r\nInjected: yes")).toBe("Browser  Injected: yes");
    expect(forwardedShopperAgent("x".repeat(400))).toHaveLength(255);
    expect(forwardedShopperAgent("   ")).toBeNull();
    expect(forwardedShopperAgent(7)).toBeNull();
  });

  it("are all kept away from plugin code", () => {
    expect(FRONTEND_CLIENT_HEADERS).toEqual(["x-justflows-shopper", "x-justflows-shopper-ip", "x-justflows-shopper-agent", "x-justflows-shopper-locale"]);
  });
});

describe("the frontend's account page", () => {
  it("accepts https, and http only on a loopback host", () => {
    expect(normalizeFrontendAccountUrl(" https://shop.example/account ")).toBe("https://shop.example/account");
    expect(normalizeFrontendAccountUrl("http://localhost:3010/account")).toBe("http://localhost:3010/account");
    expect(normalizeFrontendAccountUrl("http://127.0.0.1/account")).toBe("http://127.0.0.1/account");
    for (const bad of ["http://shop.example/account", "https://u:p@shop.example/", "https://shop.example/#x", "ftp://shop.example/", "", 5, `https://shop.example/${"a".repeat(500)}`]) {
      expect(normalizeFrontendAccountUrl(bad)).toBeNull();
    }
  });

  it("is where links point only inside a frontend client's request, keeping its own query", async () => {
    expect(frontendAccountLink("sign-in")).toBeNull();
    const link = await runWithFrontendLinks("https://shop.example/account?lang=nl", async () => {
      await Promise.resolve();
      return frontendAccountLink("reset-password", "tok en");
    });
    expect(link).toBe("https://shop.example/account?lang=nl&action=reset-password&token=tok+en");
    expect(runWithFrontendLinks(null, () => frontendAccountLink("sign-in"))).toBeNull();
    expect(frontendAccountLink("sign-in")).toBeNull();
  });

  it("is known as a plain address only inside a frontend client's request", async () => {
    expect(frontendAccountUrl()).toBeNull();
    const url = await runWithFrontendLinks("https://shop.example/account", async () => {
      await Promise.resolve();
      return frontendAccountUrl();
    });
    expect(url).toBe("https://shop.example/account");
    expect(runWithFrontendLinks(null, () => frontendAccountUrl())).toBeNull();
  });
});

describe("the shopper's language (#417)", () => {
  it("takes a well-formed BCP 47 tag in canonical case, and nothing else", () => {
    expect(forwardedShopperLocale(" en-nl ")).toBe("en-NL");
    expect(forwardedShopperLocale("nl")).toBe("nl");
    expect(forwardedShopperLocale("zh-Hant-TW")).toBe("zh-Hant-TW");
    for (const bad of [undefined, 5, "", "e", "en_NL", "en-NL;q=1", "x".repeat(40), "<script>", "en--NL"]) {
      expect(forwardedShopperLocale(bad)).toBeNull();
    }
  });

  it("is known for the rest of the request and carried on account links", () => {
    expect(frontendShopperLocale()).toBeNull();
    runWithFrontendLinks("https://shop.example/account", () => {
      expect(frontendShopperLocale()).toBe("en-NL");
      const link = new URL(frontendAccountLink("confirm-email", "tok")!);
      expect(link.origin + link.pathname).toBe("https://shop.example/account");
      expect(Object.fromEntries(link.searchParams)).toEqual({ action: "confirm-email", token: "tok", locale: "en-NL" });
    }, "en-NL");
    runWithFrontendLinks("https://shop.example/account", () => {
      expect(frontendAccountLink("sign-in")).toBe("https://shop.example/account?action=sign-in");
    });
  });

  it("works without an account page: emails use the language, links stay on this site", () => {
    runWithFrontendLinks(null, () => {
      expect(frontendShopperLocale()).toBe("nl-NL");
      expect(frontendAccountUrl()).toBeNull();
      expect(frontendAccountLink("sign-in")).toBeNull();
    }, "nl-NL");
    expect(runWithFrontendLinks(null, () => frontendShopperLocale())).toBeNull();
  });
});

describe("memberMailNames (#417)", () => {
  it("leaves a frontend client's made-up username out of member emails", () => {
    expect(memberMailNames({ display_name: "shopper-0123abcd456789ef", username: "shopper-0123abcd456789ef" }, true)).toEqual({ displayName: "", username: "" });
    expect(memberMailNames({ display_name: " Sanne ", username: "shopper-1" }, true)).toEqual({ displayName: "Sanne", username: "" });
    expect(memberMailNames({ display_name: "", username: "shopper-1" }, true)).toEqual({ displayName: "", username: "" });
  });

  it("keeps the site's own behaviour: the name, else the username", () => {
    expect(memberMailNames({ display_name: "Sam", username: "sam" }, false)).toEqual({ displayName: "Sam", username: "sam" });
    expect(memberMailNames({ display_name: "", username: "sam" }, false)).toEqual({ displayName: "sam", username: "sam" });
    expect(memberMailNames({}, false)).toEqual({ displayName: "", username: "" });
  });
});
