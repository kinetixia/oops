---
name: undo
description: Undo one thing and keep the rest, bring back deleted files, see what changed or find the step that broke something. Use for "undo that", "revert the login change", "bring the file back", "what did you change", "it worked before", "cofnij to", "przywróć plik", "co zmieniłeś", "wcześniej działało".
---

oops remembers every step in this project: edits, shell commands, subagents, deleted files and the user's own edits.

## Undo something

1. Call `oops_timeline`. Pass `query` with words from what the user said, in the language of their requests, or `file`. If nothing matches, list without a filter.
2. Match what they mean to step or request numbers. A whole request is usually what people mean by "the login thing". If two readings are equally likely, ask which one, in one short question.
3. Call `oops_undo`. It keeps later work and the user's own edits. No preview is needed for a clear request, because an undo can be undone.
4. If it says a later step is in the way, tell the user which one and what it did. Use `with_later` when that step only builds on the unwanted one. Ask first when it is the user's own edit or something they want to keep.
5. If names are still used elsewhere, open those places and fix or mention them. Then run the project's usual check.
6. Say what is undone and what is not. Never say something was restored if the tool did not list it. Pushes, databases, installs and deployments stay as they are.

Never rebuild old code from memory when a step can be undone.

## Find what broke it

When something worked before and there is a command that shows the problem, run this in the project folder:

```
node "${CLAUDE_PLUGIN_ROOT}/cli/oops.mjs" find -- npm test
```

It tries saved states in a temporary copy, names the step after which the command fails and checks whether undoing only that step helps. Use the narrowest command that shows the problem. Add `--from 12` to start at a step. The command must end with an error when the problem is there. If no such command exists, write a small check outside the project and run that.

Then tell the user which step it was and offer to undo it.

## Show the timeline

Call `oops_open` when the user wants to look or click through it themselves.
