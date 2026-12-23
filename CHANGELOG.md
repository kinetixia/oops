# Changelog

## 0.2.0

New:

- Undo one part of a step or one file of it. `oops_show` numbers the parts, and the timeline page has a button for each.
- Go back to an earlier moment, for one file or the whole project. It stops before taking back your own edits.
- See everything a request changed as one list.
- A change is found again after its file was moved or renamed, and a rename can be undone without losing later edits.
- Changes on neighbouring lines no longer block each other.
- Steps remember their git branch. Switching branches is no longer listed as your own edit.
- Edits in another git project are remembered there and can be undone from the same session.
- `forget --file` takes one file, such as one with a password, out of the whole history.
- In a file changed many times, only the steps that touched the same lines are named as being in the way.

Fixed:

- In a project opened through a link, Claude's edits were listed as the user's. On macOS this includes everything under `/tmp`.
- Undoing the first of two renames left the file in both places.
- The page could act on the previous step for a moment after another one was chosen.
- Files held open by another program on Windows are tried again for a moment.

Saving a step is a little faster, because one git call fewer is needed.

## 0.1.0

First version.

- Remembers every change in the project: edits, shell commands, subagents, deleted files and your own edits.
- Undoes chosen steps or whole requests and keeps later work. Checks the files afterwards and says what it could not restore.
- Finds the step after which a command started to fail.
- A timeline page in English and Polish.
- Tested on Linux only.
