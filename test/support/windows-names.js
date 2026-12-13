'use strict';

// Names Windows reads as other ones, made through Node, which keeps each name as spelled: a folder
// `run.cmd.` beside a file `run.cmd`, and an empty folder `Y ` beside a folder `Y`. Node's stat
// finds the folders; the shell, a process's working folder and git find `run.cmd` and `Y`. A POSIX
// host reads these names as spelled, so the tests that use them run on Windows (WINDOWS_ONLY).

const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./main-wiring');

function windowsRenamed(t) {
  const dir = tempDir(t, 'au-renamed-');
  fs.writeFileSync(path.join(dir, 'run.cmd'), 'x');
  fs.mkdirSync(path.join(dir, 'run.cmd.'));
  fs.mkdirSync(path.join(dir, 'Y'));
  fs.mkdirSync(path.join(dir, 'Y '));
  return { dir, dotted: path.join(dir, 'run.cmd.'), spaced: path.join(dir, 'Y '), plain: path.join(dir, 'Y') };
}

const WINDOWS_ONLY = { skip: process.platform !== 'win32' && 'a POSIX host reads these names as spelled' };

// Spellings Win32 reads as an NT or device path, a share among them: `\??\` passes the rest to the
// object manager as it is, `\\?\` and `\\.\` (either slash) name a device, and GLOBALROOT reaches
// any device, the network redirector (Mup) too. Each with backslashes, forward slashes past a
// double-slash start, and both mixed.
const NT_BACKSLASHED = [
  '\\??\\UNC\\host\\share', '\\??\\C:\\x', '\\??\\GLOBALROOT\\Device\\Mup\\host\\share',
  '\\\\?\\UNC\\host\\share', '\\\\.\\UNC\\host\\share', '\\\\.\\pipe\\x', '\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share',
];
const NT_SPELLINGS = [...NT_BACKSLASHED,
  '//?/UNC/host/share', '//./UNC/host/share', '//./pipe/x', '//?/GLOBALROOT/Device/Mup/host/share',
  '/??\\UNC\\host\\share', '\\??/UNC/host/share', '\\\\?/UNC/host/share'];
// The same `\??\` spellings with forward slashes: a folder named `??` on macOS and Linux, and no
// path on Windows, where none spelled from `/` is a root.
const QUESTION_FOLDERS = ['/??/UNC/host/share', '/??/C:/x', '/??/GLOBALROOT/Device/Mup/host/share'];

module.exports = { NT_SPELLINGS, QUESTION_FOLDERS, WINDOWS_ONLY, windowsRenamed };
