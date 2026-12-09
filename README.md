# Spar Deck

A calm, local command center for [Spar](https://github.com/coreyphillips/spar). Bring your repositories onto one deck, start commands with a click, and get your terminal tabs back.

## Screenshots

Keep project cards together, arrange them your way, and start Spar commands from one dashboard.

![Spar Deck dashboard with project cards, Listen and Review buttons, and workspace status](docs/screenshots/dashboard.jpg)

Choose specific pull requests, preview a dry run, and adjust review options before starting a command.

![Spar Deck review options with pull request targets and dry run enabled](docs/screenshots/review-options.jpg)

*Screenshots use example projects.*

## What it does

- Browse repositories under Documents, including nested project folders.
- Add project cards, drag them into your preferred order, or use keyboard-accessible move buttons.
- Start Listen and Review directly from a card.
- Review pull requests that already merged and record what is still wrong as follow-ups, with Spar 0.4.40 or newer.
- Answer the questions an issue puts to you by name with Answer, and post what a dry run of Review or Answer saved with Post, without running the agents again.
- Filter cards by All projects, Active, Working, or Needs attention. Active includes listeners. Working shows only projects running another command.
- See how many follow-ups wait in a project's `.spar/followups.md`, counted the way `spar followup` counts them. The card shows nothing when the queue is empty. Click the count to open Follow up.
- Click a card's folder path to open the project in Finder on macOS. Click its branch to open that branch on GitHub when the project's `origin` remote is on github.com.
- Edit each project's `spar.toml` with syntax checks and protection against stale saves, choose each agent's model and effort from drop-downs, and update or reset the file with Spar.
- Turn a feature request, bug report, or enhancement into an issue and PR with Code.
- Run check-in, answer, post, triage, resume, brainstorm, follow-up, split, doctor, initialize, and clean with structured command options.
- Choose issue or PR numbers, dry runs, limits, a lowest issue number, the base branch, the first agent, extra instructions, Resume's next reviewer, and other supported command flags.
- Read live output and previous runs, including exit status and timestamps.
- See a run where Spar escalated an item to you as **Escalated**, not Failed. The project stays under Needs attention until you decide. **Failed** means something went wrong, such as a crash, a failed write, a wave of work that stopped early, or an item that ended in `error`.
- Keep runs alive when you close the browser or restart the dashboard server.
- Save cards, layout, run history, and recent logs on your own computer.
- Start the dashboard automatically at login with the included macOS service.

The server uses one small TOML parser dependency. There are no external fonts, analytics, or hosted services. Spar itself continues to use the tools and GitHub authentication already configured on your machine.

## Requirements

- macOS for the login-service installer. The server and process supervisor also work on Linux.
- Node.js 22 or newer, Git, and Spar on your PATH.
- Spar 0.4.25 or newer for the Code command. Upgrade Spar after that release is published.
- Spar 0.4.33 or newer for Listen to run `spar run` on issues assigned to you.
- Spar 0.4.40 or newer for Review's merged option.
- Spar 0.4.29 or newer for Answer, and for posting a saved answer with Post.
- Spar's normal prerequisites, including GitHub CLI authentication and the tools selected in each project's `spar.toml`.

## Start

```sh
git clone https://github.com/coreyphillips/spar-deck.git
cd spar-deck
npm ci
npm start
```

Open **http://127.0.0.1:4177**. No build step is needed. Run `npm ci` after pulling updates to install the locked dependencies.

Choose **Add project**, browse to a Git repository, and add it. A repository without `spar.toml` gets an **Initialize** button. Initialization preserves existing configuration.

**Listen** runs `spar listen`. With Spar 0.4.33 or newer, an issue assigned to you while it listens, by someone else or by yourself, gets `spar run`: triage, then implementation and review, or the pull request already open for it is continued. Set `on_assigned_issue = "ignore"` under `[listen]` in the project's `spar.toml` to turn that off. **Review** runs `spar review`, which reviews open PRs and posts findings. Use the three-dot command button for specific targets or a dry run. Check **Review merged pull requests and record what is still wrong** there to run `spar review --merged` instead: it reads each merged PR against its base branch as it is now, posts nothing on the PR, and records what is still wrong the way the project's `followups` setting says. With the default `followups = "local"` that is `.spar/followups.md`, so the card's follow-up count shows what it found. Leave the targets blank to take the most recently merged PRs not yet reviewed this way. A dry run prints what it would record and records nothing. Commands run in the chosen repository and honor its existing Spar configuration.

Only one command can run per project at a time. Different projects can run simultaneously. This prevents commands from competing over Spar's shared state and worktrees.

### Pause Listen for another command

While a project listens, open its three-dot command button, or click its follow-up count, and start any command other than Listen. The dialog warns before anything stops. Deck then:

1. Stops Listen the same way **Stop run** does. Any work Listen is doing is interrupted, since Deck cannot tell whether it is idle. Stopping can take about 21 seconds, and the card shows **Pausing Listen** meanwhile.
2. Starts the command once Listen's run has ended as stopped. If Listen ends any other way, the command does not run, its run is marked failed with a `[deck]` line explaining why, and Listen stays off.
3. Starts a new Listen run with exactly the same options when the command completes, escalates, fails, or is stopped. This happens once, with or without a browser open, and after a web-server restart.

While the command runs, the card says Listen will resume. Choose **Don't restart Listen** on the card to leave the project idle afterwards. **Stop run** in the config editor stops the command and also keeps Listen off, so you can save. Listen does not restart after an interrupted command, for example after a reboot. If the restart fails, the card shows why. Run history keeps all three runs, and each log notes why Listen stopped or started.

A listener started with **Poll once** cannot be paused. Neither can one that is starting, stopping, or needs attention. Scripts calling `POST /api/jobs` must send `"pauseListener": true` to pause a listener; without it, the request is rejected as before.

## Start work from a prompt

Open a project's three-dot command button and choose **Code**. Describe the
feature, bug, or enhancement in **Project prompt**, including expected behavior
and any constraints. The field accepts multiple lines and up to 4,000 characters.

By default, Code runs `spar code` in that project. Spar reads the repository,
drafts and files one detailed GitHub issue, and passes it through the normal
triage, implementation, and PR review workflow. Existing project settings apply,
including its merge policy. Both reviewers still have to agree the work is worth
doing.

- **Dry run** drafts and displays the issue without filing or implementing it.
- **File issues without implementing** files the issue and stops.
- **Maximum rounds** overrides the run's review budget when supplied.

Dry run and file only are mutually exclusive. The command preview shows what
will run, and live output opens automatically after starting Code so you can
read the draft, issue URL, and progress. Prompts are passed as a single argument,
including newlines and shell punctuation. A prompt starting with a dash stays
request text rather than becoming a command option.

Stop any active command for the project before starting Code. If a run stops
after filing, use **Run** with the issue number printed in the output to continue.
Starting Code again files a new issue. Prompts are stored in the local run history
and job request files alongside the command's other arguments.

Code requires Spar 0.4.25 or newer. Use **Check for Updates** in **About your deck**
(see [Update Spar and Spar Deck](#update-spar-and-spar-deck)), or upgrade by hand with
`cargo install spar-cli --locked`. If you use `SPAR_BIN`, update that executable
instead. Restart the deck server after updating this checkout, then reload the
browser. Updating the server leaves active Spar commands running.

## Command options

The three-dot command button offers each command's options from `spar <command> --help`.
Every agent command accepts a base branch, the agent that implements first, and extra
instructions for this run. Run, Code, Follow up, and Resume can also keep worktrees and
absorb follow-up waves. Run, Code, and Follow up can retriage or close declined issues.
Check in, Answer, Split, and Brainstorm add their own options. Agent keys are the names under
`[agents]` in `spar.toml`, such as `claude` or `codex`.

**Answer** runs `spar answer`. It finds the places on an issue that mention you and
have not been answered. One agent drafts an answer to each question with the code
open, and the other checks every one. A question of fact both agree on is answered
in one comment. Anything that asks you to decide, commit, or give a view is never
answered for you: it is listed in `.spar/answers/issue-N.md`. Leave the numbers blank
for the open issues that mention you. A dry run prints the answer and saves it.

**Post** runs `spar post` with the issue or PR numbers you enter, and posts the
review or answer that a dry run of Review or Answer saved, exactly as saved. It runs
no agent, so it takes none of the agent options or an item limit, and it needs at
least one number. Its dry run shows what would go up. Posting a different file with
`--file` takes a path, so run that from a terminal.

Options that take a path, `--quiet`, `--auto-merge`, `--no-worktrees`, and destructive
clean or init options are not offered. Run Spar from a terminal for those. The one
exception is **Reset Config** in the config editor, which runs `spar init --force`
after asking first.

When a PR's head moves after Spar saved its review state, Resume stops and asks for
`--next <agent>`. Choose **Resume**, enter the PR number, and enter the agent that
should review the new head in **Next reviewer (agent)**. For example, `1923` and
`codex` run `spar resume 1923 --next codex`. Spar versions without this option
reject it with their own error.

## Edit a project's Spar configuration

Click **Edit config** on a project card to open that repository's `spar.toml`.
The editor shows the full file, including comments, so all Spar options remain
available. The project name and exact file path appear above the editor.

Above the text are a model and an effort drop-down for each of the project's two
agents, labelled with the agent key, such as **claude model** and **codex effort**.

- Each list starts with **CLI default**, then the choices `spar init` wrote as
  comments, in Spar's order. Spar calls these lists hints: the CLI decides which
  models your account can use.
- The model list has one group per preset found in the file, labelled with the
  preset name. The agent's current preset comes first, then the rest in file order.
  The hints in an `[agents.NAME]` table belong to the preset `NAME`, and the
  other presets come from the block Spar writes at the end of the file, headed
  `# Other built-in presets for either agent or a fallback`. A file from Spar
  0.4.43 lists `claude`, `codex`, `cursor`, `gemini`, `gemini-agy` and `grok`. A
  file without that block lists only its own agents' presets, and the editor
  suggests **Update Config**, which adds the block.
- The effort list holds the efforts of the agent's current preset only. `gemini`,
  for example, has none, so it offers only **CLI default**.
- The value set in the file is always listed and selected under the agent's
  current preset, even if it is not one of the hints.
- Deck also offers a few models newer than the installed Spar's hints, after
  them. For now that is `gpt-6.2-sol` under `codex`. The proper fix is in Spar's
  `codex` preset, and Deck drops the entry once Spar lists it.
- Choosing a value saves it to `spar.toml` at once. Deck sets `model` or `effort` in
  that agent's table, uncommenting Spar's `# model = ...` line when there is one, and
  the editor shows the new file. **CLI default** comments the line out again.
  Nothing else changes: not the fallback table, `[loop.effort_schedule]`, other
  comments, key order, line endings, or file permissions.
- Choosing a model from another preset switches that agent to the other preset's
  CLI, after you confirm. That CLI's own sign-in and billing then apply. Deck sets
  `preset` and `model` and comments out `effort`, because effort values differ
  between CLIs. The `[agents.NAME]` header stays, so `first_implementor`,
  `--first` and `--next` still name the agent the same way. The fallback table and
  the rest of the file are left as they are. Deck refuses the switch when the
  table sets anything besides `preset`, `model`, `effort`, `timeout` and
  `fallback`, such as `command`, since Spar applies those on top of the preset.
  A table whose key is not a Spar preset name, such as `[agents.reviewer]`, is
  offered only its current preset's models, since after a switch nothing in the
  file would say which preset its hints belong to.
  Use **Doctor** afterwards to check that the CLI is installed.
- When `[loop.effort_schedule]` sets an effort for a kind of call, it wins over the
  agent's effort for that call.
- The drop-downs are unavailable while the draft has unsaved edits, a command is
  active for the project, an update or reset runs, or the file does not exist. They
  also need exactly two agents, each written as its own `[agents.NAME]` table.
  The editor says which reason applies. Otherwise, edit the text.

- **Save config** checks TOML syntax, then writes the edited text atomically.
  Comments, ordering, and existing file permissions are preserved. Files using
  CRLF line endings keep that convention. The editor supports UTF-8 files up to
  64 KB; larger files can still be edited in your usual text editor.
- **Update Config** runs `spar init --update` in the selected project using your
  installed Spar version, then reloads the editor after a successful run. It appends
  missing options as comments with their defaults and descriptions, preserving
  existing settings. Upgrade Spar first to pick up newly released options. Save or
  reload unsaved edits before updating, and stop any active command for the project.
  The file must already exist; use Initialize first if needed. Update progress and
  failures appear in the editor, with **View update output** for the command log.
  Updates also appear in run history and continue if you close the editor.
- **Reset Config** runs `spar init --force` in the project after you confirm. It
  replaces every setting and comment in `spar.toml` with what `spar init` writes
  now, and Spar picks the agent pair again from the CLIs installed on this Mac.
  No backup is kept, so copy anything you want to keep first. It has the same
  requirements as Update Config, refuses to run if the file changed on disk since
  the editor loaded it, and reloads the editor when it succeeds. If Spar finds
  fewer than two agent CLIs, it exits without writing and the editor reports the
  failure. **View reset output** shows the log, and the run appears in run history.
- **Reload from disk** reads changes made by another editor. If the file changed
  since you opened it, saving is rejected and your draft stays in the editor.
  Copy your draft before reloading if you need to combine both versions.
- Closing or reloading an editor with unsaved changes asks before discarding them.
  Changes are not autosaved. Browser reloads warn before leaving an unsaved draft.
- You may inspect or draft changes while a command is active, but saving requires
  stopping that project's Deck command first. The drop-downs, updating, and
  resetting require the same. Use **Stop run** inside the editor
  to keep your draft while it stops. Start the command again to use the saved settings.
  Stop any Spar command launched outside Deck yourself before changing its config.

For a project without the file, **Add config** opens an empty editor where you can
paste an existing configuration. Alternatively, **Initialize** generates one using
Spar. New files are readable and writable only by your account. The editor refuses
symlinks and special files and writes only `spar.toml` in the selected project root.
It never commits or pushes configuration changes.

Syntax validation uses [smol-toml](https://github.com/squirrelchat/smol-toml), which
accepts TOML 1.1. It does not check Spar's schema, option compatibility with your
installed version, tool availability, or authentication. After saving, choose
**Doctor** in that project's command options for those checks, including after
choosing a model or effort. The Update option is also available under
**Initialize** in command options. Reset is not. Saving does not
start a Spar command or change the dashboard's own environment settings.

To update an existing installation by hand, pull the latest code, run `npm ci`, restart
the server, and reload the browser. For the macOS login service, use
`npm run service:install` from its permanent checkout to restart it. Existing
Spar runs continue through the server restart. **Check for Updates** does all of this,
and updates Spar too.

## Update Spar and Spar Deck

Open **About your deck** (**About** on a phone) and choose **Check for Updates**. Deck
first checks that it can update without losing anything, then shows what will stop.
Nothing stops until you confirm, and **Cancel** changes nothing. After you confirm, Deck:

1. Stops every running Deck listener the way **Stop run** does, so any work a listener
   is doing is interrupted. Each listener's project and options are saved in `deck.json`.
2. Once every one of those runs has ended as stopped, runs `cargo install spar-cli --force`.
   This rebuilds Spar even when it is current, and can take several minutes.
3. Fast-forwards this Spar Deck checkout to its branch's upstream, then runs `npm ci`.
   Untracked files, such as `spar.toml` and `.spar-worktrees/`, are left alone, and no
   local commit or change is reset or discarded.
4. Restarts the web server on the new code. Under the login service, launchd restarts it.
   A server started with `npm start` starts a detached replacement and exits, so the
   terminal session ends. The replacement logs to `service.log` and `service-error.log`
   in the data directory; stop it from Activity Monitor or install the login service.
5. Starts each stopped listener once with the same options, using the new Spar. Its log
   says Deck restarted it after an update. An open dashboard reloads itself once and
   shows the new `spar --version` in About. If the config editor has unsaved edits, the
   page asks you to reload instead.

The About dialog shows the current step and the output while this runs, including after
the server restarts. The output is kept in `update/output.log` in the data directory. If a
step fails, the remaining steps are skipped, the failure and its output are shown, and the
listeners are still started again. A failed `cargo install` leaves the previous Spar in
place. If `npm ci` fails, the server keeps running the old code; run `npm ci` in the
checkout before it next restarts. While an update runs, starting commands, saving or
updating a configuration, removing cards, and starting another update are refused.

Deck refuses to update, and stops nothing, when:

- Any project is running a command other than Listen, including one that paused a
  listener, or a run is starting, stopping, or needs attention.
- A listener was started with **Poll once**, or is waiting to restart after another command.
- `cargo` or `npm` is not on the web server's `PATH`. For the login service that is the
  `PATH` captured by `npm run service:install`.
- The Spar Deck checkout is not on a branch with an upstream, has modified tracked files,
  or has commits its upstream does not, so it cannot fast-forward.

If `SPAR_BIN` points somewhere other than Cargo's bin folder, Deck warns that `cargo install`
does not update the executable it runs. Spar processes started outside Deck are not stopped.

## Run in the background on macOS

Run this from the permanent checkout location:

```sh
npm run service:install
npm run service:status
```

The installer registers `local.spar-deck` as a LaunchAgent, starts it, and captures the current PATH so tools installed through Homebrew, Cargo, or a Node version manager remain available outside a terminal. It uses the current Node executable. Reinstall the service after moving the checkout or removing that Node version.

The service keeps the web server available while you are signed in and starts it again at login. You can close the browser and terminal. Bookmark the dashboard to return later.

An open dashboard refreshes every 2 seconds while its tab is visible. A hidden tab stops refreshing and catches up as soon as you return to it. Paused listeners restart on the web server's own timer, so they do not need the page open. Each card's branch and GitHub link are read from Git again only after the repository's `HEAD` or config changes.

To remove the login service:

```sh
npm run service:uninstall
```

Removal preserves your saved data and any active Spar runs. Stop your runs in the dashboard first if you want them ended too.

### What survives

| Event | Saved layout and history | Active commands |
| --- | --- | --- |
| Close or reload the browser | Preserved | Continue |
| Stop or restart the web server | Preserved | Continue independently |
| Check for Updates | Preserved | Listeners stop and start again once with the same options; any other command blocks the update |
| Computer sleeps | Preserved | Paused by the OS until wake |
| Log out or reboot | Preserved | End; restart manually after login |

Commands are deliberately not replayed automatically after a reboot, since some can post comments, push code, or file issues. The same holds for a paused listener: if the command that paused it is interrupted, Listen stays off. A command that finishes while the web server is down restarts its paused listener when the server starts again. A lost supervisor is reported as interrupted. If its Spar process is still alive, the card needs attention and blocks another run until that process is stopped. Deck looks for that process with one process scan per refresh, shared by all such runs. Once the process is gone, Deck remembers the run as interrupted and stops scanning for it until its `status.json` changes or the web server restarts.

**Stop run** asks Spar to exit with SIGINT and allows up to 20 seconds for cleanup before forcing termination. Spar can create tool subprocesses in separate process groups, so the supervisor tracks descendants and checks their process identities before terminating them. A command stopped during a write should be inspected before retrying, as with Ctrl-C in a terminal. Unrelated Spar processes started outside the dashboard are not managed by the deck.

## Configuration

Set environment variables before starting or installing the service:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SPAR_DECK_PORT` | `4177` | Loopback HTTP port |
| `SPAR_DECK_ROOT` | `~/Documents` | Folder the project picker can access |
| `SPAR_DECK_DATA` | `~/Library/Application Support/Spar Deck` | Persistent dashboard data |
| `SPAR_BIN` | `spar` | Spar executable path |

```sh
SPAR_DECK_ROOT="$HOME/projects" SPAR_DECK_PORT=4180 npm start
```

Use only one web server per data directory. For separate instances, choose separate data directories and ports.

The dashboard binds only to `127.0.0.1`. Host and origin validation, same-origin request tokens, and a restrictive content security policy prevent ordinary remote pages from controlling it. Commands are selected from an allowlist and executed as argument arrays without a shell. Project paths are canonicalized and confined to the configured root. This is a tool for a trusted local desktop account, not a shared or remotely hosted service. Do not expose it through a reverse proxy or tunnel.

## Saved data and logs

- `deck.json`: card order, project metadata, and run records.
- `jobs/<id>/request.json`: the exact command and working directory.
- `jobs/<id>/status.json`: process status, heartbeat, exit code, and timestamps.
- `jobs/<id>/output.log`: current output, rotated at 2 MB with one previous segment retained.
- `update/output.log` and `update/status.json`: the last update's output and progress.
- `service.log` and `service-error.log`: web-service startup diagnostics, and the output of a server Check for Updates restarted outside the login service.

The output viewer displays the most recent 64 KB. Run history is retained until you remove it from the data folder while the service is stopped. Removing a card never deletes its project files or saved run history. Data files are local to your account and are not included in this repository.

To back up your layout, copy the data directory while the web service and runs are stopped. A malformed data file is reported rather than silently replaced.

## Process-monitoring warnings

A message beginning with `[deck]` comes from the dashboard supervisor. `Could not inspect descendants: spawnSync /bin/ps ETIMEDOUT` in an older run means the operating system process scan exceeded its timeout; it does not mean the Spar command failed.

Process scans run asynchronously so a slow scan does not block output, heartbeats, or stop requests. Failed scans back off up to one minute. Brief outages are retried silently; a warning is logged only when scans keep failing for at least one minute. Warnings are limited to once every five minutes, including across recoveries, and recovery is logged only for an outage that produced a warning. Stop requests still verify process identities before signaling tool subprocesses. If cleanup cannot be verified, the run reports a failure for inspection.

Supervisor updates apply to newly started commands. Existing commands keep their original supervisor until they exit. Stop and restart a listener from its card when convenient to apply an update; restarting only the web service leaves existing supervisors unchanged.

## Development and verification

```sh
npm ci
npm test
```

The test suite uses disposable Git repositories and a fake Spar executable. It verifies path confinement, argument validation, host/origin protection, card ordering, configuration syntax and stale-save protection, model and effort changes that touch one key, configuration reset, safe configuration file handling, follow-up counting, run persistence through a web-server restart, duplicate-run prevention, pausing and restarting a listener around another command, updating Spar and Spar Deck with fake `cargo` and `npm` and a disposable upstream, exit reporting, and termination of subprocesses in their own process groups. It does not run reviews or modify remote repositories.

The interface is plain HTML, CSS, and JavaScript in `public/`. The HTTP server and independent run supervisor are in `src/`. Changes to static assets require a browser reload; server changes require a restart.

## License

MIT
