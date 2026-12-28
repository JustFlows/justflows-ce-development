// SPDX-License-Identifier: MIT

/**
 * A person's name on their account.
 *
 * `users.first_name` and `users.last_name` hold the real name, and are the one
 * place for it: plugins read it from the account instead of keeping a copy.
 * `users.display_name` is what other people see, for example next to a comment.
 * It follows the real name, unless the person shows a different name.
 */

/** Longest first or last name an account keeps. */
export const NAME_MAX_LENGTH = 128;
/** Longest display name the `users` table keeps. */
const DISPLAY_NAME_MAX_LENGTH = 255;

export interface PersonName {
  firstName: string;
  lastName: string;
}

export interface NameRow {
  display_name?: unknown;
  first_name?: unknown;
  last_name?: unknown;
}

/** Text on one line without surrounding spaces; anything else is empty. */
function tidy(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** First and last name as one line. */
export function fullName(name: PersonName): string {
  return `${name.firstName} ${name.lastName}`.trim();
}

/** The stored first and last name, both empty when the account has none. */
export function storedName(row: NameRow): PersonName {
  return { firstName: tidy(row.first_name), lastName: tidy(row.last_name) };
}

/**
 * The person's first and last name. An account made before it had them, or by
 * someone who gave one name, answers with its display name split at the first space.
 */
export function nameOf(row: NameRow): PersonName {
  const stored = storedName(row);
  if (fullName(stored)) return stored;
  const [firstName = "", ...rest] = tidy(row.display_name).split(" ");
  return { firstName, lastName: rest.join(" ") };
}

/**
 * The columns to write when a first or last name changes. A part left out
 * stays as it is, and so does a display name the person chose themselves: it
 * is replaced only when it is empty, was the old name, or is the new name in
 * other capitals. A guest never chose one, so theirs always follows.
 */
export function renamed(
  row: NameRow & { role?: unknown },
  change: { firstName?: string; lastName?: string },
): { first_name: string | null; last_name: string | null; display_name: string } {
  const before = nameOf(row);
  const next: PersonName = {
    firstName: tidy(change.firstName ?? before.firstName).slice(0, NAME_MAX_LENGTH),
    lastName: tidy(change.lastName ?? before.lastName).slice(0, NAME_MAX_LENGTH),
  };
  const shown = tidy(row.display_name);
  const full = fullName(next);
  const old = fullName(storedName(row));
  const follows = !shown || row.role === "guest" || shown === old || shown.toLowerCase() === full.toLowerCase();
  return {
    first_name: next.firstName || null,
    last_name: next.lastName || null,
    display_name: follows && full ? full.slice(0, DISPLAY_NAME_MAX_LENGTH) : String(row.display_name ?? ""),
  };
}
