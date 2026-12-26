// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { sanitizeEmailHtml, sanitizePlainText } from "@justflows/blocks";
import { getDb } from "../database/db.js";
import { getActiveLocaleCodes, getDefaultLocale } from "../i18n/languages-db.js";
import { getSiteId } from "../settings/site-settings.js";
import { frontendShopperLocale } from "../auth/frontend-shoppers.js";
import { isInstallationRootRequest } from "../tenancy/access.js";
import { emailSiteOrigin, withAbsoluteLogos } from "./email-asset-url.js";
import { applyConditions, replaceVariables, templateTags } from "./template-tags.js";
import { sqlTimestamp as now } from "../database/sql-time.js";


export type EmailVariableKind = "text" | "url";

export interface EmailVariableDefinition {
  key: string;
  label: string;
  description: string;
  kind: EmailVariableKind;
  example: string;
  required?: boolean;
}

export interface EmailTemplateDefinition {
  key: string;
  owner: string;
  label: string;
  description: string;
  purpose: "account" | "security" | "administrative";
  recipient: "user" | "administrator";
  disableSafe: boolean;
  /** Sent only by the installation's root site, so other sites do not list it. */
  platformOnly?: boolean;
  variables: EmailVariableDefinition[];
  defaults: { subject: string; preheader: string; html: string; text: string };
  localizedDefaults?: Record<string, { subject: string; preheader: string; html: string; text: string }>;
}

const commonVariables: EmailVariableDefinition[] = [
  { key: "site_name", label: "Site name", description: "The configured site name.", kind: "text", example: "Acme Studio", required: true },
  /** Optional: a frontend client's member may have no name, and the templates greet them without one (#417). */
  { key: "display_name", label: "Display name", description: "The recipient's public display name. Can be empty: use {{#if display_name}} around it.", kind: "text", example: "Alex" },
];

const actionVariables: EmailVariableDefinition[] = [
  ...commonVariables,
  { key: "action_url", label: "Action URL", description: "A server-generated, time-limited destination.", kind: "url", example: "https://example.com/account/action", required: true },
  { key: "expiration", label: "Expiration", description: "How long the action link remains valid.", kind: "text", example: "60 minutes" },
];

const securityVariables: EmailVariableDefinition[] = [
  ...commonVariables,
  { key: "support_email", label: "Support email", description: "The configured administration contact.", kind: "text", example: "support@example.com" },
];

function template(input: Omit<EmailTemplateDefinition, "owner">): EmailTemplateDefinition {
  return { owner: "core", ...input };
}

/** Subject, preheader and bodies of one built-in translation. */
type LocalizedCopy = { subject: string; preheader: string; html: string; text: string };

/**
 * Built-in Dutch texts for the member account emails (#417), used when a site
 * has not written its own version in that language. Other languages fall back
 * to the English defaults.
 */
const DUTCH_ACCOUNT_EMAILS: Record<"core.registration-confirm" | "core.account-created" | "core.password-reset" | "core.password-changed", LocalizedCopy> = {
  "core.registration-confirm": {
    subject: "Bevestig je e-mailadres voor {{site_name}}",
    preheader: "Nog één stap: bevestig je e-mailadres.",
    html: "<h1>Bevestig je e-mailadres</h1><p>Hallo{{#if display_name}} {{display_name}}{{/if}},</p><p>Bedankt voor het aanmaken van een account bij <strong>{{site_name}}</strong>. Bevestig dat dit e-mailadres van jou is om je account af te maken.</p><p><a href=\"{{action_url}}\">Mijn e-mailadres bevestigen</a></p><p>{{#if expiration}}Deze link verloopt over {{expiration}}. Daarna kun je een nieuwe aanvragen als je inlogt.{{/if}}</p><p>Heb je dit account niet zelf aangemaakt? Dan kun je deze e-mail negeren. Het account werkt pas als het e-mailadres is bevestigd.</p>",
    text: "Hallo{{#if display_name}} {{display_name}}{{/if}},\n\nBedankt voor het aanmaken van een account bij {{site_name}}. Bevestig dat dit e-mailadres van jou is om je account af te maken:\n\n{{action_url}}\n\n{{#if expiration}}Deze link verloopt over {{expiration}}. Daarna kun je een nieuwe aanvragen als je inlogt.\n\n{{/if}}Heb je dit account niet zelf aangemaakt? Dan kun je deze e-mail negeren. Het account werkt pas als het e-mailadres is bevestigd.",
  },
  "core.account-created": {
    subject: "Je account bij {{site_name}} is klaar",
    preheader: "Je account is aangemaakt.",
    html: "<h1>Welkom{{#if display_name}}, {{display_name}}{{/if}}</h1><p>Je account bij <strong>{{site_name}}</strong> is klaar.</p><p><a href=\"{{action_url}}\">Inloggen op je account</a></p>{{#if username}}<p>Gebruikersnaam: <strong>{{username}}</strong></p>{{/if}}",
    text: "Welkom{{#if display_name}}, {{display_name}}{{/if}}\n\nJe account bij {{site_name}} is klaar.\n\nInloggen: {{action_url}}{{#if username}}\nGebruikersnaam: {{username}}{{/if}}",
  },
  "core.password-reset": {
    subject: "Stel een nieuw wachtwoord in voor {{site_name}}",
    preheader: "Met deze link kies je een nieuw wachtwoord.",
    html: "<h1>Nieuw wachtwoord</h1><p>Hallo{{#if display_name}} {{display_name}}{{/if}},</p><p>We kregen een verzoek om het wachtwoord van je account bij {{site_name}} opnieuw in te stellen.</p><p><a href=\"{{action_url}}\">Kies een nieuw wachtwoord</a></p><p>{{#if expiration}}Deze link verloopt over {{expiration}}.{{/if}}</p><p>Heb je dit niet zelf aangevraagd? Dan kun je deze e-mail negeren.</p>",
    text: "Hallo{{#if display_name}} {{display_name}}{{/if}},\n\nKies een nieuw wachtwoord voor je account bij {{site_name}}: {{action_url}}\n\n{{#if expiration}}Deze link verloopt over {{expiration}}. {{/if}}Heb je dit niet zelf aangevraagd? Dan kun je deze e-mail negeren.",
  },
  "core.password-changed": {
    subject: "Je wachtwoord voor {{site_name}} is gewijzigd",
    preheader: "Er is een beveiligingswijziging gedaan in je account.",
    html: "<h1>Wachtwoord gewijzigd</h1><p>Hallo{{#if display_name}} {{display_name}}{{/if}},</p><p>Het wachtwoord van je account bij {{site_name}} is zojuist gewijzigd.</p><p>Was jij dit niet? Neem dan direct contact op met {{support_email}}. Je bent op alle andere apparaten uitgelogd.</p>",
    text: "Hallo{{#if display_name}} {{display_name}}{{/if}},\n\nHet wachtwoord van je account bij {{site_name}} is zojuist gewijzigd.\n\nWas jij dit niet? Neem dan direct contact op met {{support_email}}. Je bent op alle andere apparaten uitgelogd.",
  },
};

