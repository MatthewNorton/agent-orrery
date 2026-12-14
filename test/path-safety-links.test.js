'use strict';

// src/main/path-safety.js followRoot: every link along a project root is read, and its target held
// to the local-path rule, before anything past it is looked at. The disk is a virtual one and the
// platform is named, so every case runs on every host.

const test = require('node:test');
const assert = require('node:assert/strict');
const { followRoot, isLocalDirectory, realLocalFolder, realLocalFolderAsync } = require('../src/main/path-safety');
const { virtualDisk } = require('./support/fake-links');
const { DRIVE_RELATIVE, NT_SPELLINGS, QUESTION_FOLDERS } = require('./support/windows-names');
// Whether the walk refuses the root: a link along it, or its spelling, fails the local-path rule.
const staysLocal = (value, options) => followRoot(value, options) !== 'refused';

const on = (platform, disk, folders) => ({ platform, fsImpl: disk.fsImpl, folders });

test('a Windows root that is, or sits under, a link to a share is refused, and only the link is read', () => {
  let disk = virtualDisk({ 'C:\\Users\\alice\\proj': '\\\\host\\share' });
  assert.equal(followRoot('C:\\Users\\alice\\proj', on('win32', disk)), 'refused');
  assert.deepEqual(disk.seen.lstat, ['C:\\Users', 'C:\\Users\\alice', 'C:\\Users\\alice\\proj']);
  assert.deepEqual(disk.seen.readlink, ['C:\\Users\\alice\\proj']);

  disk = virtualDisk({ 'C:\\Users\\alice': '\\\\host\\share' });
  assert.equal(staysLocal('C:\\Users\\alice\\proj\\src\\', on('win32', disk)), false);
  assert.deepEqual(disk.seen.lstat, ['C:\\Users', 'C:\\Users\\alice'], 'nothing past the link is looked at');
});

test('a link target is held to the local-path rule, however it is spelled', () => {
  for (const target of [
    '\\\\host\\share\\proj', '//host/share/proj', '\\\\?\\UNC\\host\\share', '\\\\?\\C:\\proj',
    '\\\\.\\pipe\\proj', '\\host\\share', '/host/share', 'D:\\proj\0',
  ]) {
    const disk = virtualDisk({ 'C:\\work\\proj': target });
    assert.equal(staysLocal('C:\\work\\proj\\src', on('win32', disk)), false, JSON.stringify(target));
    assert.deepEqual(disk.seen.lstat, ['C:\\work', 'C:\\work\\proj'], JSON.stringify(target));
  }
  for (const target of ['//host/share/proj', '/srv/with\\backslash', 'C:\\proj', '/net/host/export', '../../net/host', '/Network/Servers/host']) {
    for (const platform of ['linux', 'darwin']) {
      const disk = virtualDisk({ '/Users/alice/proj': target });
      assert.equal(staysLocal('/Users/alice/proj/src', on(platform, disk)), false, `${platform} ${target}`);
      assert.deepEqual(disk.seen.lstat, ['/Users', '/Users/alice', '/Users/alice/proj'], `${platform} ${target}`);
    }
  }
});

test('a link to a local folder is followed, and every link past it is checked too', () => {
  let disk = virtualDisk({ 'C:\\work\\proj': 'D:\\real\\proj' });
  assert.equal(followRoot('C:\\work\\proj\\src', on('win32', disk)), 'folder');
  assert.deepEqual(disk.seen.lstat, ['C:\\work', 'C:\\work\\proj', 'D:\\real', 'D:\\real\\proj', 'D:\\real\\proj\\src']);

  disk = virtualDisk({ 'C:\\work\\proj': '..\\other\\proj' });
  assert.equal(followRoot('C:\\work\\proj', on('win32', disk)), 'folder', 'a relative target is read from the link\'s folder');
  // The drive root is looked at for a mount point above the link (climbsAboveMount).
  assert.deepEqual(disk.seen.lstat.slice(2), ['C:\\', 'C:\\other', 'C:\\other\\proj']);

  disk = virtualDisk({ 'C:\\work\\proj': 'D:\\real', 'D:\\real\\src': '\\\\host\\share' });
  assert.equal(staysLocal('C:\\work\\proj\\src', on('win32', disk)), false, 'a second link is held to the rule');

  disk = virtualDisk({ '/home/alice': '/srv/alice', '/srv/alice/proj': '../../home/bob/proj' });
  assert.equal(followRoot('/home/alice/proj', on('linux', disk)), 'folder');
  assert.deepEqual(disk.seen.lstat, ['/home', '/home/alice', '/srv', '/srv/alice', '/srv/alice/proj', '/home/bob', '/home/bob/proj'], 'a folder is looked at once a walk');

  disk = virtualDisk({ '/srv/root-link': '/' });
  assert.equal(followRoot('/srv/root-link/home', on('linux', disk)), 'folder', 'a link to / reads on from /');
});

