---
name: undo
description: Undo one thing or a part of it and keep the rest, go back to an earlier version, bring back deleted files, see what changed or find the step that broke something. Use for "undo that", "revert the login change", "bring the file back", "what did you change", "like it was before the shop", "it worked before", "cofnij to", "przywróć plik", "co zmieniłeś", "wcześniej działało".
---

oops remembers every step in this project: edits, shell commands, subagents, deleted files and the user's own edits.

A change of the Linux system itself (packages, services, files in /etc) is not in here. If the last thing done was `stunttux apply` and the user says "undo it", they mean that change: use `stunttux undo`, not oops.

## Undo something

1. Call `oops_timeline`. Pass `query` with words from what the user said, in the language of their requests, or `file`. If nothing matches, list without a filter.
2. If they want to keep some of a step ("keep the colours, drop the animation"), call `oops_show` with that step. Its parts are numbered. Pass `parts` to `oops_undo`, with the one file in `files` when the step changed several.
3. Match what they mean to step or request numbers. A whole request is usually what people mean by "the login thing". If two readings are equally likely, ask which one, in one short question.
4. Call `oops_undo`. It keeps later work and the user's own edits. No preview is needed for a clear request, because an undo can be undone.
5. If it says a later step is in the way, tell the user which one and what it did. Use `with_later` when that step only builds on the unwanted one. Ask first when it is the user's own edit or something they want to keep.
6. If names are still used elsewhere, open those places and fix or mention them. Then run the project's usual check.
7. Say what is undone and what is not. Never say something was restored if the tool did not list it. Pushes, databases, installs and deployments stay as they are.

Never rebuild old code from memory when a step can be undone.

## Go back to an earlier version

For "make this file like it was before X", call `oops_restore` with `before` set to the first step of X, and `files` when they mean certain files. Everything later in those files goes away, so use `oops_undo` when they want to keep later work. If it stops because of the user's own edits, ask before using `with_own`.

## Say what changed

Call `oops_show` with `request` for one request or `since` for a longer stretch. Sum it up in plain words, by what it means for the user, not file by file.

## Other cases

- The timeline may name other projects that were changed from here. Pass one as `project` to look at its steps or undo them.
- If a step was made on another git branch, say so. Its changes may not be in the files right now.
- To take a file with a password out of the history, ask the user, then run `node "${CLAUDE_PLUGIN_ROOT}/cli/oops.mjs" forget --file .env --yes` in the project folder. This can't be undone. Remind them that a leaked password has to be changed too.

## Find what broke it

When something worked before and there is a command that shows the problem, run this in the project folder:

```
node "${CLAUDE_PLUGIN_ROOT}/cli/oops.mjs" find -- npm test
```

It tries saved states in a temporary copy, names the step after which the command fails and checks whether undoing only that step helps. Use the narrowest command that shows the problem. Add `--from 12` to start at a step. The command must end with an error when the problem is there. If no such command exists, write a small check outside the project and run that.

Then tell the user which step it was and offer to undo it.

## Show the timeline

Call `oops_open` when the user wants to look or click through it themselves.
