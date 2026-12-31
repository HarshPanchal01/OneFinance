import { safeStorage } from 'electron';

// Chromium marks encrypted data with the kind of key it used. On Linux without a
// keyring it uses "v10", a key that is the same on every computer, while
// isAsyncEncryptionAvailable() and getSelectedStorageBackend() can still look fine.
// Only these marks mean that the desktop keeps the key.
const LINUX_KEYRING_MARKS = ['v11', 'v12'];

// Long enough to answer a prompt for the keychain. The password screen waits for this,
// so without a limit an unanswered prompt would keep the user from their data.
const ANSWER_LIMIT_MS = 30_000;
let unanswered = false;

async function ask<T>(question: () => Promise<T>): Promise<T> {
  if (unanswered) throw new Error('The keychain is still not answering');
  const answer = question();
  const answered = () => { unanswered = false; };
  answer.then(answered, answered);

  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      unanswered = true;
      reject(new Error('The keychain is not answering'));
    }, ANSWER_LIMIT_MS);
  });
  try {
    return await Promise.race([answer, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the keychain didn't answer in time, which says nothing about whether it can be used. */
export const isKeychainSilent = () => unanswered;

/**
 * Encrypts text with a key kept by the OS (macOS Keychain, Windows DPAPI, Linux keyring).
 * Returns null if this computer can't keep a key safely, or if the user refuses.
 */
export async function sealWithKeychain(text: string): Promise<string | null> {
  try {
    const sealed = await ask(async () =>
      (await safeStorage.isAsyncEncryptionAvailable()) ? safeStorage.encryptStringAsync(text) : null
    );
    if (sealed === null) return null;
    if (process.platform === 'linux' && !LINUX_KEYRING_MARKS.includes(sealed.toString('latin1', 0, 3))) {
      return null;
    }
    return sealed.toString('base64');
  } catch (err) {
    console.error('[Keychain] Not available:', err);
    return null;
  }
}

/** Throws if the text can't be decrypted. */
export async function openWithKeychain(sealed: string): Promise<string> {
  return (await ask(() => safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64')))).result;
}

/** Whether Stay Unlocked can be offered at all. Must be called after the app is ready. */
export async function canRemember(): Promise<boolean> {
  return (await sealWithKeychain('test')) !== null;
}
