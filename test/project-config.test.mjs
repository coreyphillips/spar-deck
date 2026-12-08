import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createDeck } from '../src/server.mjs';
import { parse } from 'smol-toml';
import { readConfig, readAgents, setAgentOption, MAX_CONFIG_BYTES } from '../src/project-config.mjs';

test('project config API preserves files, validates syntax, and rejects stale or unsafe saves', async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-config-')));
  const root = path.join(temp, 'projects'); fs.mkdirSync(root);
  const alpha = path.join(root, 'alpha'), beta = path.join(root, 'beta');
  for (const project of [alpha, beta]) { fs.mkdirSync(project); execFileSync('git', ['init', '-q', project]); }
  const fake = path.join(temp, 'spar'); fs.writeFileSync(fake, `#!${process.execPath}\nconsole.log('spar test');\n`, { mode: 0o700 });
  const deck = await createDeck({ root, dataDir: path.join(temp, 'data'), binary: fake });
  t.after(async () => { deck.server.closeAllConnections(); await new Promise(resolve => deck.server.close(resolve)); fs.rmSync(temp, { recursive: true, force: true }); });
  await new Promise(resolve => deck.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${deck.server.address().port}`;
  const { token } = await fetch(`${base}/api/state`).then(r => r.json());
  async function request(url, method = 'GET', body, headers = {}) {
    const response = await fetch(base + url, { method, headers: { 'X-Deck-Token': token, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  const a = (await request('/api/projects', 'POST', { path: alpha })).data;
  const b = (await request('/api/projects', 'POST', { path: beta })).data;
  const url = `/api/projects/${a.id}/config`, file = path.join(alpha, 'spar.toml');
  assert.equal((await request('/api/projects/missing/config')).status, 404);
  let loaded = (await request(url)).data;
  assert.equal(loaded.exists, false); assert.equal(loaded.revision, null);
  const content = '# Keep comments and spacing\r\n[loop]\r\nmax_rounds = 4\r\nname = "café 日本語"\r\n';
  assert.equal((await request(url, 'PUT', { content, revision: null }, { 'X-Deck-Token': '' })).status, 403);
  assert.equal((await request(url, 'PUT', { content, revision: null }, { Origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await request(url, 'PUT', { content, revision: null })).status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), content);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await request(`/api/projects/${b.id}/config`)).data.exists, false);
  loaded = (await request(url)).data;
  for (const content of ['[loop', 'max_rounds = nope', 'a=[1 #', '', ' ', null, 42, 'x = 1\nx = 2']) {
    assert.equal((await request(url, 'PUT', { content, revision: loaded.revision })).status, 400);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), loaded.content);
  assert.equal((await request(url, 'PUT', { content: loaded.content })).status, 400);
  assert.equal((await request(url, 'PUT', { content, revision: null })).status, 409, 'creation must not replace an existing file');
  assert.equal((await request(url, 'PUT', { content: '#'.repeat(MAX_CONFIG_BYTES + 1), revision: loaded.revision })).status, 413);
  fs.chmodSync(file, 0o640);
  const updated = '# Another comment\n[loop]\nmax_rounds = 8\n';
  assert.equal((await request(url, 'PUT', { content: updated, revision: loaded.revision })).status, 200);
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.equal((await request(url, 'PUT', { content, revision: loaded.revision })).status, 409);
  loaded = (await request(url)).data;
  fs.writeFileSync(file, '# External editor\nmax_rounds = 10\n');
  assert.equal((await request(url, 'PUT', { content, revision: loaded.revision })).status, 409);
  assert.match(fs.readFileSync(file, 'utf8'), /External editor/);
  fs.unlinkSync(file);
  assert.equal((await request(url, 'PUT', { content, revision: loaded.revision })).status, 409, 'deletion is a conflict');
  const outside = path.join(temp, 'outside.toml'); fs.writeFileSync(outside, 'secret = "unchanged"\n');
  fs.symlinkSync(outside, file);
  assert.equal((await request(url)).status, 400);
  assert.equal((await request(url, 'PUT', { content, revision: null })).status, 400);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'secret = "unchanged"\n');
  fs.unlinkSync(file); fs.mkdirSync(file);
  assert.equal((await request(url)).status, 400);
  fs.rmdirSync(file); fs.writeFileSync(file, Buffer.from([0xff, 0xfe]));
  assert.equal((await request(url)).status, 400);
  fs.writeFileSync(file, '#'.repeat(MAX_CONFIG_BYTES + 1));
  assert.equal((await request(url)).status, 413);
  fs.unlinkSync(file);
  // A request larger than the normal command body limit remains valid here.
  const large = '# ' + 'é'.repeat(20000) + '\nmax_rounds = 4\n';
  assert.equal((await request(url, 'PUT', { content: large, revision: null })).status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), large);
  assert.equal((await request('/api/state')).data.jobs.length, 0, 'editing must not start commands');
  assert.deepEqual(fs.readdirSync(alpha).sort(), ['.git', 'spar.toml']);
  // Retargeting a project's directory cannot redirect the editor.
  fs.renameSync(alpha, path.join(temp, 'moved')); fs.symlinkSync(path.join(temp, 'moved'), alpha);
  assert.equal((await request(url)).status, 400);
  assert.throws(() => readConfig(root, { path: path.join(temp, 'moved') }));
});

// Shaped like `spar init` output: wrapped hint lists, an active and a commented value, a preset
// with a single choice and no effort hint, a fallback table with its own model, and CRLF endings.
const INIT = [
  '# Generated by `spar init`.',
  '',
  '[agents.claude]',
  'preset = "claude"',
  '',
  "# Omit model to use the CLI's own default. One of: opus | fable |",
  '# sonnet.',
  'model = "fable"  # picked by hand',
  '',
  "# Omit effort to use the CLI's own default. One of: high | low | medium |",
  '# xhigh | max.',
  '# effort = "high"',
  '',
  '# A stand in for when this CLI refuses.',
  '# [agents.claude.fallback]',
  '# preset = "grok"',
  '# model = "grok-4.7"',
  '',
  '[agents.cursor]',
  'preset = "cursor"',
  '',
  '# model = "auto"',
  '',
  '[agents.cursor.fallback]',
  'preset = "grok"',
  'model = "grok-4.7"',
  '',
  '[loop]',
  'max_rounds = 3',
  '',
  '[loop.effort_schedule]',
  'review_1 = "high"',
  '',
].join('\r\n');

test('readAgents takes current values from the file and choices from each table’s own hints', () => {
  assert.deepEqual(readAgents(INIT), { agentsError: null, agents: [
    { key: 'claude', model: 'fable', effort: null, models: ['opus', 'fable', 'sonnet'], efforts: ['high', 'low', 'medium', 'xhigh', 'max'] },
    { key: 'cursor', model: null, effort: null, models: ['auto'], efforts: [] },
  ] });
  // A value set by hand is offered even without a hint.
  const custom = INIT.replace('# model = "auto"', 'model = "composer-9"');
  assert.deepEqual(readAgents(custom).agents[1].models, ['composer-9']);
  assert.deepEqual(readAgents('[agents.a]\npreset = "a"\n').agents, null);
});

test('setAgentOption changes one key in one agent table and nothing else', () => {
  const lines = INIT.split('\r\n');
  const expect = (text, changes) => {
    const next = [...lines]; for (const [index, line] of changes) next[index] = line;
    assert.equal(text, next.join('\r\n'));
    assert(!/[^\r]\n/.test(text), 'CRLF stays CRLF');
  };
  // Changing an active value keeps its trailing comment.
  const sonnet = setAgentOption(INIT, 'claude', 'model', 'sonnet');
  expect(sonnet, [[7, 'model = "sonnet"  # picked by hand']]);
  // Setting a commented key uncomments Spar's line.
  expect(setAgentOption(INIT, 'claude', 'effort', 'xhigh'), [[11, 'effort = "xhigh"']]);
  const auto = setAgentOption(INIT, 'cursor', 'model', 'auto');
  expect(auto, [[21, 'model = "auto"']]);
  const parsed = parse(auto);
  assert.equal(parsed.agents.cursor.model, 'auto');
  assert.equal(parsed.agents.cursor.fallback.model, 'grok-4.7', 'the fallback table is untouched');
  assert.deepEqual(parsed.loop, parse(INIT).loop);
  // With no line for the key, it goes after preset.
  const inserted = setAgentOption(INIT, 'cursor', 'effort', 'low');
  assert.equal(inserted, INIT.replace('preset = "cursor"\r\n', 'preset = "cursor"\r\neffort = "low"\r\n'));
  // CLI default comments the active line out again, and the value stays on offer.
  const cleared = setAgentOption(INIT, 'claude', 'model', null);
  expect(cleared, [[7, '# model = "fable"  # picked by hand']]);
  assert.equal('model' in parse(cleared).agents.claude, false);
  assert.deepEqual(readAgents(cleared).agents[0].models, ['opus', 'fable', 'sonnet']);
  assert.equal(setAgentOption(INIT, 'claude', 'effort', null), INIT, 'an unset key stays as it is');
  // Round trip back to the original text.
  assert.equal(setAgentOption(setAgentOption(INIT, 'claude', 'model', 'opus'), 'claude', 'model', 'fable'), INIT);
  // Values are written as escaped TOML strings, and LF files stay LF.
  const lf = '[agents.a]\npreset = "a"\n\n[agents.b]\npreset = "b"';
  const odd = 'say "hi" \\ \u007f';
  const written = setAgentOption(lf, 'b', 'model', odd);
  assert.equal(written, `${lf}\nmodel = "say \\"hi\\" \\\\ \\u007f"`);
  assert.equal(parse(written).agents.b.model, odd);
  assert.equal(setAgentOption(lf.replaceAll('\n', '\r\n'), 'b', 'model', 'm'), `${lf.replaceAll('\n', '\r\n')}\r\nmodel = "m"`);
});

test('setAgentOption refuses layouts it cannot edit safely, and readAgents says why', () => {
  const layouts = [
    'agents = { a = { preset = "a" }, b = { preset = "b" } }\n',
    '[agents]\na.preset = "a"\nb.preset = "b"\n',
    '[agents.a]\npreset = "a"\nmodel = """\nopus"""\n[agents.b]\npreset = "b"\n',
  ];
  for (const text of layouts.slice(0, 2)) {
    assert.equal(readAgents(text).agents, null);
    assert.match(readAgents(text).agentsError, /text editor/);
    assert.throws(() => setAgentOption(text, 'a', 'model', 'opus'), /text editor/);
  }
  assert.match(readAgents('[agents.a]\nmodel = 4\n[agents.b]\n').agentsError, /agents\.a\.model is not text/);
  assert.match(readAgents('[agents.a]\n[agents.b]\n[agents.c]\n').agentsError, /exactly two \[agents\.NAME\] tables, and this file has 3/);
  // A value spanning lines cannot be replaced or commented out line by line.
  assert.equal(readAgents(layouts[2]).agents[0].model, 'opus');
  for (const value of ['sonnet', null]) assert.throws(() => setAgentOption(layouts[2], 'a', 'model', value), /cannot change agents\.a\.model/);
  // A quoted key is not a line it can find, so CLI default must not report success.
  const quoted = '[agents.a]\npreset = "a"\n"model" = "sonnet"\n[agents.b]\npreset = "b"\n';
  for (const value of ['opus', null]) assert.throws(() => setAgentOption(quoted, 'a', 'model', value), /cannot change agents\.a\.model/);
  // A trailing comment after a value it cannot read is refused rather than dropped.
  const triple = '[agents.a]\npreset = "a"\nmodel = """custom""" # keep this\n[agents.b]\npreset = "b"\n';
  assert.throws(() => setAgentOption(triple, 'a', 'model', 'other'), /cannot change agents\.a\.model/);
  assert.equal(setAgentOption(triple.replace(' # keep this', ''), 'a', 'model', 'other'), triple.replace('"""custom""" # keep this', '"other"'));
  assert.throws(() => setAgentOption(INIT, 'claude', 'timeout', 'x'), /cannot change/);
  assert.throws(() => setAgentOption(INIT, 'missing', 'model', 'x'), /cannot change/);
});