const CORE_TEMPLATES: EmailTemplateDefinition[] = [
  template({ key: "core.registration-confirm", label: "Confirm your registration", description: "Sent when someone registers on the site and members must confirm their email (Settings → General → Membership). Its link confirms the address; they can sign in after that.", purpose: "account", recipient: "user", disableSafe: false, variables: actionVariables, localizedDefaults: { nl: DUTCH_ACCOUNT_EMAILS["core.registration-confirm"] }, defaults: { subject: "Confirm your email for {{site_name}}", preheader: "One step left: confirm your email address.", html: "<h1>Confirm your email</h1><p>Hello {{display_name}},</p><p>Thanks for creating an account at <strong>{{site_name}}</strong>. Confirm that this email address is yours to finish it.</p><p><a href=\"{{action_url}}\">Confirm my email address</a></p><p>{{#if expiration}}This link expires in {{expiration}}. After that you can ask for a new one when you sign in.{{/if}}</p><p>If you did not create this account, you can ignore this email. It cannot be used until the address is confirmed.</p>", text: "Hello {{display_name}},\n\nThanks for creating an account at {{site_name}}. Confirm that this email address is yours to finish it:\n\n{{action_url}}\n\nThis link expires in {{expiration}}. After that you can ask for a new one when you sign in.\n\nIf you did not create this account, you can ignore this email. It cannot be used until the address is confirmed." } }),
  template({ key: "core.account-created", label: "Account created", description: "Welcomes someone who registered on the site and links to sign in. When members must confirm their email, it is sent once the address is confirmed.", purpose: "account", recipient: "user", disableSafe: false, variables: [...actionVariables, { key: "username", label: "Username", description: "The account username.", kind: "text", example: "alex" }], localizedDefaults: { nl: DUTCH_ACCOUNT_EMAILS["core.account-created"] }, defaults: { subject: "Your account at {{site_name}} is ready", preheader: "Your account has been created.", html: "<h1>Welcome{{#if display_name}}, {{display_name}}{{/if}}</h1><p>Your account at <strong>{{site_name}}</strong> is ready.</p><p><a href=\"{{action_url}}\">Sign in to your account</a></p>{{#if username}}<p>Username: <strong>{{username}}</strong></p>{{/if}}", text: "Welcome{{#if display_name}}, {{display_name}}{{/if}}\n\nYour account at {{site_name}} is ready.\n\nSign in: {{action_url}}{{#if username}}\nUsername: {{username}}{{/if}}" } }),
  template({ key: "core.account-invite", label: "Account invitation", description: "Lets a person an account was made for choose their password.", purpose: "account", recipient: "user", disableSafe: false, variables: [...actionVariables, { key: "username", label: "Username", description: "The account username.", kind: "text", example: "alex" }], defaults: { subject: "Your account at {{site_name}}", preheader: "Choose a password to sign in.", html: "<h1>Welcome, {{display_name}}</h1><p>An account at <strong>{{site_name}}</strong> was made for you.</p><p><a href=\"{{action_url}}\">Choose your password</a></p><p>Username: <strong>{{username}}</strong></p><p>{{#if expiration}}This link works once and expires in {{expiration}}.{{/if}}</p>", text: "Welcome, {{display_name}}\n\nAn account at {{site_name}} was made for you.\n\nChoose your password: {{action_url}}\nUsername: {{username}}\n\nThis link works once and expires in {{expiration}}." } }),
  template({ key: "core.password-reset", label: "Password reset", description: "Delivers the single-use password reset link.", purpose: "security", recipient: "user", disableSafe: false, variables: actionVariables, localizedDefaults: { nl: DUTCH_ACCOUNT_EMAILS["core.password-reset"] }, defaults: { subject: "Reset your {{site_name}} password", preheader: "Use this link to choose a new password.", html: "<h1>Reset your password</h1><p>Hello {{display_name}},</p><p>We received a request to reset your {{site_name}} password.</p><p><a href=\"{{action_url}}\">Choose a new password</a></p><p>{{#if expiration}}This link expires in {{expiration}}.{{/if}}</p><p>If you did not request this, you can ignore this email.</p>", text: "Hello {{display_name}},\n\nReset your {{site_name}} password: {{action_url}}\n\nThis link expires in {{expiration}}. If you did not request this, ignore this email." } }),
  template({ key: "core.password-changed", label: "Password changed", description: "Security notice after a password change.", purpose: "security", recipient: "user", disableSafe: false, variables: securityVariables, localizedDefaults: { nl: DUTCH_ACCOUNT_EMAILS["core.password-changed"] }, defaults: { subject: "Your {{site_name}} password was changed", preheader: "A security change was made to your account.", html: "<h1>Password changed</h1><p>Hello {{display_name}},</p><p>The password on your {{site_name}} account was just changed.</p><p>If this was not you, contact {{support_email}} immediately. All other sessions have been signed out.</p>", text: "Hello {{display_name}},\n\nThe password on your {{site_name}} account was just changed.\n\nIf this was not you, contact {{support_email}} immediately. All other sessions have been signed out." } }),
  template({ key: "core.email-verification", label: "Email verification", description: "Confirms ownership of a new email address.", purpose: "account", recipient: "user", disableSafe: false, variables: actionVariables, defaults: { subject: "Verify your email for {{site_name}}", preheader: "Confirm this email address.", html: "<h1>Verify your email</h1><p>Hello {{display_name}},</p><p><a href=\"{{action_url}}\">Verify this email address</a></p><p>{{#if expiration}}This link expires in {{expiration}}.{{/if}}</p>", text: "Hello {{display_name}},\n\nVerify your email for {{site_name}}: {{action_url}}\n\nThis link expires in {{expiration}}." } }),
  template({ key: "core.two-factor-enabled", label: "Two-factor enabled", description: "Security notice after two-factor authentication is enabled.", purpose: "security", recipient: "user", disableSafe: false, variables: securityVariables, defaults: { subject: "Two-factor authentication is on", preheader: "Your account security changed.", html: "<h1>Two-factor authentication is on</h1><p>Hello {{display_name}},</p><p>Two-factor authentication was enabled for your {{site_name}} account.</p><p>If this was not you, contact {{support_email}} immediately.</p>", text: "Hello {{display_name}},\n\nTwo-factor authentication was enabled for your {{site_name}} account. If this was not you, contact {{support_email}} immediately." } }),
  template({ key: "core.two-factor-disabled", label: "Two-factor disabled", description: "Security notice after two-factor authentication is disabled.", purpose: "security", recipient: "user", disableSafe: false, variables: securityVariables, defaults: { subject: "Two-factor authentication is off", preheader: "Your account security changed.", html: "<h1>Two-factor authentication is off</h1><p>Hello {{display_name}},</p><p>Two-factor authentication was disabled for your {{site_name}} account.</p><p>If this was not you, contact {{support_email}} immediately.</p>", text: "Hello {{display_name}},\n\nTwo-factor authentication was disabled for your {{site_name}} account. If this was not you, contact {{support_email}} immediately." } }),
  template({ key: "core.security-alert", label: "Security alert", description: "General high-priority account security warning.", purpose: "security", recipient: "user", disableSafe: false, variables: [...securityVariables, { key: "alert", label: "Alert", description: "A safe description generated by the server.", kind: "text", example: "A new sign-in was detected.", required: true }, { key: "request_ip", label: "Request IP", description: "A coarse request IP summary, when available.", kind: "text", example: "192.0.2.x" }], defaults: { subject: "Security alert for {{site_name}}", preheader: "Please review recent account activity.", html: "<h1>Security alert</h1><p>Hello {{display_name}},</p><p>{{alert}}</p><p>{{#if request_ip}}Request IP: {{request_ip}}{{/if}}</p><p>If this was not you, contact {{support_email}} immediately.</p>", text: "Hello {{display_name}},\n\n{{alert}}\n{{#if request_ip}}Request IP: {{request_ip}}{{/if}}\n\nIf this was not you, contact {{support_email}} immediately." } }),
  template({ key: "core.data-address-confirmation", label: "Your data: confirm email address", description: "Sends a member the link that confirms their email address before they can see, download, or ask to remove their data.", purpose: "security", recipient: "user", disableSafe: false, variables: actionVariables, defaults: { subject: "Confirm your email address to see your data at {{site_name}}", preheader: "Open this link while you are signed in.", html: "<h1>Confirm your email address</h1><p>Hello {{display_name}},</p><p>You asked to see your data at {{site_name}}. Some of it, such as bookings or orders placed before you had an account, is found by your email address. Open this link while you are signed in to confirm the address is yours:</p><p><a href=\"{{action_url}}\">Confirm my email address</a></p><p>{{#if expiration}}This link expires in {{expiration}}.{{/if}} If you did not ask for this, you can ignore this email.</p>", text: "Hello {{display_name}},\n\nYou asked to see your data at {{site_name}}. Some of it, such as bookings or orders placed before you had an account, is found by your email address. Open this link while you are signed in to confirm the address is yours:\n\n{{action_url}}\n\nThis link expires in {{expiration}}. If you did not ask for this, you can ignore this email." } }),
  template({ key: "core.data-request-received", label: "Data removal request received", description: "Confirms a member's request to remove their data and says when it will be answered.", purpose: "account", recipient: "user", disableSafe: false, variables: [...commonVariables, { key: "due_date", label: "Answer by", description: "The date the request will be answered by.", kind: "text", example: "2026-12-17", required: true }], defaults: { subject: "We received your request to remove your data", preheader: "We will answer by {{due_date}}.", html: "<h1>We received your request</h1><p>Hello {{display_name}},</p><p>You asked {{site_name}} to remove your data. We will answer by <strong>{{due_date}}</strong>.</p><p>Until then you can still sign in, download your data, or withdraw the request on your Your data page.</p><p>Records the law requires us to keep, such as invoices, are kept for as long as the law says and then removed.</p>", text: "Hello {{display_name}},\n\nYou asked {{site_name}} to remove your data. We will answer by {{due_date}}.\n\nUntil then you can still sign in, download your data, or withdraw the request on your Your data page.\n\nRecords the law requires us to keep, such as invoices, are kept for as long as the law says and then removed." } }),
  template({ key: "core.data-request-completed", label: "Data removed", description: "Tells a member their data was removed and their account deleted, and what the law requires to be kept.", purpose: "account", recipient: "user", disableSafe: false, variables: [...commonVariables, { key: "kept", label: "Kept by law", description: "Records kept because the law requires it, with the date each is removed. Generated by the server.", kind: "text", example: "Shop: 2 orders, payments, and refunds, until 2034-01-01", required: true }], defaults: { subject: "Your data at {{site_name}} was removed", preheader: "Your account was deleted.", html: "<h1>Your data was removed</h1><p>Hello {{display_name}},</p><p>As you asked, {{site_name}} removed your data and deleted your account.</p><p>Kept because the law requires it: {{kept}}</p><p>This is the last email you get from us about your account.</p>", text: "Hello {{display_name}},\n\nAs you asked, {{site_name}} removed your data and deleted your account.\n\nKept because the law requires it: {{kept}}\n\nThis is the last email you get from us about your account." } }),
  template({ key: "core.data-request-declined", label: "Data removal request declined", description: "Tells a member their request to remove their data was declined, and why.", purpose: "account", recipient: "user", disableSafe: false, variables: [...commonVariables, { key: "reason", label: "Reason", description: "Why the request was declined, as the administrator wrote it.", kind: "text", example: "An order you placed is still being delivered.", required: true }], defaults: { subject: "About your request to remove your data", preheader: "Your request was not carried out.", html: "<h1>Your request was not carried out</h1><p>Hello {{display_name}},</p><p>{{site_name}} did not remove your data, for this reason:</p><p>{{reason}}</p><p>You can ask again on your Your data page, or reply to this email.</p>", text: "Hello {{display_name}},\n\n{{site_name}} did not remove your data, for this reason:\n\n{{reason}}\n\nYou can ask again on your Your data page, or reply to this email." } }),
  template({ key: "core.data-request-admin", label: "Data removal request (administrator)", description: "Tells the site administrator a member asked for their data to be removed, and by when to answer.", purpose: "administrative", recipient: "administrator", disableSafe: true, variables: [{ key: "site_name", label: "Site name", description: "The configured site name.", kind: "text", example: "Acme Studio", required: true }, { key: "member_name", label: "Member", description: "The display name of the member who asked.", kind: "text", example: "Alex", required: true }, { key: "due_date", label: "Answer by", description: "The date the request must be answered by.", kind: "text", example: "2026-12-17", required: true }, { key: "note", label: "Member's note", description: "What the member wrote with the request, if anything.", kind: "text", example: "Please also remove my newsletter signup." }, { key: "action_url", label: "Data requests URL", description: "The Data requests page in the admin.", kind: "url", example: "https://example.com/admin/settings/data-requests", required: true }], defaults: { subject: "[{{site_name}}] New data removal request", preheader: "Answer by {{due_date}}.", html: "<h1>New data removal request</h1><p>{{member_name}} asked for their data to be removed. Answer by <strong>{{due_date}}</strong>.</p><p>{{#if note}}Their note: {{note}}{{/if}}</p><p><a href=\"{{action_url}}\">Open Data requests</a></p>", text: "{{member_name}} asked for their data to be removed. Answer by {{due_date}}.\n\n{{#if note}}Their note: {{note}}{{/if}}\n\nOpen Data requests: {{action_url}}" } }),
  template({ key: "core.admin-notification", label: "Administrative notification", description: "Notifies the site administrator about system activity.", purpose: "administrative", recipient: "administrator", disableSafe: true, variables: [{ key: "site_name", label: "Site name", description: "The configured site name.", kind: "text", example: "Acme Studio", required: true }, { key: "title", label: "Title", description: "A server-generated event title.", kind: "text", example: "New user registration", required: true }, { key: "message", label: "Message", description: "A server-generated event summary.", kind: "text", example: "A new user registered.", required: true }], defaults: { subject: "[{{site_name}}] {{title}}", preheader: "{{title}}", html: "<h1>{{title}}</h1><p>{{message}}</p>", text: "{{title}}\n\n{{message}}" } }),
  template({ key: "core.site-created", label: "Site created", description: "Sends a new site's owner the site address, the admin sign-in address and the email to sign in with, when a workspace is created.", purpose: "account", recipient: "user", disableSafe: false, platformOnly: true, variables: [...securityVariables, { key: "new_site_name", label: "New site name", description: "The name of the site that was created.", kind: "text", example: "Acme Studio", required: true }, { key: "site_url", label: "Site URL", description: "The new site's public address.", kind: "url", example: "https://acme.example.com", required: true }, { key: "admin_url", label: "Admin sign-in URL", description: "The new site's admin sign-in address under its admin path.", kind: "url", example: "https://acme.example.com/admin/login", required: true }, { key: "login_email", label: "Sign-in email", description: "The email address the owner signs in with.", kind: "text", example: "owner@example.com", required: true }], defaults: { subject: "Your site {{new_site_name}} is ready", preheader: "Your new site and where to sign in.", html: "<h1>Your site is ready</h1><p>Hello {{display_name}},</p><p>Your site <strong>{{new_site_name}}</strong> has been created. Keep this email: it has everything you need to get back to it.</p><p>Site: <a href=\"{{site_url}}\">{{site_url}}</a></p><p>Admin sign-in: <a href=\"{{admin_url}}\">{{admin_url}}</a></p><p>Sign-in email: <strong>{{login_email}}</strong></p><p>Sign in with this email address and your password. If you forget your password, use the reset link on the sign-in page.</p><p>{{#if support_email}}Questions? Contact {{support_email}}.{{/if}}</p>", text: "Hello {{display_name}},\n\nYour site {{new_site_name}} has been created. Keep this email: it has everything you need to get back to it.\n\nSite: {{site_url}}\nAdmin sign-in: {{admin_url}}\nSign-in email: {{login_email}}\n\nSign in with this email address and your password. If you forget your password, use the reset link on the sign-in page.\n\n{{#if support_email}}Questions? Contact {{support_email}}.{{/if}}" } }),
  template({ key: "core.signup-verify", label: "Confirm your signup", description: "Asks a new owner to confirm their email address before their site is created, when public signup sends a verification email.", purpose: "account", recipient: "user", disableSafe: false, platformOnly: true, variables: [...actionVariables, { key: "new_site_name", label: "New site name", description: "The name of the site that will be created.", kind: "text", example: "Acme Studio", required: true }, { key: "new_site_address", label: "New site address", description: "The address the new site will have.", kind: "text", example: "acme.example.com", required: true }], defaults: { subject: "Confirm your email to create {{new_site_name}}", preheader: "One step left: confirm your email address.", html: "<h1>Confirm your email</h1><p>Hello {{display_name}},</p><p>Confirm your email address to create your site <strong>{{new_site_name}}</strong> at {{new_site_address}}.</p><p><a href=\"{{action_url}}\">Confirm and create my site</a></p><p>This link is valid for {{expiration}}. After that the signup is deleted and you can sign up again.</p><p>If you did not sign up, you can ignore this email. No site is created.</p>", text: "Hello {{display_name}},\n\nConfirm your email address to create your site {{new_site_name}} at {{new_site_address}}:\n\n{{action_url}}\n\nThis link is valid for {{expiration}}. After that the signup is deleted and you can sign up again.\n\nIf you did not sign up, you can ignore this email. No site is created." } }),
  template({ key: "core.owned-sites", label: "Your sites", description: "Lists the sites an owner has, with each site's admin sign-in address, when they ask for them by email.", purpose: "account", recipient: "user", disableSafe: false, platformOnly: true, variables: [...commonVariables, { key: "site_list", label: "Site list", description: "Per site: its name, its address, and its admin sign-in address. Generated by the server.", kind: "text", example: "Acme Studio\nSite: https://acme.example.com\nAdmin: https://acme.example.com/admin/login", required: true }], defaults: { subject: "Your sites", preheader: "The sites that belong to this email address.", html: "<h1>Your sites</h1><p>Hello {{display_name}},</p><p>You asked which sites belong to this email address. Here they are, with the address where you sign in to each site's admin:</p><p>{{site_list}}</p><p>Keep this email private. Your admin address is only for you.</p><p>If you did not ask for this, you can ignore this email.</p>", text: "Hello {{display_name}},\n\nYou asked which sites belong to this email address. Here they are, with the address where you sign in to each site's admin:\n\n{{site_list}}\n\nKeep this email private. Your admin address is only for you.\n\nIf you did not ask for this, you can ignore this email." } }),
];

