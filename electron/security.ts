import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile';
import type { RememberPolicy } from '@/types';

// Encryption metadata that must live OUTSIDE the encrypted database — it's needed
// to verify the master password before the database can be opened, so it can't be
// stored inside it. Mirrors the app-preferences.json / backup-settings.json
// sidecar pattern (Main-owned JSON in userData).
export interface SecurityConfig {
  // A known value encrypted with the master password (electron/crypto.ts
  // createVerifier). Lets us check a password without opening the database.
  // Null until the user creates a master password.
  verifier: string | null;
  // How long the app may auto-unlock without re-entering the master password.
  // 'session' (default) never persists the key — the password is required every launch.
  rememberPolicy: RememberPolicy;
  // The master password encrypted with Electron safeStorage (OS keychain),
  // base64-encoded. Null unless a non-session policy is active. NEVER plaintext.
  rememberedKey: string | null;
  // Epoch-ms timestamp after which rememberedKey must not be used (absolute window).
  rememberExpiry: number | null;
}

const DEFAULTS: SecurityConfig = {
  verifier: null,
  rememberPolicy: 'session',
  rememberedKey: null,
  rememberExpiry: null,
};

function getSecurityPath(): string {
  return path.join(app.getPath('userData'), 'security.json');
}

/**
 * A missing or damaged file counts as empty. Throws if there is a file that can't be read
 * right now, because then it may still hold a remembered key.
 */
export function readSecurity(): SecurityConfig {
  let raw: string;
  try {
    raw = fs.readFileSync(getSecurityPath(), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULTS };
    throw err;
  }
  try {
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function loadSecurity(): SecurityConfig {
  try {
    return readSecurity();
  } catch (err) {
    console.error('[Security] Could not read security.json:', err);
    return { ...DEFAULTS };
  }
}

/** Throws if the file can't be written, or can't be read and so would lose its other values. */
export function saveSecurity(partial: Partial<SecurityConfig>): void {
  writeFileAtomic(getSecurityPath(), JSON.stringify({ ...readSecurity(), ...partial }, null, 2));
}

/** Throws if the file can't be deleted. */
export function clearSecurity(): void {
  fs.rmSync(getSecurityPath(), { force: true });
}
