import { useEffect, useRef, useState } from "react";
import { Link } from "../admin-router";
import { JustflowsLogo } from "@components/JustflowsLogo";
import { publicAdminPath, safeRedirectPath } from "../admin-path";
import { useT } from "../i18n/I18nProvider";

interface RegistrationCaptcha {
  provider: "turnstile" | "hcaptcha" | "recaptcha" | "recaptcha-v3";
  siteKey: string;
  field: string;
  scriptSrc: string;
  widgetClass: string;
  action: string;
}

interface Grecaptcha {
  ready(callback: () => void): void;
  execute(siteKey: string, options: { action: string }): Promise<string>;
}

/** Loads a provider script once. The URL comes from the registration API. */
function loadCaptchaScript(src: string): Promise<void> {
  const existing = document.querySelector<HTMLScriptElement>('script[data-jf-register-captcha="1"]');
  if (existing) {
    if (existing.dataset.loaded === "1") return Promise.resolve();
    return new Promise((resolve) => {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => resolve(), { once: true });
    });
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.dataset.jfRegisterCaptcha = "1";
    script.onload = () => {
      script.dataset.loaded = "1";
      resolve();
    };
    script.onerror = () => resolve();
    document.head.appendChild(script);
  });
}

async function solveCaptcha(captcha: RegistrationCaptcha | null, host: HTMLDivElement | null): Promise<string> {
  if (!captcha) return "";
  if (captcha.provider === "recaptcha-v3") {
    await loadCaptchaScript(captcha.scriptSrc);
    const grecaptcha = (window as Window & { grecaptcha?: Grecaptcha }).grecaptcha;
    if (!grecaptcha) return "";
    return new Promise((resolve) => {
      try {
        grecaptcha.ready(() => {
          grecaptcha.execute(captcha.siteKey, { action: captcha.action }).then((token) => resolve(token || "")).catch(() => resolve(""));
        });
      } catch {
        resolve("");
      }
    });
  }
  const field = host?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${captcha.field}"]`);
  return field?.value ?? "";
}

