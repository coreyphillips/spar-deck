import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createDeck } from '../src/server.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const script = (file, body) => fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('node:fs');\n${body}\n`, { mode: 0o700 });

// A project on the deck, a Spar Deck checkout one commit behind its bare upstream, and fake spar, cargo and npm.
function fixture(t, { cargoFails = false } = {}) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-update-')));
  const root = path.join(temp, 'Documents'), dataDir = path.join(temp, 'data'), project = path.join(root, 'alpha');
  fs.mkdirSync(project, { recursive: true }); execFileSync('git', ['init', '-q', project]); fs.writeFileSync(path.join(project, 'spar.toml'), '');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Deck', '-c', 'user.email=deck@example.com', ...args], { encoding: 'utf8' }).trim();
  const seed = path.join(temp, 'seed'), upstream = path.join(temp, 'upstream.git'), checkout = path.join(temp, 'checkout');
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'one\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'one');
  execFileSync('git', ['clone', '-q', '--bare', seed, upstream]);
  execFileSync('git', ['clone', '-q', upstream, checkout]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'two\n'); git(seed, 'commit', '-qam', 'two'); git(seed, 'push', '-q', upstream, 'main');
  // Untracked files a Spar project keeps in its checkout.
  fs.writeFileSync(path.join(checkout, 'spar.toml'), 'kept = true\n');
  fs.mkdirSync(path.join(checkout, '.spar-worktrees', 'issue-1'), { recursive: true }); fs.writeFileSync(path.join(checkout, '.spar-worktrees', 'issue-1', 'work'), 'kept');
  const versionFile = path.join(temp, 'version'); fs.writeFileSync(versionFile, 'spar 1.0');
  const spar = path.join(temp, 'fake-spar'), cargo = path.join(temp, 'fake-cargo'), npm = path.join(temp, 'fake-npm');
  script(spar, `if (process.argv[2] === '--version') { console.log(fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8')); process.exit(0); }
setInterval(() => {}, 1000);
process.on('SIGINT', () => { console.log('clean shutdown'); process.exit(0); });`);
  script(cargo, `fs.appendFileSync(${JSON.stringify(path.join(temp, 'cargo-args'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
${cargoFails ? "console.error('error: failed to compile spar-cli'); process.exit(101);" : `fs.writeFileSync(${JSON.stringify(versionFile)}, 'spar 2.0'); console.log('Installed package spar-cli');`}`);
  script(npm, `fs.appendFileSync(${JSON.stringify(path.join(temp, 'npm-args'))}, JSON.stringify([process.cwd(), ...process.argv.slice(2)]) + '\\n');`);
  const calls = name => { try { return fs.readFileSync(path.join(temp, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch { return []; } };
  let deck, base, token, restarts = 0;
  const options = { root, dataDir, binary: spar, cargo, npm, checkout, restart: async () => { restarts++; await close(); await launch(); } };
  async function launch() {
    deck = await createDeck(options);
    await new Promise(resolve => deck.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${deck.server.address().port}`;
    token = (await fetch(`${base}/api/state`).then(r => r.json())).token;
  }
  function close() { return new Promise(resolve => { deck.server.closeAllConnections(); deck.server.close(resolve); }); }
  async function request(url, method = 'GET', body, headers = {}) {
    const response = await fetch(`${base}${url}`, { method, headers: { 'X-Deck-Token': token, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  const state = async () => (await request('/api/state')).data;
  // Requests fail while the injected restart swaps servers, so polling retries.
  async function wait(fn) {
    for (let i = 0; i < 300; i++) { try { const result = await fn(); if (result) return result; } catch {} await delay(100); }
    throw new Error('Timed out.');
  }
  const jobs = async () => (await state()).jobs;
  const listeners = async () => (await jobs()).filter(j => j.command === 'listen');
  async function startListener(projectId, flags = { since: '2h' }) {
    const job = (await request('/api/jobs', 'POST', { projectId, command: 'listen', flags })).data;
    await wait(async () => (await jobs()).find(j => j.id === job.id)?.status === 'running');
    return job;
  }
  t.after(async () => {
    if (!deck?.server.listening) await launch();
    await wait(async () => {
      const active = (await jobs()).filter(j => ['starting', 'running', 'stopping'].includes(j.status));
      for (const job of active.filter(j => j.status === 'running')) await request(`/api/jobs/${job.id}/stop`, 'POST', {});
      return !active.length;
    }).catch(() => {});
    await close(); fs.rmSync(temp, { recursive: true, force: true });
  });
  return { options, temp, root, dataDir, project, checkout, upstream, git, calls, launch, close, request, state, wait, jobs, listeners, startListener, restarts: () => restarts };
}

test('an update stops listeners, installs Spar, fast-forwards Deck, restarts the server, and restarts each listener once', { timeout: 60000 }, async t => {
  const f = fixture(t);
  await f.launch();
  const project = (await f.request('/api/projects', 'POST', { path: f.project })).data;
  const first = await f.startListener(project.id);
  const before = f.git(f.checkout, 'rev-parse', 'HEAD');

  assert.equal((await f.request('/api/update', 'POST', {}, { 'X-Deck-Token': '' })).status, 403);
  const check = await f.request('/api/update/check', 'POST', {});
  assert.equal(check.status, 200);
  assert.deepEqual(check.data.listeners, [{ projectName: 'alpha', command: 'spar listen --since 2h' }]);
  assert.equal(check.data.commits, 1);
  assert.equal((await f.jobs()).find(j => j.id === first.id).status, 'running', 'checking stops nothing');
  assert.deepEqual(f.calls('cargo-args'), []);

  const started = await f.request('/api/update', 'POST', {});
  assert.equal(started.status, 202);
  const config = (await f.request(`/api/projects/${project.id}/config`)).data;
  for (const [url, method, body] of [['/api/jobs', 'POST', { projectId: project.id, command: 'review' }], [`/api/projects/${project.id}/config`, 'PUT', { content: 'x = 1', revision: config.revision }], [`/api/projects/${project.id}/config/agents`, 'PUT', {}], [`/api/projects/${project.id}`, 'DELETE'], ['/api/update', 'POST', {}], ['/api/update/check', 'POST', {}]]) {
    const result = await f.request(url, method, body);
    assert.equal(result.status, 409, `${method} ${url}`); assert.match(result.data.error, /updating/);
  }

  const done = await f.wait(async () => { const s = await f.state(); return s.update?.status === 'completed' && s.update.listeners[0].status === 'started' && s; });
  assert.equal(f.restarts(), 1);
  assert.equal(done.jobs.find(j => j.id === first.id).status, 'stopped');
  assert.deepEqual(f.calls('cargo-args'), [['install', 'spar-cli', '--force']]);
  assert.deepEqual(f.calls('npm-args'), [[f.checkout, 'ci']]);
  assert.notEqual(f.git(f.checkout, 'rev-parse', 'HEAD'), before);
  assert.equal(f.git(f.checkout, 'rev-parse', 'HEAD'), f.git(f.upstream, 'rev-parse', 'main'));
  assert.equal(fs.readFileSync(path.join(f.checkout, 'spar.toml'), 'utf8'), 'kept = true\n');
  assert.equal(fs.readFileSync(path.join(f.checkout, '.spar-worktrees', 'issue-1', 'work'), 'utf8'), 'kept');
  assert.equal(done.version, 'spar 2.0', 'the new server reads the new Spar version');
  const second = await f.wait(async () => (await f.listeners()).find(j => j.id !== first.id && j.status === 'running'));
  assert.deepEqual(second.args, ['listen', '--since', '2h']);
  assert.equal(done.update.listeners[0].jobId, second.id);
  assert.match((await f.request(`/api/jobs/${first.id}/log`)).data.output, /\[deck\] Stopping Listen to update Spar and Spar Deck/);
  assert.match((await f.request(`/api/jobs/${second.id}/log`)).data.output, /\[deck\] Restarting Listen after Deck updated Spar and Spar Deck/);
  const output = (await f.request('/api/update')).data.output;
  assert.match(output, /\$ fake-cargo install spar-cli --force[\s\S]*Installed package spar-cli[\s\S]*merge --ff-only[\s\S]*fake-npm ci/);

  // Further restarts of the web server never start the listener again.
  await f.close(); await f.launch(); await delay(1500);
  assert.equal((await f.listeners()).length, 2);
  assert.equal(f.restarts(), 1);
  assert.equal((await f.request('/api/jobs', 'POST', { projectId: project.id, command: 'review' })).status, 409, 'the restarted listener keeps the project busy');
});

test('an update is refused before anything stops when a command, a listener, cargo, or the checkout is not ready', { timeout: 60000 }, async t => {
  const f = fixture(t);
  await f.launch();
  const project = (await f.request('/api/projects', 'POST', { path: f.project })).data;
  const head = f.git(f.checkout, 'rev-parse', 'HEAD');
  const refused = async pattern => {
    const result = await f.request('/api/update', 'POST', {});
    assert.equal(result.status, 409); assert.match(result.data.error, pattern);
    assert.equal((await f.request('/api/update/check', 'POST', {})).status, 409);
    assert.equal((await f.state()).update, null);
  };

  const checkin = (await f.request('/api/jobs', 'POST', { projectId: project.id, command: 'checkin' })).data;
  await f.wait(async () => (await f.jobs()).find(j => j.id === checkin.id)?.status === 'running');
  await refused(/alpha is running spar checkin/);
  assert.equal((await f.jobs()).find(j => j.id === checkin.id).status, 'running');
  await f.request(`/api/jobs/${checkin.id}/stop`, 'POST', {});
  await f.wait(async () => (await f.jobs()).find(j => j.id === checkin.id)?.status === 'stopped');

  const once = await f.startListener(project.id, { once: true });
  await refused(/Poll once/);
  await f.request(`/api/jobs/${once.id}/stop`, 'POST', {});
  await f.wait(async () => (await f.jobs()).find(j => j.id === once.id)?.status === 'stopped');

  const listener = await f.startListener(project.id);
  fs.appendFileSync(path.join(f.checkout, 'README.md'), 'local edit\n');
  await refused(/modified files: README\.md/);
  f.git(f.checkout, 'checkout', '--', 'README.md');
  f.git(f.checkout, 'branch', '--unset-upstream');
  await refused(/has no upstream/);
  f.git(f.checkout, 'branch', '--set-upstream-to=origin/main');
  fs.writeFileSync(path.join(f.checkout, 'local.txt'), 'local\n'); f.git(f.checkout, 'add', 'local.txt'); f.git(f.checkout, 'commit', '-qm', 'local');
  await refused(/cannot fast-forward/);
  assert.notEqual(f.git(f.checkout, 'rev-parse', 'HEAD'), head, 'a refused update leaves local commits alone');
  f.git(f.checkout, 'reset', '-q', '--hard', head);
  f.options.cargo = path.join(f.temp, 'missing-cargo');
  await f.close(); await f.launch();
  await refused(/cargo is not on the web server’s PATH/);
  assert.equal((await f.jobs()).find(j => j.id === listener.id).status, 'running', 'no refusal stops a listener');
  assert.deepEqual(f.calls('cargo-args'), []);
});

test('a failed step skips the rest, reports its output, and still restarts the listeners once', { timeout: 60000 }, async t => {
  const f = fixture(t, { cargoFails: true });
  await f.launch();
  const project = (await f.request('/api/projects', 'POST', { path: f.project })).data;
  const first = await f.startListener(project.id);
  const head = f.git(f.checkout, 'rev-parse', 'HEAD');
  assert.equal((await f.request('/api/update', 'POST', {})).status, 202);
  const done = await f.wait(async () => { const s = await f.state(); return s.update?.status === 'failed' && s.update.listeners[0].status === 'started' && s; });
  assert.equal(done.update.step, 'spar');
  assert.match(done.update.error, /fake-cargo install ended with exit code 101/);
  assert.match((await f.request('/api/update')).data.output, /error: failed to compile spar-cli[\s\S]*remaining steps were skipped/);
  assert.equal(f.restarts(), 0, 'a failed update keeps the running server');
  assert.deepEqual(f.calls('npm-args'), []);
  assert.equal(f.git(f.checkout, 'rev-parse', 'HEAD'), head, 'the checkout is unchanged');
  assert.equal(done.jobs.find(j => j.id === first.id).status, 'stopped');
  const second = await f.wait(async () => (await f.listeners()).find(j => j.id !== first.id && j.status === 'running'));
  assert.deepEqual(second.args, first.args);
  assert.match((await f.request(`/api/jobs/${second.id}/log`)).data.output, /\[deck\] Restarting Listen after a Deck update that failed/);
  await f.close(); await f.launch(); await delay(1500);
  assert.equal((await f.listeners()).length, 2);
  // The deck accepts work again once the listeners are back.
  assert.equal((await f.request('/api/update/check', 'POST', {})).status, 200);
});
