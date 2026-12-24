<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/banner-still.webp">
    <img src="docs/images/banner.webp" width="100%" alt="A page from a squared exercise book. A tower, a crooked gate and a bridge are drawn in blue pen. A red pen crosses out the gate, the gate disappears, and the tower and the bridge stay">
  </picture>
</p>

<h1 align="center">Undo one thing Claude did and keep the rest</h1>

The gate came out crooked, but the bridge you built after it is fine. oops is a Claude Code plugin that takes out only the gate. Say "undo the saving change" and that change goes away. Everything made later stays, and so do your own edits.

<p align="center">
  <a href="#install"><strong>Install</strong></a> &nbsp;&nbsp;
  <a href="#example">Example</a> &nbsp;&nbsp;
  <a href="#what-it-cant-undo">Limits</a> &nbsp;&nbsp;
  <a href="PRIVACY.md">Privacy</a> &nbsp;&nbsp;
  <a href="CHANGELOG.md">Changelog</a> &nbsp;&nbsp;
  <a href="docs/START-PL.md" lang="pl">Po polsku</a>
</p>

## Install

You need **Claude Code**, **Node.js 20+** and **git**. Run these two commands in Claude Code, one at a time.

```text
/plugin marketplace add kinetixia/oops
```

```text
/plugin install oops@oops
```

Restart Claude Code. From then on every change is remembered. Changes made before that are not.

## Example

You ask for a shop, then for a fix to saving, then for a nicer menu. The menu is great, but saving is now broken and a file is missing. You write:

> Undo what you did to saving.

Saving works as before and the file is back. The shop and the menu are untouched.

| Say | What happens |
| --- | --- |
| "undo the login change" | only that change goes away |
| "keep the new menu, but drop the animation" | one part of a change goes away |
| "bring back the file you deleted" | the file returns |
| "put this file back to how it was before the shop" | the file is exactly as it was then |
| "what did you change?" | one list of all changes of a request |
| "it worked before, what broke it?" | finds the step |
| "show me the timeline" | opens the page below |
| "undo the undo" | brings it back |

<p>
<picture>
  <source media="(max-width: 600px)" srcset="docs/images/timeline-phone.webp">
  <img src="docs/images/timeline.webp" width="100%" alt="The timeline page. Steps are grouped under the request they came from. Step 5 is open on the right. It has two parts, and one of them is crossed out in red pen">
</picture>
</p>

Blue is Claude, green is a subagent, grey is you. Click a request to choose all of its steps, or undo a single file or a single part of a step.

## What it remembers

| Change | Claude Code's `/rewind` | oops |
| --- | --- | --- |
| Edits by Claude | yes | yes |
| Files changed only by a shell command | no | yes |
| Edits by subagents | mostly no | yes |
| Your own edits | mostly no | yes |
| Undo one step from the middle, or a part of it | no | yes |
| Undo a change after its file was renamed | no | yes |
| Rewind the conversation | yes | no |

The middle column follows the [checkpointing docs](https://code.claude.com/docs/en/checkpointing), read in December 2026. The two work side by side.

Changes on neighbouring lines are kept apart. When a later step changed the same lines, oops writes nothing and names that step. You decide whether to undo both. Going back to an earlier moment stops too if it would take your own work with it. After an undo it reads the files again and tells you what it could not bring back.

## Find the step that broke it

If a command shows the problem, oops can look for the step where it started:

```text
It worked before. Use oops to find what broke npm test.
```

It tries saved states in a temporary copy, so your files stay as they are. Then it checks whether undoing only that step helps.

## What it can't undo

- Loose files outside the project folder. An edit in another git project is remembered there, a shell command that reaches into one is not.
- Anything that isn't a file: a `git push`, a database, a deployment, a sent message, installed programs. It lists the ones it recognises.
- Working folders of other tools that hide themselves from git, such as `.playermind` or `.pytest_cache`, unless Claude edited the file directly.
- Files over 100 MB, folders in `.gitignore` such as `node_modules`, and git repositories inside your project. Small ignored files such as `.env` are remembered, and one command [takes a file out of the history](#use-it-without-claude).
- Your own edit made while a shell command is running counts as part of that command.
- The history is on the same disk as the project. It is not a backup.

## How much it slows Claude down

Measured on Linux, for one edit, both hooks together: about 0.2 s in a project with 1,000 files and about 0.25 s with 20,000. The first save runs in the background. Reading files costs nothing. With 5,000 steps in the history the list opens in 0.4 s, and an undo that has to look for the step in the way takes about 2 s.

## Settings

Environment variables, all optional.

| Variable | Meaning |
| --- | --- |
| `OOPS=off` | remember nothing |
| `OOPS_KEEP_DAYS` | days to keep, 30 |
| `OOPS_MAX_FILE_MB` | largest file, 100 |
| `OOPS_IGNORED=off` | skip `.env` and other ignored files |
| `OOPS_HOME` | where the history is, `~/.oops` |

## Use it without Claude

Clone this repository and run the tool inside your project:

```sh
node path/to/oops/cli/oops.mjs list
node path/to/oops/cli/oops.mjs show 4
node path/to/oops/cli/oops.mjs undo 4 --part 2
node path/to/oops/cli/oops.mjs back 4 --file src/menu.ts
node path/to/oops/cli/oops.mjs find -- npm test
node path/to/oops/cli/oops.mjs forget --file .env --yes
```

`forget --file` takes one file out of every remembered step and stops keeping it, for example when it holds a password. `forget --yes` alone deletes the whole history of the project. Your files stay in both cases.

## How it was tested

`npm test` runs sessions with parallel tools, subagents, conflicts and broken history files. It also builds random sessions with a known right answer and compares every file after an undo. In 120 harder sessions, with changes on neighbouring lines and renamed files, 111 undos went through and all were exact. The other 9 stopped without touching a file. `npm run test:claude` starts the installed Claude Code with a stand-in for the model, so the real hooks and tools run without an account.

Not tested yet: Windows, macOS, and long everyday sessions with a real model.

No dependencies, nothing to build, nothing sent anywhere. [MIT license](LICENSE), [security](SECURITY.md). The font is [Andika](ui/andika-OFL.txt).