export default function RegisterPage() {
  const { t } = useT();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const websiteRef = useRef<HTMLInputElement>(null);
  const [formToken, setFormToken] = useState("");
  const [captcha, setCaptcha] = useState<RegistrationCaptcha | null>(null);
  const captchaHost = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [closed, setClosed] = useState(false);
  const [emailed, setEmailed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [canReset, setCanReset] = useState(false);

  useEffect(() => {
    fetch("/api/auth/registration")
      .then((r) => r.json())
      .then((data: { enabled?: boolean; formToken?: string; captcha?: RegistrationCaptcha | null }) => {
        setClosed(data.enabled !== true);
        setFormToken(typeof data.formToken === "string" ? data.formToken : "");
        setCaptcha(data.captcha?.siteKey ? data.captcha : null);
      })
      .catch(() => setClosed(true))
      .finally(() => setChecking(false));
    fetch("/api/auth/password/forgot")
      .then((r) => r.json())
      .then((data: { enabled?: boolean }) => setCanReset(data.enabled === true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const host = captchaHost.current;
    if (!host || !captcha || captcha.provider === "recaptcha-v3") return;
    let cancelled = false;
    host.replaceChildren();
    const widget = document.createElement("div");
    host.appendChild(widget);
    void loadCaptchaScript(captcha.scriptSrc).then(() => {
      if (cancelled) return;
      const view = window as Window & {
        turnstile?: { render(el: HTMLElement, opts: { sitekey: string }): unknown };
        hcaptcha?: { render(el: HTMLElement, opts: { sitekey: string }): unknown };
        grecaptcha?: { render(el: HTMLElement, opts: { sitekey: string }): unknown };
      };
      const opts = { sitekey: captcha.siteKey };
      if (captcha.provider === "turnstile") view.turnstile?.render(widget, opts);
      else if (captcha.provider === "hcaptcha") view.hcaptcha?.render(widget, opts);
      else if (captcha.provider === "recaptcha") view.grecaptcha?.render(widget, opts);
    });
    return () => {
      cancelled = true;
      host.replaceChildren();
    };
  }, [captcha]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          username,
          password,
          displayName: displayName.trim() || undefined,
          formToken,
          website_url: websiteRef.current?.value ?? "",
          captchaToken: await solveCaptcha(captcha, captchaHost.current),
        }),
      });

      const data = (await res.json()) as { error?: string; role?: string; redirectTo?: string; emailed?: boolean };

      if (!res.ok) {
        setError(data.error ?? t("auth.register.registrationFailed"));
        return;
      }

      /** The email belongs to a guest account: the person finishes it from the link mailed to them. */
      if (data.emailed) {
        setEmailed(true);
        return;
      }

      // The server returns where to land — the site for a subscriber, the admin
      // app (at its configured path) for anyone else. `publicAdminPath` stays as
      // a fall-back for an older server without `redirectTo`.
      window.location.href = safeRedirectPath(
        data.redirectTo,
        data.role === "subscriber" ? "/" : publicAdminPath("/admin"),
      );
    } catch {
      setError(t("auth.unexpectedError"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="jf-auth">
      <div className="jf-auth__card">
        <div className="jf-auth__head">
          <div className="jf-auth__brand">
            <JustflowsLogo />
            Justflows
          </div>
          <div className="jf-auth__sub">
            {checking
              ? t("auth.register.checking")
              : closed
                ? t("auth.register.closedHeading")
                : t("auth.register.heading")}
          </div>
        </div>

        {checking ? (
          <div className="jf-auth__body">
            <div className="jf-skeleton" style={{ height: 180 }} />
          </div>
        ) : emailed ? (
          <div className="jf-auth__body">
            <p className="jf-field__hint" role="status" style={{ margin: 0 }}>
              {t("auth.register.emailed")}
            </p>
            <Link className="jf-btn jf-btn--primary jf-btn--block" to="/login">
              {t("auth.signInCta")}
            </Link>
          </div>
        ) : closed ? (
          <div className="jf-auth__body">
            <p className="jf-field__hint" style={{ margin: 0 }}>
              {t("auth.register.closedBody")}
            </p>
            <Link className="jf-btn jf-btn--primary jf-btn--block" to="/login">
              {t("auth.signInCta")}
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="jf-auth__body">
            <div className="jf-auth__hp" aria-hidden="true">
              <label htmlFor="jf-reg-url">{t("auth.register.honeypotLabel")}</label>
              <input
                ref={websiteRef}
                id="jf-reg-url"
                name="website_url"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                defaultValue=""
              />
            </div>
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="jf-reg-email">
                {t("auth.emailLabel")}
              </label>
              <input
                id="jf-reg-email"
                className="jf-input"
                type="email"
                value={email}
                autoComplete="email"
                required
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="jf-reg-username">
                {t("auth.register.usernameLabel")}
              </label>
              <input
                id="jf-reg-username"
                className="jf-input"
                value={username}
                autoComplete="username"
                required
                minLength={2}
                maxLength={60}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="jf-reg-name">
                {t("auth.register.displayNameLabel")}{" "}
                <span className="jf-field__hint">{t("auth.register.optionalHint")}</span>
              </label>
              <input
                id="jf-reg-name"
                className="jf-input"
                value={displayName}
                autoComplete="name"
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="jf-reg-password">
                {t("auth.passwordLabel")}
              </label>
              <input
                id="jf-reg-password"
                className="jf-input"
                type="password"
                value={password}
                autoComplete="new-password"
                required
                minLength={8}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {captcha && captcha.provider !== "recaptcha-v3" && <div ref={captchaHost} />}

            {error && (
              <div className="jf-alert jf-alert--error" role="alert">
                {error}
              </div>
            )}

            <button
              className="jf-btn jf-btn--primary jf-btn--block"
              type="submit"
              disabled={loading}
            >
              {loading ? t("auth.register.creatingAccount") : t("auth.register.createAccountCta")}
            </button>
            <p className="jf-auth__footer">
              {t("auth.register.haveAccount")} <Link to="/login">{t("auth.signInLink")}</Link>
              {canReset && (
                <>
                  {" · "}
                  <Link to="/forgot-password">{t("auth.forgotPasswordLink")}</Link>
                </>
              )}
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
