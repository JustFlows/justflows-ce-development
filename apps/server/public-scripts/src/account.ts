// SPDX-License-Identifier: MIT

import { createPasskey, isCancelled, passkeysSupported, type CreationOptionsJson } from "../../admin-ui/src/lib/webauthn";

(() => {
  type Site = { id: string; name: string; status: string; url: string | null };
  type Workspace = { id: string; name: string; status: string; userMode: string; sites: Site[] };

  type Meter = { key: string; label: string; unit: string; limit: number | null; used: number | null };
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
    const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
  };
  const notice = (text: string) => { const message = get("account-message"); if (message) message.textContent = text; };
  const selector = get<HTMLSelectElement>("workspace-select");
  const resourceSelector = get<HTMLSelectElement>("resource-select");
  let workspaces: Workspace[] = [];
  let domain: string | null = null;
  let resourceRequest = 0;
  const current = () => workspaces.find((workspace) => workspace.id === selector.value);
  const workspaceUrl = () => `/api/account/workspaces/${encodeURIComponent(current()!.id)}`;

  async function request<T>(url: string, method = "GET", body?: object): Promise<T> {
    const csrf = document.cookie.split("; ").find((cookie) => cookie.startsWith("jf_csrf="))?.slice(8) ?? "";
    const res = await fetch(url, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (res.status === 401) { window.location.assign("/login"); throw new Error("Please sign in again."); }
    let data: T & { error?: string };
    try { data = await res.json(); } catch { throw new Error("The request could not be completed. Please try again."); }
    if (!res.ok) throw new Error(data.error || "The request could not be completed.");
    return data;
  }
  async function saving(form: HTMLFormElement, action: () => Promise<void>) {
    const buttons = Array.from(form.querySelectorAll<HTMLButtonElement>("button"));
    buttons.forEach((button) => { button.disabled = true; });
    notice("");
    try { await action(); } catch (error) { notice(error instanceof Error ? error.message : "Please try again."); }
    finally { buttons.forEach((button) => { button.disabled = false; }); }
  }
  function renderSites(workspace: Workspace) {
    const host = get("site-list"); host.replaceChildren();
    if (!workspace.sites.length) host.append(make("p", "No sites in this workspace yet.", "muted"));
    for (const site of workspace.sites) {
      const row = make("article", "", "site-row"); const details = make("div");
      details.append(make("h3", site.name), make("p", site.url || "No site address", "muted"), make("span", site.status, "badge"));
      const actions = make("div", "", "site-actions");
      if (site.url && site.status === "active") {
        // Administration sign-in goes through the account API, which resolves the
        // site's own (possibly hidden) admin path for the verified owner only.
        const adminSignIn = `${workspaceUrl()}/sites/${encodeURIComponent(site.id)}/admin-sign-in`;
        for (const [href, label] of [[site.url, "Visit site ↗"], [adminSignIn, "Admin sign-in ↗"]]) {
          const link = make("a", label); link.href = href; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
        }
      }
      const rename = make("button", "Rename", "secondary"); rename.type = "button";
      const form = make("form"); form.hidden = true;
      const input = make("input"); input.name = "name"; input.value = site.name; input.required = true; input.maxLength = 255; input.setAttribute("aria-label", "Site name");
      const save = make("button", "Save"); save.type = "submit";
      const cancel = make("button", "Cancel", "secondary"); cancel.type = "button"; cancel.onclick = () => { form.hidden = true; rename.hidden = false; };
      form.append(input, save, cancel); rename.onclick = () => { form.hidden = false; rename.hidden = true; input.focus(); };
      form.onsubmit = (event) => { event.preventDefault(); void saving(form, async () => { await request(`${workspaceUrl()}/sites/${encodeURIComponent(site.id)}`, "PATCH", { name: input.value }); await loadAccount(); notice("Site name saved."); }); };
      actions.append(rename); details.append(form); row.append(details, actions); host.append(row);
    }
  }
  async function loadResources() {
    const serial = ++resourceRequest;
    const host = get("resource-list"); host.replaceChildren(make("p", "Loading resources…", "muted"));
    if (!current()) return;
    const selected = resourceSelector.value;
    const path = selected === "workspace" ? `${workspaceUrl()}/limits` : `${workspaceUrl()}/sites/${encodeURIComponent(selected)}/limits`;
    try {
      const data = await request<{ meters: Meter[] }>(path);
      if (serial !== resourceRequest) return;
      host.replaceChildren(); const grid = make("div", "", "resource-grid");
      for (const meter of data.meters) {
        const card = make("div", "", "resource-card");
        const format = (n: number) => meter.unit === "bytes" ? `${(n / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB` : n.toLocaleString();
        const value = meter.unit === "flag" ? (meter.limit === 0 ? "Not included" : "Included") : `${meter.used === null ? "Usage unavailable" : format(meter.used)} / ${meter.limit === null ? "Unlimited" : format(meter.limit)}`;
        card.append(make("p", meter.label), make("strong", value)); grid.append(card);
      }
      host.append(grid);
    } catch (error) { if (serial === resourceRequest) host.replaceChildren(make("p", error instanceof Error ? error.message : "Resources unavailable.", "muted")); }
  }
  function renderWorkspace(loadMeters = true) {
    const workspace = current(); if (!workspace) return;
    get("workspace-status").textContent = workspace.status;
    get<HTMLInputElement>("workspace-name").value = workspace.name;
    get("workspace-id").textContent = workspace.id;
    get<HTMLButtonElement>("show-new-site").disabled = workspace.status !== "active" || !domain;
    get<HTMLFormElement>("new-site-form").hidden = true;
    get("site-domain").textContent = domain ? `.${domain}` : "";
    renderSites(workspace);
    resourceSelector.replaceChildren(new Option("Workspace", "workspace"), ...workspace.sites.map((site) => new Option(site.name, site.id)));
    if (loadMeters) void loadResources();
  }
  async function loadAccount() {
    const previous = selector.value;
    const data = await request<{ workspaces: Workspace[]; siteDomain: string | null }>("/api/account/workspaces");
    workspaces = data.workspaces; domain = data.siteDomain;
    selector.replaceChildren(...workspaces.map((workspace) => new Option(workspace.name, workspace.id)));
    if (workspaces.some((workspace) => workspace.id === previous)) selector.value = previous;
    get("account-content").hidden = !workspaces.length;
    if (workspaces.length) renderWorkspace();
  }
  if (selector) {
    selector.onchange = () => renderWorkspace();
    resourceSelector.onchange = () => void loadResources();
    const nameForm = get<HTMLFormElement>("workspace-name-form");
    nameForm.onsubmit = (event) => { event.preventDefault(); void saving(nameForm, async () => { await request(workspaceUrl(), "PATCH", { name: get<HTMLInputElement>("workspace-name").value }); await loadAccount(); notice("Workspace name saved."); }); };
    const siteForm = get<HTMLFormElement>("new-site-form");
    get("show-new-site").onclick = () => { siteForm.hidden = false; siteForm.querySelector("input")?.focus(); };
    get("cancel-new-site").onclick = () => { siteForm.hidden = true; siteForm.reset(); };
    siteForm.onsubmit = (event) => { event.preventDefault(); void saving(siteForm, async () => { const fields = new FormData(siteForm); await request(`${workspaceUrl()}/sites`, "POST", { name: fields.get("name"), address: fields.get("address"), password: fields.get("password") }); siteForm.reset(); await loadAccount(); notice("Your new site is ready."); }); };
  }
  const signOut = get<HTMLButtonElement>("sign-out");
  if (signOut) signOut.onclick = async () => { try { await request("/api/auth/logout", "POST", {}); window.location.assign("/login"); } catch (error) { notice(error instanceof Error ? error.message : "Could not sign out."); } };
  const initial = JSON.parse(get("initial-account").textContent || "{}") as { workspaces: Workspace[]; siteDomain: string | null };
  workspaces = initial.workspaces; domain = initial.siteDomain;
  if (workspaces.length && selector) renderWorkspace(false);
  /**
   * Passkeys (#105). Adding or removing one asks for the password, so a
   * borrowed session cannot change how the account signs in. Recovery codes
   * are shown once, when the first passkey creates them.
   */
  type Passkey = { id: string; name: string; createdAt: string | null; lastUsedAt: string | null; synced: boolean };
  type PasskeyStatus = { passkeys: Passkey[]; mode: "allow" | "require" | "disallow"; maxPasskeys: number; recoveryCodesRemaining: number | null; totpEnabled: boolean };
  const passkeyHost = document.querySelector<HTMLElement>("[data-jf-passkeys]");
  async function renderPasskeys(codes?: string[]): Promise<void> {
    if (!passkeyHost) return;
    let status: PasskeyStatus;
    try { status = await request<PasskeyStatus>("/api/auth/passkeys"); } catch (error) {
      passkeyHost.replaceChildren(make("p", error instanceof Error ? error.message : "Passkeys could not be loaded.", "muted"));
      return;
    }
    passkeyHost.replaceChildren();
    if (codes) {
      const box = make("div", "", "account-card");
      box.append(make("h3", "Save your recovery codes"),
        make("p", "Each code works once. Keep them somewhere you can reach without this device: with your password, a code signs you in if you lose your passkeys. This is the only time they are shown."),
        make("pre", codes.join("\n")));
      const done = make("button", "I have saved them"); done.type = "button"; done.onclick = () => void renderPasskeys();
      box.append(done); passkeyHost.append(box);
      return;
    }
    const enrol = new URLSearchParams(window.location.search).get("enrol") === "passkey";
    if (status.mode === "require" && !status.passkeys.length || enrol && !status.passkeys.length && status.mode !== "disallow") {
      passkeyHost.append(make("p", "Your account must use a passkey on this site. Add one to keep signing in.", "notice"));
    }
    if (status.mode === "disallow") passkeyHost.append(make("p", "Passkeys are turned off for your account on this site.", "muted"));
    else if (!passkeysSupported()) passkeyHost.append(make("p", "This browser cannot use passkeys.", "muted"));
    const list = make("div", "", "account-grid");
    if (!status.passkeys.length) list.append(make("p", "No passkeys yet.", "muted"));
    const when = (value: string | null) => value ? new Date(value).toLocaleString() : "";
    const form = make("form"); form.hidden = true;
    const formTitle = make("h3");
    const nameInput = make("input"); nameInput.maxLength = 100; nameInput.placeholder = "Name, for example Work laptop"; nameInput.setAttribute("aria-label", "Passkey name");
    const passwordInput = make("input"); passwordInput.type = "password"; passwordInput.autocomplete = "current-password"; passwordInput.required = true; passwordInput.setAttribute("aria-label", "Current password"); passwordInput.placeholder = "Current password";
    const others = make("input"); others.type = "checkbox"; others.checked = true;
    const othersLabel = make("label", " Also sign out every other device"); othersLabel.prepend(others);
    const submit = make("button"); submit.type = "submit";
    const cancel = make("button", "Cancel", "secondary"); cancel.type = "button"; cancel.onclick = () => { form.hidden = true; };
    form.append(formTitle, nameInput, passwordInput, othersLabel, submit, cancel);
    let action: () => Promise<void> = async () => undefined;
    const open = (title: string, label: string, withName: boolean, withOthers: boolean, run: () => Promise<void>) => {
      formTitle.textContent = title; submit.textContent = label; nameInput.hidden = !withName; othersLabel.hidden = !withOthers;
      passwordInput.value = ""; nameInput.value = ""; action = run; form.hidden = false; (withName ? nameInput : passwordInput).focus();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      void saving(form, async () => {
        try { await action(); } catch (error) { if (!isCancelled(error)) throw error; }
      });
    };
    for (const passkey of status.passkeys) {
      const card = make("article", "", "account-card");
      card.append(make("h3", passkey.name),
        make("p", `${passkey.synced ? "Synced" : "This device or key only"} · added ${when(passkey.createdAt)} · ${passkey.lastUsedAt ? `last used ${when(passkey.lastUsedAt)}` : "never used"}`, "muted"));
      const actions = make("div", "", "account-actions");
      const rename = make("button", "Rename", "secondary"); rename.type = "button";
      rename.onclick = () => {
        const next = window.prompt("New name for this passkey", passkey.name)?.trim();
        if (!next) return;
        void request(`/api/auth/passkeys/${encodeURIComponent(passkey.id)}`, "PATCH", { name: next })
          .then(() => { notice("Passkey renamed."); return renderPasskeys(); })
          .catch((error) => notice(error instanceof Error ? error.message : "Could not rename the passkey."));
      };
      const remove = make("button", "Remove", "secondary"); remove.type = "button";
      remove.onclick = () => open(`Remove ${passkey.name}`, "Remove passkey", false, true, async () => {
        const result = await request<{ signedOut: number }>(`/api/auth/passkeys/${encodeURIComponent(passkey.id)}/revoke`, "POST", { password: passwordInput.value, signOutOthers: others.checked });
        notice(result.signedOut > 0 ? `Passkey removed. ${result.signedOut} other sessions were signed out.` : "Passkey removed.");
        await renderPasskeys();
      });
      actions.append(rename, remove); card.append(actions); list.append(card);
    }
    passkeyHost.append(list);
    if (status.mode !== "disallow" && passkeysSupported() && status.passkeys.length < status.maxPasskeys) {
      const add = make("button", "Add a passkey"); add.type = "button";
      add.onclick = () => open("Add a passkey", "Add passkey", true, false, async () => {
        const options = await request<CreationOptionsJson>("/api/auth/passkeys/register/options", "POST", { password: passwordInput.value });
        const credential = await createPasskey(options);
        const result = await request<{ recoveryCodes?: string[] }>("/api/auth/passkeys/register/verify", "POST", { ceremonyId: options.ceremonyId, credential, ...(nameInput.value.trim() ? { name: nameInput.value.trim() } : {}) });
        notice("Passkey added.");
        await renderPasskeys(result.recoveryCodes);
      });
      passkeyHost.append(add);
    }
    const remaining = status.recoveryCodesRemaining;
    passkeyHost.append(make("p", remaining === null ? "Recovery codes could not be read." : remaining > 0
      ? `${remaining} unused recovery codes left.` : "No recovery codes yet. They are created with your first passkey.", "muted"));
    if (status.passkeys.length || status.totpEnabled) {
      const regenerate = make("button", "Create new recovery codes", "secondary"); regenerate.type = "button";
      regenerate.onclick = () => open("Create new recovery codes", "Create new codes", false, false, async () => {
        const result = await request<{ recoveryCodes: string[] }>("/api/auth/recovery-codes/regenerate", "POST", { password: passwordInput.value });
        await renderPasskeys(result.recoveryCodes);
      });
      passkeyHost.append(regenerate);
    }
    passkeyHost.append(form,
      make("p", "Lost a passkey? Remove it here. If you cannot sign in, use your password with a recovery code, or ask the site's administrator to remove your passkeys.", "muted"));
  }
  void renderPasskeys();

  /** Social sign-in providers (#175): connect one to this account, or disconnect it. */
  type Connected = { id: string; name: string; linked: { identityId: string; email: string | null; createdAt: string } | null };
  const connectedHost = document.querySelector<HTMLElement>("[data-jf-connected]");
  const LINK_MESSAGES: Record<string, string> = {
    linked: "Account connected. You can now sign in with it.",
    error: "That account could not be connected. It may already be connected to another account on this site.",
  };
  async function renderConnected(): Promise<void> {
    if (!connectedHost) return;
    let providers: Connected[];
    try { providers = (await request<{ providers?: Connected[] }>("/api/auth/oidc/social/connected")).providers ?? []; } catch (error) {
      connectedHost.replaceChildren(make("p", error instanceof Error ? error.message : "Could not load connected accounts.", "muted"));
      return;
    }
    const list = make("div");
    for (const provider of providers) {
      const row = make("div", "", "site-row");
      const label = make("div");
      label.append(make("strong", provider.name), make("p", provider.linked ? (provider.linked.email ? `Connected as ${provider.linked.email}` : "Connected") : "Not connected", "muted"));
      row.append(label);
      const action = make("button", provider.linked ? "Disconnect" : "Connect", "secondary"); action.type = "button";
      action.onclick = async () => {
        action.disabled = true;
        try {
          if (provider.linked) {
            if (!window.confirm(`Disconnect ${provider.name}? You can still sign in with your password, or set one from the "Forgot your password?" page.`)) return;
            await request(`/api/auth/identities/${encodeURIComponent(provider.linked.identityId)}`, "DELETE");
            notice(`${provider.name} disconnected.`);
            await renderConnected();
          } else {
            const { url } = await request<{ url: string }>(`/api/auth/oidc/social/${encodeURIComponent(provider.id)}/start`, "POST", { intent: "link", returnTo: "/account#connected-accounts" });
            window.location.assign(url);
          }
        } catch (error) { notice(error instanceof Error ? error.message : "The request could not be completed."); } finally { action.disabled = false; }
      };
      row.append(action);
      list.append(row);
    }
    connectedHost.replaceChildren(list);
  }
  const linkOutcome = new URLSearchParams(window.location.search).get("social");
  if (linkOutcome) {
    const params = new URLSearchParams(window.location.search);
    params.delete("social");
    const rest = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
    notice(LINK_MESSAGES[linkOutcome] ?? LINK_MESSAGES.error!);
  }
  void renderConnected();

  /**
   * Your data (GDPR Art. 15 and 17). What the site holds about the member, a
   * download of all of it, and a removal request an administrator handles.
   * The server decides what is offered; the block's switches can only hide it.
   */
  type DataState = {
    confirmed: boolean; email: string;
    download: boolean; erasure: boolean;
    request: { id: string; requestedAt: string; dueAt: string } | null;
    summary: { content: number; comments: number; plugins: Array<{ id: string; label: string; ok: boolean; count: number }> } | null;
  };
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  /** A polite live region next to the buttons it reports on, so the answer shows where the member clicked. */
  const statusLine = (text = "") => {
    const line = make("p", text, "jf-data-status"); line.setAttribute("role", "status"); line.setAttribute("aria-live", "polite");
    return line;
  };
  const failure = (error: unknown) => (error instanceof Error ? error.message : "Please try again.");
  /**
   * Draws the "Your data" block. `flash` carries the answer to the action that
   * caused the redraw: `page` above the panels, `removal` inside the removal panel.
   */
  async function renderData(host: HTMLElement, flash: { page?: string; removal?: string } = {}): Promise<void> {
    const wants = (key: string) => host.dataset[key] !== "false";
    let state: DataState;
    try { state = await request<DataState>(`/api/account/data${wants("summary") ? "?summary=1" : ""}`); } catch (error) {
      host.replaceChildren(make("p", error instanceof Error ? error.message : "Your data could not be loaded.", "muted"));
      return;
    }
    host.replaceChildren();
    if (flash.page) host.append(statusLine(flash.page));

    /** Records are also found by address, so the member first shows they read its mailbox. */
    if (!state.confirmed && (wants("summary") || (wants("download") && state.download) || (wants("removal") && state.erasure))) {
      const panel = make("section", "", "panel");
      panel.append(make("h2", "Confirm your email address"),
        make("p", `Some of your data, such as bookings or orders you placed before you had an account, is found by your email address. To keep it private, we first send a link to ${state.email}. Open it while you are signed in.`, "muted"));
      const send = make("button", "Send the link"); send.type = "button";
      const said = statusLine();
      send.onclick = async () => {
        send.disabled = true; said.textContent = "Sending the link…";
        try { await request("/api/account/data/confirm-address", "POST", {}); said.textContent = `We sent a link to ${state.email}. It works for 24 hours.`; }
        catch (error) { said.textContent = failure(error); send.disabled = false; }
      };
      panel.append(send, said); host.append(panel);
      return;
    }

    if (wants("summary") && state.summary) {
      const panel = make("section", "", "panel"); panel.append(make("h2", "What we keep about you"));
      const list = make("dl", "", "jf-data-list");
      const row = (label: string, value: string) => list.append(make("dt", label), make("dd", value));
      row("Your profile", "Name, email address, and sign-in details");
      if (state.summary.content) row("Pages and posts you wrote", String(state.summary.content));
      row("Comments", String(state.summary.comments));
      for (const part of state.summary.plugins) row(part.label, part.ok ? (part.count ? `${part.count} records` : "Nothing") : "Could not be checked right now");
      panel.append(list); host.append(panel);
    }

    if (wants("download") && state.download) {
      const panel = make("section", "", "panel");
      panel.append(make("h2", "Download your data"), make("p", "A file with everything this site and its features keep about you, in a format other services can read.", "muted"));
      const download = make("button", "Download your data"); download.type = "button";
      const said = statusLine();
      const say = (text: string) => { said.textContent = text; };
      download.onclick = async () => {
        download.disabled = true; say("Preparing your file…");
        try {
          const res = await fetch("/api/account/data/export", { credentials: "same-origin" });
          if (res.status === 401) { window.location.assign("/login"); return; }
          if (!res.ok) { const body = await res.json().catch(() => ({})) as { error?: string }; throw new Error(body.error || "The download could not be prepared."); }
          const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "your-data.json";
          const url = URL.createObjectURL(await res.blob());
          const link = make("a"); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
          say("Your file is downloaded.");
        } catch (error) { say(failure(error)); }
        finally { download.disabled = false; }
      };
      panel.append(download, said); host.append(panel);
    }

    if (wants("removal") && (state.erasure || state.request)) {
      const panel = make("section", "", "panel"); panel.append(make("h2", "Remove your data"));
      const said = statusLine(flash.removal);
      const say = (text: string) => { said.textContent = text; };
      if (state.request) {
        panel.append(make("p", `You asked us to remove your data on ${day(state.request.requestedAt)}. We will answer by ${day(state.request.dueAt)}. Until then you can keep using your account.`));
        const withdraw = make("button", "Withdraw my request", "secondary"); withdraw.type = "button";
        withdraw.onclick = async () => {
          withdraw.disabled = true; say("Withdrawing your request…");
          try { await request("/api/account/data/erasure-request", "DELETE"); await renderData(host, { removal: "Your request is withdrawn. Your account stays as it is." }); }
          catch (error) { say(failure(error)); withdraw.disabled = false; }
        };
        panel.append(withdraw, said);
      } else {
        panel.append(make("p", "We remove your data and delete your account. Records the law requires us to keep, such as invoices, are kept for as long as the law says and then removed. We answer within 30 days.", "muted"));
        const open = make("button", "Request removal", "secondary"); open.type = "button";
        const form = make("form", "", "jf-data-form"); form.hidden = true;
        const note = make("textarea"); note.maxLength = 2000; note.rows = 3; note.setAttribute("aria-label", "Anything we should know (optional)"); note.placeholder = "Anything we should know (optional)";
        const password = make("input"); password.type = "password"; password.autocomplete = "current-password"; password.required = true; password.placeholder = "Your password"; password.setAttribute("aria-label", "Your password");
        const understood = make("input"); understood.type = "checkbox"; understood.required = true;
        const understoodLabel = make("label", " I understand my account will be deleted and this cannot be undone."); understoodLabel.prepend(understood);
        const submit = make("button", "Send request"); submit.type = "submit";
        const cancel = make("button", "Cancel", "secondary"); cancel.type = "button";
        cancel.onclick = () => { form.hidden = true; open.hidden = false; form.reset(); };
        open.onclick = () => { form.hidden = false; open.hidden = true; password.focus(); };
        cancel.addEventListener("click", () => say(""));
        const actions = make("div", "", "jf-data-actions"); actions.append(submit, cancel);
        /** Password managers fill the field before a password box with the username; give them one so the note stays empty. */
        const username = make("input"); username.type = "email"; username.autocomplete = "username"; username.value = state.email; username.hidden = true; username.tabIndex = -1;
        note.autocomplete = "off";
        form.append(username, note, password, understoodLabel, actions);
        form.onsubmit = (event) => {
          event.preventDefault();
          void saving(form, async () => {
            say("Sending your request…");
            try {
              await request("/api/account/data/erasure-request", "POST", { password: password.value, ...(note.value.trim() ? { note: note.value.trim() } : {}) });
              await renderData(host, { removal: `We received your request and sent a confirmation to ${state.email}.` });
            } catch (error) {
              say(failure(error));
              password.value = ""; password.focus();
            }
          });
        };
        panel.append(open, form, said);
      }
      host.append(panel);
    }
    if (!host.querySelector("section")) host.append(make("p", "Contact the site to ask about your data.", "muted"));
  }
  /** Personal details on the account itself: the member's date of birth, optional. */
  async function renderPersonal(host: HTMLElement): Promise<void> {
    let details: { birthDate: string | null };
    try { details = await request<{ birthDate: string | null }>("/api/account/personal"); } catch (error) {
      host.replaceChildren(make("p", error instanceof Error ? error.message : "Your details could not be loaded.", "muted"));
      return;
    }
    const form = make("form", "", "jf-data-form");
    const label = make("label", "Date of birth");
    label.style.display = "grid";
    const input = make("input"); input.type = "date"; input.setAttribute("autocomplete", "bday"); input.value = details.birthDate ?? ""; input.max = new Date().toISOString().slice(0, 10); input.min = "1900-01-01";
    label.append(input);
    const actions = make("div", "", "jf-data-actions");
    const save = make("button", "Save"); save.type = "submit";
    actions.append(save);
    if (details.birthDate) {
      const clear = make("button", "Remove", "secondary"); clear.type = "button";
      clear.onclick = () => { input.value = ""; form.requestSubmit(); };
      actions.append(clear);
    }
    const said = make("p", "", "jf-data-status"); said.setAttribute("role", "status"); said.setAttribute("aria-live", "polite");
    form.append(label, actions, said);
    form.onsubmit = async (event) => {
      event.preventDefault();
      save.disabled = true; said.textContent = "Saving…";
      try {
        await request("/api/account/personal", "PUT", { birthDate: input.value || null });
        await renderPersonal(host);
        const status = host.querySelector<HTMLElement>(".jf-data-status");
        if (status) status.textContent = input.value ? "Saved." : "Removed.";
      } catch (error) { said.textContent = error instanceof Error ? error.message : "Please try again."; save.disabled = false; }
    };
    host.replaceChildren(form);
  }
  for (const host of document.querySelectorAll<HTMLElement>("[data-jf-personal]")) void renderPersonal(host);

  const dataHosts = Array.from(document.querySelectorAll<HTMLElement>("[data-jf-account-data]"));
  if (dataHosts.length) {
    void (async () => {
      /** The confirmation link lands here; the token leaves the address bar before anything else. */
      const params = new URLSearchParams(window.location.search);
      const token = params.get("confirm");
      let confirmedNotice = "";
      if (token) {
        params.delete("confirm");
        window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
        try { await request("/api/account/data/confirm-address/verify", "POST", { token }); confirmedNotice = "Your email address is confirmed."; }
        catch (error) { confirmedNotice = error instanceof Error ? error.message : "The link did not work. Send a new one."; }
      }
      for (const host of dataHosts) await renderData(host, { page: confirmedNotice });
    })();
  }

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-account-action]")) {
    button.onclick = async () => {
      if (button.dataset.confirm && !window.confirm(button.dataset.confirm)) return;
      button.disabled = true;
      try { await request(button.dataset.accountAction!, "POST", {}); window.location.reload(); }
      catch (error) { notice(error instanceof Error ? error.message : "Could not update your account."); button.disabled = false; }
    };
  }
})();
