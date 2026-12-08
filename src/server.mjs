import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ACTIVE, COMMANDS, defaultDataDir, atomicJSON, readJSON, resolveDirectory, buildArgs, id, socketPath, tailFile } from './core.mjs';
import { processTable, processTableAsync } from './process-tree.mjs';
import { readConfig, writeConfig, configState, writeAgentOption } from './project-config.mjs';
import { readFollowupCount } from './followups.mjs';
import { githubBranchUrl } from './remote.mjs';
import { findExecutable, checkCheckout } from './update.mjs';
const execute = promisify(execFile);
const source = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(source, '../public');
const SERVICE = 'local.spar-deck';
// Starts a replacement server once the old one has exited and freed the port. It runs as an
// inline script so it does not depend on files the update just replaced.
const RELAUNCH = `const [pid, node, entry] = process.argv.slice(1);
const alive = () => { try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const began = Date.now();
const wait = () => alive() && Date.now() - began < 30000 ? setTimeout(wait, 100) : require('node:child_process').spawn(node, [entry], { detached: true, stdio: 'inherit' }).unref();
wait();`;
// Compares launchd's process for the login service with this one.
async function serverMode() {
  if (process.platform !== 'darwin') return 'detached';
  try {
    const { stdout } = await execute('/bin/launchctl', ['print', `gui/${process.getuid()}/${SERVICE}`], { timeout: 5000 });
    if (Number(stdout.match(/^\s*pid = (\d+)/m)?.[1]) === process.pid) return 'service';
  } catch {}
  return 'detached';
}
async function openInFinder(directory) {
  if (process.platform !== 'darwin') throw new Error('Opening a project folder works only on macOS, where Finder is available.');
  try { await execute('open', [directory], { timeout: 10000 }); }
  catch (error) { throw new Error(`Finder could not open this folder. ${error.stderr?.trim() || error.message}`); }
}

