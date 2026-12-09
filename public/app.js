const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16"/>',
  terminal: '<path d="m5 6 6 6-6 6M13 18h6"/>',
  shield: '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z"/><path d="m8 12 3 3 5-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  grip: '<circle cx="9" cy="5" r=".7"/><circle cx="15" cy="5" r=".7"/><circle cx="9" cy="12" r=".7"/><circle cx="15" cy="12" r=".7"/><circle cx="9" cy="19" r=".7"/><circle cx="15" cy="19" r=".7"/>',
  branch: '<path d="M6 6v12M18 6v3a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3"/><circle cx="6" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="4" r="2"/>',
  review: '<path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5M8 12h8M8 16h5"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  sliders: '<path d="M4 7h4m4 0h8M4 17h8m4 0h4"/><circle cx="10" cy="7" r="2"/><circle cx="14" cy="17" r="2"/>',
  folder: '<path d="M3 7V5h7l2 3h9v12H3V7Z"/>',
  play: '<path d="m7 4 13 8-13 8V4Z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.terminal}</svg>`;
$$('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const activeStatuses = new Set(['starting', 'running', 'stopping', 'unresponsive']);
let state = { projects: [], jobs: [], commands: {} }, filter = 'all', view = 'projects', query = '', signature = '', connected = false;
let commandProject, commandPause = false, currentFolder, selectedLog, removeId, draggedId, toastTimer, refreshing = false;
const busyProjects = new Set();
let configProject, configSnapshot, configBusy = false, configDiscardAction, configUpdateJob, configOutputJob, configSwitch;
const configDirty = () => configSnapshot && $('#config-editor').value !== configSnapshot.editorContent;
// Update and Reset are runs of spar init that rewrite spar.toml. The editor tracks either as { id, kind }.
const configRunKind = job => job?.command !== 'init' ? null : job.args.includes('--force') ? 'reset' : job.args.includes('--update') ? 'update' : null;
const CONFIG_RUNS = {
  update: { label: 'Update Config', busy: 'Updating config...', started: 'Updating spar.toml. The file will reload when the command finishes.', done: 'Configuration updated and reloaded. Missing options are added as comments at their defaults.' },
  reset: { label: 'Reset Config', busy: 'Resetting config...', started: 'Resetting spar.toml. The file will reload when the command finishes.', done: 'Configuration reset to what spar init writes now, and reloaded.' },
};
const setText = (selector, text) => { if ($(selector).textContent !== text) $(selector).textContent = text; };
// Why the drop-downs cannot be used. Every reason but the last two also holds for Update and Reset.
// The note says what Update Config would add to the lists.
function configReason(running) {
  if (!configSnapshot || configBusy) return '';
  if (configUpdateJob) return `Model and effort can be changed again when the ${configUpdateJob.kind} finishes.`;
  if (!configSnapshot.exists) return 'Model, effort, Update Config, and Reset Config need an existing spar.toml.';
  if (running) return 'Stop the active command to change model or effort, or to update or reset spar.toml.';
  if (configDirty()) return 'Save or reload your edits to change model or effort, or to update or reset spar.toml.';
  return configSnapshot.agentsError || configSnapshot.agentsNote || '';
}
function configControls() {
  const running = configProject && isActive(latest(configProject));
  const blocked = configBusy || !!configUpdateJob || !configSnapshot?.exists || running || !!configDirty();
  $('#config-editor').readOnly = configBusy || !!configUpdateJob || !configSnapshot;
  $('#save-config').disabled = configBusy || !!configUpdateJob || !configSnapshot || running || !configDirty();
  $('#reload-config').disabled = configBusy || !!configUpdateJob;
  for (const kind of ['update', 'reset']) {
    $(`#${kind}-config`).disabled = blocked;
    setText(`#${kind}-config`, configUpdateJob?.kind === kind ? CONFIG_RUNS[kind].busy : CONFIG_RUNS[kind].label);
  }
  $$('#config-agents select').forEach(select => { select.disabled = blocked || !configSnapshot.agents; });
  setText('#config-reason', configReason(running));
  $('#config-update-output').hidden = !configOutputJob;
  setText('#config-update-output', `View ${configOutputJob?.kind || 'update'} output`);
  $('#config-active').hidden = !running;
  $('#stop-config-run').disabled = configBusy || !running || ['starting', 'stopping'].includes(latest(configProject)?.status);
  $('#config-dirty').textContent = configDirty() ? 'Unsaved changes' : 'No unsaved changes';
}
function configMessage(message, error = false) {
  $('#config-status').textContent = message;
  $('#config-message').classList.toggle('error', error);
}
// Option values are indexes into the agent's choices, so any text, even an empty string, round-trips.
// Models come in one group per preset, the agent's own first, so a model value is "group:index".
function renderAgents() {
  const agents = configSnapshot?.agents;
  [0, 1].forEach(index => {
    const agent = agents?.[index];
    for (const key of ['model', 'effort']) {
      const select = $(`#agent-${index}-${key}`);
      $(`#agent-${index}-${key}-label`).textContent = agent ? `${agent.key} ${key}` : `${index ? 'Second' : 'First'} agent ${key}`;
      const options = (values, group) => values.map((value, i) => `<option value="${group}${i}">${esc(value)}</option>`).join('');
      select.innerHTML = '<option value="">CLI default</option>' + (key === 'effort' ? options(agent?.efforts || [], '')
        : (agent?.models || []).map((group, g) => group.values.length ? `<optgroup label="${esc(group.preset)}">${options(group.values, `${g}:`)}</optgroup>` : '').join(''));
      const current = agent?.[key];
      select.value = current == null ? '' : key === 'effort' ? String(agent.efforts.indexOf(current)) : `0:${agent.models[0].values.indexOf(current)}`;
    }
  });
}
// Reads a drop-down's choice as { value, preset }, where preset is set only for another preset's model.
function agentChoice(agent, select) {
  if (select.value === '') return { value: null };
  if (select.dataset.key === 'effort') return { value: agent.efforts[Number(select.value)] };
  const [g, i] = select.value.split(':').map(Number), group = agent.models[g];
  return { value: group.values[i], ...(g > 0 ? { preset: group.preset } : {}) };
}
function showConfig(result) {
  $('#config-editor').value = result.content;
  configSnapshot = { ...result, editorContent: $('#config-editor').value };
  renderAgents();
}
async function loadConfig() {
  configBusy = true; configControls(); configMessage('Loading spar.toml...');
  try {
    showConfig(await api(`/api/projects/${configProject.id}/config`));
    configMessage(configSnapshot.exists ? 'Loaded the project configuration.' : 'No spar.toml yet. Paste a configuration here, or close and use Initialize to generate one.');
    return true;
  } catch (error) { configMessage(error.message, true); }
  finally { configBusy = false; configControls(); }
}
async function openConfig(project) {
  configProject = project; configSnapshot = null; $('#config-editor').value = ''; renderAgents();
  const run = state.jobs.find(j => j.projectId === project.id && configRunKind(j));
  configOutputJob = run && { id: run.id, kind: configRunKind(run) };
  configUpdateJob = isActive(run) ? configOutputJob : null;
  $('#config-project').textContent = project.name;
  $('#config-path').textContent = `${project.path}/spar.toml`;
  $('#config-dialog').showModal();
  if (configUpdateJob) { configControls(); configMessage(CONFIG_RUNS[configUpdateJob.kind].started); }
  else await loadConfig();
}
// Saves at once, like Update and Reset, which also act on the file on disk rather than the draft.
// A model from another preset changes the agent's CLI, so that waits for a confirmation.
function chooseAgentOption(select) {
  const agent = configSnapshot?.agents?.[select.dataset.agent];
  if (!agent || configBusy) return;
  const choice = agentChoice(agent, select);
  if (choice.preset === undefined) return saveAgentOption(select, agent, choice);
  configSwitch = { select, agent, choice };
  setText('#switch-preset-title', `Switch ${agent.key} to ${choice.preset}?`);
  setText('#switch-preset-description', `${agent.key} will run the ${choice.preset} CLI with ${choice.value}, instead of ${agent.preset}. Its effort goes back to the CLI default. Sign-in and billing follow the ${choice.preset} CLI.`);
  $('#switch-preset-dialog').showModal();
}
async function saveAgentOption(select, agent, { value, preset }) {
  const key = select.dataset.key, focused = document.activeElement === select || preset !== undefined;
  configBusy = true; configControls(); configMessage(preset === undefined ? `Saving ${agent.key} ${key}...` : `Switching ${agent.key} to ${preset}...`);
  try {
    showConfig(await api(`/api/projects/${configProject.id}/config/agents`, 'PUT', { agent: agent.key, key, value, ...(preset === undefined ? {} : { preset }), revision: configSnapshot.revision }));
    configMessage(preset !== undefined ? `Saved. ${agent.key} now uses the ${preset} preset with model ${value}, and its CLI's default effort. Use Doctor to check that the ${preset} CLI is installed and accepts it.`
      : value === null ? `Saved. ${agent.key} uses its CLI's default ${key}.` : `Saved. ${agent.key} ${key} is ${value}. Use Doctor to check that the CLI accepts it.`);
  } catch (error) { configMessage(error.message, true); renderAgents(); }
  finally {
    configBusy = false; configControls();
    if (focused && !select.disabled) select.focus();
  }
}
async function startConfigRun(kind) {
  if (configBusy || configUpdateJob || !configSnapshot?.exists || configDirty()) return;
  configBusy = true; configControls();
  try {
    const job = kind === 'reset'
      ? await api(`/api/projects/${configProject.id}/config/reset`, 'POST', { configRevision: configSnapshot.revision })
      : await api('/api/jobs', 'POST', { projectId: configProject.id, command: 'init', flags: { update: true }, configRevision: configSnapshot.revision });
    configUpdateJob = configOutputJob = { id: job.id, kind };
    configMessage(CONFIG_RUNS[kind].started);
    await refresh(true);
  } catch (error) { configMessage(error.message, true); }
  finally { configBusy = false; configControls(); }
}
async function checkConfigUpdate() {
  if (!configUpdateJob || configBusy) return;
  const job = state.jobs.find(j => j.id === configUpdateJob.id);
  if (!job || isActive(job)) return;
  const { kind } = configUpdateJob;
  configUpdateJob = null;
  if (job.status === 'completed') {
    if (await loadConfig()) configMessage(CONFIG_RUNS[kind].done);
  } else configMessage(`Config ${kind} ${statusLabel(job).toLowerCase()}. View ${kind} output for details, then reload to inspect the file.`, true);
}
function discardConfigThen(fn) {
  if (configBusy) return;
  if (!configDirty()) return fn();
  configDiscardAction = fn; $('#discard-config-dialog').showModal();
}
function closeDialog(dialog) {
  if (dialog.id === 'config-dialog') discardConfigThen(() => dialog.close());
  else dialog.close();
}
async function saveConfig() {
  if (configBusy || configUpdateJob || !configSnapshot) return;
  configBusy = true; configControls(); configMessage('Saving spar.toml...');
  try {
    let content = $('#config-editor').value;
    // Textareas normalize line endings. Keep CRLF when the original uses it.
    if (configSnapshot.content.includes('\r\n') && !configSnapshot.content.replaceAll('\r\n', '').includes('\n')) content = content.replaceAll('\n', '\r\n');
    const result = await api(`/api/projects/${configProject.id}/config`, 'PUT', { content, revision: configSnapshot.revision });
    configSnapshot = { ...result, editorContent: $('#config-editor').value };
    renderAgents();
    configMessage('Saved. TOML syntax checked. Use Doctor to check Spar settings and installed tools.');
    await refresh(true);
  } catch (error) { configMessage(error.message, true); }
  finally { configBusy = false; configControls(); }
}
const latest = project => state.jobs.find(j => j.projectId === project.id);
const isActive = job => job && activeStatuses.has(job.status);
// Deck can stop a running listener for another command and start it again afterwards.
const pausable = job => job?.command === 'listen' && job.status === 'running' && !job.args.includes('--once');
const statusLabel = job => !job ? 'Ready' : job.status === 'starting' && job.resume ? 'Pausing Listen' : job.status === 'running' ? job.command === 'listen' ? 'Listening' : 'Working' : ({ completed: 'Completed', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping', failed: 'Failed', escalated: 'Escalated', interrupted: 'Interrupted', unresponsive: 'Needs attention' }[job.status] || job.status);
// Outcomes a person has to act on. The card keeps showing them instead of Ready.
const needsAttention = job => ['failed', 'escalated', 'interrupted', 'unresponsive'].includes(job?.status);
const time = value => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function relative(value) {
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
function toast(message, error = false) {
  $('#toast').textContent = message; $('#toast').classList.toggle('error', error); $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, error ? 7000 : 3500);
}
async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Deck-Token': state.token }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Something went wrong.'); return result;
}
async function action(fn) { try { await fn(); } catch (error) { toast(error.message, true); } }
async function refresh(force = false) {
  if (refreshing) return;
  refreshing = true;
  try {
    const next = await api('/api/state'); state = next; connected = true;
    if (reloadAfterUpdate()) return;
    $('#connection-label').textContent = 'Background service online'; $('#connection-dot').classList.remove('offline');
    const nextSignature = JSON.stringify({ projects: next.projects, jobs: next.jobs.map(({ heartbeat, ...rest }) => rest) });
    if ((force || nextSignature !== signature) && !draggedId) { signature = nextSignature; render(); }
    if ($('#logs-dialog').open && selectedLog) await refreshLog();
    if ($('#config-dialog').open) { await checkConfigUpdate(); configControls(); }
    if (sessionStorage.getItem('deck-open-about')) { sessionStorage.removeItem('deck-open-about'); if (!$('#about-dialog').open) about(); }
    if ($('#about-dialog').open) await refreshUpdate();
  } catch (error) {
    connected = false; $('#connection-label').textContent = 'Reconnecting to service'; $('#connection-dot').classList.add('offline');
    renderUpdatePanel();
    $('#footer-status').textContent = 'Service offline. Started runs may still be working.';
    if (!state.token) $('#projects').innerHTML = `<div class="empty-state">${icon('radio')}<h2>Waiting for your deck.</h2><p>The local service is not available yet. This page will reconnect automatically.</p></div>`;
  } finally { refreshing = false; }
}
function render() {
  const active = state.projects.filter(p => isActive(latest(p)));
  const working = active.filter(p => latest(p).command !== 'listen');
  const attention = state.projects.filter(p => !p.available || !p.configured || needsAttention(latest(p)));
  $('#project-count').textContent = state.projects.length; $('#history-count').textContent = state.jobs.length;
  $('#total-value').textContent = state.projects.length;
  $('#listening-value').textContent = active.filter(p => latest(p).command === 'listen').length;
  $('#working-value').textContent = working.length;
  $('#all-count').textContent = state.projects.length; $('#active-count').textContent = active.length; $('#working-count').textContent = working.length; $('#attention-count').textContent = attention.length;
  $('#page-title').textContent = view === 'projects' ? 'Everything on deck.' : 'Every run, in one place.';
  $('#page-description').textContent = view === 'projects' ? 'Your projects. Your pace. Spar keeps things moving.' : 'Pick up the thread. See what ran, what finished, and what needs you.';
  $('#page-name').textContent = view === 'projects' ? 'Projects' : 'Run history';
  $('#list-label').textContent = view === 'projects' ? 'YOUR PROJECTS' : 'RECENT RUNS';
  $('#arrange-hint').hidden = view !== 'projects'; $('#projects').hidden = view !== 'projects'; $('#history').hidden = view !== 'activity';
  $('.tabs').hidden = view !== 'projects';
  $('#footer-status').textContent = 'Layout saved automatically';
  $$('[data-view]').forEach(el => el.classList.toggle('selected', el.dataset.view === view));
  $$('[data-filter]').forEach(el => el.classList.toggle('active', el.dataset.filter === filter));
  const matches = p => `${p.name} ${p.path}`.toLowerCase().includes(query.toLowerCase());
  const filtered = filter === 'all' ? state.projects : { active, working, attention }[filter] || [];
  const shown = filtered.filter(matches);
  const focused = document.activeElement?.closest('[data-project]');
  const focusProject = focused?.dataset.project, focusAction = focused?.dataset.action;
  $('#projects').innerHTML = shown.map(card).join('') + (filter === 'all' && !query && state.projects.length ? `<button class="add-card" data-action="add"><span class="add-symbol">${icon('plus')}</span><strong>Something else on your mind?</strong><span>Add another project to your deck</span></button>` : '');
  if (!shown.length) $('#projects').innerHTML = `<div class="empty-state">${icon(state.projects.length ? 'search' : 'layers')}<h2>${state.projects.length ? 'A little quiet here.' : 'Your next project belongs here.'}</h2><p>${state.projects.length ? 'No projects match this view. Try another filter or search.' : 'Bring a project onto your deck to listen, review, and run Spar.<br>Your layout and run history will be right here when you return.'}</p>${!state.projects.length ? '<button class="button primary" data-action="add">Add your first project</button>' : ''}</div>`;
  if (focusProject && focusAction && !document.querySelector('dialog[open]')) $(`[data-project="${focusProject}"][data-action="${focusAction}"]`)?.focus({ preventScroll: true });
  const jobs = state.jobs.filter(j => `${j.projectName} ${j.command}`.toLowerCase().includes(query.toLowerCase()));
  $('#history').innerHTML = jobs.length ? jobs.map(j => `<button class="history-row" data-job="${j.id}"><span class="project-avatar">${icon(j.command === 'listen' ? 'radio' : 'terminal')}</span><span class="history-info"><strong>${esc(j.projectName)}</strong><code>${esc(`spar ${j.args.join(' ')}`)}</code></span><span class="badge ${esc(j.status)}">${statusLabel(j)}</span><time>${time(j.createdAt)}</time>${icon('chevron')}</button>`).join('') : `<div class="empty-state">${icon('activity')}<h2>A fresh page.</h2><p>Your command history will appear here after your first run.</p></div>`;
}
// Listeners keep a project busy for hours, so an indicator that cannot open Follow up
// renders as plain text instead of a faded disabled button.
function followupIndicator(project, actionable) {
  const count = project.followups;
  if (!(count > 0)) return '';
  const label = `${count} follow-up${count === 1 ? '' : 's'}`;
  const title = `${label} recorded in .spar/followups.md.${actionable ? ` Run Follow up to work ${count === 1 ? 'it' : 'them'}.` : ''}`;
  return actionable
    ? `<button class="badge followups" data-action="followup" data-project="${project.id}" aria-label="${esc(title)}" title="${esc(title)}">${label}</button>`
    : `<span class="badge followups" title="${esc(title)}">${label}</span>`;
}
function card(project) {
  const job = latest(project), running = isActive(job), busy = busyProjects.has(project.id);
  const status = !project.available ? 'Unavailable' : running ? statusLabel(job) : !project.configured ? 'Setup needed' : needsAttention(job) ? statusLabel(job) : 'Ready';
  const statusClass = !project.available ? 'unavailable' : running ? job.command === 'listen' ? 'listening' : 'working' : needsAttention(job) ? job.status : '';
  const disabled = !connected || !project.available || busy, canPause = pausable(job);
  const relativePath = project.path.startsWith(state.root) ? `${state.root.split('/').pop()}${project.path.slice(state.root.length)}` : project.path;
  const tone = [...project.name].reduce((n, c) => n + c.charCodeAt(0), 0) % 5;
  // A real link opens from the click itself, so popup blockers allow it and Cmd-click works.
  const branch = project.branchUrl
    ? `<a href="${esc(project.branchUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(project.branch)} on GitHub">${esc(project.branch)}</a>`
    : `<span>${esc(project.branch || 'folder unavailable')}</span>`;
  // The path stays a paragraph so it keeps its look. It stays enabled while commands run.
  return `<article class="project-card" data-card="${project.id}"><div class="card-body"><div class="card-top"><span class="project-avatar tone-${tone}">${esc(project.name.slice(0, 2).toUpperCase())}</span>${followupIndicator(project, !disabled && (!running || canPause))}<span class="badge ${statusClass}">${status}</span><button class="icon-button grip" draggable="true" data-drag="${project.id}" aria-label="Drag ${esc(project.name)} to reorder" title="Drag to reorder">${icon('grip')}</button></div><h2 class="card-title" title="${esc(project.name)}">${esc(project.name)}</h2><p class="card-path" role="button" tabindex="0" data-action="reveal" data-project="${project.id}" aria-label="Open ${esc(relativePath)} in Finder" title="${esc(project.path)}">${esc(relativePath)}</p><div class="branch-row">${icon('branch')}${branch}<button class="config-state ${project.configured ? '' : 'needs-setup'}" data-action="config" data-project="${project.id}" aria-label="Edit configuration for ${esc(project.name)}" title="Edit this project’s spar.toml" ${disabled ? 'disabled' : ''}>${icon('sliders')}${project.configured ? 'Edit config' : 'Add config'}</button></div><div class="run-preview ${running ? 'is-active' : ''}"><div class="preview-command">${icon('terminal')}${job ? esc(`spar ${job.args.join(' ')}`) : 'Ready when you are.'}</div><div class="preview-meta">${job ? `${statusLabel(job)} · ${running ? 'started' : 'updated'} ${relative(job.endedAt || job.createdAt)}` : 'Start listening or choose your next command.'}</div></div>${resumeNote(project, job)}<div class="card-actions">${running ? `<button class="button danger" data-action="stop" data-project="${project.id}" ${busy || job.status === 'starting' || job.status === 'stopping' ? 'disabled' : ''}>${icon('stop')}${job.status === 'stopping' ? 'Stopping…' : 'Stop run'}</button>` : `<button class="button listen-button" data-action="${project.configured ? 'listen' : 'init'}" data-project="${project.id}" ${disabled ? 'disabled' : ''}>${icon(project.configured ? 'radio' : 'plus')}${project.configured ? 'Listen' : 'Initialize'}</button>`}<button class="button" data-action="${running ? 'logs' : 'review'}" data-project="${project.id}" ${disabled || (!running && !project.configured) ? 'disabled' : ''}>${icon(running ? 'terminal' : 'review')}${running ? 'Live output' : 'Review'}</button><button class="button more-button" data-action="commands" data-project="${project.id}" aria-label="More commands for ${esc(project.name)}" title="Command options" ${disabled || (running && !canPause) ? 'disabled' : ''}>${icon('more')}</button></div></div><div class="card-footer"><button class="text-button" data-action="logs" data-project="${project.id}" ${job ? '' : 'disabled'}>${job ? 'View run history' : 'No runs yet'}${job ? icon('arrow') : ''}</button><div><button class="icon-button" data-action="left" data-project="${project.id}" aria-label="Move ${esc(project.name)} earlier" title="Move earlier">${icon('left')}</button><button class="icon-button" data-action="right" data-project="${project.id}" aria-label="Move ${esc(project.name)} later" title="Move later">${icon('right')}</button><button class="icon-button" data-action="remove" data-project="${project.id}" aria-label="Remove ${esc(project.name)} card" title="Remove card" ${running ? 'disabled' : ''}>${icon('x')}</button></div></div></article>`;
}
// The newest run is the pausing command until Listen restarts, so the card explains what happens next.
function resumeNote(project, job) {
  const resume = job?.resume;
  if (!resume) return '';
  const running = isActive(job);
  let text = '';
  if (resume.status === 'pending') text = job.status === 'starting' ? 'Waiting for Listen to stop. This can take about 20 seconds.' : running ? 'Listen resumes with the same options when this finishes.' : 'Restarting Listen…';
  else if (resume.status === 'skipped') text = resume.reason === 'interrupted' ? 'Listen was paused and did not resume because this run was interrupted.' : resume.reason === 'blocked' ? 'Listen did not stop cleanly, so this command did not run and Listen was not restarted.' : '';
  else if (resume.status === 'failed') text = `Listen could not restart: ${resume.error}`;
  else if (resume.status === 'cancelled' && running) text = 'Listen stays off when this finishes.';
  if (!text) return '';
  const cancel = resume.status === 'pending' && running ? `<button class="text-button" data-action="cancel-resume" data-project="${project.id}" ${busyProjects.has(project.id) ? 'disabled' : ''}>Don’t restart Listen</button>` : '';
  return `<div class="resume-note ${['skipped', 'failed'].includes(resume.status) ? 'error' : ''}" role="status"><span>${esc(text)}</span>${cancel}</div>`;
}
async function openPicker(directory = state.root) { $('#picker-dialog').showModal(); await browse(directory); }
async function browse(directory) {
  const result = await api(`/api/browse?path=${encodeURIComponent(directory)}`); currentFolder = result.path;
  const parts = result.path.slice(state.root.length).split('/').filter(Boolean);
  const crumbs = [{ name: state.root.split('/').pop(), path: state.root }];
  parts.forEach((part, index) => crumbs.push({ name: part, path: `${state.root}/${parts.slice(0, index + 1).join('/')}` }));
  $('#folder-breadcrumb').innerHTML = crumbs.map(c => `<button data-folder="${esc(c.path)}">${esc(c.name)}</button>`).join('<span>/</span>');
  const added = state.projects.some(p => p.path === result.path);
  $('#add-current').hidden = !result.repository || added;
  $('#folder-selection').textContent = added ? 'Already on your deck.' : result.repository ? 'Git repository selected.' : 'Browse a folder to find your projects.';
  $('#folder-list').innerHTML = result.entries.map(entry => {
    const existing = state.projects.some(p => p.path === entry.path);
    return `<div class="folder-row">${icon(entry.repository ? 'branch' : 'folder')}<button class="folder-open" data-folder="${esc(entry.path)}"><strong>${esc(entry.name)}</strong><small>${entry.repository ? entry.configured ? 'Git repository · Spar configured' : 'Git repository' : 'Folder'}</small></button>${entry.repository ? `<button class="button small" data-add-path="${esc(entry.path)}" ${existing ? 'disabled' : ''}>${existing ? 'Added' : '+ Add'}</button>` : icon('chevron')}</div>`;
  }).join('') || '<p class="folder-empty">No subfolders here. If this is a Git repository, add it using the button below.</p>';
}
async function addProject(directory) {
  await api('/api/projects', 'POST', { path: directory }); await refresh(true); await browse(currentFolder); toast('Project added to your deck.');
}
function openCommand(project, command) {
  commandProject = project; commandPause = pausable(latest(project)); $('#command-project').textContent = project.name;
  $('#command-select').innerHTML = Object.entries(state.commands).filter(([key]) => !commandPause || key !== 'listen').map(([key, spec]) => `<option value="${key}">${esc(spec.label)}</option>`).join('');
  $('#command-select').value = command || (commandPause ? 'review' : 'listen');
  // Pausing interrupts Listen like Stop run does. Deck cannot tell whether it is idle, so say so before starting.
  $('#command-note').textContent = commandPause ? 'Listen stops first, the same way Stop run does, so any work it is doing is interrupted. Stopping can take about 20 seconds. Listen restarts with the same options when this command finishes.' : 'Runs in the selected project folder.';
  $('#command-note').classList.toggle('pause-notice', commandPause);
  commandFields(); $('#command-dialog').showModal();
}
const NUMBER = 'type="number" min="1" max="999999"';
const AGENT_KEY = 'maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}" title="An agent key from spar.toml, such as codex" autocomplete="off" spellcheck="false"';
// Labels for command flags. A "command:flag" entry overrides the shared label where a flag means something different.
const FLAG_FIELDS = {
  once: { label: 'Poll once and exit' },
  merged: { label: 'Review merged pull requests and record what is still wrong' },
  verdict: { label: 'Submit a formal approval or change request' },
  recheck: { label: 'Recheck previous findings' },
  'reply-only': { label: 'Reply without changing code' },
  'screen-only': { label: 'Screen the queue without writing' },
  'file-only': { label: 'File issues without implementing' },
  update: { label: 'Update config: append missing options as comments' },
  'keep-worktrees': { label: 'Keep worktrees afterwards for inspection' },
  retriage: { label: 'Retriage issues a previous triage disagreed on' },
  'close-skipped': { label: 'Close issues both agents declined' },
  'no-close-skipped': { label: 'Leave declined issues open with a comment' },
  'any-author': { label: 'Act on comments from anyone, not only collaborators' },
  again: { label: 'Answer comments Spar already answered' },
  'split:again': { label: 'Start a separate split even when one is recorded' },
  'answer:again': { label: 'Judge mentions Spar already judged' },
  'file-issues': { label: 'File kept ideas as issues' },
  since: { label: 'Look back on first run', attrs: 'placeholder="e.g. 2h"' },
  'max-rounds': { label: 'Maximum rounds', attrs: `${NUMBER} placeholder="Use Spar default"` },
  ideas: { label: 'Ideas to keep', attrs: `${NUMBER} placeholder="Use Spar default"` },
  'min-number': { label: 'Lowest issue or PR number', attrs: `${NUMBER} placeholder="Use spar.toml setting"`, help: 'Lower numbers are skipped only when Spar picks items itself. Issue or PR numbers you enter are always worked.' },
  absorb: { label: 'Follow-up waves to absorb', attrs: `${NUMBER} placeholder="Use Spar default"` },
  next: { label: 'Next reviewer (agent)', attrs: `${AGENT_KEY} placeholder="Use saved custody, or e.g. codex"`, main: true, help: 'Overrides saved custody after a PR head changed since Spar saved its review state. Enter the PR number above to apply it to that PR only.' },
  first: { label: 'First implementer (agent)', attrs: `${AGENT_KEY} placeholder="Use spar.toml setting"` },
  base: { label: 'Base branch', attrs: 'maxlength="255" pattern="(?!.*\\.\\.)[A-Za-z0-9._\\/][A-Za-z0-9._\\/\\-]{0,254}" title="A branch name without spaces, &quot;..&quot;, or a leading dash" autocomplete="off" spellcheck="false" placeholder="Repository default"' },
  instructions: { label: 'Extra instructions for both agents', attrs: 'rows="3" maxlength="4000" placeholder="Added to the configured instructions for this run only"', textarea: true },
};
const flagField = (command, flag) => FLAG_FIELDS[`${command}:${flag}`] || FLAG_FIELDS[flag];
function valueField(command, flag) {
  const field = flagField(command, flag), attrs = `name="flag:${flag}" ${field.attrs}${field.help ? ` aria-describedby="${flag}-help"` : ''}`;
  return `<label class="field${field.textarea ? ' wide' : ''}">${esc(field.label)}${field.textarea ? `<textarea ${attrs}></textarea>` : `<input ${attrs}>`}</label>`;
}
const flagHelp = (command, flag) => flagField(command, flag).help ? `<p id="${flag}-help" class="help-text">${esc(flagField(command, flag).help)}</p>` : '';
function commandFields() {
  const command = $('#command-select').value, spec = state.commands[command];
  const main = (spec.valueFlags || []).filter(flag => flagField(command, flag).main), advanced = (spec.valueFlags || []).filter(flag => !main.includes(flag));
  $('#command-description').textContent = spec.description;
  $('#command-fields').innerHTML = `${spec.numbers ? `<label class="field">Issue or PR numbers <input name="targets" ${spec.needsTargets ? 'required placeholder="e.g. 42, 108"' : 'placeholder="All open items, or e.g. 42, 108"'} autocomplete="off"></label>` : ''}${main.map(flag => valueField(command, flag) + flagHelp(command, flag)).join('')}${spec.topic ? '<label class="field">Topic <input name="topic" maxlength="4000" placeholder="What would you like to explore?"></label>' : ''}${spec.prompt ? '<label class="field">Project prompt<textarea name="prompt" rows="6" maxlength="4000" required aria-describedby="code-prompt-help" placeholder="Describe the feature, bug, or enhancement, including expected behavior and constraints."></textarea></label><p id="code-prompt-help" class="help-text">Up to 4,000 characters. Dry run previews the issue; file only creates it without starting implementation.</p>' : ''}${spec.dryRun ? '<label class="checkbox-field"><input type="checkbox" name="dryRun"> Dry run: preview without posting or pushing</label>' : ''}`
    + (spec.flags || []).map(flag => `<label class="checkbox-field"><input type="checkbox" name="flag:${flag}"> ${esc(flagField(command, flag).label)}</label>`).join('')
    + `<div class="advanced-options">${!['doctor', 'init', 'clean', 'brainstorm', 'code', 'post'].includes(command) ? '<label class="field">Item limit <input name="limit" type="number" min="1" max="999999" placeholder="20 (Spar default)"></label>' : ''}${advanced.map(flag => valueField(command, flag)).join('')}</div>${advanced.map(flag => flagHelp(command, flag)).join('')}`;
  commandPreview();
}
function commandInput() {
  const form = $('#command-form'), data = new FormData(form); const input = { command: data.get('command'), flags: {} };
  for (const [key, value] of data.entries()) {
    // FormData only lists checked boxes, and a typed value such as "on" must stay text.
    if (key.startsWith('flag:')) input.flags[key.slice(5)] = form.elements.namedItem(key).type === 'checkbox' ? true : value;
    else if (key === 'dryRun') input.dryRun = true;
    else if (value) input[key] = value;
  }
  return input;
}
// Options Spar rejects together. Checking one clears the other.
const EXCLUSIVE = [['dryRun', 'flag:file-only'], ['flag:screen-only', 'flag:file-only'], ['flag:close-skipped', 'flag:no-close-skipped']];
function commandPreview(event) {
  const form = $('#command-form');
  for (const pair of EXCLUSIVE) {
    const [a, b] = pair.map(name => form.elements.namedItem(name));
    if (a && b && event?.target === a && a.checked) b.checked = false;
    if (a && b && event?.target === b && b.checked) a.checked = false;
  }
  if ($('#command-select').value === 'code') {
    const prompt = form.elements.namedItem('prompt');
    prompt.setCustomValidity(prompt.value.trim() ? '' : 'Describe what to build, fix, or improve.');
  }
  const input = commandInput();
  const bits = ['spar', input.command, input.targets || '', input.topic ? JSON.stringify(input.topic) : '', input.dryRun ? '--dry-run' : ''];
  for (const [flag, value] of Object.entries(input.flags)) if (value) bits.push(value === true ? `--${flag}` : `--${flag} ${flag === 'instructions' || !/^[\w./-]+$/.test(value) ? JSON.stringify(value) : value}`);
  if (input.limit) bits.push(`--limit ${input.limit}`);
  if (input.prompt) bits.push('--', JSON.stringify(input.prompt));
  $('#command-preview').textContent = bits.filter(Boolean).join(' ');
}
async function run(project, input) {
  if (busyProjects.has(project.id)) return;
  busyProjects.add(project.id); render();
  try {
    const job = await api('/api/jobs', 'POST', { projectId: project.id, ...input });
    $('#command-dialog').close(); await refresh(true);
    toast(input.pauseListener ? `Pausing Listen for ${project.name}. ${state.commands[input.command].label} starts when it stops.` : `${state.commands[input.command].label} started for ${project.name}.`);
    if (['doctor', 'init', 'code'].includes(input.command)) await openLogs(job.id);
  } finally { busyProjects.delete(project.id); render(); }
}
async function stop(job, options = {}) { await api(`/api/jobs/${job.id}/stop`, 'POST', options); toast('Stop requested. Spar is cleaning up.'); await refresh(true); }
async function cancelResume(job) { await api(`/api/jobs/${job.id}/cancel-resume`, 'POST', {}); toast('Listen will stay off when this command finishes.'); await refresh(true); }
async function openLogs(jobId) {
  selectedLog = jobId; const job = state.jobs.find(j => j.id === jobId); if (!job) return;
  $('#log-project').textContent = job.projectName; $('#log-title').textContent = 'A closer look.';
  $('#log-run-select').innerHTML = state.jobs.filter(j => j.projectId === job.projectId).map(j => `<option value="${j.id}">${esc(`spar ${j.args.join(' ')} · ${time(j.createdAt)}`)}</option>`).join('');
  $('#log-run-select').value = jobId; $('#follow-log').checked = true; $('#log-output').textContent = 'Loading output…';
  $('#logs-dialog').showModal(); await refreshLog();
}
async function refreshLog() {
  const requested = selectedLog;
  const result = await api(`/api/jobs/${requested}/log`);
  if (selectedLog !== requested || !$('#logs-dialog').open) return;
  const output = result.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n');
  if ($('#log-output').textContent !== output) {
    $('#log-output').textContent = output || 'Waiting for Spar output…';
    if ($('#follow-log').checked) $('#log-output').scrollTop = $('#log-output').scrollHeight;
  }
  $('#log-status').textContent = statusLabel(result.job); $('#log-status').className = `badge ${result.job.status}`;
  $('#stop-log').hidden = !isActive(result.job); $('#stop-log').disabled = ['starting', 'stopping'].includes(result.job.status);
}
async function reorder(ids) { await api('/api/order', 'PUT', { ids }); await refresh(true); }
function about() {
  $('#about-content').innerHTML = `<span class="about-version" id="about-version"></span><div class="about-update" id="about-update"></div><h3>Close the tab. Keep the momentum.</h3><p>Each command runs in its own background supervisor. Closing this page or restarting the web service leaves your runs working. Open the deck again to reconnect.</p><h3>One command per project</h3><p>Each project runs one command at a time. This keeps Spar’s shared state and worktrees from competing. Other projects run independently.</p><h3>Pause Listen for another command</h3><p>While a project listens, open command options to run something else. Deck stops Listen the way Stop run does, starts your command once Listen has exited, and starts Listen again with the same options when the command completes, fails, or is stopped. Choose Don’t restart Listen on the card to keep it off. Listen stays off if the command is interrupted, for example by a reboot, or if Listen did not stop cleanly. The restart happens even with this page closed.</p><h3>Saved on this Mac</h3><p>Your cards, their order, and run history live in <code>${esc(state.dataDir)}</code>. Each run keeps up to two 2 MB log segments. A reboot ends active commands; they are marked interrupted and can be started again from a card.</p><h3>Project root</h3><p><code>${esc(state.root)}</code></p><h3>Background service</h3><p>The included macOS login service keeps the dashboard available and starts it when you sign in. Use <code>npm run service:status</code> from the Spar Deck folder to check it.</p><h3>Your existing Spar configuration</h3><p>Commands use each project’s <code>spar.toml</code> and your installed tools. Listen can trigger reviews and check-ins. Review posts findings unless you choose a dry run in command options.</p>`;
  updatePanelHTML = '';
  $('#about-dialog').showModal();
  action(refreshUpdate);
}
// Check for Updates. The server checks everything before it stops a listener, so the confirmation
// lists exactly what will stop.
let updateCheck = null, updateOutput = '', updatePanelHTML = '', reloadNoticeShown = false;
const loadedAt = Date.now();
const UPDATE_STEPS = {
  stopping: ['Stopping listeners.', 'stopping listeners'],
  spar: ['Installing Spar with cargo install spar-cli --force. This can take several minutes.', 'installing Spar'],
  deck: ['Fast-forwarding Spar Deck to its upstream.', 'updating Spar Deck'],
  npm: ['Installing Spar Deck’s dependencies with npm ci.', 'running npm ci'],
  restart: ['Restarting the web server. This page reloads itself when the deck is back.', 'restarting the web server'],
};
const updateActive = update => !!update && (['running', 'restarting'].includes(update.status) || update.listeners.some(l => l.status === 'pending'));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
function updatePanel() {
  const update = state.update;
  const output = `<pre class="update-output" tabindex="0" aria-label="Update output">${esc(updateOutput || 'Waiting for output…')}</pre>`;
  if (updateActive(update)) {
    const step = ['running', 'restarting'].includes(update.status) ? UPDATE_STEPS[update.step]?.[0] || 'Working.' : 'Starting listeners again.';
    return `<h3>Updating Spar and Spar Deck</h3><p role="status">${esc(step)}${connected ? '' : ' The deck is offline for now.'}</p>${output}`;
  }
  if (updateCheck?.status === 'checking' || updateCheck?.status === 'starting') return `<p role="status">${updateCheck.status === 'checking' ? 'Checking that everything is ready to update…' : 'Stopping listeners and starting the update…'}</p>`;
  if (updateCheck?.status === 'confirm') {
    const { listeners, branch, upstream, commits, warnings } = updateCheck.plan;
    return `<h3>Update Spar and Spar Deck?</h3><p>Deck installs Spar with <code>cargo install spar-cli --force</code>, fast-forwards this Spar Deck checkout from ${esc(branch)} to ${esc(upstream)} (${commits ? `${plural(commits, 'new commit')}` : 'already up to date'}), runs <code>npm ci</code>, and restarts its web server.</p>`
      + (listeners.length ? `<p class="pause-notice">These listeners stop the way Stop run stops them, so any work they are doing is interrupted. Each starts again with the same options when the update finishes, even if it fails.</p><ul>${listeners.map(l => `<li><strong>${esc(l.projectName)}</strong> <code>${esc(l.command)}</code></li>`).join('')}</ul>` : '<p>No listeners are running, so nothing stops.</p>')
      + `<p class="pause-notice">The deck cannot run commands while Spar builds, which can take several minutes, and it goes offline while its web server restarts. This page reloads itself when the deck is back.</p>${warnings.map(w => `<p class="update-message error">${esc(w)}</p>`).join('')}<div class="update-buttons"><button class="button" data-update="cancel">Cancel</button><button class="button primary" data-update="confirm">Update and restart</button></div>`;
  }
  let html = '<p>Install the latest Spar, update this Spar Deck checkout, and restart the deck and its listeners.</p>';
  if (updateCheck?.status === 'error') html += `<p class="update-message error" role="alert">${esc(updateCheck.error)}</p>`;
  const skipped = (update?.listeners || []).filter(l => ['skipped', 'failed'].includes(l.status)).map(l => `Listen for ${l.projectName} did not restart: ${l.reason || l.error}`).join(' ');
  if (update?.status === 'failed') {
    html += `<p class="update-message error">The last update failed while ${esc(UPDATE_STEPS[update.step]?.[1] || 'updating')}: ${esc(update.error)}${update.step === 'npm' ? ' Run npm ci in the Spar Deck folder before the web server restarts.' : ''} ${esc(skipped || 'Listeners were started again.')}</p><details><summary>Update output</summary>${output}</details>`;
  } else if (update?.status === 'completed') html += `<p class="update-message">Updated ${esc(time(update.endedAt))}. ${esc(skipped)}</p><details><summary>Update output</summary>${output}</details>`;
  return `${html}<button class="button" data-update="check" ${connected ? '' : 'disabled'}>Check for Updates</button>`;
}
function renderUpdatePanel() {
  if (!$('#about-dialog').open) return;
  setText('#about-version', `Spar Deck 1.0 · ${state.version}`);
  const html = updatePanel();
  if (html === updatePanelHTML) return;
  updatePanelHTML = html; $('#about-update').innerHTML = html;
  const output = $('#about-update .update-output'); if (output) output.scrollTop = output.scrollHeight;
}
async function refreshUpdate() {
  if (state.update) {
    const result = await api('/api/update');
    updateOutput = result.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n');
  }
  renderUpdatePanel();
}
async function updateAction(kind) {
  if (kind === 'cancel') { updateCheck = null; return renderUpdatePanel(); }
  if (kind !== 'check' && kind !== 'confirm') return;
  updateCheck = { status: kind === 'check' ? 'checking' : 'starting' }; renderUpdatePanel();
  try {
    if (kind === 'check') updateCheck = { status: 'confirm', plan: await api('/api/update/check', 'POST', {}) };
    else { await api('/api/update', 'POST', {}); updateCheck = null; await refresh(true); }
  } catch (error) { updateCheck = { status: 'error', error: error.message }; }
  renderUpdatePanel();
}
// The restarted server serves new app.js and style.css, so a page open during an update reloads once.
// Unsaved config edits would be lost, so the page asks instead.
function reloadAfterUpdate() {
  const update = state.update;
  if (update?.status !== 'completed' || Date.parse(update.endedAt) < loadedAt || sessionStorage.getItem('deck-reloaded') === update.id) return false;
  if ($('#config-dialog').open && configDirty()) {
    if (!reloadNoticeShown) { reloadNoticeShown = true; toast('Spar Deck was updated. Save or copy your config edits, then reload this page to use the new version.', true); }
    return false;
  }
  sessionStorage.setItem('deck-reloaded', update.id); sessionStorage.setItem('deck-open-about', '1');
  location.reload();
  return true;
}
// Delegation keeps controls working through live status updates.
document.addEventListener('click', event => {
  const close = event.target.closest('[data-close]'); if (close) closeDialog($(`#${close.dataset.close}`));
  const nav = event.target.closest('[data-view]'); if (nav) { view = nav.dataset.view; render(); }
  // On phones the tab row scrolls, so a chosen tab may be partly hidden.
  const tab = event.target.closest('[data-filter]'); if (tab) { filter = tab.dataset.filter; render(); tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  const folder = event.target.closest('[data-folder]'); if (folder) action(() => browse(folder.dataset.folder));
  const add = event.target.closest('[data-add-path]'); if (add) action(() => addProject(add.dataset.addPath));
  const job = event.target.closest('[data-job]'); if (job) action(() => openLogs(job.dataset.job));
  const update = event.target.closest('[data-update]'); if (update) action(() => updateAction(update.dataset.update));
  const button = event.target.closest('[data-action]'); if (!button) return;
  const project = state.projects.find(p => p.id === button.dataset.project);
  action(async () => {
    switch (button.dataset.action) {
      case 'add': return openPicker();
      case 'listen': case 'review': case 'init': return run(project, { command: button.dataset.action });
      case 'commands': return openCommand(project);
      case 'followup': return openCommand(project, 'followup');
      case 'config': return openConfig(project);
      case 'reveal': return api(`/api/projects/${project.id}/reveal`, 'POST', {});
      case 'logs': return openLogs(latest(project).id);
      case 'stop': return stop(latest(project));
      case 'cancel-resume': return cancelResume(latest(project));
      case 'remove': removeId = project.id; $('#remove-description').textContent = `${project.name} will leave your dashboard. Its files and saved run history will stay on this Mac.`; return $('#remove-dialog').showModal();
      case 'left': case 'right': {
        const ids = state.projects.map(p => p.id); const index = ids.indexOf(project.id), next = index + (button.dataset.action === 'left' ? -1 : 1);
        if (next < 0 || next >= ids.length) return;
        [ids[index], ids[next]] = [ids[next], ids[index]]; return reorder(ids);
      }
    }
  });
});
$('#config-editor').addEventListener('input', configControls);
$('#config-form').addEventListener('submit', event => { event.preventDefault(); saveConfig(); });
$('#update-config').addEventListener('click', () => startConfigRun('update'));
$('#reset-config').addEventListener('click', () => { if (!$('#reset-config').disabled) $('#reset-config-dialog').showModal(); });
$('#confirm-reset-config').addEventListener('click', () => { $('#reset-config-dialog').close(); startConfigRun('reset'); });
$('#config-agents').addEventListener('change', event => { if (event.target.matches('select')) chooseAgentOption(event.target); });
$('#confirm-switch-preset').addEventListener('click', () => {
  const pending = configSwitch; configSwitch = null;
  $('#switch-preset-dialog').close();
  if (pending) saveAgentOption(pending.select, pending.agent, pending.choice);
});
// Closing without confirming puts the drop-down back on the agent's current model.
$('#switch-preset-dialog').addEventListener('close', () => { if (configSwitch) { configSwitch = null; renderAgents(); } });
$('#config-update-output').addEventListener('click', () => action(() => openLogs(configOutputJob.id)));
$('#reload-config').addEventListener('click', () => discardConfigThen(loadConfig));
// Saving needs an idle project, so stopping from the editor also keeps a paused listener off.
$('#stop-config-run').addEventListener('click', () => action(() => stop(latest(configProject), { cancelResume: true })));
$('#config-dialog').addEventListener('cancel', event => { event.preventDefault(); closeDialog(event.currentTarget); });
$('#confirm-discard-config').addEventListener('click', () => { $('#discard-config-dialog').close(); configDiscardAction?.(); configDiscardAction = null; });
window.addEventListener('beforeunload', event => { if ($('#config-dialog').open && configDirty()) { event.preventDefault(); event.returnValue = ''; } });
$('#confirm-remove').addEventListener('click', () => action(async () => { await api(`/api/projects/${removeId}`, 'DELETE'); $('#remove-dialog').close(); await refresh(true); toast('Card removed. Your project files are untouched.'); }));
$('#add-project').addEventListener('click', () => action(() => openPicker()));
$('#add-current').addEventListener('click', () => action(() => addProject(currentFolder)));
$('#settings-button').addEventListener('click', about);
$('#mobile-about').addEventListener('click', about);
$('#search').addEventListener('input', event => { query = event.target.value; render(); });
$('#command-select').addEventListener('change', commandFields);
$('#command-form').addEventListener('input', commandPreview);
// The opt-in is sent only from a dialog that showed the pause notice.
$('#command-form').addEventListener('submit', event => { event.preventDefault(); action(() => run(commandProject, { ...commandInput(), ...(commandPause ? { pauseListener: true } : {}) })); });
$('#log-run-select').addEventListener('change', event => { selectedLog = event.target.value; $('#log-output').textContent = ''; action(refreshLog); });
$('#stop-log').addEventListener('click', () => action(() => stop(state.jobs.find(j => j.id === selectedLog))));
$('#copy-log').addEventListener('click', () => action(async () => { await navigator.clipboard.writeText($('#log-output').textContent); toast('Output copied.'); }));
$$('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(dialog); } }));
document.addEventListener('keydown', event => {
  if (event.key === 'k' && (event.metaKey || event.ctrlKey) || event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    if (!document.querySelector('dialog[open]')) { event.preventDefault(); $('#search').focus(); }
  }
});
// Enter and Space for the card path, which is a paragraph with a button role.
$('#projects').addEventListener('keydown', event => {
  if (!['Enter', ' '].includes(event.key) || !event.target.matches('.card-path[data-action]')) return;
  event.preventDefault();
  if (!event.repeat) event.target.click();
});
$('#projects').addEventListener('dragstart', event => {
  const grip = event.target.closest('[data-drag]'); if (!grip) return event.preventDefault();
  draggedId = grip.dataset.drag; event.dataTransfer.setData('text/plain', draggedId); event.dataTransfer.effectAllowed = 'move';
  const card = grip.closest('.project-card'); event.dataTransfer.setDragImage(card, 30, 25); card.classList.add('dragging');
});
$('#projects').addEventListener('dragover', event => {
  const card = event.target.closest('[data-card]'); if (draggedId && card) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; $$('.drop-target').forEach(el => el.classList.remove('drop-target')); card.classList.add('drop-target'); }
});
$('#projects').addEventListener('drop', event => {
  event.preventDefault(); const target = event.target.closest('[data-card]')?.dataset.card;
  if (target && draggedId && target !== draggedId) {
    const ids = state.projects.map(p => p.id); const from = ids.indexOf(draggedId), to = ids.indexOf(target); ids.splice(from, 1); ids.splice(to, 0, draggedId);
    draggedId = null; action(() => reorder(ids));
  }
});
$('#projects').addEventListener('dragend', () => { draggedId = null; $$('.dragging,.drop-target').forEach(el => el.classList.remove('dragging', 'drop-target')); });
// A hidden tab does not poll. Paused listeners restart on a server timer, so nothing waits on this page.
let poller;
function poll() {
  clearInterval(poller);
  if (document.hidden) return;
  refresh(); poller = setInterval(refresh, 2000);
}
document.addEventListener('visibilitychange', poll);
poll();