const definitions = new Map(CORE_TEMPLATES.map((item) => [item.key, item]));

export function registerEmailTemplate(definition: EmailTemplateDefinition): () => void {
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(definition.key)) throw new Error("Invalid email template key");
  if (definitions.has(definition.key)) throw new Error(`Email template ${definition.key} is already registered`);
  definitions.set(definition.key, definition);
  return () => definitions.delete(definition.key);
}

export function listEmailTemplateDefinitions(): EmailTemplateDefinition[] {
  return [...definitions.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** The built-in translation's key for a locale: the exact tag, else its language (`nl-NL` uses `nl`). */
function localizedDefaultKey(definition: EmailTemplateDefinition, locale: string): string | null {
  const translations = definition.localizedDefaults;
  if (!translations) return null;
  if (translations[locale]) return locale;
  const language = primaryLanguage(locale);
  return translations[language] ? language : null;
}

export function defaultEmailTemplateContent(
  definition: EmailTemplateDefinition,
  locale: string,
): EmailTemplateDefinition["defaults"] {
  const key = localizedDefaultKey(definition, locale);
  return key ? (definition.localizedDefaults?.[key] ?? definition.defaults) : definition.defaults;
}

/** The language part of a BCP 47 tag, lower case: `en` for `en-NL`. */
function primaryLanguage(tag: string): string {
  return (tag.split("-")[0] ?? tag).toLowerCase();
}

/**
 * The site language closest to a requested one (#417): the same tag (any
 * case), then a language with the same language part (`en-NL` finds `en` or
 * `en-GB`). Null when the site has no such language.
 * @param requested a BCP 47 tag, such as a frontend shopper's
 * @param codes the site's active language codes
 */
export function closestSiteLocale(requested: string, codes: readonly string[]): string | null {
  const exact = codes.find((code) => code.toLowerCase() === requested.toLowerCase());
  if (exact) return exact;
  const language = primaryLanguage(requested);
  return codes.find((code) => code.toLowerCase() === language) ?? codes.find((code) => primaryLanguage(code) === language) ?? null;
}

/**
 * A duration in minutes in words, in the largest whole unit: "3 days",
 * "1 hour", "30 minutes", or the same in another language.
 * @param minutes the duration
 * @param locale the email's language; an unknown tag writes English
 */
export function formatDuration(minutes: number, locale: string): string {
  const [unit, amount] = minutes % 1440 === 0 && minutes >= 1440 ? ["day", minutes / 1440] as const : minutes % 60 === 0 && minutes >= 60 ? ["hour", minutes / 60] as const : ["minute", minutes] as const;
  let tag = "en";
  try {
    tag = Intl.getCanonicalLocales(locale)[0] ?? "en";
  } catch {
    /** Not a language tag: English. */
  }
  return new Intl.NumberFormat(tag, { style: "unit", unit, unitDisplay: "long" }).format(amount);
}

/** Whether a template is written to the member it concerns, rather than to staff. */
export function isMemberTemplate(key: string): boolean {
  return definitions.get(key)?.recipient === "user";
}

/**
 * The language to send a template in: the one asked for; else, for an email
 * to a member during a frontend client's request, the shopper's language
 * (#417); else none, which is the site default. Staff emails never follow
 * the shopper.
 * @param key the template
 * @param locale a language the caller asked for
 */
export function templateMailLocale(key: string, locale?: string): string | undefined {
  if (locale) return locale;
  return isMemberTemplate(key) ? frontendShopperLocale() ?? undefined : undefined;
}

export interface EmailDesign {
  logoUrl: string;
  darkLogoUrl: string;
  accentColor: string;
  pageBackground: string;
  contentBackground: string;
  textColor: string;
  fontFamily: string;
  contentWidth: number;
  radius: number;
  alignment: "left" | "center";
  companyName: string;
  address: string;
  supportContact: string;
  footerText: string;
}

/**
 * The default footer sentence. It is only true for the core's own system
 * emails (account, security and administrator notices), so other emails, such
 * as plugin messages, newsletters or order emails, leave it out. A footer text
 * the site wrote itself is shown on every email.
 */
export const SYSTEM_FOOTER_TEXT = "You received this system notification because you have an account or administrative role.";

export const DEFAULT_EMAIL_DESIGN: EmailDesign = { logoUrl: "", darkLogoUrl: "", accentColor: "#2563eb", pageBackground: "#f3f4f6", contentBackground: "#ffffff", textColor: "#172033", fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", contentWidth: 600, radius: 12, alignment: "left", companyName: "", address: "", supportContact: "", footerText: SYSTEM_FOOTER_TEXT };

/** The design fields one send may replace. Identity (company, address, support) stays the site's. */
export type EmailDesignOverride = Partial<Pick<EmailDesign, "logoUrl" | "darkLogoUrl" | "accentColor" | "pageBackground" | "contentBackground" | "textColor" | "fontFamily" | "contentWidth" | "radius" | "alignment" | "footerText">>;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** Font stacks: names, commas, spaces, quotes and hyphens only, so a value cannot leave its `style` attribute. */
const FONT_STACK = /^[A-Za-z0-9 ,'\-]{1,300}$/;

function assetOk(value: string): boolean {
  return value === "" || value.startsWith("/uploads/") || /^https:\/\/[^\s"'<>]+$/i.test(value);
}

/**
 * A one-off design from an untrusted caller (a plugin), checked with the same
 * limits as Admin → Emails → Design. Throws on a value that is not allowed.
 */
export function checkEmailDesignOverride(raw: unknown): EmailDesignOverride | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("design must be an object");
  const input = raw as Record<string, unknown>;
  const out: EmailDesignOverride = {};
  for (const key of ["accentColor", "pageBackground", "contentBackground", "textColor"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string" || !HEX_COLOR.test(input[key] as string)) throw new Error(`design.${key} must be a colour like #1a2b3c`);
    out[key] = input[key] as string;
  }
  if (input["fontFamily"] !== undefined) {
    if (typeof input["fontFamily"] !== "string" || !FONT_STACK.test(input["fontFamily"])) throw new Error("design.fontFamily is not a font stack");
    out.fontFamily = input["fontFamily"];
  }
  if (input["contentWidth"] !== undefined) {
    const width = Number(input["contentWidth"]);
    if (!Number.isInteger(width) || width < 320 || width > 800) throw new Error("design.contentWidth must be 320 to 800");
    out.contentWidth = width;
  }
  if (input["radius"] !== undefined) {
    const radius = Number(input["radius"]);
    if (!Number.isInteger(radius) || radius < 0 || radius > 48) throw new Error("design.radius must be 0 to 48");
    out.radius = radius;
  }
  if (input["alignment"] !== undefined) {
    if (input["alignment"] !== "left" && input["alignment"] !== "center") throw new Error("design.alignment must be left or center");
    out.alignment = input["alignment"];
  }
  for (const key of ["logoUrl", "darkLogoUrl"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string" || (input[key] as string).length > 2048 || !assetOk(input[key] as string)) throw new Error(`design.${key} must be an https or uploaded image`);
    out[key] = input[key] as string;
  }
  if (input["footerText"] !== undefined) {
    if (typeof input["footerText"] !== "string" || input["footerText"].length > 1000) throw new Error("design.footerText is too long");
    out.footerText = input["footerText"];
  }
  return Object.keys(out).length ? out : undefined;
}

type TemplateRow = { id: string; template_key: string; owner: string; locale: string; version: number; status: string; enabled: boolean | number; sender_name: string | null; reply_to_policy: string; subject: string; preheader: string; html_content: string; text_content: string; created_at: string; published_at: string | null };

export async function getEmailDesign(siteId: string, status: "draft" | "published" = "draft"): Promise<{ design: EmailDesign; version: number; status: string }> {
  const rows = await (await getDb()).query<{ design: string; version: number; status: string }>("SELECT design, version, status FROM email_design_versions WHERE site_id = ? AND status = ? ORDER BY version DESC LIMIT 1", [siteId, status]);
  const fallback = status === "draft" ? await (await getDb()).query<{ design: string; version: number; status: string }>("SELECT design, version, status FROM email_design_versions WHERE site_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1", [siteId]) : [];
  const row = rows[0] ?? fallback[0];
  if (!row) return { design: DEFAULT_EMAIL_DESIGN, version: 0, status: "default" };
  try { return { design: { ...DEFAULT_EMAIL_DESIGN, ...JSON.parse(row.design) }, version: Number(row.version), status: row.status }; } catch { return { design: DEFAULT_EMAIL_DESIGN, version: 0, status: "default" }; }
}

export async function saveEmailDesign(siteId: string, design: EmailDesign, userId: string, publish: boolean): Promise<number> {
  const db = await getDb();
  const rows = await db.query<{ version: number }>("SELECT version FROM email_design_versions WHERE site_id = ? ORDER BY version DESC LIMIT 1", [siteId]);
  const version = Number(rows[0]?.version ?? 0) + 1;
  await db.run("UPDATE email_design_versions SET status = 'archived' WHERE site_id = ? AND status = ?", [siteId, publish ? "published" : "draft"]);
  if (publish) await db.run("UPDATE email_design_versions SET status = 'archived' WHERE site_id = ? AND status = 'draft'", [siteId]);
  const timestamp = now();
  await db.run("INSERT INTO email_design_versions (id, site_id, version, status, design, created_by, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [randomUUID(), siteId, version, publish ? "published" : "draft", JSON.stringify(design), userId, timestamp, publish ? timestamp : null]);
  return version;
}

export async function getTemplateRow(siteId: string, key: string, locale: string, status: "draft" | "published" = "draft"): Promise<TemplateRow | null> {
  const db = await getDb();
  const exact = await db.query<TemplateRow>("SELECT * FROM email_template_versions WHERE site_id = ? AND template_key = ? AND locale = ? AND status = ? ORDER BY version DESC LIMIT 1", [siteId, key, locale, status]);
  if (exact[0]) return exact[0];
  if (status === "draft") {
    const published = await db.query<TemplateRow>("SELECT * FROM email_template_versions WHERE site_id = ? AND template_key = ? AND locale = ? AND status = 'published' ORDER BY version DESC LIMIT 1", [siteId, key, locale]);
    if (published[0]) return published[0];
  }
  return null;
}

export async function saveEmailTemplate(siteId: string, key: string, locale: string, input: { enabled: boolean; senderName: string; replyToPolicy: "global" | "none"; subject: string; preheader: string; html: string; text: string }, userId: string, publish: boolean): Promise<number> {
  const definition = definitions.get(key);
  if (!definition) throw new Error("Unknown email template");
  const db = await getDb();
  const rows = await db.query<{ version: number }>("SELECT version FROM email_template_versions WHERE site_id = ? AND template_key = ? AND locale = ? ORDER BY version DESC LIMIT 1", [siteId, key, locale]);
  const version = Number(rows[0]?.version ?? 0) + 1;
  await db.run("UPDATE email_template_versions SET status = 'archived' WHERE site_id = ? AND template_key = ? AND locale = ? AND status = ?", [siteId, key, locale, publish ? "published" : "draft"]);
  if (publish) await db.run("UPDATE email_template_versions SET status = 'archived' WHERE site_id = ? AND template_key = ? AND locale = ? AND status = 'draft'", [siteId, key, locale]);
  const timestamp = now();
  await db.run("INSERT INTO email_template_versions (id, site_id, template_key, owner, locale, version, status, enabled, sender_name, reply_to_policy, subject, preheader, html_content, text_content, created_by, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [randomUUID(), siteId, key, definition.owner, locale, version, publish ? "published" : "draft", input.enabled, input.senderName || null, input.replyToPolicy, input.subject, input.preheader, sanitizeEmailHtml(input.html), sanitizePlainText(input.text), userId, timestamp, publish ? timestamp : null]);
  return version;
}

function htmlEscape(value: string): string { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;"); }
function safeUrl(value: string): string { try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? htmlEscape(url.toString()) : "#"; } catch { return value.startsWith("/") ? htmlEscape(value) : "#"; } }

function interpolate(source: string, definition: EmailTemplateDefinition, values: Record<string, string>, html: boolean): string {
  const allowed = new Map(definition.variables.map((variable) => [variable.key, variable]));
  const rendered = applyConditions(source, (key) => allowed.has(key) && Boolean(values[key]));
  return replaceVariables(rendered, (key) => {
    const variable = allowed.get(key);
    if (!variable) return "";
    const value = String(values[key] ?? "");
    /** Multi-line text values keep their line breaks in HTML. */
    return html ? (variable.kind === "url" ? safeUrl(value) : htmlEscape(value).replace(/\r?\n/g, "<br>")) : value;
  });
}

function validateTemplate(definition: EmailTemplateDefinition, source: { subject: string; html: string; text: string }, values: Record<string, string>): string[] {
  const errors: string[] = [];
  for (const variable of definition.variables) if (variable.required && !values[variable.key]) errors.push(`Missing required variable: ${variable.key}`);
  const known = new Set(definition.variables.map((item) => item.key));
  for (const tag of templateTags(`${source.subject}\n${source.html}\n${source.text}`)) if (tag.key && !known.has(tag.key)) errors.push(`Unknown variable: ${tag.key}`);
  return [...new Set(errors)];
}

/** The footer text for this email: the default system sentence only on system emails. */
export function footerTextFor(design: Pick<EmailDesign, "footerText">, system: boolean): string {
  const text = design.footerText ?? "";
  return !system && text.trim() === SYSTEM_FOOTER_TEXT ? "" : text;
}

function wrapHtml(content: string, preheader: string, design: EmailDesign, system: boolean): string {
  const image = design.logoUrl ? `<img src="${safeUrl(design.logoUrl)}" alt="${htmlEscape(design.companyName || "Site logo")}" style="max-width:180px;max-height:56px">` : "";
  /** Mail apps that follow the reader's dark mode and support `<picture>` show the dark logo; the rest show the light one (justflows-ce#317). */
  const darkSrc = image && design.darkLogoUrl ? safeUrl(design.darkLogoUrl).replaceAll(",", "%2C") : "#";
  const logo = darkSrc !== "#" ? `<picture><source srcset="${darkSrc}" media="(prefers-color-scheme: dark)">${image}</picture>` : image;
  const footerLines = [footerTextFor(design, system), design.address].filter((line) => line && line.trim()).map(htmlEscape);
  const footer = footerLines.length ? `<hr style="border:0;border-top:1px solid #d8dce5;margin:28px 0"><div style="font-size:12px;line-height:1.5;color:#667085">${footerLines.join("<br>")}</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title></title></head><body style="margin:0;background:${design.pageBackground};color:${design.textColor};font-family:${design.fontFamily}"><div style="display:none;max-height:0;overflow:hidden">${htmlEscape(preheader)}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${design.pageBackground}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:${design.contentWidth}px;background:${design.contentBackground};border-radius:${design.radius}px"><tr><td style="padding:32px;text-align:${design.alignment}">${logo}<div style="line-height:1.6">${content}</div>${footer}</td></tr></table></td></tr></table></body></html>`;
}

/**
 * `absoluteAssets` turns library logos (`/uploads/…`) into full addresses on
 * the site's primary domain, for mail that leaves the site; the admin preview
 * leaves them relative so they load from the admin's own origin
 * (justflows-ce#317).
 */
type EmailTemplateSource = { subject: string; preheader: string; html: string; text: string };

/**
 * Fields set on `override` replace the saved template for this render only.
 * An empty string is a real replacement. Omitted fields stay on `base`.
 */
function applyTemplateSource(base: EmailTemplateSource, override?: Partial<EmailTemplateSource>): { source: EmailTemplateSource; override: boolean } {
  if (!override) return { source: base, override: false };
  const source = { ...base };
  let replaced = false;
  if (override.subject !== undefined) { source.subject = override.subject; replaced = true; }
  if (override.preheader !== undefined) { source.preheader = override.preheader; replaced = true; }
  if (override.html !== undefined) { source.html = override.html; replaced = true; }
  if (override.text !== undefined) { source.text = override.text; replaced = true; }
  return { source, override: replaced };
}

export async function renderEmailTemplate(input: { siteId?: string; key: string; locale?: string; values: Record<string, string>; durations?: Record<string, number>; mode?: "draft" | "published"; absoluteAssets?: boolean; source?: Partial<EmailTemplateSource>; design?: EmailDesignOverride }): Promise<{ subject: string; preheader: string; html: string; text: string; version: number; locale: string; fallback: boolean; enabled: boolean; senderName: string; replyToPolicy: string; errors: string[] }> {
  const definition = definitions.get(input.key);
  if (!definition) throw new Error("Unknown email template");
  const siteId = input.siteId ?? await getSiteId();
  if (!siteId) throw new Error("No site found");
  /** A requested language uses the closest site language; one the site does not have stays as asked, for its built-in translation. */
  const locale = input.locale ? (closestSiteLocale(input.locale, await getActiveLocaleCodes(siteId)) ?? input.locale) : await getDefaultLocale(siteId);
  const mode = input.mode ?? "published";
  /** Durations are written in the email's language: `{ expiration: 4320 }` reads "3 days" or "3 dagen". */
  const values = input.durations ? { ...input.values, ...Object.fromEntries(Object.entries(input.durations).map(([key, minutes]) => [key, formatDuration(minutes, locale)])) } : input.values;
  const row = await getTemplateRow(siteId, input.key, locale, mode);
  const defaultLocale = await getDefaultLocale(siteId);
  const fallbackRow = row ?? (locale !== defaultLocale ? await getTemplateRow(siteId, input.key, defaultLocale, mode) : null);
  const builtIn = defaultEmailTemplateContent(definition, locale);
  const stored = fallbackRow ? { subject: fallbackRow.subject, preheader: fallbackRow.preheader, html: fallbackRow.html_content, text: fallbackRow.text_content } : builtIn;
  const applied = applyTemplateSource(stored, input.source);
  /** A one-off design replaces only the fields it sets, for this render. */
  const storedDesign = { ...(await getEmailDesign(siteId, mode)).design, ...input.design };
  const design = input.absoluteAssets ? withAbsoluteLogos(storedDesign, await emailSiteOrigin(siteId)) : storedDesign;
  const rendered = renderEmailSource({ key: input.key, values, source: applied.source, design });
  const errors = rendered.errors;
  /**
   * A published template with a broken customization falls back to the built-in
   * copy. A one-off source does not: the caller asked for that content, and
   * the errors tell them why it cannot be sent.
   */
  const fallback = !fallbackRow || (!applied.override && errors.length > 0);
  const output = !applied.override && errors.length ? renderEmailSource({ key: input.key, values, source: builtIn, design }) : rendered;
  const builtInLocale = localizedDefaultKey(definition, locale) ?? defaultLocale;
  return { ...output, version: fallbackRow?.version ?? 0, locale: fallbackRow?.locale ?? builtInLocale, fallback, enabled: fallbackRow ? Boolean(fallbackRow.enabled) : true, senderName: fallbackRow?.sender_name ?? "", replyToPolicy: fallbackRow?.reply_to_policy ?? "global", errors };
}

export function renderEmailSource(input: { key: string; values: Record<string, string>; source: { subject: string; preheader: string; html: string; text: string }; design: EmailDesign }): { subject: string; preheader: string; html: string; text: string; errors: string[] } {
  const definition = definitions.get(input.key);
  if (!definition) throw new Error("Unknown email template");
  const errors = validateTemplate(definition, input.source, input.values);
  const htmlContent = interpolate(sanitizeEmailHtml(input.source.html), definition, input.values, true);
  const preheader = interpolate(input.source.preheader, definition, input.values, false);
  return { subject: interpolate(input.source.subject.replace(/[\r\n]/g, " "), definition, input.values, false), preheader, html: wrapHtml(htmlContent, preheader, input.design, definition.owner === "core"), text: interpolate(sanitizePlainText(input.source.text), definition, input.values, false), errors };
}

export function previewValues(definition: EmailTemplateDefinition): Record<string, string> { return Object.fromEntries(definition.variables.map((item) => [item.key, item.example])); }

export async function listManagedEmailTemplates(siteId: string, locale: string) {
  const root = isInstallationRootRequest();
  return Promise.all(listEmailTemplateDefinitions().filter((definition) => root || !definition.platformOnly).map(async (definition) => { const row = await getTemplateRow(siteId, definition.key, locale); const builtIn = defaultEmailTemplateContent(definition, locale); return { ...definition, current: row ? { locale: row.locale, version: Number(row.version), status: row.status, enabled: Boolean(row.enabled), senderName: row.sender_name ?? "", replyToPolicy: row.reply_to_policy, subject: row.subject, preheader: row.preheader, html: row.html_content, text: row.text_content, createdAt: row.created_at, publishedAt: row.published_at } : { locale, version: 0, status: "default", enabled: true, senderName: "", replyToPolicy: "global", subject: builtIn.subject, preheader: builtIn.preheader, html: builtIn.html, text: builtIn.text, createdAt: null, publishedAt: null } }; }));
}
