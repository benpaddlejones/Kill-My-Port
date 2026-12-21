# Changelog

All notable changes to Kill My Port are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-21

### Security

- Tooltips escape command lines and terminal names from running programs. A backtick in a command line could previously end the code block early.
- All settings apply only from your user or machine settings, so a repository's `.vscode/settings.json` can no longer change them (for example, clear `killMyPort.protectedPorts`).
- Untrusted workspaces are marked as limited support.

### Changed

- Every function has a Google-style doc comment, enforced by lint.
- Lint fails the build if the code starts programs or uses the network.
- CI runs `npm audit` and a package signature check, CodeQL scans the code, and GitHub Actions are pinned to exact commits. Added SECURITY.md.

## [1.0.0] - 2026-12-20

### Added

- **Running Apps** panel listing the apps started from your terminals and the ports they use.
- **Stop** button that stops an app and everything it started, leaving the terminal open.
- **Open in Browser**, **Show Terminal** and **Copy Port** on right-click. Open in Browser uses the forwarded URL in Codespaces.
- **Stop App on Port…** and **Stop All My Apps** commands. Stop All asks for confirmation and names each app.
- Status bar count of running apps, and a count badge on the activity bar icon.
- **Not linked to a terminal** group for your own apps that cannot be traced to an open terminal; these have no Stop button. Ports used by VS Code, the system, containers and other users are hidden unless `killMyPort.showOtherListeners` is on.
- Six safety rules that refuse to stop VS Code, terminal shells, process 1, other users' processes and reused process IDs.
- Security: tooltips escape text from running programs; settings apply only from user and machine settings, never from a repository; lint fails the build if the code starts programs or uses the network.
- Settings: `killMyPort.refreshSeconds`, `killMyPort.gracePeriodSeconds`, `killMyPort.confirmBeforeStop`, `killMyPort.protectedPorts`, `killMyPort.showOtherListeners`.

[Unreleased]: https://github.com/benpaddlejones/Kill-My-Port/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/benpaddlejones/Kill-My-Port/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/benpaddlejones/Kill-My-Port/releases/tag/v1.0.0
