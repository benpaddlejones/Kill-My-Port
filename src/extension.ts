import * as vscode from 'vscode';
import { describe, readSettings, type AppEntry, AppsModel } from './appsModel';
import { AppsTreeProvider, type Node } from './appsView';
import { commandLabel } from './ownership';
import { AppsStatusBar } from './statusBar';
import type { StopResult } from './stopper';

const VIEW_ID = 'killMyPort.apps';
/** While the panel is hidden, refresh this many times less often (the status bar still needs a count). */
const HIDDEN_SLOWDOWN = 5;

/**
 * Starts the extension: registers the panel, commands and status bar, and begins refreshing.
 *
 * @param context The extension context; everything created here is disposed with it.
 */
export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Kill My Port', { log: true });
  context.subscriptions.push(log);

  const supported = process.platform === 'linux';
  void vscode.commands.executeCommand('setContext', 'killMyPort.supported', supported);

  const model = new AppsModel(log);
  const tree = new AppsTreeProvider(model);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree });
  const statusBar = new AppsStatusBar(model);
  context.subscriptions.push(model, tree, view, statusBar);

  context.subscriptions.push(
    model.onDidChange(() => {
      const stoppable = model.stoppable.length;
      void vscode.commands.executeCommand('setContext', 'killMyPort.hasStoppableApps', stoppable > 0);
      const linked = model.apps.filter((e) => e.app.linked).length;
      view.badge = linked > 0 ? { value: linked, tooltip: `${linked} running ${linked === 1 ? 'app' : 'apps'}` } : undefined;
    }),
  );

  /**
   * Tells the user that this platform is not supported.
   *
   * @return A promise that resolves when the message is dismissed.
   */
  const unsupported = () => vscode.window.showWarningMessage('Kill My Port works on Linux only, such as in GitHub Codespaces or a dev container.');
  /**
   * Registers a command, or a warning in its place on unsupported platforms.
   *
   * @param id The command ID from package.json.
   * @param handler The function to run when the command is used.
   */
  const register = (id: string, handler: (...args: never[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, supported ? handler : unsupported));
  };

  register('killMyPort.refresh', () => model.refresh());
  register('killMyPort.showPanel', () => vscode.commands.executeCommand(`${VIEW_ID}.focus`));
  register('killMyPort.stop', (node?: Node) => (node?.kind === 'app' ? stopOne(node.entry) : pickAndStop()));
  register('killMyPort.stopApp', () => pickAndStop());
  register('killMyPort.stopAll', () => stopAll());
  register('killMyPort.openInBrowser', async (node?: Node) => {
    const port = await pickPort(node);
    if (port !== undefined) {
      // asExternalUri maps localhost to the forwarded URL in Codespaces and remote windows.
      const uri = await vscode.env.asExternalUri(vscode.Uri.parse(`http://localhost:${port}`));
      await vscode.env.openExternal(uri);
    }
  });
  register('killMyPort.showTerminal', (node?: Node) => {
    if (node?.kind === 'app') {
      node.entry.terminal?.show();
    }
  });
  register('killMyPort.copyPort', async (node?: Node) => {
    const port = await pickPort(node);
    if (port !== undefined) {
      await vscode.env.clipboard.writeText(String(port));
      vscode.window.setStatusBarMessage(`Copied port ${port}`, 2000);
    }
  });

  if (!supported) {
    log.warn(`Unsupported platform: ${process.platform}`);
    return;
  }

  // --- Refresh loop: fast while the panel is visible, slow otherwise. ---
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Schedules the next refresh, sooner while the panel is visible.
   */
  const schedule = () => {
    clearTimeout(timer);
    const seconds = readSettings().refreshSeconds * (view.visible ? 1 : HIDDEN_SLOWDOWN);
    timer = setTimeout(() => void model.refresh().finally(schedule), seconds * 1000);
  };
  /**
   * Refreshes immediately and schedules the one after it.
   */
  const refreshNow = () => {
    void model.refresh().finally(schedule);
  };

  context.subscriptions.push(
    {
      /**
       * Cancels the pending refresh.
       */
      dispose: () => {
        clearTimeout(timer);
      },
    },
    view.onDidChangeVisibility((e) => (e.visible ? refreshNow() : schedule())),
    vscode.window.onDidOpenTerminal(refreshNow),
    vscode.window.onDidCloseTerminal(refreshNow),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('killMyPort')) {
        refreshNow();
      }
    }),
  );
  refreshNow();

  // --- Command helpers ---

  /**
   * Stops one app, asking first when the setting says so or the app uses several ports.
   *
   * @param entry The app to stop.
   * @return A promise that resolves when the app has been stopped, refused or left alone.
   */
  async function stopOne(entry: AppEntry): Promise<void> {
    if (!entry.verdict.allowed) {
      void vscode.window.showWarningMessage(`Kill My Port will not stop ${describe(entry.app)}: ${entry.verdict.reason}.`);
      return;
    }
    if (readSettings().confirmBeforeStop || entry.app.ports.length > 1) {
      const detail =
        entry.app.ports.length > 1
          ? `This app is using ${entry.app.ports.length} ports; all of them will stop.`
          : undefined;
      const choice = await vscode.window.showWarningMessage(`Stop ${describe(entry.app)}?`, { modal: true, detail }, 'Stop');
      if (choice !== 'Stop') {
        return;
      }
    }
    const result = await vscode.window.withProgress(
      { location: { viewId: VIEW_ID }, title: `Stopping ${describe(entry.app)}` },
      () => model.stop(entry),
    );
    report([{ entry, result }]);
  }

  /**
   * Lets the user pick an app from a list and stops it.
   *
   * @return A promise that resolves when the picker is closed or the app has been stopped.
   */
  async function pickAndStop(): Promise<void> {
    await model.refresh();
    const items = model.stoppable.map((entry) => ({
      label: entry.app.ports.map((p) => `:${p}`).join(' '),
      description: entry.app.root ? commandLabel(entry.app.root) : '',
      detail: entry.app.terminal ? `terminal: ${entry.app.terminal.name}` : undefined,
      entry,
    }));
    if (items.length === 0) {
      void vscode.window.showInformationMessage('No apps from your terminals are listening on a port.');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Stop App on Port',
      placeHolder: 'Pick an app to stop',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (picked) {
      await stopOne(picked.entry);
    }
  }

  /**
   * Stops every stoppable app after a confirmation that names each one.
   *
   * @return A promise that resolves when the apps have been stopped or the user declined.
   */
  async function stopAll(): Promise<void> {
    await model.refresh();
    const entries = model.stoppable;
    if (entries.length === 0) {
      void vscode.window.showInformationMessage('No apps from your terminals are listening on a port.');
      return;
    }
    const detail = entries.map((e) => `${describe(e.app)}${e.app.terminal ? `  (terminal: ${e.app.terminal.name})` : ''}`).join('\n');
    const label = entries.length === 1 ? 'Stop 1 app?' : `Stop all ${entries.length} apps?`;
    const choice = await vscode.window.showWarningMessage(label, { modal: true, detail }, 'Stop All');
    if (choice !== 'Stop All') {
      return;
    }
    const results = await vscode.window.withProgress(
      { location: { viewId: VIEW_ID }, title: 'Stopping all apps' },
      () => Promise.all(entries.map(async (entry) => ({ entry, result: await model.stop(entry) }))),
    );
    report(results);
  }

  /**
   * Finds the port a menu command should act on, asking when an app has several.
   *
   * @param node The row the command was used on.
   * @return The port, or undefined when there is none or the user cancelled.
   */
  async function pickPort(node?: Node): Promise<number | undefined> {
    if (node?.kind !== 'app') {
      return undefined;
    }
    const ports = node.entry.app.ports;
    if (ports.length <= 1) {
      return ports[0];
    }
    const picked = await vscode.window.showQuickPick(
      ports.map((p) => ({ label: `:${p}`, port: p })),
      { placeHolder: 'This app uses several ports. Pick one.' },
    );
    return picked?.port;
  }

  /**
   * Tells the user how each stop went, with a link to the log for failures.
   *
   * @param results Each app with what happened when it was stopped.
   */
  function report(results: { entry: AppEntry; result: StopResult }[]): void {
    const failures = results.filter((r) => !r.result.ok);
    if (failures.length === 0) {
      const ports = results.flatMap((r) => r.entry.app.ports);
      const msg =
        results.length === 1
          ? `Stopped ${describe(results[0].entry.app)}. ${ports.length === 1 ? `Port ${ports[0]} is` : `Ports ${ports.join(', ')} are`} free.`
          : `Stopped ${results.length} apps. Ports ${ports.join(', ')} are free.`;
      void vscode.window.showInformationMessage(msg);
      return;
    }
    for (const { entry, result } of failures) {
      let why: string;
      if (result.refusedReason) {
        why = `refused: ${result.refusedReason}`;
      } else if (result.survivors.length > 0) {
        why = `process ${result.survivors.join(', ')} did not stop`;
      } else {
        why = `port ${result.portsStillInUse.join(', ')} is still in use, possibly by another app`;
      }
      void vscode.window.showWarningMessage(`Could not fully stop ${describe(entry.app)}: ${why}.`, 'Show Log').then((choice) => {
        if (choice === 'Show Log') {
          log.show();
        }
      });
    }
  }
}

/**
 * Called when the extension shuts down. Everything is disposed through `context.subscriptions`.
 */
export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
