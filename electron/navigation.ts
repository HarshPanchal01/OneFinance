import type { Session, WebContents } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isHttpsUrl(url: string): boolean {
  return URL.canParse(url) && new URL(url).protocol === 'https:';
}

/** Whether a URL is the app itself, so the same page or, in development, the same server. */
export function isOwnPage(url: string, appUrl: string): boolean {
  if (!URL.canParse(url)) return false;
  const [target, own] = [new URL(url), new URL(appUrl)];
  if (own.protocol === 'file:') return target.protocol === 'file:' && target.host === own.host && target.pathname === own.pathname;
  return target.origin === own.origin;
}

export function isInFolder(url: string, folder: string): boolean {
  try {
    const relative = path.relative(folder, fileURLToPath(url));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  } catch {
    return false; // On Linux and macOS, a file: address can't name another computer
  }
}

// In the Content Security Policy, 'self' allows every file: address, which on Windows can also
// be on another computer. Only the app's own files are needed.
export function restrictFiles(session: Session, folder: string): void {
  session.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: url.startsWith('file:') && !isInFolder(url, folder) });
  });
}

// The preload gives the page access to the data, so nothing else may load in its window:
// no web page, and no file that is dropped on it.
export function restrictNavigation(contents: WebContents, appUrl: string): void {
  contents.on('will-navigate', (event) => {
    if (!isOwnPage(event.url, appUrl)) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
