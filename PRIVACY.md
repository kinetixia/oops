# Privacy policy

_Applies to version 0.2.0_

oops is local software. It has no accounts, no telemetry and no update checks, and it makes no network requests.

## What it stores

For each project, in `~/.oops/` on your computer:

- copies of the project's files as they were after each step, including small ignored files such as `.env`,
- the first 240 characters of each request you wrote to Claude,
- the name of the git branch, and which other projects on your computer were edited from this one,
- the name of the tool, a short description or the shell command with recognised secrets removed, and the time.

Commands that touch a secret file are stored without their text. On macOS and Linux only your user account can open the folder. The copies are not encrypted, so anyone who can read your files can read them too.

Your project folder and its own git history are not used for this.

## How long

Steps older than 30 days are dropped, at most once a day when a session starts. Change this with `OOPS_KEEP_DAYS`. To delete everything about one project now, run `node path/to/oops/cli/oops.mjs forget --yes` inside it. To delete everything about all projects, delete `~/.oops/`. Uninstalling the plugin does not delete it.

Removing a secret from your project does not remove it from the remembered steps. Run `node path/to/oops/cli/oops.mjs forget --file .env --yes` for that. It takes the file out of every step, deletes the stored copies and stops keeping new ones. A copy under another file name has to be named too. You can also set `OOPS_IGNORED=off` before you start so that ignored files are never kept.

## What Claude sees

When Claude uses an oops tool, the answer becomes part of your conversation: step numbers, your requests, file names and changed lines. The contents of files that usually hold secrets, such as `.env` and private keys, are never included. Your agreement with Anthropic covers the conversation.

## The timeline page

It runs on your computer at `127.0.0.1` and opens only with the random key in its address. It loads nothing from the internet.

## Contact

kinetixia@proton.me
