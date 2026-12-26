// SPDX-License-Identifier: MIT

import {
  conditionalMediationAvailable,
  conditionalRequest,
  getPasskey,
  isCancelled,
  passkeysSupported,
  type CredentialJson,
  type RequestOptionsJson,
} from "../../admin-ui/src/lib/webauthn";

/**
 * The member auth forms rendered by lib/auth/auth-render.ts: sign in, create
 * account, forgot password and reset password. Site surface only — these never
 * send `adminPath`, so the API treats them as the members' pages.
 */
(() => {
  const found = document.querySelector<HTMLFormElement>("form[data-jf-auth]");
  if (!found) return;
  const form: HTMLFormElement = found;
  const kind = form.dataset.jfAuth;
  const message = form.querySelector<HTMLElement>(".jf-auth-form__message")!;
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
  const value = (name: string) => input(name)?.value ?? "";

  /**
   * The registration form posts JSON, so it reads the solved CAPTCHA itself.
   * Checkbox providers write their token into a named field; reCAPTCHA v3
   * mints one for the action on the form.
   */
  async function captchaToken(): Promise<string> {
    const provider = form.dataset.jfCaptcha;
    if (!provider) return "";
    if (provider === "recaptcha-v3") {
      const siteKey = form.dataset.sitekey ?? "";
      const action = form.dataset.action ?? "";
      const grecaptcha = (window as Window & {
        grecaptcha?: {
          ready(callback: () => void): void;
          execute(key: string, options: { action: string }): Promise<string>;
        };
      }).grecaptcha;
      if (!siteKey || !action || !grecaptcha) return "";
      return new Promise((resolve) => {
        try {
          grecaptcha.ready(() => {
            grecaptcha.execute(siteKey, { action }).then((token) => resolve(token || "")).catch(() => resolve(""));
          });
        } catch {
          resolve("");
        }
      });
    }
    const field = form.dataset.captchaField;
    if (!field) return "";
    const el = form.elements.namedItem(field);
    return el && "value" in el ? String(el.value) : "";
  }

  const readCsrf = () => {
    const match = document.cookie.match(/(?:^|; )jf_csrf=([^;]*)/);
    return match ? decodeURIComponent(match[1]!) : "";
  };
  const show = (text: string, tone: "error" | "success" = "error") => {
    message.textContent = text;
    message.dataset.tone = tone;
    message.hidden = !text;
  };
  /** Same-origin paths only: `//host` and `/\host` would leave the site. */
  const safePath = (target: unknown, fallback: string) =>
    typeof target === "string" && target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\")
      ? target : fallback;

  async function post(url: string, body: Record<string, unknown>) {
    if (!readCsrf()) await fetch("/api/auth/csrf", { credentials: "same-origin" });
    const res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-csrf-token": readCsrf() },
      body: JSON.stringify(body),
    });
    let data: Record<string, unknown> = {};
    try { data = await res.json(); } catch { /* Answered by the caller. */ }
    return { ok: res.ok, data };
  }

  // The reset token is read once and removed from the address bar, so it is not
  // left in history, bookmarks or a screenshot.
  let token = "";
  if (kind === "reset-password") {
    const params = new URLSearchParams(window.location.search);
    token = params.get("token") ?? "";
    if (params.has("token")) window.history.replaceState(null, "", window.location.pathname);
    const invalid = () => {
      show("This reset link is invalid or has expired. Request a new one from the “Forgot your password?” page.");
      form.querySelectorAll("input, button").forEach((el) => { (el as HTMLInputElement).disabled = true; });
    };
    if (!token) invalid();
    else void post("/api/auth/password/reset/verify", { token }).then(({ data }) => { if (data.valid !== true) invalid(); }).catch(invalid);
  }

  /**
   * A confirm link from the registration email (#413) opens the sign-in page
   * with `confirm`. The token is sent from here, never by opening the link, so
   * a mail scanner confirms nothing, and it is removed from the address bar.
   */
  if (kind === "login") {
    const params = new URLSearchParams(window.location.search);
    const confirmToken = params.get("confirm");
    if (confirmToken !== null) {
      params.delete("confirm");
      const rest = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
      void post("/api/auth/email/confirm", { token: confirmToken })
        .then(({ ok, data }) => show(
          ok ? "Your email address is confirmed. You can sign in now." : typeof data.error === "string" ? data.error : "This confirmation link is invalid or has expired. Sign in to get a new one.",
          ok ? "success" : "error",
        ))
        .catch(() => show("Something went wrong. Please try again."));
    }
  }

  /** Offered when sign-in was refused because the email is not confirmed yet. */
  function offerResend(): void {
    if (form.querySelector("[data-jf-auth-resend]")) return;
    const resend = document.createElement("button");
    resend.type = "button";
    resend.className = "jf-auth-form__alt";
    resend.dataset.jfAuthResend = "";
    resend.textContent = "Send the link again";
    resend.addEventListener("click", () => {
      resend.disabled = true;
      void post("/api/auth/email/confirm/resend", { email: value("email") })
        .then(({ ok, data }) => show(
          ok ? "If that account still needs confirming, a new link is on its way. Check your inbox." : typeof data.error === "string" ? data.error : "Something went wrong. Please try again.",
          ok ? "success" : "error",
        ))
        .catch(() => show("Something went wrong. Please try again."))
        .finally(() => { resend.disabled = false; });
    });
    message.after(resend);
  }

  /** An AI connector's consent screen may have sent the visitor here; only that page may be returned to. */
  const signedIn = (data: Record<string, unknown>) => {
    const next = new URLSearchParams(window.location.search).get("next");
    window.location.assign(next && next.startsWith("/oauth/consent?") ? safePath(next, "/") : safePath(data.redirectTo, "/"));
  };

  /** The challenge issued after the password, when the account's second factor can be a passkey. */
  let secondFactor: RequestOptionsJson | null = null;
  /**
   * Set when a social sign-in (#175) came back for an account with its own
   * second factor: the form then asks only for that factor and finishes the
   * pending provider sign-in.
   */
  let socialVerify = false;

  /** Ask for the account's code or passkey; `totpAccepted: false` means a recovery code only. */
  function askSecondFactor(data: Record<string, unknown>): void {
    const totpBox = form.querySelector<HTMLElement>(".jf-auth-form__totp")!;
    const passkeyBox = form.querySelector<HTMLElement>(".jf-auth-form__passkey");
    const options = data.passkeyOptions as RequestOptionsJson | undefined;
    secondFactor = options && passkeysSupported() ? options : null;
    if (passkeyBox) passkeyBox.hidden = !secondFactor;
    totpBox.hidden = false;
    input("totp")!.required = !secondFactor;
    const label = form.querySelector<HTMLLabelElement>('label[for="jf-auth-totp"]');
    if (label) label.textContent = data.totpAccepted === false ? "Recovery code" : "Authentication code";
    if (!secondFactor) input("totp")!.focus();
  }

  async function login(passkey?: { ceremonyId: string; credential: CredentialJson }): Promise<void> {
    const totpBox = form.querySelector<HTMLElement>(".jf-auth-form__totp")!;
    const passkeyBox = form.querySelector<HTMLElement>(".jf-auth-form__passkey");
    if (socialVerify) {
      const answer: Record<string, unknown> = passkey ? { passkey } : { totp: value("totp") };
      const { ok, data } = await post("/api/auth/oidc/complete", answer);
      if (!ok) { show(typeof data.error === "string" ? data.error : "Sign-in failed. Please try again."); return; }
      signedIn(data);
      return;
    }
    const body: Record<string, unknown> = { email: value("email"), password: value("password") };
    if (passkey) body.passkey = passkey;
    else if (!totpBox.hidden && value("totp")) body.totp = value("totp");
    const { ok, data } = await post("/api/auth/login", body);
    if (!ok) {
      const options = data.passkeyRequired ? data.passkeyOptions as RequestOptionsJson | undefined : undefined;
      secondFactor = options && passkeysSupported() ? options : null;
      if (passkeyBox) passkeyBox.hidden = !secondFactor;
      if (data.totpRequired) {
        totpBox.hidden = false;
        input("totp")!.required = !secondFactor;
        const label = form.querySelector<HTMLLabelElement>('label[for="jf-auth-totp"]');
        if (label) label.textContent = data.totpAccepted === false ? "Recovery code" : "Authentication code";
        if (!secondFactor) input("totp")!.focus();
      }
      show(typeof data.error === "string" ? data.error : "Sign-in failed. Please try again.");
      if (data.code === "email_unconfirmed") offerResend();
      return;
    }
    signedIn(data);
  }

  async function passwordless(credential: CredentialJson, ceremonyId: string): Promise<void> {
    const { ok, data } = await post("/api/auth/passkeys/login/verify", { ceremonyId, credential });
    if (!ok) { show(typeof data.error === "string" ? data.error : "This passkey could not sign you in."); return; }
    signedIn(data);
  }

  async function passkeyOptions(): Promise<RequestOptionsJson> {
    const { ok, data } = await post("/api/auth/passkeys/login/options", {});
    if (!ok) throw new Error(typeof data.error === "string" ? data.error : "Passkey sign-in is not available right now.");
    return data as unknown as RequestOptionsJson;
  }

  if (kind === "login" && passkeysSupported()) {
    let conditional: ReturnType<typeof conditionalRequest> | null = null;
    const signInButton = form.querySelector<HTMLButtonElement>('[data-jf-passkey="signin"]');
    const secondButton = form.querySelector<HTMLButtonElement>('[data-jf-passkey="second"]');
    const guarded = (action: () => Promise<void>) => async () => {
      await conditional?.stop();
      show("");
      try { await action(); } catch (error) {
        if (!isCancelled(error)) show(error instanceof Error && !(error instanceof DOMException) && error.message ? error.message : "The passkey could not be used. Try again, or sign in with your password.");
      }
    };
    if (signInButton) {
      const wrapper = signInButton.closest<HTMLElement>(".jf-auth-form__passkey-signin");
      if (wrapper) wrapper.hidden = false;
      signInButton.onclick = guarded(async () => {
        const options = await passkeyOptions();
        await passwordless(await getPasskey(options), options.ceremonyId);
      });
    }
    if (secondButton) {
      secondButton.onclick = guarded(async () => {
        if (!secondFactor) return;
        const options = secondFactor;
        await login({ ceremonyId: options.ceremonyId, credential: await getPasskey(options) });
      });
    }
    /** Offer saved passkeys in the email field's autofill where the browser supports it. */
    void conditionalMediationAvailable().then(async (available) => {
      if (!available) return;
      const options = await passkeyOptions().catch(() => null);
      if (!options) return;
      conditional = conditionalRequest(async (signal) => {
        try {
          await passwordless(await getPasskey(options, signal, true), options.ceremonyId);
        } catch (error) {
          if (!isCancelled(error)) show("The passkey could not be used. Please try again.");
        }
      });
    });
  }

  /** "Continue with Google" and the like: the server answers with the provider's address. */
  const social = document.querySelector<HTMLElement>("[data-jf-social]");
  if (social && (kind === "login" || kind === "register")) {
    social.hidden = false;
    social.querySelectorAll<HTMLButtonElement>("[data-jf-social-provider]").forEach((providerButton) => {
      providerButton.onclick = async () => {
        providerButton.disabled = true;
        show("");
        try {
          const next = new URLSearchParams(window.location.search).get("next");
          const returnTo = next && next.startsWith("/oauth/consent?") ? safePath(next, "") : "";
          const { ok, data } = await post(`/api/auth/oidc/social/${encodeURIComponent(providerButton.dataset.jfSocialProvider ?? "")}/start`, { intent: "signin", ...(returnTo ? { returnTo } : {}) });
          if (!ok || typeof data.url !== "string") { show(typeof data.error === "string" ? data.error : "This sign-in option is not available right now."); return; }
          window.location.assign(data.url);
        } catch {
          show("This sign-in option is not available right now.");
        } finally {
          providerButton.disabled = false;
        }
      };
    });
  }

  /** The answer of a social sign-in, sent back here as `?social=`; read once and taken off the address bar. */
  const SOCIAL_MESSAGES: Record<string, string> = {
    error: "That sign-in did not work. Please try again.",
    exists: "An account with this email already exists. Sign in with your password, then connect the account from your account page.",
    noaccount: "There is no account for this sign-in, and new accounts cannot be created this way.",
  };
  const socialOutcome = new URLSearchParams(window.location.search).get("social");
  if (socialOutcome && (kind === "login" || kind === "register")) {
    const params = new URLSearchParams(window.location.search);
    params.delete("social");
    const rest = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
    if (socialOutcome === "verify" && kind === "login") {
      void post("/api/auth/oidc/pending", {}).then(({ ok, data }) => {
        if (!ok) { show(typeof data.error === "string" ? data.error : "The sign-in has expired. Start again."); return; }
        socialVerify = true;
        for (const name of ["email", "password"]) {
          const field = input(name);
          if (!field) continue;
          field.required = false;
          field.hidden = true;
          const label = form.querySelector<HTMLElement>(`label[for="${field.id}"]`);
          if (label) label.hidden = true;
        }
        form.querySelectorAll<HTMLElement>(".jf-auth-form__passkey-signin, [data-jf-social]").forEach((el) => { el.hidden = true; });
        askSecondFactor(data);
        show("Confirm it is you to finish signing in.", "success");
      }).catch(() => show("The sign-in has expired. Start again."));
    } else if (SOCIAL_MESSAGES[socialOutcome]) {
      show(SOCIAL_MESSAGES[socialOutcome]!);
    }
  }

  async function submit(): Promise<void> {
    if (kind === "login") {
      await login();
      return;
    }
    if (kind === "register") {
      if (value("password") !== value("confirm")) { show("The passwords do not match."); return; }
      const { ok, data } = await post("/api/auth/register", {
        email: value("email"),
        username: value("username"),
        password: value("password"),
        displayName: value("displayName").trim() || undefined,
        formToken: value("formToken"),
        website_url: value("website_url"),
        captchaToken: await captchaToken(),
      });
      if (!ok) { show(typeof data.error === "string" ? data.error : "Registration failed. Please try again."); return; }
      /**
       * The emailed link finishes the account: the address must be confirmed
       * first (#413), or it belongs to a guest account (an earlier booking or
       * order). One message for both, as the server gives one answer.
       */
      if (data.emailed === true) {
        form.reset();
        show("We sent a link to that email address. Open it to finish your account.", "success");
        return;
      }
      window.location.assign(safePath(data.redirectTo, "/"));
      return;
    }
    if (kind === "forgot-password") {
      const { ok, data } = await post("/api/auth/password/forgot", { email: value("email") });
      if (!ok) { show(typeof data.error === "string" ? data.error : "Something went wrong. Please try again."); return; }
      form.reset();
      show("If an account exists for that address, a reset link is on its way. Check your inbox.", "success");
      return;
    }
    if (value("password") !== value("confirm")) { show("The passwords do not match."); return; }
    const { ok, data } = await post("/api/auth/password/reset", { token, newPassword: value("password") });
    if (!ok) { show(typeof data.error === "string" ? data.error : "Something went wrong. Please try again."); return; }
    form.reset();
    form.querySelectorAll("input, button").forEach((el) => { (el as HTMLInputElement).disabled = true; });
    show("Your password has been changed. You can now sign in.", "success");
    window.setTimeout(() => window.location.assign("/login"), 2500);
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    void (async () => {
      button.disabled = true;
      show("");
      try { await submit(); } catch { show("Something went wrong. Please try again."); } finally {
        if (kind !== "reset-password" || !message.dataset.tone || message.dataset.tone === "error") button.disabled = false;
      }
    })();
  });
})();
