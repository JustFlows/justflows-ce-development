// SPDX-License-Identifier: MIT

import { PLUGIN_DELETE_CONTENT_SETTING, PLUGIN_DELETE_DATA_SETTING } from "@justflows/sdk";

/** The two keep/delete choices a plugin can offer for when it is deleted. */
export const UNINSTALL_CHOICE_KEYS: readonly string[] = [
  PLUGIN_DELETE_DATA_SETTING,
  PLUGIN_DELETE_CONTENT_SETTING,
];

function asBoolean(value: unknown): boolean | undefined {
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return undefined;
}

/**
 * The default a plugin declares for one of its uninstall choices, or
 * `undefined` when its manifest does not offer that setting.
 *
 * A declared setting without a default is an unticked checkbox on the
 * settings screen, so it counts as `false`.
 */
export function declaredUninstallDefault(manifest: unknown, key: string): boolean | undefined {
  if (!manifest || typeof manifest !== "object") return undefined;
  const schema = (manifest as { settingsSchema?: unknown }).settingsSchema;
  if (!schema || typeof schema !== "object") return undefined;
  const field = (schema as Record<string, unknown>)[key];
  if (!field || typeof field !== "object") return undefined;
  return asBoolean((field as { default?: unknown }).default) ?? false;
}

/**
 * Whether a plugin's data (or content) goes when it is deleted.
 *
 * A saved choice wins. A choice never saved falls back to the default the
 * manifest declares, which is what the settings screen shows, so an unticked
 * box never deletes anything. A plugin that offers no such setting keeps the
 * old behaviour and is cleaned up.
 */
export function resolveUninstallChoice(stored: unknown, manifest: unknown, key: string): boolean {
  if (stored !== undefined && stored !== null) return asBoolean(stored) ?? Boolean(stored);
  return declaredUninstallDefault(manifest, key) ?? true;
}
