/**
 * Locally bundled, versioned common/compromised password blocklist (OD-09 / NIST SP 800-63B-4).
 *
 * Provenance: Curated StoreFront baseline list of ubiquitous weak passphrases, repeated sequences,
 * keyboard walks, and well-known compromised strings >= 15 characters (MIT/public-domain patterns).
 * Update procedure: increment BLOCKLIST_VERSION and append normalized lowercase entries in review.
 * Raw passwords are NEVER sent to external checking services.
 */
export const PASSWORD_BLOCKLIST_VERSION = 'storefront-local-blocklist-v1';

const COMMON_WEAK_PASSWORDS: ReadonlySet<string> = new Set([
  '123456789012345',
  '1234567890123456',
  '0123456789012345',
  '123456789123456',
  '123123123123123',
  '111111111111111',
  '000000000000000',
  '999999999999999',
  'password1234567',
  'password12345678',
  'passwordpassword',
  'correcthorsebatterystaple',
  'qwertyuiopasdfg',
  'qwertyuiopasdfgh',
  'qwertyuiopasdfghjkl',
  'qwerty123456789',
  'qwerty1234567890',
  'asdfghjklzxcvbn',
  'zxcvbnmasdfghjk',
  'letmein12345678',
  'letmeinletmein1',
  'welcome12345678',
  'welcome123456789',
  'admin1234567890',
  'administrator12',
  'administrator123',
  'changeme1234567',
  'changeme12345678',
  'trustno1trustno1',
  'iloveyouiloveyou',
  'iloveyou1234567',
  'princess1234567',
  'football1234567',
  'baseball1234567',
  'sunshine1234567',
  'superman1234567',
  'monkey123456789',
  'dragon123456789',
  'master123456789',
  'india1234567890',
  'storefront12345',
  'storefrontadmin',
  'storefrontpassword',
  'thisismypassword',
  'mysecretpassword',
  'newpassword1234',
  'temp12345678901',
  'abc123abc123abc',
  'abcdefghijklmnop',
  'abcdefghijklmno',
]);

const REPEATED_CHAR_PATTERN = /^(.)\1+$/u;

export function isBlockedPassword(nfcNormalizedPassword: string): boolean {
  const lowered = nfcNormalizedPassword.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lowered)) return true;
  if (REPEATED_CHAR_PATTERN.test(lowered)) return true;
  // Reject trivial repeated 2-3 char chunks across the full password (e.g. "abababababababab").
  if (/^(.{2,4})\1{3,}$/u.test(lowered)) return true;
  // Reject brand/context-only weak strings when combined with digits only.
  if (/^storefront[0-9!@#$%^&*_-]*$/u.test(lowered)) return true;
  return false;
}