test('a link loop, a folder that cannot be read and a missing one each answer as such', () => {
  let disk = virtualDisk({ 'C:\\a': 'C:\\b', 'C:\\b': 'C:\\a' });
  assert.equal(followRoot('C:\\a\\proj', on('win32', disk)), 'refused');
  assert.equal(disk.seen.readlink.length, 2, 'each link is read once');

  // A chain of distinct links: as many as Linux follows lead on, one more is refused.
  const chain = (count) => virtualDisk(Object.fromEntries(Array.from({ length: count }, (_, i) => [`/l${i}`, `/l${i + 1}`])));
  assert.deepEqual([followRoot('/l0', on('linux', chain(40))), followRoot('/l0', on('linux', chain(41)))], ['folder', 'refused']);

  disk = virtualDisk({}, { errors: { '/home/alice': 'EACCES' } });
  assert.deepEqual([followRoot('/home/alice/proj', on('linux', disk)), isLocalDirectory('/home/alice/proj', on('linux', disk))], ['unreadable', false]);

  disk = virtualDisk({}, { missing: ['C:\\work\\gone'] });
  assert.equal(followRoot('C:\\work\\gone\\proj', on('win32', disk)), 'absent');
  assert.deepEqual(disk.seen.lstat, ['C:\\work', 'C:\\work\\gone'], 'a missing folder ends the walk');
  assert.deepEqual([staysLocal('C:\\work\\gone\\proj', on('win32', disk)), isLocalDirectory('C:\\work\\gone\\proj', on('win32', disk))], [true, false]);
});

test('a file, or a link to one, is no folder, with or without a trailing separator', () => {
  const disk = virtualDisk({ 'C:\\work\\link': 'C:\\work\\run.cmd', '/work/link': '/work/run.sh' }, { files: ['C:\\work\\run.cmd', '/work/run.sh'] });
  for (const p of ['C:\\work\\run.cmd', 'C:\\work\\run.cmd\\', 'C:\\work\\link', 'C:/work/link/']) {
    assert.deepEqual([followRoot(p, on('win32', disk)), isLocalDirectory(p, on('win32', disk))], ['other', false], p);
  }
  for (const p of ['/work/run.sh', '/work/run.sh/', '/work/link']) {
    assert.deepEqual([followRoot(p, on('linux', disk)), isLocalDirectory(p, on('linux', disk))], ['other', false], p);
  }
  assert.equal(followRoot('/work/run.sh/x', on('linux', disk)), 'absent', 'nothing lies under a file');
  assert.equal(isLocalDirectory('C:\\work\\proj\\', on('win32', disk)), true, 'a folder with a trailing separator');
});

test('a link target\'s .. is read as the platform reads it: Windows by its spelling, POSIX at the folder reached', () => {
  let disk = virtualDisk({ 'C:\\work\\l': 'link\\..\\x', 'C:\\work\\link': '\\\\host\\share' });
  assert.equal(followRoot('C:\\work\\l', on('win32', disk)), 'folder');
  // The drive root is looked at for a mount point above the link (climbsAboveMount).
  assert.deepEqual(disk.seen.lstat, ['C:\\work', 'C:\\work\\l', 'C:\\', 'C:\\work\\x'], 'Windows never reaches the link');

  disk = virtualDisk({ '/work/l': 'link/../x', '/work/link': '/srv/deep' });
  assert.equal(followRoot('/work/l', on('linux', disk)), 'folder');
  assert.deepEqual(disk.seen.lstat, ['/work', '/work/l', '/work/link', '/srv', '/srv/deep', '/srv/x'], 'POSIX steps back from the target');

  disk = virtualDisk({ '/srv/l': 'up/../net/host', '/srv/up': '/' });
  assert.equal(staysLocal('/srv/l', on('darwin', disk)), false, 'out of a link and into an automount folder');
  assert.deepEqual(disk.seen.lstat, ['/srv', '/srv/l', '/srv/up']);

  // A root's own `.` or `..` name makes no project path: refused before the disk is asked.
  disk = virtualDisk();
  for (const root of ['C:\\work\\link\\..\\x', '/work/link/../x', '/work/./x']) {
    assert.equal(followRoot(root, on(root.startsWith('C:') ? 'win32' : 'linux', disk)), 'refused', root);
  }
  assert.deepEqual(disk.seen.lstat, []);
});

