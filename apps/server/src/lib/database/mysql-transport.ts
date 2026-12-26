// SPDX-License-Identifier: MIT

/**
 * How a mysql2 connection protects its login.
 *
 * Over TLS the password travels inside the encrypted connection. Without TLS
 * (a local server, a private Docker network, or `DB_SSL=false`), MySQL 8's
 * `caching_sha2_password` encrypts the password with the server's RSA public
 * key, which the client fetches first. From mysql2 3.27 that fetch is off by
 * default, so such a server refuses the first login after it restarts. A
 * connection without TLS already sends every query and row in the clear, so
 * fetching the key keeps the behaviour these installs had before 3.27 without
 * exposing more than the connection already does. Use TLS to avoid it.
 */
export function mysqlTransport(
  useSsl: boolean,
  rejectUnauthorized: boolean,
): { ssl: { minVersion: "TLSv1.2"; rejectUnauthorized: boolean } } | { allowPublicKeyRetrieval: true } {
  return useSsl ? { ssl: { minVersion: "TLSv1.2", rejectUnauthorized } } : { allowPublicKeyRetrieval: true };
}
