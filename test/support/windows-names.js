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

module.exports = { WINDOWS_ONLY, windowsRenamed };