// A colon, a trailing dot and a trailing space: ordinary names on macOS and Linux.
const POSIX_NAMES = ['/home/alice/notes:2024/app', '/Users/sam/v1./app', '/srv/a /b'];

test('a root not fully qualified for the platform is refused before the disk is asked', () => {
  const disk = virtualDisk();
  for (const p of ['/work/x', '\\work\\x', 'C:work', 'relative', '\\\\host\\share\\x', ...POSIX_NAMES]) {
    assert.equal(followRoot(p, on('win32', disk)), 'refused', p);
  }
  for (const p of ['C:\\work\\x', 'relative', '//host/share/x', '/net/host/x']) {
    assert.equal(followRoot(p, on('linux', disk)), 'refused', p);
  }
  assert.deepEqual(disk.seen.lstat, []);
});

test('on macOS and Linux a root, or a link target, under a colon, a trailing dot or a trailing space is walked as spelled', () => {
  for (const platform of ['linux', 'darwin']) {
    for (const p of POSIX_NAMES) assert.equal(followRoot(p, on(platform, virtualDisk())), 'folder', `${platform} ${p}`);
    const disk = virtualDisk({ '/work/proj': '/srv/a /b' });
    assert.equal(followRoot('/work/proj/src', on(platform, disk)), 'folder', platform);
    assert.deepEqual(disk.seen.lstat, ['/work', '/work/proj', '/srv', '/srv/a ', '/srv/a /b', '/srv/a /b/src'], platform);
  }
});

test('the folders a pass has looked at are looked at once', () => {
  const disk = virtualDisk();
  const folders = new Map();
  for (const p of ['C:\\Users\\alice\\code\\a', 'C:\\Users\\alice\\code\\b', 'C:\\Users\\alice\\code\\a']) {
    assert.equal(isLocalDirectory(p, on('win32', disk, folders)), true, p);
  }
  assert.deepEqual(disk.seen.lstat, ['C:\\Users', 'C:\\Users\\alice', 'C:\\Users\\alice\\code', 'C:\\Users\\alice\\code\\a', 'C:\\Users\\alice\\code\\b']);
});

test('a root\'s link targets are held to the rule for names Windows reads as other ones', () => {
  for (const target of ['C:\\a\\b.\\c', 'C:\\a\\b.', 'C:\\a\\b ', 'C:\\a\\b:s', 'C:\\a\\b::$INDEX_ALLOCATION']) {
    const disk = virtualDisk({ 'C:\\work\\proj': target });
    assert.equal(followRoot('C:\\work\\proj\\src', on('win32', disk)), 'refused', JSON.stringify(target));
    assert.deepEqual(disk.seen.lstat, ['C:\\work', 'C:\\work\\proj'], JSON.stringify(target));
  }
  for (const root of ['C:\\a\\b.\\c', 'C:\\a\\b.', 'C:\\a\\b ']) assert.equal(followRoot(root, on('win32', virtualDisk())), 'refused', root);
});

test('a link target, or a real folder, is read as the bytes the disk holds: one no text gives back is refused', () => {
  // `x\xFF` decodes to `x\uFFFD`, a folder here, while the kernel follows the bytes elsewhere.
  let disk = virtualDisk({ '/srv/entry': Buffer.from('x\xff', 'latin1') });
  assert.equal(followRoot('/srv/entry', on('linux', disk)), 'refused');
  assert.deepEqual(disk.seen.lstat, ['/srv', '/srv/entry']);
  disk = virtualDisk({ '/srv/entry': Buffer.from('x\ufffd', 'utf8') });
  assert.equal(followRoot('/srv/entry', on('linux', disk)), 'folder', 'the same text spelled in UTF-8 is a name');

  // On Windows a lone surrogate comes back as WTF-8, which no text gives back either.
  const surrogate = Buffer.from([0x43, 0x3a, 0x5c, 0xed, 0xa0, 0x80]);
  disk = virtualDisk({ 'C:\\p\\J\\l': 'x' }, { real: { 'C:\\p\\J': surrogate } });
  assert.equal(followRoot('C:\\p\\J\\l', on('win32', disk)), 'refused');
});

