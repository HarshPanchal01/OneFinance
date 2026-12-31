import { getSessionPassword, hasEncryptedDatabase, isUnlocked, openDatabase, WrongPasswordError } from './db';
import { loadSecurity } from './security';
import { verifyPassword } from './crypto';

// The database decides whether a password is right. The verifier in security.json is
// only a quick check, and it can be missing, damaged, or still made from the old
// password if the app stopped in the middle of a password change.

/** Whether the gate should ask for a password instead of offering to create one. */
export function passwordExists(): boolean {
  return loadSecurity().verifier !== null || hasEncryptedDatabase();
}

export function matchesVerifier(password: string): boolean {
  const { verifier } = loadSecurity();
  return verifier !== null && verifyPassword(verifier, password);
}

export type OpenResult = 'wrong-password' | 'opened' | 'opened-verifier-outdated';

export function openWithPassword(password: string): OpenResult {
  // openDatabase() returns early when a database is already open, whatever the password.
  if (isUnlocked()) return password === getSessionPassword() ? 'opened' : 'wrong-password';

  const verified = matchesVerifier(password);
  // Opening a missing database creates it, so an unconfirmed password needs an existing one.
  if (!verified && !hasEncryptedDatabase()) return 'wrong-password';

  try {
    openDatabase(password);
  } catch (err) {
    if (err instanceof WrongPasswordError) return 'wrong-password';
    throw err;
  }
  return verified ? 'opened' : 'opened-verifier-outdated';
}
