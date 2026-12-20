# Kill My Port: VS Code extension overview

Dec 20, 2026 · @Ben

Kill My Port lists the apps you started from a VS Code terminal, shows the port each one is using, and stops any of them in one click. It is built for GitHub Codespaces first, and it only stops apps it can trace back to one of your terminals.

## What version 1 does

A **Running Apps** panel in the sidebar shows one row per app, such as `:3000  npm run dev  (terminal: bash)`.

- **Stop** button on each row, which stops the app and leaves the terminal open
- **Open in browser**, **Show terminal** and **Copy port** on right-click
- **Stop app on port…** in the Command Palette: pick from a list, press Enter
- **Stop all my apps**, with a confirmation that names each one
- Status bar count, such as `3 apps`, that opens the panel
- Refresh every few seconds while the panel is visible, plus a manual refresh

Left out of version 1: Windows and macOS support, stopping Docker containers, starting or restarting apps, and browser-only VS Code (github.dev), which has no terminal or processes.

## Safety rules: never kill the codespace

The rule is an allowlist: if the extension cannot prove an app came from your terminal, it shows no Stop button. A blocklist of known codespace processes would break whenever GitHub or Microsoft renamed one.

1. **Must come from a terminal.** The app’s chain of parent processes must lead to a terminal open in this VS Code window.
2. **Never stop the shell.** Only processes below the terminal’s shell are stopped, so the terminal survives.
3. **Never stop our own ancestors.** The extension’s own process, every parent above it and process 1 are always refused. The VS Code server is in that chain.
4. **Only listeners count.** An app must be listening on the port, not just connected to it.
5. **Check again at the last moment.** Before every signal, re-read the process ID and start time, because Linux reuses IDs.
6. **No sudo.** Only processes owned by the current user can be stopped.

Rule 4 matters most in Codespaces. The common command `lsof -ti:3000 | xargs kill -9` can also return processes *connected* to port 3000. When VS Code is forwarding that port, one of those can be the VS Code server, and killing it drops your connection.

## How it works

Everything is read from Linux’s `/proc` folder, so it does not depend on `lsof` or `ss` being installed in the codespace.

### Finding apps

1. Read `/proc/net/tcp` and `/proc/net/tcp6`; keep rows in state `0A` (listening). Each gives a port and a socket inode.
2. Match each inode to a process through the links in `/proc/<pid>/fd`.
3. Read `/proc/<pid>/stat` for the parent ID and start time, and `/proc/<pid>/cmdline` for the command.
4. Get each terminal’s shell ID from `vscode.window.terminals` and `terminal.processId`.
5. Walk up the parents from the listener. If the walk reaches a terminal’s shell, the app is stoppable.

The process directly below the shell is the **app root**. For `npm run dev`, the listener is often a `node` process two or three levels down, but the root is `npm`, so the row is labelled with the command you typed.

### Stopping an app

1. Run all six safety rules on the app root.
2. Collect the root and every process below it. Stopping only the listener lets tools like nodemon start it again.
3. Send `SIGTERM` to all of them, and wait up to 3 seconds.
4. If any remain, re-check them and send `SIGKILL`.
5. Confirm the port is free, then refresh the list and report the result.

### Cases to handle

| Case | Behaviour |
| --- | --- |
| One command runs several ports (`concurrently`) | Group the ports on one row; say that all will stop |
| App started by a VS Code task | The terminal’s process may be the app itself, with no shell; allow it to be stopped |
| App left behind after its terminal closed, or run in tmux | List under **Not linked to a terminal**, with no Stop button |
| Docker container port | List as not linked; no Stop button |
| App owned by root | List if visible; no Stop button |

## Project setup

TypeScript, bundled with esbuild, with no runtime dependencies. The safety logic stays in plain functions with no VS Code imports, so it can be tested without opening an editor.

```
src/
  extension.ts      start-up, commands, refresh timer
  scanner.ts        reads /proc, returns listeners and the process table
  ownership.ts      matches listeners to terminals, finds the app root
  safety.ts         the six rules; returns allow or refuse with a reason
  stopper.ts        SIGTERM, wait, SIGKILL, confirm port is free
  appsView.ts       sidebar panel
  statusBar.ts      app count
test/
  fixtures/         saved /proc samples
```

The key manifest setting is `extensionKind`. `workspace` makes the extension run inside the codespace, where the apps are, instead of on your own computer.

```json
{
  "name": "kill-my-port",
  "displayName": "Kill My Port",
  "main": "./dist/extension.js",
  "extensionKind": ["workspace"],
  "activationEvents": ["onStartupFinished"],
  "contributes": {
    "commands": [
      { "command": "killMyPort.refresh", "title": "Refresh", "category": "Kill My Port" },
      { "command": "killMyPort.stopApp", "title": "Stop App on Port…", "category": "Kill My Port" },
      { "command": "killMyPort.stopAll", "title": "Stop All My Apps", "category": "Kill My Port" }
    ]
  }
}
```

| Setting | Default | Purpose |
| --- | --- | --- |
| `killMyPort.refreshSeconds` | 3 | How often the visible panel updates |
| `killMyPort.gracePeriodSeconds` | 3 | Wait before forcing an app to stop |
| `killMyPort.confirmBeforeStop` | false | Ask before stopping a single app |
| `killMyPort.protectedPorts` | empty | Ports that never get a Stop button |

## Build order

Build the list first and the Stop button last, so nothing can be killed until the safety rules are tested.

1. **Read-only list.** Scanner and sidebar panel. Done when `npm run dev` and `python -m http.server 8000` both appear with the right port and terminal.
2. **Safety rules.** Ownership and safety logic, with tests. Done when every process from the VS Code server is refused.
3. **Stop button.** Done when the tests below pass in a real codespace.
4. **Finish.** Status bar, Command Palette picker, settings, icon and README.
5. **Release.** Package with `vsce package`, install the `.vsix` in a codespace, use it for a week, then publish.

### Tests in a real codespace

- [ ] Stop a Node app: port is free, terminal still open, codespace still connected
- [ ] Stop an app while its forwarded port is open in a browser tab: codespace still connected
- [ ] Stop a nodemon app: it does not come back
- [ ] Stop a Python or Flask app running with auto-reload: both processes end
- [ ] Stop an app that ignores `SIGTERM`: it ends after the grace period
- [ ] Run two apps in two terminals and stop one: the other keeps running
- [ ] Ask the safety check to stop the VS Code server, process 1 and the shell: all refused
- [ ] Reload the VS Code window: running apps still appear and can be stopped

## Open questions

- **Name:** an unrelated npm command-line tool is already called kill-my-port. Is sharing the name acceptable if this is published? Search the Marketplace directly first.
- **Audience:** is this for your own use, for students, or public? A private `.vsix` file skips the Marketplace account and listing.
- **Leftover apps:** should version 2 allow stopping apps whose terminal has closed, after a confirmation? They are a common cause of “port already in use”, but harder to prove safe.
