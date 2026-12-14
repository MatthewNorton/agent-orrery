// @ts-check
'use strict';

// A folder opened with its entries named in the bytes the disk holds, which exactName
// (path-safety.js) gives as text only when the text gives the same bytes back. Node's opendir takes
// the encoding 'buffer', though @types/node types `encoding` as a BufferEncoding, which leaves it
// out, and the entries' names as text: these two give opendir that signature.

const fs = require('node:fs');

/**
 * @typedef {AsyncIterable<fs.Dirent<Buffer>> & { read(): Promise<fs.Dirent<Buffer> | null>, close(): Promise<void> }} ByteDir
 * @typedef {{ readSync(): fs.Dirent<Buffer> | null, closeSync(): void }} ByteDirSync
 * @typedef {{ bufferSize?: number }} OpenOptions bufferSize: the entries read from the disk at once
 */

/**
 * The folder `folder`, opened through promises.
 * @param {string} folder
 * @param {OpenOptions & { fsImpl?: Pick<typeof fs, 'promises'> }} [options]
 * @returns {Promise<ByteDir>}
 */
function opendirBytes(folder, { fsImpl = fs, bufferSize = 32 } = {}) {
  const options = { encoding: /** @type {BufferEncoding} */ ('buffer'), bufferSize };
  return /** @type {Promise<ByteDir>} */ (/** @type {unknown} */ (fsImpl.promises.opendir(folder, options)));
}

/**
 * The folder `folder`, opened to read on this thread.
 * @param {string} folder
 * @param {OpenOptions & { fsImpl?: Pick<typeof fs, 'opendirSync'> }} [options]
 * @returns {ByteDirSync}
 */
function opendirBytesSync(folder, { fsImpl = fs, bufferSize = 32 } = {}) {
  const options = { encoding: /** @type {BufferEncoding} */ ('buffer'), bufferSize };
  return /** @type {ByteDirSync} */ (/** @type {unknown} */ (fsImpl.opendirSync(folder, options)));
}

module.exports = { opendirBytes, opendirBytesSync };
