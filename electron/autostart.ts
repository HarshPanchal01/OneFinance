import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { realFile, writeFileAtomic } from './atomicFile';

const linuxEntryPath = () => path.join(app.getPath('appData'), 'autostart', 'one-finance.desktop');

/**
 * Quotes a path for the Exec line of a .desktop file. Special characters need a backslash there,
 * and the file format needs every backslash doubled.
 */
function quoteForExec(value: string): string {
  return `"${value.replace(/["`$\\%]/g, (char) => (char === '%' ? '%%' : char === '\\' ? '\\\\\\\\' : `\\\\${char}`))}"`;
}

function linuxExecLine(): string {
  // An AppImage runs from a temporary folder that is gone after the app closes, so save the
  // AppImage file itself. These variables can also come from another AppImage, such as an
  // editor that started OneFinance in its terminal.
  const { APPIMAGE, APPDIR } = process.env;
  const inAppImage = APPIMAGE && APPDIR && process.execPath.startsWith(realFile(APPDIR) + path.sep);
  const program = quoteForExec(inAppImage ? APPIMAGE : process.execPath);
  // In dev this is the Electron binary, which needs the project path.
  return `Exec=${app.isPackaged ? program : `${program} ${quoteForExec(app.getAppPath())}`}`;
}

/**
 * Registers (or removes) OneFinance as a launch-on-login item.
 * Windows/macOS use Electron's native login-item API; Linux is not supported by
 * that API, so we manage an XDG autostart .desktop entry directly.
 */
export function applyOpenAtLogin(enabled: boolean): void {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return;
  }
  const file = linuxEntryPath();
  try {
    if (!enabled) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, [
      '[Desktop Entry]',
      'Type=Application',
      'Name=OneFinance',
      linuxExecLine(),
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n'));
  } catch (err) {
    console.error('[Autostart] Failed to update the Linux entry:', err);
  }
}

/**
 * Points an existing Linux entry at the copy that is running now, since an AppImage gets a new
 * name with each version. Leaves an entry alone that the user removed or added options to.
 */
export function refreshLinuxEntry(): void {
  if (process.platform !== 'linux' || !app.isPackaged) return;
  const file = linuxEntryPath();
  try {
    if (!fs.existsSync(file)) return;
    const entry = fs.readFileSync(file, 'utf-8');
    const updated = entry.replace(/^Exec="(?:[^"\\]|\\.)*"$/m, linuxExecLine);
    if (updated !== entry) writeFileAtomic(file, updated);
  } catch (err) {
    console.error('[Autostart] Failed to refresh the Linux entry:', err);
  }
}
