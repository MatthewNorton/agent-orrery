'use strict';

// A disk for the Codex launcher's tests (test/agent-launcher.test.js). `entries` maps a path, in any
// casing, to what it is: a file unless `folder` or `file: false`, a `symlink` with the `target` readlink
// gives and the `realpath` realpath gives, and `executable: false` to fail the access check.

// Every project folder the tests start in, and the folders above it.
const FOLDERS = ['C:\\Work', 'C:\\Work\\agent-universe', '/Users', '/Users/coder', '/Users/coder/agent-universe'];

function fakeFs(entries) {
  const files = new Map([...FOLDERS.map((name) => [name, { folder: true }]), ...Object.entries(entries)]
    .map(([name, entry]) => [name.toLowerCase(), entry]));
  const find = (name) => {
    const entry = files.get(String(name).toLowerCase());
    if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return entry;
  };
  const status = (entry, symbolicLink = false) => ({
    isFile: () => entry.file !== false && !entry.folder,
    isDirectory: () => entry.folder === true,
    isSymbolicLink: () => symbolicLink,
  });
  return {
    /** @param {string} name @param {string} target makes name a link to target from here on */
    swap(name, target) { files.set(name.toLowerCase(), { symlink: true, target }); },
    constants: { X_OK: 1 },
    lstatSync(name) {
      const entry = find(name);
      return status(entry, entry.symlink === true);
    },
    statSync(name) {
      return status(find(name));
    },
    readlinkSync(name) {
      return find(name).target || name;
    },
    realpathSync(name) {
      return find(name).realpath || name;
    },
    accessSync(name) {
      if (find(name).executable === false) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    },
  };
}

module.exports = { fakeFs };
