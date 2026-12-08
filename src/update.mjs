import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);

// Finds an executable the way a shell would, so a missing tool is reported before anything stops.
export function findExecutable(command, searchPath = process.env.PATH || '') {
  const candidates = command.includes('/') ? [command] : searchPath.split(path.delimiter).filter(Boolean).map(directory => path.join(directory, command));
  for (const file of candidates) {
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return path.resolve(file); } catch {}
  }
  return null;
}

const refusal = message => Object.assign(new Error(message), { status: 409 });
const git = (checkout, args, timeout = 10000) => execute('git', ['-C', checkout, ...args], { timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).then(r => r.stdout.trim());

// Fetches, then confirms the checkout can fast-forward to its upstream without touching local work.
// Returns the upstream commit the update moves to.
export async function checkCheckout(checkout) {
  try { await git(checkout, ['rev-parse', '--git-dir']); }
  catch { throw refusal(`${checkout} is not a Git checkout, so Spar Deck cannot update itself. Update it by hand.`); }
  const branch = await git(checkout, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  if (!branch) throw refusal('Spar Deck’s checkout is not on a branch. Check out a branch with an upstream, such as main, first.');
  const upstream = await git(checkout, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']).catch(() => '');
  if (!upstream) throw refusal(`Spar Deck’s branch ${branch} has no upstream to update from. Set one with git branch --set-upstream-to, then try again.`);
  // Staged and unstaged changes to tracked files. Untracked files, such as spar.toml, are fine.
  const modified = await git(checkout, ['diff', '--name-only', 'HEAD']);
  if (modified) throw refusal(`Spar Deck’s checkout has modified files: ${modified.split('\n').join(', ')}. Commit or discard them, then try again.`);
  try { await git(checkout, ['fetch', '--quiet'], 60000); }
  catch (error) { throw refusal(`Could not fetch Spar Deck updates: ${error.stderr?.trim() || error.message}`); }
  const [head, target] = await Promise.all([git(checkout, ['rev-parse', 'HEAD']), git(checkout, ['rev-parse', '@{upstream}'])]);
  try { await git(checkout, ['merge-base', '--is-ancestor', head, target]); }
  catch { throw refusal(`Spar Deck’s branch ${branch} has commits that are not on ${upstream}, so it cannot fast-forward. Push or move them, then try again.`); }
  const commits = Number(await git(checkout, ['rev-list', '--count', `${head}..${target}`]));
  return { branch, upstream, head, target, commits };
}
