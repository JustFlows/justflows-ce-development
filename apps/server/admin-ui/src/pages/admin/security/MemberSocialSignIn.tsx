// SPDX-License-Identifier: MIT

import { Section } from "./components";
import { useT } from "../../../i18n/I18nProvider";

export type SocialKind = "google" | "apple";

/** A provider as the server shows it: secrets only as "set". */
export type SocialProviderView = {
  kind: SocialKind;
  name: string;
  enabled: boolean;
  clientId: string;
  teamId: string;
  keyId: string;
  clientSecretSet: boolean;
  privateKeySet: boolean;
  redirectUri: string;
};

export type SocialView = { createAccounts: boolean; providers: SocialProviderView[] };

/** A provider as edited: write-only secrets start blank, and blank keeps what is stored. */
export type SocialProviderDraft = SocialProviderView & { clientSecret: string; privateKey: string };
export type SocialDraft = { createAccounts: boolean; providers: SocialProviderDraft[] };

export function toSocialDraft(view: SocialView | undefined): SocialDraft {
  return {
    createAccounts: view?.createAccounts ?? false,
    providers: (view?.providers ?? []).map((provider) => ({ ...provider, clientSecret: "", privateKey: "" })),
  };
}

/** The PUT body: only what the admin may change. */
export function fromSocialDraft(draft: SocialDraft) {
  return {
    createAccounts: draft.createAccounts,
    providers: draft.providers.map((provider) => ({
      kind: provider.kind,
      enabled: provider.enabled,
      clientId: provider.clientId.trim(),
      ...(provider.kind === "apple" ? { teamId: provider.teamId.trim(), keyId: provider.keyId.trim() } : {}),
      ...(provider.clientSecret.trim() ? { clientSecret: provider.clientSecret.trim() } : {}),
      ...(provider.privateKey.trim() ? { privateKey: provider.privateKey.trim() } : {}),
    })),
  };
}

/**
 * Social sign-in for members (#175): "Continue with Google" and "Continue with
 * Apple" on the site's own sign-in and registration pages. Kept apart from the
 * staff providers above, which never sign members in.
 */
export function MemberSocialSignIn({ draft, onChange }: { draft: SocialDraft; onChange: (next: SocialDraft) => void }) {
  const { t } = useT();
  const update = (kind: SocialKind, patch: Partial<SocialProviderDraft>) =>
    onChange({ ...draft, providers: draft.providers.map((provider) => (provider.kind === kind ? { ...provider, ...patch } : provider)) });

  return (
    <Section title={t("security.signIn.social.title")}>
      <p className="jf-field__hint">{t("security.signIn.social.hint")}</p>
      <label className="jf-checkrow">
        <input type="checkbox" checked={draft.createAccounts} onChange={(e) => onChange({ ...draft, createAccounts: e.target.checked })} />
        <span>{t("security.signIn.social.createAccounts")}</span>
      </label>
      <p className="jf-field__hint">{t("security.signIn.social.createAccountsHint")}</p>
      {draft.providers.map((provider) => (
        <fieldset className="jf-stack" key={provider.kind} style={{ borderTop: "1px solid var(--jf-border)", paddingTop: "1rem" }}>
          <legend className="jf-field__label">{provider.name}</legend>
          <label className="jf-checkrow">
            <input type="checkbox" checked={provider.enabled} onChange={(e) => update(provider.kind, { enabled: e.target.checked })} />
            <span>{t("security.signIn.social.enabled")}</span>
          </label>
          <p className="jf-field__hint">
            {t("security.signIn.social.redirectUri")} <code>{provider.redirectUri}</code>
          </p>
          <div className="jf-field">
            <label className="jf-field__label" htmlFor={`social-client-${provider.kind}`}>
              {t(provider.kind === "apple" ? "security.signIn.social.servicesId" : "security.signIn.providers.clientId")}
            </label>
            <input id={`social-client-${provider.kind}`} className="jf-input jf-input--mono" value={provider.clientId} spellCheck={false} autoComplete="off" onChange={(e) => update(provider.kind, { clientId: e.target.value })} />
          </div>
          {provider.kind === "google" ? (
            <div className="jf-field">
              <label className="jf-field__label" htmlFor="social-secret-google">{t("security.signIn.providers.clientSecret")}</label>
              <input
                id="social-secret-google"
                className="jf-input jf-input--mono"
                type="password"
                autoComplete="new-password"
                value={provider.clientSecret}
                placeholder={provider.clientSecretSet ? t("security.signIn.providers.secretStored") : ""}
                onChange={(e) => update("google", { clientSecret: e.target.value })}
              />
              <p className="jf-field__hint">{t("security.signIn.providers.clientSecretHint")}</p>
            </div>
          ) : (
            <>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="social-team-apple">{t("security.signIn.social.teamId")}</label>
                <input id="social-team-apple" className="jf-input jf-input--mono" maxLength={20} value={provider.teamId} spellCheck={false} autoComplete="off" onChange={(e) => update("apple", { teamId: e.target.value })} />
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="social-key-apple">{t("security.signIn.social.keyId")}</label>
                <input id="social-key-apple" className="jf-input jf-input--mono" maxLength={20} value={provider.keyId} spellCheck={false} autoComplete="off" onChange={(e) => update("apple", { keyId: e.target.value })} />
              </div>
              <div className="jf-field">
                <label className="jf-field__label" htmlFor="social-p8-apple">{t("security.signIn.social.privateKey")}</label>
                <textarea
                  id="social-p8-apple"
                  className="jf-input jf-input--mono"
                  rows={4}
                  spellCheck={false}
                  value={provider.privateKey}
                  placeholder={provider.privateKeySet ? t("security.signIn.providers.secretStored") : ""}
                  onChange={(e) => update("apple", { privateKey: e.target.value })}
                />
                <p className="jf-field__hint">{t("security.signIn.social.privateKeyHint")}</p>
              </div>
            </>
          )}
        </fieldset>
      ))}
    </Section>
  );
}
