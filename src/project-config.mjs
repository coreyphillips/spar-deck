import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { resolveDirectory } from './core.mjs';

export const MAX_CONFIG_BYTES = 64 * 1024;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const revision = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function configPath(root, project) {
  const directory = resolveDirectory(root, project.path);
  if (directory !== project.path) throw fail('The project folder moved. Remove and add its card again.');
  return path.join(directory, 'spar.toml');
}

export function readConfig(root, project) {
  const file = configPath(root, project);
  let descriptor;
  try {
    // Refuse symlinks and special files, including FIFOs that would block a read.
    const entry = fs.lstatSync(file);
    if (!entry.isFile()) throw fail('The project spar.toml must be a regular file, not a symlink or directory.');
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) throw fail('The project spar.toml must be a regular file.');
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    let length = 0, count;
    while (length < buffer.length && (count = fs.readSync(descriptor, buffer, length, buffer.length - length, null))) length += count;
    if (length > MAX_CONFIG_BYTES) throw fail('spar.toml is larger than the 64 KB editor limit.', 413);
    const bytes = buffer.subarray(0, length);
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw fail('spar.toml must contain valid UTF-8 text.'); }
    return { content, revision: revision(bytes), exists: true, mode: stat.mode & 0o777 };
  } catch (error) {
    if (error.code === 'ENOENT') return { content: '', revision: null, exists: false, mode: 0o600 };
    throw error;
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

export function writeConfig(root, project, input) {
  if (typeof input.content !== 'string' || !input.content.trim()) throw fail('Enter a nonempty TOML configuration.');
  if (Buffer.byteLength(input.content, 'utf8') > MAX_CONFIG_BYTES) throw fail('spar.toml is larger than the 64 KB editor limit.', 413);
  if (input.revision !== null && (typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision))) throw fail('Reload the configuration before saving.');
  try { parse(input.content, { integersAsBigInt: true }); }
  catch (error) { throw fail(`Invalid TOML: ${error.message}`); }
  const current = readConfig(root, project);
  if (current.revision !== input.revision) throw fail('spar.toml changed on disk. Copy your edits, then reload the file before saving.', 409);
  const file = configPath(root, project);
  const temporary = path.join(path.dirname(file), `.spar-config-${crypto.randomUUID()}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, input.content, 'utf8');
    fs.fchmodSync(descriptor, current.mode);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    // Recheck just before replacement. Creation uses an exclusive hard link so
    // an independently created configuration can never be overwritten here.
    if (readConfig(root, project).revision !== current.revision) throw fail('spar.toml changed on disk. Copy your edits, then reload the file before saving.', 409);
    if (current.exists) fs.renameSync(temporary, file);
    else {
      try { fs.linkSync(temporary, file); }
      catch (error) { if (error.code === 'EEXIST') throw fail('spar.toml was created on disk. Reload before saving.', 409); throw error; }
    }
    return readConfig(root, project);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temporary, { force: true });
  }
}

// The editor's model and effort drop-downs work on the agent tables as `spar init` lays
// them out. Values come from the parsed file, and choices from the hint comments Spar
// writes inside each table. Anything else is left to the text editor.
export const AGENT_OPTIONS = ['model', 'effort'];
const TEXT_EDITOR = 'Edit spar.toml in the text editor instead.';
const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
const parseToml = text => parse(text, { integersAsBigInt: true });

// Splits the file into lines and marks the ones that start outside a multiline string or
// array, since only those can be a table header, an assignment, or a comment.
function scanLines(text) {
  let multi = null, depth = 0;
  return text.split('\n').map(raw => {
    const cr = raw.endsWith('\r'), line = cr ? raw.slice(0, -1) : raw;
    const top = !multi && depth === 0;
    const header = top && /^\s*\[/.test(line);
    for (let i = header ? line.length : 0; i < line.length;) {
      if (multi) {
        const end = line.indexOf(multi, i);
        if (end < 0) break;
        i = end + 3; multi = null; continue;
      }
      const c = line[i];
      if (c === '#') break;
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) { multi = line.slice(i, i + 3); i += 3; continue; }
      if (c === '"') { i++; while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1; i++; continue; }
      if (c === "'") { const end = line.indexOf("'", i + 1); i = end < 0 ? line.length : end + 1; continue; }
      if (c === '[' || c === '{') depth++;
      else if ((c === ']' || c === '}') && depth > 0) depth--;
      i++;
    }
    return { line, cr, top, header };
  });
}

const commentedHeader = line => line.top && /^\s*#\s*\[/.test(line.line);
const blockHeader = line => line.top && /^\s*#\s*Other built-in presets\b/.test(line.line);

// Spar ends the file with a commented block of hints for the presets the two agents do not
// use, one group per `# preset = "X"` line. It runs to the next table header, real or commented.
function presetBlock(lines) {
  const start = lines.findIndex(blockHeader);
  if (start < 0) return { start: lines.length, groups: [] };
  let end = lines.findIndex((l, i) => i > start && (l.header || commentedHeader(l)));
  if (end < 0) end = lines.length;
  const starts = [];
  for (let i = start + 1; i < end; i++) {
    const match = lines[i].top && lines[i].line.match(/^\s*#\s*preset\s*=\s*(.*)$/);
    const preset = match && stringValue(match[1]);
    if (typeof preset === 'string') starts.push({ preset, index: i });
  }
  return { start, groups: starts.map(({ preset, index }, n) => {
    const stop = starts[n + 1]?.index ?? end;
    return { preset, region: { start: index + 1, end: stop, comments: stop } };
  }) };
}

// Lines between [agents.NAME] and the next table header. Hint and commented lines stop at a
// commented table header or the preset block, so a commented [agents.NAME.fallback] block or
// another preset's hints never count.
function agentRegion(lines, agent) {
  const start = lines.findIndex(l => l.header && l.line.match(/^\s*\[\s*agents\s*\.\s*([A-Za-z0-9_-]+)\s*\]\s*(?:#.*)?$/)?.[1] === agent);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.header);
  if (end < 0) end = lines.length;
  let comments = lines.findIndex((l, i) => i > start && i < end && commentedHeader(l));
  if (comments < 0) comments = end;
  const block = lines.findIndex((l, i) => i > start && i < comments && blockHeader(l));
  return { start: start + 1, end, comments: block < 0 ? comments : block };
}

function assignments(lines, region, option) {
  const active = [], commented = [];
  for (let index = region.start; index < region.end; index++) {
    const { line, top } = lines[index];
    if (!top) continue;
    let match = line.match(new RegExp(`^(\\s*)${option}\\s*=\\s*(.*)$`));
    if (match) { active.push({ index, indent: match[1], rhs: match[2] }); continue; }
    match = index < region.comments && line.match(new RegExp(`^(\\s*)#\\s*${option}\\s*=\\s*(.*)$`));
    if (match) commented.push({ index, indent: match[1], rhs: match[2] });
  }
  return { active, commented };
}

function stringValue(rhs) {
  try { const value = parseToml(`value = ${rhs}`).value; return typeof value === 'string' ? value : undefined; }
  catch { return undefined; }
}

// Spar writes "Omit model to use the CLI's own default. One of: a | b | c." directly above
// each `# model = "a"` line, wrapping long lists onto further comment lines. The value of a
// commented line counts too, unless only the hint comments can be trusted.
function choices(lines, region, option, hintsOnly = false) {
  const { active, commented } = assignments(lines, region, option);
  const values = [];
  for (const { index, rhs } of [...active, ...commented].sort((a, b) => a.index - b.index)) {
    const above = [];
    for (let i = index - 1; i >= region.start && lines[i].top; i--) {
      const comment = lines[i].line.match(/^\s*#\s?(.*)$/);
      if (!comment || /^\s*[\w-]+\s*=/.test(comment[1])) break;
      above.unshift(comment[1].trim());
    }
    const hint = above.join(' ').match(/.*\bOne of:\s*(.+)$/);
    if (hint) values.push(...hint[1].replace(/\.$/, '').split('|').map(value => value.trim()).filter(Boolean));
    if (!hintsOnly && commented.some(c => c.index === index)) { const value = stringValue(rhs); if (value !== undefined) values.push(value); }
  }
  return values;
}

// Spar's built-in presets. `spar init` writes each agent as [agents.NAME] with preset = "NAME",
// so the hints in a table named after a preset belong to that preset, even after Deck switches
// the table to another one.
const SPAR_PRESETS = new Set(['aider', 'claude', 'codex', 'cursor', 'gemini', 'gemini-agy', 'grok']);

// Models newer than the installed Spar's hints, offered after them. Spar's presets lag the CLIs
// they wrap, and a model missing from the hints cannot be chosen here. Drop an entry once Spar's
// own preset lists it.
const NEWER_MODELS = new Map([['codex', ['gpt-6.2-sol']]]);

// Each agent gets its own preset's models first, then every other preset's in file order, and
// the efforts of its own preset only. A model belongs to its preset's CLI, so the catalog keeps
// each preset's hints apart.
export function readAgents(text) {
  const unavailable = reason => ({ agents: null, agentsError: `${reason} ${TEXT_EDITOR}`, agentsNote: null });
  let parsed;
  try { parsed = parseToml(text); } catch { return unavailable('The drop-downs need valid TOML.'); }
  const tables = isTable(parsed.agents) ? parsed.agents : {};
  const keys = Object.keys(tables);
  if (keys.length !== 2) return unavailable(`Spar needs exactly two [agents.NAME] tables, and this file has ${keys.length}.`);
  const lines = scanLines(text), block = presetBlock(lines), entries = [];
  const presetNames = new Set([...SPAR_PRESETS, ...block.groups.map(group => group.preset)]);
  const found = block.groups.map(group => ({ ...group, hintsOnly: false }));
  for (const key of keys) {
    const table = tables[key], region = agentRegion(lines, key);
    if (!isTable(table) || !region) return unavailable(`The drop-downs need agents.${key} written as an [agents.${key}] table.`);
    for (const option of ['preset', ...AGENT_OPTIONS]) {
      if (table[option] !== undefined && typeof table[option] !== 'string') return unavailable(`agents.${key}.${option} is not text.`);
    }
    // A table that names no preset is grouped under its key. A hand-written table whose key is
    // not a preset keeps its hints with whatever preset it uses, so it is offered no other
    // preset: after a switch nothing would say which preset its hints belong to.
    const preset = table.preset ?? key, owner = presetNames.has(key) ? key : preset;
    entries.push({ key, table, preset, switchable: presetNames.has(key) });
    // After a switch, a commented value in the table may belong to either preset, so only hints count.
    found.push({ preset: owner, region, hintsOnly: owner !== preset });
  }
  const catalog = new Map();
  const add = preset => catalog.get(preset) ?? catalog.set(preset, { models: [], efforts: [] }).get(preset);
  for (const { preset, region, hintsOnly } of found.sort((a, b) => a.region.start - b.region.start)) {
    const entry = add(preset);
    entry.models.push(...choices(lines, region, 'model', hintsOnly));
    entry.efforts.push(...choices(lines, region, 'effort', hintsOnly));
  }
  for (const { preset } of entries) add(preset);
  for (const [preset, entry] of catalog) {
    entry.models = [...new Set([...entry.models, ...(NEWER_MODELS.get(preset) ?? [])])];
    entry.efforts = [...new Set(entry.efforts)];
  }
  // The value set in the file is always offered, under the agent's own preset.
  const withValue = (values, value) => value === undefined || values.includes(value) ? values : [...values, value];
  const agents = entries.map(({ key, table, preset, switchable }) => ({
    key, preset, model: table.model ?? null, effort: table.effort ?? null,
    models: [
      { preset, values: withValue(catalog.get(preset).models, table.model) },
      ...[...catalog].filter(([name, entry]) => switchable && name !== preset && entry.models.length).map(([name, entry]) => ({ preset: name, values: entry.models })),
    ],
    efforts: withValue(catalog.get(preset).efforts, table.effort),
  }));
  // `spar init --update` writes the block of other presets into a file that lacks it.
  return { agents, agentsError: null, agentsNote: block.groups.length ? null : 'Update Config adds the models of Spar’s other presets to these lists.' };
}

export function configState(config) {
  return { ...config, ...(config.exists ? readAgents(config.content) : { agents: null, agentsError: 'Initialize this project to choose models and effort.' }) };
}

// Splits `"value" # note` into the value and what follows it, so a trailing comment survives.
// Returns null when a comment may follow a value it cannot read, such as a triple-quoted one.
function splitValue(rhs) {
  let end;
  if (rhs.startsWith('"')) { end = 1; while (end < rhs.length && rhs[end] !== '"') end += rhs[end] === '\\' ? 2 : 1; end++; }
  else if (rhs.startsWith("'")) end = rhs.indexOf("'", 1) + 1 || rhs.length;
  else end = rhs.search(/\s*(#|$)/);
  const rest = rhs.slice(end);
  if (/^\s*(#.*)?$/.test(rest)) return rest;
  return rest.includes('#') ? null : '';
}

// JSON string escapes are valid TOML basic-string escapes, except that TOML also requires DEL to be escaped.
const tomlString = value => JSON.stringify(value).replace(/\x7f/g, '\\u007f');

// Sets keys of one agent table in order, each in place, and changes nothing else. The result
// is parsed and compared with the original, so a layout this cannot edit is refused instead of
// written. A null value comments the key out again.
function editAgent(text, agent, changes, refuse) {
  const lines = scanLines(text);
  for (const [option, value] of changes) {
    // Found again for each key, since inserting a line moves the ones after it.
    const region = agentRegion(lines, agent);
    if (!region) throw refuse();
    const { active, commented } = assignments(lines, region, option);
    if (active.length > 1) throw refuse();
    const [current] = active;
    if (value === null) {
      // With no line found, the check below still refuses a key set some other way, such as "model".
      if (current) lines[current.index].line = `${current.indent}# ${option} = ${current.rhs}`;
      continue;
    }
    const target = current || commented[0];
    const rest = target && splitValue(target.rhs);
    if (rest === null) throw refuse();
    if (target) lines[target.index].line = `${target.indent}${option} = ${tomlString(value)}${rest}`;
    else {
      const preset = lines.findIndex((l, i) => i >= region.start && i < region.end && l.top && /^\s*preset\s*=/.test(l.line));
      const after = preset < 0 ? region.start - 1 : preset;
      const line = { line: `${option} = ${tomlString(value)}`, cr: lines[after].cr, top: true };
      // Inserting after a final line without a newline gives that line the file's line ending.
      if (after === lines.length - 1) { lines[after].cr = text.includes('\r\n'); line.cr = false; }
      lines.splice(after + 1, 0, line);
    }
  }
  const next = lines.map(l => l.line + (l.cr ? '\r' : '')).join('\n');
  let expected, actual;
  try { expected = parseToml(text); actual = parseToml(next); } catch { throw refuse(); }
  for (const [option, value] of changes) {
    if (value === null) delete expected.agents[agent][option]; else expected.agents[agent][option] = value;
  }
  if (!isDeepStrictEqual(actual, expected)) throw refuse();
  return next;
}

// Sets one agent's model or effort, or comments it out again for the CLI default.
export function setAgentOption(text, agent, option, value) {
  const refuse = () => fail(`Deck cannot change agents.${agent}.${option} in this file safely. ${TEXT_EDITOR}`);
  if (!AGENT_OPTIONS.includes(option)) throw refuse();
  return editAgent(text, agent, [[option, value]], refuse);
}

// Spar applies any other key, such as command or output, on top of the preset, so changing
// only the preset could leave the agent half one CLI and half another.
const SWITCH_KEYS = new Set(['preset', 'model', 'effort', 'timeout', 'fallback']);

// Moves an agent to another preset's CLI the way Spar's preset block says to: the table header
// stays, preset and model change, and effort goes back to the CLI default, since effort values
// differ between CLIs. The fallback table is left alone.
export function switchAgentPreset(text, agent, preset, model) {
  const refuse = () => fail(`Deck cannot switch agents.${agent} to the ${preset} preset in this file safely. ${TEXT_EDITOR}`);
  let table;
  try { table = parseToml(text).agents?.[agent]; } catch { throw refuse(); }
  if (!isTable(table)) throw refuse();
  const extra = Object.keys(table).filter(key => !SWITCH_KEYS.has(key));
  if (extra.length) throw fail(`Deck cannot switch agents.${agent} to the ${preset} preset, because the table also sets ${extra.join(', ')}, which Spar applies on top of the preset. ${TEXT_EDITOR}`);
  return editAgent(text, agent, [['preset', preset], ['model', model], ['effort', null]], refuse);
}

// Applies a drop-down choice to the file on disk. Only (preset, value) pairs the file itself
// offers are accepted. A model from another preset's group switches the agent to that preset.
export function writeAgentOption(root, project, input) {
  const current = readConfig(root, project);
  if (current.revision !== input.revision) throw fail('spar.toml changed on disk. Reload the file, then choose again.', 409);
  if (!current.exists) throw fail('Initialize this project before choosing models and effort.');
  const { agents, agentsError } = readAgents(current.content);
  if (!agents) throw fail(agentsError);
  const entry = agents.find(a => a.key === input.agent);
  if (!entry || !AGENT_OPTIONS.includes(input.key)) throw fail('Choose a model or effort for one of this project’s two agents.');
  let content;
  if (input.preset === undefined || input.preset === entry.preset) {
    const offered = input.key === 'model' ? entry.models[0].values : entry.efforts;
    if (input.value !== null && !offered.includes(input.value)) throw fail(`Choose CLI default or one of the ${input.key} options listed for ${entry.key}.`);
    content = setAgentOption(current.content, entry.key, input.key, input.value);
  } else {
    const group = input.key === 'model' && entry.models.find(g => g.preset === input.preset);
    if (!group || !group.values.includes(input.value)) throw fail(`To move ${entry.key} to another preset, choose one of the models listed under that preset.`);
    content = switchAgentPreset(current.content, entry.key, group.preset, input.value);
  }
  return content === current.content ? current : writeConfig(root, project, { content, revision: current.revision });
}
