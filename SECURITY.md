# Security

## Reporting a problem

Email kinetixia@proton.me with steps to reproduce. Please don't open a public issue for security problems.

## What was considered

| Risk | What oops does |
| --- | --- |
| Secrets in the history | The folder is private to your user. Contents of secret files are never shown, and recognised secrets are removed from commands. Unusual secrets in ordinary files can still appear in a shown change |
| A website reaching the timeline page | It listens on `127.0.0.1` only, checks the `Host` and `Origin` headers and needs a random key that stays in the browser |
| Harmful file names or contents on the page | Everything is inserted as text, and the page runs no scripts but its own |
| Git settings of the project or user | Git runs with its own configuration. Hooks, filters and aliases from the project or your account are not used |
| Links that lead outside the project | An undo checks the real path first and leaves such files alone |
| A file changing during an undo | Files are compared with the plan just before writing. If one step fails, the files already written are put back |
| Tools reaching other projects | Claude can only name a project that was edited from the current one |
| Two sessions at once | One lock per project, and a lock left by a crashed process is taken over |

`find` runs the command you or Claude give it, with your permissions. It works in a copy, but ignored folders such as `node_modules` are linked from the project, and the command can reach the network. Use it with commands you would run anyway.

oops has no dependencies.
