// SPDX-License-Identifier: MIT

/** The database refused a row because a unique key already holds its value (MySQL, MariaDB or PostgreSQL). */
export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "23505" || code === "ER_DUP_ENTRY";
}
