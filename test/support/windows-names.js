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
// object manager as it is, `\\?\` and `\\.\` (either slash) name a device, a volume or a drive,
// GLOBALROOT reaches any device, the network redirector (Mup) too, `\\;` names a redirector, and
// `\Device\…`, as a link's target, is the NT path itself. Each with backslashes, forward slashes
// past a double-slash start, and both mixed.
const NT_BACKSLASHED = [
  '\\??\\UNC\\host\\share', '\\??\\C:\\x', '\\??\\GLOBALROOT\\Device\\Mup\\host\\share',
  '\\\\?\\UNC\\host\\share', '\\\\.\\UNC\\host\\share', '\\\\.\\pipe\\x', '\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share',
  '\\\\.\\GLOBALROOT\\Device\\Mup\\host\\share', '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x',
  '\\\\?\\C:\\x', '\\\\.\\C:\\x', '\\\\;LanmanRedirector\\host\\share', '\\Device\\Mup\\host\\share',
];
const NT_SPELLINGS = [...NT_BACKSLASHED,
  '//?/UNC/host/share', '//./UNC/host/share', '//./pipe/x', '//?/GLOBALROOT/Device/Mup/host/share',
  '//./GLOBALROOT/Device/Mup/host/share', '//?/C:/x', '//./C:/x', '//;LanmanRedirector/host/share',
  '/??\\UNC\\host\\share', '\\??/UNC/host/share', '\\\\?/UNC/host/share'];
// The same NT spellings from one forward slash: a folder path (`/??/…`, `/Device/…`) on macOS and
// Linux, and no path on Windows, where none spelled from `/` is a root.
const QUESTION_FOLDERS = ['/??/UNC/host/share', '/??/C:/x', '/??/GLOBALROOT/Device/Mup/host/share', '/Device/Mup/host/share'];
// A drive-relative spelling, which Win32 reads against the drive's current folder: no root on any
// host, and no link target on Windows; on macOS and Linux a link's target so spelled is a name
// beside the link.
const DRIVE_RELATIVE = ['C:x', 'c:proj'];

module.exports = { DRIVE_RELATIVE, NT_SPELLINGS, QUESTION_FOLDERS, WINDOWS_ONLY, windowsRenamed };
