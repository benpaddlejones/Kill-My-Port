# Security policy

Kill My Port sends signals to processes, so security reports are taken seriously.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub private vulnerability reporting](https://github.com/benpaddlejones/Kill-My-Port/security/advisories/new).

Include what you did, what happened, and the version. You should get a reply within a week.

The most serious kind of bug is one that makes Kill My Port stop something it should not: VS Code, a terminal's shell, process 1, or another user's process.

## Supported versions

Only the latest release gets fixes.

## What the extension does and does not do

- It makes no network requests and collects no telemetry.
- It never starts programs or runs a shell. It only reads `/proc` and sends signals with `process.kill`.
- It runs only on Linux, inside the codespace or container where your apps run.
- It only stops processes that it can trace to a terminal in the current VS Code window, that belong to your user, and that are not VS Code or its parents. See "Why it will not stop your codespace" in the [README](README.md).
- Its settings can only be set in your user or machine settings. A repository's `.vscode/settings.json` cannot change them.
- It has no runtime dependencies.

## How the repository is checked

Every push runs type-checking, linting, the tests, `npm audit` on shipped dependencies and a signature check on installed packages. CodeQL scans the code weekly and on every change. Dependabot proposes updates to tools and GitHub Actions, which are pinned to exact commits. Lint rules fail the build if source code imports `child_process`, `net`, `http` or `https`, or uses `eval`.
