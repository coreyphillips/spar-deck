import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ACTIVE, atomicJSON, readJSON } from './core.mjs';

// Runs an update apart from the web server, which reads the result and restarts itself on the new code.
const [dataDir] = process.argv.slice(2);
const folder = path.join(dataDir, 'update');
const request = readJSON(path.join(folder, 'request.json'));
const statusFile = path.join(folder, 'status.json'), logFile = path.join(folder, 'output.log');
let state = readJSON(statusFile);
const save = extra => { state = { ...state, ...extra, heartbeat: Date.now() }; atomicJSON(statusFile, state); };
const log = chunk => fs.appendFileSync(logFile, chunk, { mode: 0o600 });
const heartbeat = setInterval(() => save({}), 2000);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Spar is replaced only once every listener's run has ended as stopped, as with a paused listener.
async function waitForListeners() {
  const began = Date.now();
  for (const listener of request.listeners) {
    const file = path.join(dataDir, 'jobs', listener.listenerId, 'status.json');
    for (;;) {
      const status = readJSON(file, null);
      if (status?.status === 'stopped') break;
      if (status && !ACTIVE.has(status.status)) throw new Error(`Listen for ${listener.projectName} ended as ${status.status} instead of stopping cleanly.`);
      if (!status || Date.now() - status.heartbeat > 12000) throw new Error(`The supervisor for ${listener.projectName}’s Listen stopped responding.`);
      if (status.status === 'running' && Date.now() - began > 15000) throw new Error(`Listen for ${listener.projectName} did not accept the stop request.`);
      if (Date.now() - began > 90000) throw new Error(`Listen for ${listener.projectName} did not stop within 90 seconds.`);
      await delay(250);
    }
    log(`[deck] Listen stopped for ${listener.projectName}.\n`);
  }
  if (!request.listeners.length) log('[deck] No listeners were running.\n');
}
function run(file, args, cwd) {
  log(`\n[deck] $ ${[path.basename(file), ...args].join(' ')}\n`);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env: { ...process.env, NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', log); child.stderr.on('data', log);
    child.once('error', reject);
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} ${args[0]} ended with ${signal || `exit code ${code}`}.`)));
  });
}
const steps = [
  ['stopping', 'Stopping listeners.', waitForListeners],
  ['spar', 'Installing Spar.', () => run(request.cargo, ['install', 'spar-cli', '--force'], os.homedir())],
  // A fast-forward never rewrites local commits. Git refuses to overwrite untracked files, but by
  // default it overwrites ignored ones, such as spar.toml when Spar excludes it.
  ['deck', 'Updating Spar Deck.', () => run('git', ['-C', request.checkout, 'merge', '--ff-only', '--no-overwrite-ignore', request.target], request.checkout)],
  ['npm', 'Installing Spar Deck’s dependencies.', () => run(request.npm, ['ci'], request.checkout)],
];
for (const [step, label, action] of steps) {
  save({ step });
  log(`\n[deck] ${label}\n`);
  try { await action(); }
  catch (error) {
    log(`\n[deck] ${error.message} The remaining steps were skipped.\n`);
    finish({ status: 'failed', error: error.message });
  }
}
log('\n[deck] Update installed. Restarting the web server.\n');
finish({ status: 'ready' });
function finish(extra) {
  clearInterval(heartbeat);
  save({ ...extra, endedAt: new Date().toISOString() });
  process.exit(0);
}
