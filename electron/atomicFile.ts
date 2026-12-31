import fs from 'node:fs';
import path from 'node:path';

const RENAME_RETRY_WAITS_MS = [20, 100, 300];

/**
 * Moves a finished file over another one in a single step. On Windows it retries,
 * because antivirus and sync tools can briefly hold a file that was just written.
 */
export function replaceFile(from: string, to: string): void {
  for (const wait of RENAME_RETRY_WAITS_MS) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
  fs.renameSync(from, to);
}

/** Waits until a file is really on the disk. Throws if the disk is full or failing. */
export function flushToDisk(fd: number): void {
  try {
    fs.fsyncSync(fd);
  } catch (err) {
    // Some network and virtual drives don't support this, and the file is still written.
    const code = (err as NodeJS.ErrnoException).code ?? '';
    const unsupported = ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'];
    if (process.platform === 'win32') unsupported.push('EPERM', 'EISDIR');
    if (!unsupported.includes(code)) throw err;
  }
}

/** The file behind a symlink, since renaming onto a symlink would replace the link itself. */
export function realFile(filePath: string): string {
  return fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath;
}

function copyMode(from: string, fd: number): void {
  try {
    fs.fchmodSync(fd, fs.statSync(from).mode & 0o777);
  } catch (err) {
    // Some network drives have no file modes. The contents matter more.
    console.error('[Files] Could not copy the file mode:', err);
  }
}

/**
 * Replaces a file in one step: after a crash or a full disk, it holds either the
 * old contents or the new ones, never half of them. Throws if it can't be written.
 */
export function writeFileAtomic(filePath: string, contents: string): void {
  const target = realFile(filePath);
  // Not based on the file's own name, which may already be as long as the system allows.
  const temp = path.join(path.dirname(target), `onefinance-${process.pid}.tmp`);

  // Renaming ignores the mode of the file it replaces, so a read-only file needs its own check.
  if (fs.existsSync(target)) fs.accessSync(target, fs.constants.W_OK);
  try {
    const fd = fs.openSync(temp, 'w');
    try {
      if (fs.existsSync(target)) copyMode(target, fd);
      fs.writeFileSync(fd, contents, 'utf-8');
      flushToDisk(fd);
    } finally {
      fs.closeSync(fd);
    }
    replaceFile(temp, target);
  } catch (err) {
    try { fs.rmSync(temp, { force: true }); } catch { /* the first error matters more */ }
    throw err;
  }
}
