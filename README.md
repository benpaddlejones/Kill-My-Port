# Kill My Port

See the apps you started from a VS Code terminal, the port each one is using, and stop any of them in one click, without closing the terminal or your codespace.

Built for GitHub Codespaces. Also works in dev containers, WSL and Remote SSH, on Linux.

## Install

- **From a file:** download `kill-my-port-<version>.vsix`, then in VS Code open the Extensions view, choose **…** → **Install from VSIX…**, and pick the file.
- **In a codespace for every session:** add the extension ID `benpaddlejones.kill-my-port` to `customizations.vscode.extensions` in your `devcontainer.json` once it is on the Marketplace.

The extension installs into the codespace or container, where your apps run. Open the **Kill My Port** icon in the activity bar to see the panel.

## Features

The **Running Apps** panel in the activity bar shows one row per app:

```
:3000  npm run dev  (terminal: bash)
```

- **Stop** (the square button on a row) stops the app and everything it started, such as the `node` process under `npm run dev`. The terminal stays open.
- **Right-click** a row for **Open in Browser**, **Show Terminal** and **Copy Port**. In Codespaces, Open in Browser uses the forwarded URL.
- **Kill My Port: Stop App on Port…** in the Command Palette lists your apps; pick one and press Enter.
- **Kill My Port: Stop All My Apps** asks for confirmation, naming each app.
- The status bar shows how many apps are running; click it to open the panel.

If one command opens several ports (for example with `concurrently`), they appear on one row and all of them stop together.

## Why it will not stop your codespace

The usual fix for “port already in use”, `lsof -ti:3000 | xargs kill -9`, also matches processes *connected* to the port. When VS Code is forwarding that port, one of them is the VS Code server, and killing it disconnects your codespace.

Kill My Port only shows a Stop button when it can prove the app came from one of your terminals:

1. The app’s parent processes must lead to a terminal open in this VS Code window.
2. The terminal’s shell is never stopped, only the processes below it.
3. VS Code itself, every process above it, and process 1 are always refused.
4. Only processes *listening* on a port count, not ones connected to it.
5. Every process ID and start time is checked again just before each signal, because Linux reuses process IDs.
6. Only your own processes can be stopped; it never uses `sudo`.

Your own apps that it cannot trace to an open terminal, for example because the terminal was closed or they run in tmux, are listed under **Not linked to a terminal**, without a Stop button. Ports used by VS Code itself, other extensions, the system, containers and other users are hidden; turn on `killMyPort.showOtherListeners` to list them too.

Stopping sends `SIGTERM`, waits for the grace period, then sends `SIGKILL` to anything left.

## Commands

| Command | Where | What it does |
| --- | --- | --- |
| Kill My Port: Stop App on Port… | Command Palette | Pick an app from a list and stop it |
| Kill My Port: Stop All My Apps | Command Palette, panel title bar | Stop every app from your terminals, after confirming |
| Kill My Port: Refresh | Command Palette, panel title bar | Scan again now |
| Kill My Port: Show Running Apps | Status bar | Open the panel |
| Stop | Panel row | Stop that app |
| Open in Browser, Show Terminal, Copy Port | Right-click a row | As named |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `killMyPort.refreshSeconds` | `3` | How often the panel updates while visible |
| `killMyPort.gracePeriodSeconds` | `3` | Wait before forcing an app to stop |
| `killMyPort.confirmBeforeStop` | `false` | Ask before stopping a single app |
| `killMyPort.protectedPorts` | `[]` | Ports that never get a Stop button |
| `killMyPort.showOtherListeners` | `false` | Also list ports used by VS Code, the system, containers and other users |

## Requirements

Linux only: it reads `/proc` directly, so `lsof` and `ss` are not needed. The extension runs where your code runs (the codespace or container), not on your local computer. It does not work in browser-only VS Code (github.dev), which has no terminals.

## Known limitations

- Windows and macOS are not supported.
- Docker containers cannot be stopped from the panel.
- Apps whose terminal has been closed cannot be stopped from the panel.

## Privacy and security

Kill My Port collects no telemetry and makes no network requests. It only reads `/proc` and sends signals to the processes you choose to stop. It never starts programs, has no runtime dependencies, and ignores settings from a repository's `.vscode/settings.json`. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Feedback and issues

Report bugs or suggest features on [GitHub Issues](https://github.com/benpaddlejones/Kill-My-Port/issues). If Kill My Port ever stops something it should not have, such as VS Code, a terminal or another user's process, please report it as a bug: that is the most important kind to fix.

## Development

```sh
npm install
npm test          # unit tests for the safety logic, using saved /proc samples
npm run compile   # type-check, lint and bundle
npm run package   # build kill-my-port-<version>.vsix
```

Every function needs a doc comment in [Google's TypeScript style](https://google.github.io/styleguide/tsguide.html#jsdoc): a description, then `@param name Description.` for each parameter and `@return Description.` when it returns a value, with no types because TypeScript has them. `npm run lint` enforces this.

Press <kbd>F5</kbd> to open an Extension Development Host. The safety logic lives in `src/scanner.ts`, `src/ownership.ts`, `src/safety.ts` and `src/stopper.ts`, which do not import `vscode` and are tested with Node's built-in test runner.

To release: update `version` in `package.json` and `CHANGELOG.md`, run `npm run package`, then upload the `.vsix` at [marketplace.visualstudio.com/manage/publishers/benpaddlejones](https://marketplace.visualstudio.com/manage/publishers/benpaddlejones). CI also builds the `.vsix` on every push to `main`; download it from the run's artifacts.

## License

[MIT](LICENSE)