test('a link target holding a lone surrogate is refused, as Node\'s fs and the shell read it as two names', () => {
  const disk = virtualDisk({ 'C:\\p\\l': 'D:\\a\ud800', '/srv/l': '/srv/a\udc00b' });
  assert.deepEqual([followRoot('C:\\p\\l', on('win32', disk)), followRoot('/srv/l', on('linux', disk))], ['refused', 'refused']);
});

test('a real path is taken only as the bytes the disk holds, through either realpath', async () => {
  const raw = Buffer.concat([Buffer.from('/srv/x'), Buffer.from([0xff])]);
  let disk = virtualDisk({}, { real: { '/srv/p': raw } });
  assert.deepEqual([realLocalFolder('/srv/p', on('linux', disk)), await realLocalFolderAsync('/srv/p', on('linux', disk))], [null, null]);
  disk = virtualDisk({}, { real: { '/srv/p': Buffer.from('/srv/x�') } });
  assert.deepEqual([realLocalFolder('/srv/p', on('linux', disk)), await realLocalFolderAsync('/srv/p', on('linux', disk))],
    ['/srv/x�', '/srv/x�'], 'the same text spelled in UTF-8 is a name');
});

test('on Windows a relative link is read from the real folder walked, as Windows reads it past a junction to a volume', () => {
  // lstat calls J a folder (a junction to a volume), and J\l holds `..\x`.
  const links = { 'C:\\p\\J\\l': '..\\x' };
  let disk = virtualDisk(links, { real: { 'C:\\p\\J': '\\\\?\\Volume{0f0e0d0c-0b0a-0908-0706-050403020100}\\dir' } });
  assert.equal(followRoot('C:\\p\\J\\l', on('win32', disk)), 'refused', 'a folder Windows holds on a volume with no drive');
  assert.deepEqual(disk.seen.realpath, ['C:\\p\\J']);

  disk = virtualDisk({ ...links, 'D:\\real\\x': '\\\\host\\share' }, { real: { 'C:\\p\\J': 'D:\\real\\dir' } });
  assert.equal(followRoot('C:\\p\\J\\l', on('win32', disk)), 'refused', 'the folder Windows reaches is the one checked');
  assert.deepEqual(disk.seen.lstat.slice(-2), ['D:\\real', 'D:\\real\\x']);

  disk = virtualDisk(links);
  assert.equal(followRoot('C:\\p\\J\\l', on('win32', disk)), 'folder', 'a relative link on the same disk still leads on');
  assert.deepEqual(disk.seen.lstat.slice(-1), ['C:\\p\\x']);

  disk = virtualDisk({ 'C:\\p\\l': 'D:\\abs' });
  assert.equal(followRoot('C:\\p\\l', on('win32', disk)), 'folder');
  assert.deepEqual(disk.seen.realpath, [], 'an absolute target needs no realpath');
});

test('on Windows a relative link past a mount point may not go above the mount folder, even to come back below it', () => {
  // C:\mnt\vol and C:\vol are volumes mounted at folders: lstat follows each, so it reports another volume.
  const links = {
    'C:\\mnt\\vol\\dir\\up': '..\\..\\..\\x', 'C:\\mnt\\vol\\dir\\in': '..\\y', 'C:\\vol\\up': '..\\x',
    'C:\\vol\\dir\\back': '..\\..\\vol\\y', 'C:\\vol\\dir\\round': '..\\..\\..\\vol\\dir\\y',
  };
  const disk = () => virtualDisk(links, { volumes: ['C:\\mnt\\vol', 'C:\\vol'] });
  assert.equal(followRoot('C:\\mnt\\vol\\dir\\up', on('win32', disk())), 'refused', 'C:\\x by the mount folder, on the volume to Windows');
  assert.equal(followRoot('C:\\vol\\up', on('win32', disk())), 'refused', 'a volume mounted in a folder of the drive root');
  for (const back of ['C:\\vol\\dir\\back', 'C:\\vol\\dir\\round']) {
    assert.equal(followRoot(back, on('win32', disk())), 'refused', `${back}: above the mount folder, then back below it`);
  }
  assert.equal(followRoot('C:\\mnt\\vol\\dir\\in', on('win32', disk())), 'folder', 'a target that stays on the volume leads on');
  assert.equal(followRoot('C:\\mnt\\vol\\dir\\up', on('win32', virtualDisk(links))), 'folder', 'with no mount point the climb leads on');
});

