// @ts-check
'use strict';

const fs = require('node:fs');
const { codeOf } = require('./values');

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

/**
 * Security: reads a file of the app's own only when it is a plain file of at most `maxBytes`:
 * never a link, a folder or a device someone put in its place, and never past the cap. It reads
 * through the descriptor it opened, once that is the file lstat saw, and a file the descriptor
 * finds over the cap is not read; a swap or a write between the check and the read gets past
 * neither rule, and a file that grew since is not read now (EAGAIN). The check compares the file
 * ids lstat and the descriptor give, so on a volume that reports no file id it has nothing to
 * compare and rests on lstat alone. Where the platform has them, the open follows no link, and
 * does not wait on a FIFO swapped in, which would hold the main thread (vcs-status/repository.js
 * opens the same way).
 * @param {string} file
 * @param {number} maxBytes
 * @param {typeof fs} [fsImpl]
 * @returns {{ text: string, bytes: number } | { reason: 'absent' | 'not-file' | 'too-big' } | { reason: 'failed', code: string }}
 *   `bytes`: the text's size on disk
 */
function readPlainFile(file, maxBytes, fsImpl = fs) {
  let fd = null;
  try {
    // Security: as bigints, since an NTFS file id past 2^53 loses its low bits as a number, and on
    // Windows this comparison is the only check against a link swapped in after lstat.
    const seen = fsImpl.lstatSync(file, { bigint: true });
    if (!seen.isFile()) return { reason: 'not-file' };
    fd = fsImpl.openSync(file, OPEN_FLAGS);
    const opened = fsImpl.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) return { reason: 'not-file' };
    if (opened.size > BigInt(maxBytes)) return { reason: 'too-big' };
    // One byte past the size it has: a file that grew since fstat fills it.
    const buffer = Buffer.alloc(Number(opened.size) + 1);
    let bytes = 0;
    for (let n; bytes < buffer.length && (n = fsImpl.readSync(fd, buffer, bytes, buffer.length - bytes, null)) > 0;) bytes += n;
    if (bytes > Number(opened.size)) return bytes > maxBytes ? { reason: 'too-big' } : { reason: 'failed', code: 'EAGAIN' };
    return { text: buffer.toString('utf8', 0, bytes), bytes };
  } catch (error) {
    const code = codeOf(error);
    return code === 'ENOENT' ? { reason: 'absent' } : { reason: 'failed', code };
  } finally {
    if (fd !== null) try { fsImpl.closeSync(fd); } catch { /* closing a read-only descriptor */ }
  }
}

module.exports = { readPlainFile };