export async function createDeck(options = {}) {
  const dataDir = path.resolve(options.dataDir || defaultDataDir());
  const root = fs.realpathSync(options.root || process.env.SPAR_DECK_ROOT || path.join(os.homedir(), 'Documents'));
  const binary = options.binary || process.env.SPAR_BIN || 'spar';
  const openFolder = options.openFolder || openInFinder;
  const checkout = path.resolve(options.checkout || path.join(source, '..'));
  const cargoCommand = options.cargo || 'cargo';
  // Prefer the npm installed beside this Node, which launchd's captured PATH may not list first.
  const bundledNpm = path.join(path.dirname(process.execPath), 'npm');
  const npmCommand = options.npm || (fs.existsSync(bundledNpm) ? bundledNpm : 'npm');
  const restart = options.restart || restartServer;
  // Tells this process apart from the one that asked for a restart, including in tests that reuse a process.
  const instance = id(), serverStarted = Date.now();
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const stateFile = path.join(dataDir, 'deck.json');
  let state = readJSON(stateFile, { version: 1, projects: [], jobs: [] });
  if (state.version !== 1 || !Array.isArray(state.projects) || !Array.isArray(state.jobs)) throw new Error('Unsupported or invalid dashboard data. Restore deck.json from a backup.');
  const token = crypto.randomBytes(32).toString('hex');
  const save = () => atomicJSON(stateFile, state);
  let version = 'Unavailable';
  const readVersion = async () => { try { version = (await execute(binary, ['--version'], { timeout: 4000 })).stdout.trim(); } catch { version = 'Unavailable'; } };
  await readVersion();
  // Tests inject a synchronous reader, which also serves the asynchronous path.
  const readTable = options.processTable || processTable;
  const readTableAsync = options.processTable || processTableAsync;
  // Stale runs found interrupted, with the status.json text they were judged on. Only the
  // supervisor writes that file, so while the text is unchanged the verdict still holds.
  const interrupted = new Map();
  function readStatus(job) {
    let text;
    try { text = fs.readFileSync(path.join(dataDir, 'jobs', job.id, 'status.json'), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const status = text === undefined ? { status: 'starting', heartbeat: Date.parse(job.createdAt) } : JSON.parse(text);
    const stale = ACTIVE.has(status.status) && Date.now() - status.heartbeat > 12000;
    // A run without an identity never started Spar, so there is no process to look for.
    return { job, status, text, stale, check: stale && !!status.identity && interrupted.get(job.id) !== text };
  }
  // A null table means the scan failed. The run then counts as live and keeps blocking its project.
  function settle({ job, status, text, stale, check }, table) {
    if (stale) {
      const live = check && (!table || table.some(p => p.pid === status.identity.pid && p.started === status.identity.started));
      if (check && !live) interrupted.set(job.id, text);
      status.status = live ? 'unresponsive' : 'interrupted';
    }
    return { ...job, ...status };
  }
  // Each call scans the process table at most once, and only when a stale run has no verdict yet.
  function views(jobs) {
    const records = jobs.map(readStatus);
    let table;
    if (records.some(r => r.check)) { try { table = readTable(); } catch { table = null; } }
    return records.map(r => settle(r, table));
  }
  async function viewsAsync(jobs) {
    const records = jobs.map(readStatus);
    let table;
    if (records.some(r => r.check)) { try { table = await readTableAsync(); } catch { table = null; } }
    return records.map(r => settle(r, table));
  }
  const jobView = job => views([job])[0];
  const activeJobs = projectId => views(state.jobs.filter(j => j.projectId === projectId)).filter(j => ACTIVE.has(j.status));
  // Branch links per project, reused until a file that `branch --show-current` or
  // `remote get-url origin` reads changes.
  const links = new Map();
  function statKey(file) {
    try { const s = fs.statSync(file, { bigint: true }); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; }
    catch { return '-'; }
  }
  // In a linked worktree, .git is a file naming the worktree's own git directory, and config
  // lives in the shared one. Repositories using reftable keep HEAD under reftable/.
  function gitKey(directory) {
    try {
      let gitDir = path.join(directory, '.git');
      if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(directory, fs.readFileSync(gitDir, 'utf8').match(/^gitdir: (.+)$/m)[1].trim());
      let common = gitDir;
      try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch {}
      const files = [path.join(gitDir, 'HEAD'), path.join(gitDir, 'config.worktree'), path.join(gitDir, 'reftable', 'tables.list'), path.join(common, 'config')];
      return [gitDir, ...files.map(statKey)].join('|');
    } catch { return null; }
  }
  function branchLink(directory) {
    const key = gitKey(directory), cached = links.get(directory);
    if (key && cached?.key === key) return cached.link;
    // A project without an origin is still available. It just has no GitHub link.
    const link = Promise.all([
      execute('git', ['-C', directory, 'branch', '--show-current'], { timeout: 2000 }).then(r => r.stdout.trim()),
      execute('git', ['-C', directory, 'remote', 'get-url', 'origin'], { timeout: 2000 }).then(r => r.stdout, () => ''),
    ]).then(([branch, remote]) => ({ branch: branch || 'detached', branchUrl: githubBranchUrl(remote, branch) }));
    if (key) {
      links.set(directory, { key, link });
      link.catch(() => { if (links.get(directory)?.link === link) links.delete(directory); });
    }
    return link;
  }
  async function metadata(project) {
    try {
      resolveDirectory(root, project.path);
      return { ...project, ...await branchLink(project.path), configured: fs.existsSync(path.join(project.path, 'spar.toml')), available: true, followups: readFollowupCount(project.path) };
    } catch { return { ...project, branch: '', branchUrl: null, configured: false, available: false, followups: 0 }; }
  }
  async function snapshot() {
    const [projects, jobs] = await Promise.all([Promise.all(state.projects.map(metadata)), viewsAsync(state.jobs)]);
    return { token, root, version, commands: COMMANDS, projects, jobs: jobs.reverse(), dataDir, update: updateView() };
  }
  async function body(req, limit = 20000) {
    const buffers = []; let length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > limit) throw Object.assign(new Error('Request too large.'), { status: 413 }); buffers.push(chunk); }
    const chunks = Buffer.concat(buffers).toString('utf8');
    try { return JSON.parse(chunks || '{}'); } catch { throw new Error('Invalid JSON.'); }
  }
  function projectById(projectId) {
    const project = state.projects.find(p => p.id === projectId); if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 }); return project;
  }
  const conflict = message => Object.assign(new Error(message), { status: 409 });
  const awaitingResume = projectId => state.jobs.some(j => j.projectId === projectId && j.resume?.status === 'pending');
  // Called before any check that requires an idle project, so a command that has just finished
  // hands the project back to its listener before anything else can claim it.
  function requireIdle(project, message) {
    requireNoUpdate();
    resumeListeners(project.id);
    if (awaitingResume(project.id)) throw conflict('Listen is waiting to restart when this project’s command finishes. Stop the command, or cancel the restart, first.');
    if (message && activeJobs(project.id).length) throw conflict(message);
  }
  function startJob(project, input) {
    resolveDirectory(root, project.path);
    const args = buildArgs(input.command, input);
    let resume;
    if (input.pauseListener === true) {
      requireIdle(project);
      const active = activeJobs(project.id), listener = active[0];
      if (input.command === 'listen') throw conflict('Listen is already running on this project.');
      if (active.length !== 1 || listener.command !== 'listen' || listener.status !== 'running') throw conflict('Listen can be paused only while it is running. Refresh and try again.');
      // A one-shot listener exits on its own. Restarting it would poll again.
      if (listener.args.includes('--once')) throw conflict('A listener started with Poll once cannot be paused. Let it finish, then start the command.');
      resume = { listenerId: listener.id, args: listener.args, status: 'pending' };
    } else {
      // Spar commands share state and worktrees. Serializing a project avoids competing runs.
      requireIdle(project, 'Stop this project’s active command before starting another.');
    }
    if (input.command === 'init' && input.flags?.update === true) checkConfigRun(project, input.configRevision, 'updating');
    return launch(project, input.command, args, resume ? { record: { resume }, request: { waitFor: resume.listenerId } } : {});
  }
  // Update and Reset let Spar rewrite spar.toml, so the file must exist and match what the editor loaded.
  function checkConfigRun(project, revision, action) {
    const config = readConfig(root, project);
    if (!config.exists) throw new Error(`Initialize this project before ${action} its configuration.`);
    if (revision !== undefined && revision !== config.revision) throw conflict(`spar.toml changed on disk. Reload the file before ${action}.`);
  }
  // --force stays out of COMMANDS.init, so only this route can overwrite a configuration, and only
  // with the revision the editor showed when the reset was confirmed.
  function resetConfig(project, input) {
    resolveDirectory(root, project.path);
    requireIdle(project, 'Stop this project’s active command before resetting its configuration.');
    if (typeof input.configRevision !== 'string') throw new Error('Reload the configuration before resetting it.');
    checkConfigRun(project, input.configRevision, 'resetting');
    return launch(project, 'init', ['init', '--force']);
  }
  function launch(project, command, args, { record = {}, request = {} } = {}) {
    const job = { id: id(), projectId: project.id, projectName: project.name, command, args, createdAt: new Date().toISOString(), ...record };
    const folder = path.join(dataDir, 'jobs', job.id);
    atomicJSON(path.join(folder, 'request.json'), { cwd: project.path, binary, args, ...request });
    state.jobs.push(job); save();
    const worker = spawn(process.execPath, [path.join(source, 'worker.mjs'), dataDir, job.id], { detached: true, stdio: 'ignore', env: process.env });
    worker.on('error', error => atomicJSON(path.join(folder, 'status.json'), { status: 'failed', error: error.message, endedAt: new Date().toISOString() }));
    worker.unref(); return job;
  }
  async function stopJob(job) {
    if (!ACTIVE.has((await viewsAsync([job]))[0].status)) return;
    await new Promise((resolve, reject) => {
      const socket = net.createConnection(socketPath(dataDir, job.id));
      socket.setTimeout(3000, () => socket.destroy(new Error('Worker did not respond.')));
      socket.once('connect', () => socket.write('stop\n'));
      socket.once('data', () => { socket.end(); resolve(); });
      socket.once('error', () => reject(new Error('The run supervisor is unavailable. If Spar is still running, stop it in Activity Monitor before starting another run.')));
    });
  }
  async function pauseListener(job) {
    const listener = state.jobs.find(j => j.id === job.resume.listenerId);
    try { fs.appendFileSync(path.join(dataDir, 'jobs', listener.id, 'output.log'), `\n[deck] Pausing Listen to run spar ${job.args.join(' ')}. Listen restarts with the same options when that command finishes.\n`, { mode: 0o600 }); } catch {}
    // If the stop never arrives, the command's supervisor reports it and fails without running Spar.
    await stopJob(listener).catch(() => {});
  }
  // Restarts listeners whose pausing command has finished. Only the web server writes deck.json,
  // so this runs on a server timer and at startup rather than from a browser poll.
  function resumeListeners(projectId) {
    let changed = false;
    for (const job of state.jobs) {
      const resume = job.resume;
      if (resume?.status !== 'pending' || (projectId && job.projectId !== projectId)) continue;
      const view = jobView(job);
      if (ACTIVE.has(view.status)) continue;
      const project = state.projects.find(p => p.id === job.projectId);
      // Commands are not replayed after a lost supervisor, and a blocked command means Listen did not stop cleanly.
      if (view.status === 'interrupted' || view.blocked || !project) {
        Object.assign(resume, { status: 'skipped', reason: view.blocked ? 'blocked' : view.status === 'interrupted' ? 'interrupted' : 'removed' });
        changed = true; continue;
      }
      // A listener still shutting down after a stop during the wait keeps the project busy.
      if (activeJobs(project.id).length) continue;
      resume.status = 'started';
      try {
        resolveDirectory(root, project.path);
        resume.jobId = launch(project, 'listen', resume.args, { request: { note: `Restarting Listen after spar ${job.args.join(' ')} ended as ${view.status}.` } }).id;
      } catch (error) { Object.assign(resume, { status: 'failed', error: error.message }); }
      changed = true;
    }
    if (changed) save();
  }
  function tick() {
    try { resumeListeners(); } catch (error) { console.error(`Could not restart a paused listener: ${error.message}`); }
    try { updateTick(); } catch (error) { console.error(`Could not advance the update: ${error.message}`); }
  }
  // Updating Spar and Spar Deck. A detached updater stops for every running listener, installs Spar,
  // fast-forwards this checkout, and runs npm ci. This server then restarts itself, and the server that
  // comes up starts each listener once from the record in deck.json.
  const updateFolder = path.join(dataDir, 'update');
  let updateChecking = false;
  const updating = () => ['running', 'restarting'].includes(state.update?.status) || !!state.update?.listeners.some(l => l.status === 'pending');
  function requireNoUpdate() { if (updating()) throw conflict('Spar and Spar Deck are updating. Try again when the update finishes.'); }
  function updaterStatus() {
    const status = readJSON(path.join(updateFolder, 'status.json'), null);
    if (status?.id !== state.update.id) return { status: 'failed', error: 'The update process did not start.' };
    // A stale heartbeat alone does not end the update: a paused or killed updater can leave cargo, git or npm running.
    if (status.status === 'running' && Date.now() - status.heartbeat > 12000 && !groupAlive(state.update.pid)) return { ...status, status: 'failed', error: 'The update process stopped responding before it finished.' };
    return status;
  }
  // The updater is spawned detached, so it leads a process group that also holds the commands it runs.
  function groupAlive(pid) {
    if (!pid) return false;
    try { process.kill(-pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
  }
  function updateView() {
    if (!state.update) return null;
    const { listeners, ...update } = state.update;
    return { ...update, step: update.status === 'running' ? updaterStatus().step : update.step, listeners: listeners.map(({ args, ...l }) => ({ ...l, command: `spar ${args.join(' ')}` })) };
  }
  // Everything that can refuse an update. Nothing has stopped when one of these throws.
  function updateBlockers() {
    requireNoUpdate();
    resumeListeners();
    if (state.jobs.some(j => j.resume?.status === 'pending')) throw conflict('Listen is waiting to restart after another command. Let it restart, or cancel the restart from its card, first.');
    const listeners = [];
    for (const job of views(state.jobs).filter(j => ACTIVE.has(j.status))) {
      if (job.command !== 'listen') throw conflict(`${job.projectName} is running spar ${job.command}. Let it finish or stop it before updating.`);
      if (job.status !== 'running') throw conflict(`Listen for ${job.projectName} is ${job.status === 'unresponsive' ? 'not responding and needs attention' : job.status}. Try again once it is running or stopped.`);
      // A one-shot listener exits on its own. Restarting it would poll again.
      if (job.args.includes('--once')) throw conflict(`Listen for ${job.projectName} was started with Poll once, so it cannot be restarted after the update. Let it finish or stop it first.`);
      listeners.push({ projectId: job.projectId, projectName: job.projectName, listenerId: job.id, args: job.args });
    }
    return listeners;
  }
  async function planUpdate() {
    updateBlockers();
    const cargo = findExecutable(cargoCommand);
    if (!cargo) throw conflict(`cargo is not on the web server’s PATH, so Spar cannot be installed. If Deck runs as the login service, run npm run service:install from a terminal where cargo works, then try again.`);
    const npm = findExecutable(npmCommand);
    if (!npm) throw conflict('npm is not on the web server’s PATH, so Spar Deck’s dependencies cannot be installed.');
    const git = await checkCheckout(checkout);
    // Fetching takes a moment, so check again for anything that started meanwhile.
    const listeners = updateBlockers();
    const warnings = [];
    if (binary !== 'spar') warnings.push(`Deck runs Spar from ${binary} (SPAR_BIN). cargo install updates the Spar in Cargo’s bin folder, so Deck keeps running ${binary} unless that is the same file.`);
    return { ...git, cargo, npm, listeners, warnings };
  }
  async function startUpdate() {
    const mode = options.restart ? 'custom' : await serverMode();
    // Nothing awaits between the last check in planUpdate and saving the record, so no run can start in between.
    const plan = await planUpdate();
    const updateId = id(), startedAt = new Date().toISOString();
    fs.mkdirSync(updateFolder, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(updateFolder, 'output.log'), `[deck] Update started ${startedAt}.\n[deck] Spar Deck ${plan.branch} moves from ${plan.head.slice(0, 7)} to ${plan.upstream} ${plan.target.slice(0, 7)}.\n${plan.warnings.map(w => `[deck] ${w}\n`).join('')}`, { mode: 0o600 });
    atomicJSON(path.join(updateFolder, 'request.json'), { id: updateId, cargo: plan.cargo, npm: plan.npm, checkout, target: plan.target, listeners: plan.listeners });
    atomicJSON(path.join(updateFolder, 'status.json'), { id: updateId, status: 'running', step: 'stopping', startedAt, heartbeat: Date.now() });
    state.update = { id: updateId, status: 'running', step: 'stopping', startedAt, restart: mode, from: plan.head, to: plan.target, listeners: plan.listeners.map(l => ({ ...l, status: 'pending' })) };
    save();
    await Promise.allSettled(plan.listeners.map(async ({ listenerId }) => {
      const listener = state.jobs.find(j => j.id === listenerId);
      try { fs.appendFileSync(path.join(dataDir, 'jobs', listenerId, 'output.log'), '\n[deck] Stopping Listen to update Spar and Spar Deck. Deck starts it again with the same options when the update finishes.\n', { mode: 0o600 }); } catch {}
      // A listener that never gets the stop fails the updater's wait, and the update stops there.
      await stopJob(listener);
    }));
    const updater = spawn(process.execPath, [path.join(source, 'updater.mjs'), dataDir], { detached: true, stdio: 'ignore', env: process.env });
    updater.on('error', error => atomicJSON(path.join(updateFolder, 'status.json'), { id: updateId, status: 'failed', step: 'stopping', error: error.message, heartbeat: Date.now(), endedAt: new Date().toISOString() }));
    updater.unref();
    state.update.pid = updater.pid; save();
    return updateView();
  }
  function finishUpdate(status, error, step) {
    Object.assign(state.update, { status, endedAt: new Date().toISOString() }, error ? { error, step: step || state.update.step } : {});
    save();
    // Spar may have been replaced even when a later step failed.
    void readVersion();
  }
  // Only the web server writes deck.json, so the updater reports through its status file and this
  // timer moves the update along. It runs only once the port is bound.
  function updateTick() {
    const update = state.update;
    if (!update) return;
    if (update.status === 'running') {
      const status = updaterStatus();
      if (status.status === 'failed') finishUpdate('failed', status.error, status.step);
      else if (status.status === 'ready') {
        // A server that started after the update finished already runs the new code.
        if (Date.parse(status.endedAt) < serverStarted) finishUpdate('completed');
        else {
          Object.assign(update, { status: 'restarting', step: 'restart', restartedBy: instance, restartAt: new Date().toISOString() });
          save();
          Promise.resolve().then(() => restart(update.restart)).catch(error => {
            if (state.update === update && update.status === 'restarting') finishUpdate('failed', `The web server could not restart: ${error.message}`, 'restart');
          });
        }
      }
    } else if (update.status === 'restarting') {
      if (update.restartedBy !== instance) finishUpdate('completed');
      else if (Date.now() - Date.parse(update.restartAt) > 60000) finishUpdate('failed', 'The web server did not restart within a minute. Restart it by hand to run the updated Spar Deck.', 'restart');
    }
    if (['completed', 'failed'].includes(update.status)) resumeAfterUpdate(update);
  }
  // Each listener starts once per update. Its record is marked started in the same write as its new run.
  function resumeAfterUpdate(update) {
    let changed = false;
    for (const entry of update.listeners) {
      if (entry.status !== 'pending') continue;
      const listener = state.jobs.find(j => j.id === entry.listenerId);
      const view = listener && jobView(listener);
      // Only a listener still shutting down is worth waiting for. One that never took the stop may stay
      // active indefinitely, and its pending record would keep every project locked.
      if (view?.status === 'stopping') continue;
      const project = state.projects.find(p => p.id === entry.projectId);
      if (!project || view?.status !== 'stopped') {
        const reason = ACTIVE.has(view?.status) ? `Listen did not stop for the update and is still ${view.status}.` : `Listen ended as ${view?.status || 'missing'} instead of stopping cleanly.`;
        Object.assign(entry, { status: 'skipped', reason: project ? reason : 'The card was removed.' });
        changed = true; continue;
      }
      if (activeJobs(project.id).length) continue;
      entry.status = 'started';
      try {
        resolveDirectory(root, project.path);
        const note = update.status === 'completed' ? 'Restarting Listen after Deck updated Spar and Spar Deck.' : `Restarting Listen after a Deck update that failed: ${update.error}`;
        entry.jobId = launch(project, 'listen', entry.args, { request: { note } }).id;
      } catch (error) { Object.assign(entry, { status: 'failed', error: error.message }); }
      changed = true;
    }
    if (changed) save();
  }
  // Under the login service launchd starts the new server. A server started from a terminal has no
  // supervisor, so a detached helper starts its replacement, logging where the service would.
  function restartServer(mode) {
    if (mode === 'service') {
      spawn('/bin/launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${SERVICE}`], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
    const out = fs.openSync(path.join(dataDir, 'service.log'), 'a'), err = fs.openSync(path.join(dataDir, 'service-error.log'), 'a');
    spawn(process.execPath, ['-e', RELAUNCH, String(process.pid), process.execPath, path.join(source, 'server.mjs')], { cwd: checkout, detached: true, stdio: ['ignore', out, err], env: process.env }).unref();
    fs.closeSync(out); fs.closeSync(err);
    setTimeout(() => process.exit(0), 250);
  }
  let resumeTimer;
  function reply(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const port = server.address().port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host)) return reply(res, 403, { error: 'Invalid host.' });
      if (req.headers['sec-fetch-site'] === 'cross-site') return reply(res, 403, { error: 'Cross-site requests are not allowed.' });
      if (req.headers.origin && !hosts.map(h => `http://${h}`).includes(req.headers.origin)) return reply(res, 403, { error: 'Invalid origin.' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method !== 'GET' && req.headers['x-deck-token'] !== token) return reply(res, 403, { error: 'Refresh the dashboard and try again.' });
      if (req.method === 'GET' && url.pathname === '/api/state') return reply(res, 200, await snapshot());
      if (req.method === 'GET' && url.pathname === '/api/browse') {
        const directory = resolveDirectory(root, url.searchParams.get('path') || root);
        const entries = fs.readdirSync(directory, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map(e => {
          const p = path.join(directory, e.name);
          return { name: e.name, path: p, repository: fs.existsSync(path.join(p, '.git')), configured: fs.existsSync(path.join(p, 'spar.toml')) };
        }).sort((a, b) => a.name.localeCompare(b.name));
        return reply(res, 200, { path: directory, parent: directory === root ? null : path.dirname(directory), repository: fs.existsSync(path.join(directory, '.git')), entries });
      }
      if (req.method === 'POST' && url.pathname === '/api/projects') {
        const input = await body(req);
        const directory = resolveDirectory(root, input.path);
        const top = (await execute('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { timeout: 3000 })).stdout.trim();
        if (fs.realpathSync(top) !== directory) throw new Error('Select the root folder of a Git repository.');
        if (state.projects.some(p => p.path === directory)) throw new Error('This project is already on your deck.');
        const project = { id: id(), path: directory, name: path.basename(directory), addedAt: new Date().toISOString() };
        state.projects.push(project); save(); return reply(res, 201, project);
      }
      if (req.method === 'PUT' && url.pathname === '/api/order') {
        const { ids } = await body(req);
        if (!Array.isArray(ids) || new Set(ids).size !== state.projects.length || ids.length !== state.projects.length || ids.some(value => !state.projects.some(p => p.id === value))) throw new Error('Project list changed. Refresh and try again.');
        state.projects = ids.map(projectById); save(); return reply(res, 200, { ok: true });
      }
      const configMatch = url.pathname.match(/^\/api\/projects\/([\w-]+)\/config$/);
      if (configMatch && ['GET', 'PUT'].includes(req.method)) {
        const project = projectById(configMatch[1]);
        if (req.method === 'GET') return reply(res, 200, configState(readConfig(root, project)));
        // JSON escaping can expand a 64 KB document by up to six times.
        const input = await body(req, 6 * 64 * 1024 + 1024);
        requireIdle(project, 'Stop this project’s active command before saving its configuration.');
        return reply(res, 200, configState(writeConfig(root, project, input)));
      }
      const agentsMatch = url.pathname.match(/^\/api\/projects\/([\w-]+)\/config\/agents$/);
      if (agentsMatch && req.method === 'PUT') {
        const project = projectById(agentsMatch[1]);
        const input = await body(req);
        requireIdle(project, 'Stop this project’s active command before changing its configuration.');
        return reply(res, 200, configState(writeAgentOption(root, project, input)));
      }
      const resetMatch = url.pathname.match(/^\/api\/projects\/([\w-]+)\/config\/reset$/);
      if (resetMatch && req.method === 'POST') {
        const input = await body(req);
        return reply(res, 201, resetConfig(projectById(resetMatch[1]), input));
      }
      // POST only: GET skips the token check, so any page could otherwise open Finder windows.
      const revealMatch = url.pathname.match(/^\/api\/projects\/([\w-]+)\/reveal$/);
      if (revealMatch && req.method === 'POST') {
        const project = projectById(revealMatch[1]);
        let directory;
        try { directory = resolveDirectory(root, project.path); }
        catch { throw new Error(`The folder for ${project.name} is unavailable. It may have been moved or deleted.`); }
        await openFolder(directory);
        return reply(res, 200, { ok: true });
      }
      const projectMatch = url.pathname.match(/^\/api\/projects\/([\w-]+)$/);
      if (req.method === 'DELETE' && projectMatch) {
        const project = projectById(projectMatch[1]);
        requireIdle(project, 'Stop the active command before removing this card.');
        state.projects = state.projects.filter(p => p.id !== project.id); save(); return reply(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/update') return reply(res, 200, { update: updateView(), output: tailFile(path.join(updateFolder, 'output.log')) });
      if (req.method === 'POST' && ['/api/update', '/api/update/check'].includes(url.pathname)) {
        await body(req);
        requireNoUpdate();
        if (updateChecking) throw conflict('Spar Deck is already checking for updates.');
        updateChecking = true;
        try {
          if (url.pathname === '/api/update') return reply(res, 202, await startUpdate());
          const { listeners, branch, upstream, commits, warnings } = await planUpdate();
          return reply(res, 200, { listeners: listeners.map(l => ({ projectName: l.projectName, command: `spar ${l.args.join(' ')}` })), branch, upstream, commits, warnings });
        } finally { updateChecking = false; }
      }
      if (req.method === 'POST' && url.pathname === '/api/jobs') {
        const input = await body(req); const job = startJob(projectById(input.projectId), input);
        if (job.resume) await pauseListener(job);
        return reply(res, 201, job);
      }
      const jobMatch = url.pathname.match(/^\/api\/jobs\/([\w-]+)\/(log|stop|cancel-resume)$/);
      if (jobMatch) {
        const job = state.jobs.find(j => j.id === jobMatch[1]);
        if (!job) return reply(res, 404, { error: 'Run not found.' });
        if (req.method === 'GET' && jobMatch[2] === 'log') return reply(res, 200, { job: (await viewsAsync([job]))[0], output: tailFile(path.join(dataDir, 'jobs', job.id, 'output.log')) });
        if (req.method === 'POST' && jobMatch[2] === 'stop') {
          // The config editor stops a pausing command to free the project, so the listener stays off.
          if ((await body(req)).cancelResume === true && job.resume?.status === 'pending') { job.resume.status = 'cancelled'; save(); }
          await stopJob(job); return reply(res, 200, { ok: true });
        }
        if (req.method === 'POST' && jobMatch[2] === 'cancel-resume') {
          if (job.resume?.status !== 'pending') return reply(res, 409, { error: 'Listen is no longer waiting to restart.' });
          job.resume.status = 'cancelled'; save(); return reply(res, 200, { ok: true });
        }
      }
      const files = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
      if (req.method === 'GET' && files[url.pathname]) {
        const [file, type] = files[url.pathname]; res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }); return res.end(fs.readFileSync(path.join(publicDir, file)));
      }
      reply(res, 404, { error: 'Not found.' });
    } catch (error) { reply(res, error.status || 400, { error: error.message }); }
  });
  // Restarts wait for the port, so a second Deck that fails to bind cannot launch a listener the running one never records.
  server.on('listening', () => { tick(); resumeTimer = setInterval(tick, 1000); resumeTimer.unref(); });
  server.on('close', () => clearInterval(resumeTimer));
  return { server, snapshot, dataDir };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const deck = await createDeck();
  const port = Number(process.env.SPAR_DECK_PORT || 4177);
  deck.server.listen(port, '127.0.0.1', () => console.log(`Spar Deck is ready at http://127.0.0.1:${port}\nData: ${deck.dataDir}`));
  deck.server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Spar Deck may already be running.` : error.message); process.exit(1); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { deck.server.close(); process.exit(0); });
}
