// Run the installed desktop app on a throwaway home. Feed the real tracker ordinary
// edit/result pairs, so both Ship's Log and the settlement see exactly the same activity.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticProfile, editPair, FILES, userDataDir } from '../../scripts/lib/synthetic-profile.mjs';

export function example() {
  const profile = createSyntheticProfile({ prefix: 'orrery-settlement-' });
  const session = profile.live.find(s => basename(s.projectDir) === 'orion-api');
  const { file, projectDir, sessionId } = session;
  const directories = ['migrations', 'migrations/models', 'migrations/routes', 'migrations/services'];
  const paths = directories.flatMap(dir => FILES.map(name => [dir, name]));
  let number = 0;
  function edit(index) {
    const [dir, name] = paths[index % paths.length];
    const at = join(projectDir, dir);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, name), '// Synthetic edit ' + (++number) + '\n');
    const pick = items => items === FILES ? name : dir;
    appendFileSync(file, editPair(projectDir, directories, pick, sessionId, Date.now(), 'surface-' + number));
  }
  const args = [resolve(fileURLToPath(new URL('../..', import.meta.url))), '--user-data-dir=' + userDataDir(profile.root)];
  return { profile, args, edit };
}

async function launch() {
  const electron = createRequire(import.meta.url)('electron');
  const { profile, args, edit } = example();
  const app = spawn(electron, args, { env: profile.env, stdio: 'inherit' });
  console.log('Test profile only. Press Ctrl+K, search for migrations, then choose Visit settlement.');
  // Wait for the startup scan. A burst establishes a district, then edits arrive one at a time.
  let tick = 0;
  const stream = setInterval(() => {
    if (++tick === 2) for (let i = 0; i < 12; i++) edit(i);
    if (tick >= 3) edit(tick + 9);
    if (tick === 118) clearInterval(stream);
  }, 3000);
  try {
    const [code] = await once(app, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    clearInterval(stream);
    profile.dispose();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await launch();