test('a long run of slashes in a link target costs the walk one pass', () => {
  // A target the length cap lets through whose slashes another name follows: trimming trailing
  // slashes by a pattern anchored at the end alone tried the run from each of its slashes. On one
  // machine 400 walks took about 2 s that way, and about 30 ms with the pattern anchored at both ends.
  const target = `/a${'/'.repeat(4093)}b`;
  const walk = () => assert.equal(followRoot('/srv/l', on('linux', virtualDisk({ '/srv/l': target }))), 'folder');
  walk();
  const calls = 400;
  const start = process.hrtime.bigint();
  for (let i = 0; i < calls; i++) walk();
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 500, `${calls} walks took ${ms.toFixed(1)} ms`);
});

test('a walk takes at most 256 steps, links\' targets included', () => {
  const deep = (/** @type {number} */ n) => `/${Array.from({ length: n }, () => 'd').join('/')}`;
  assert.equal(followRoot(deep(256), on('linux', virtualDisk())), 'folder', '256 folders deep');
  assert.equal(followRoot(deep(257), on('linux', virtualDisk())), 'refused', '257 folders deep');
  // Two links send the walk back through the 100 folders above them: 100 + 101 + 101 steps.
  const links = { [`${deep(100)}/l0`]: `${deep(100)}/l1`, [`${deep(100)}/l1`]: deep(100) };
  assert.equal(followRoot(`${deep(100)}/l0`, on('linux', virtualDisk(links))), 'refused');
  assert.equal(followRoot(`${deep(100)}/l1`, on('linux', virtualDisk(links))), 'folder', '100 + 101 steps');
});

test('an NT or device spelling is refused as a root and as a link target on every platform, before anything past it is looked at', () => {
  const roots = { win32: 'C:\\work\\proj', linux: '/work/proj', darwin: '/work/proj' };
  for (const p of NT_SPELLINGS) {
    for (const platform of ['win32', 'linux', 'darwin']) {
      let disk = virtualDisk();
      assert.deepEqual([followRoot(p, on(platform, disk)), disk.seen.lstat], ['refused', []], `${platform} root ${p}`);
      disk = virtualDisk({ [roots[platform]]: p });
      assert.equal(staysLocal(`${roots[platform]}${platform === 'win32' ? '\\' : '/'}src`, on(platform, disk)), false, `${platform} target ${p}`);
      assert.equal(disk.seen.lstat.length, 2, `${platform} target ${p}: only the folders up to the link`);
    }
  }
});

test('a drive-relative spelling is refused as a root everywhere and as a link target on Windows, and is a name beside the link elsewhere', () => {
  for (const p of DRIVE_RELATIVE) {
    for (const platform of ['win32', 'linux', 'darwin']) {
      const disk = virtualDisk();
      assert.deepEqual([followRoot(p, on(platform, disk)), disk.seen.lstat], ['refused', []], `${platform} root ${p}`);
    }
    // Only the folders up to the link, and the drive's root (the mount check of a relative target).
    let disk = virtualDisk({ 'C:\\work\\proj': p });
    assert.deepEqual([followRoot('C:\\work\\proj\\src', on('win32', disk)), disk.seen.lstat.sort()], ['refused', ['C:\\', 'C:\\work', 'C:\\work\\proj']], p);
    for (const platform of ['linux', 'darwin']) {
      disk = virtualDisk({ '/work/proj': p });
      assert.equal(followRoot('/work/proj/src', on(platform, disk)), 'folder', `${platform} ${p}`);
      assert.deepEqual(disk.seen.lstat.slice(-2), [`/work/${p}`, `/work/${p}/src`], `${platform} ${p}`);
    }
  }
});

test('an NT spelling from one forward slash is walked as a folder on macOS and Linux, and refused on Windows as a root and as a link target', () => {
  for (const p of QUESTION_FOLDERS) {
    for (const platform of ['linux', 'darwin']) assert.equal(followRoot(p, on(platform, virtualDisk())), 'folder', `${platform} ${p}`);
    let disk = virtualDisk();
    assert.deepEqual([followRoot(p, on('win32', disk)), disk.seen.lstat], ['refused', []], p);
    // Windows reads the target from a slash as a path on the link's drive; joined, it is spelled `\??\…`.
    disk = virtualDisk({ 'C:\\work\\proj': p });
    assert.deepEqual([followRoot('C:\\work\\proj', on('win32', disk)), disk.seen.lstat], ['refused', ['C:\\work', 'C:\\work\\proj']], p);
  }
});
