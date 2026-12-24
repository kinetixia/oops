# Changelog

## 0.4.0

Made for browser games with big models and maps. Tried in Claude Code on a three.js game with cobblecat, kimpact, ferret, ruckus, playermind, rocore and stunttux installed.

- Files up to 100 MB are remembered, before 25 MB. The main file of a city map was too large until now, so an undo put back only half of the map. A rebuilt map of 40 MB adds about 13 MB to the history.
- A large file that was in your project before is taken in quietly. It is never shown as made by a step, so no undo deletes it.
- If a file is too large to be put back, the undo says so.
- After an undo, oops also names code that still loads a removed folder, model or map, such as `import './kimpact/index.js'` or `'/map/Street.glb'`.
- That search no longer opens models and pictures. Undoing an installed folder next to a city map takes about 1 second, before about 6.

## 0.3.0

Works better next to other plugins. Tried in Claude Code together with playermind, rocore, stunttux and streetsmith.

- Working files of other tools are no longer listed as steps, and undoing a request leaves them alone. This covers every folder that hides itself with a `.gitignore` of a single `*`, such as `.playermind`, `.rocore`, `.streetsmith` or `.pytest_cache`. A file there that Claude edits directly is still remembered. Older histories are cleaned once, in the background.
- Such folders no longer use up the limit of 200 ignored files. Before, a busy one could stop `.env` from being remembered.
- After a command was refused, by you or by another plugin, the next step was marked "not certain who changed it". Fixed.
- A command that stunttux ran in its copy of the system is no longer reported as an installation on your computer. "Undo it" after a stunttux change goes to stunttux.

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
