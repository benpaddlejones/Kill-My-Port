import * as vscode from 'vscode';
import { classifyUnlinked, commandLabel, findApps, vscodeRootPid } from './ownership';
import { checkApp, type SafetyContext } from './safety';
import { readProcess, scan } from './scanner';
import { stopApp, type StopResult } from './stopper';
import type { App, Snapshot, TerminalRef, Verdict } from './types';

export interface AppEntry {
  app: App;
  /** Whether the safety rules allow a Stop button, and why not. */
  verdict: Verdict;
  terminal?: vscode.Terminal;
  stopping: boolean;
}

/**
 * Reads the extension's settings, applying defaults and lower bounds.
 *
 * @return The current values of the `killMyPort.*` settings.
 */
export function readSettings() {
  const config = vscode.workspace.getConfiguration('killMyPort');
  return {
    refreshSeconds: Math.max(1, config.get<number>('refreshSeconds', 3)),
    gracePeriodSeconds: Math.max(0, config.get<number>('gracePeriodSeconds', 3)),
    confirmBeforeStop: config.get<boolean>('confirmBeforeStop', false),
    protectedPorts: config.get<number[]>('protectedPorts', []).filter((p) => Number.isInteger(p)),
    showOtherListeners: config.get<boolean>('showOtherListeners', false),
  };
}

/**
 * Describes an app for messages, such as `:3000 npm run dev`.
 *
 * @param app The app to describe.
 * @return The ports followed by the command that was typed, or only the ports when the owner is unknown.
 */
export function describe(app: App): string {
  const ports = app.ports.map((p) => `:${p}`).join(', ');
  return app.root ? `${ports} ${commandLabel(app.root)}` : ports;
}

/** Holds the latest scan and turns it into rows for the panel and status bar. */
export class AppsModel implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private entries: AppEntry[] = [];
  private signature = '';
  private inFlight: Promise<void> | undefined;
  private readonly stopping = new Set<string>();
  private readonly terminalIds = new WeakMap<vscode.Terminal, number>();
  private nextTerminalId = 1;

  /**
   * Creates a model with no apps; call `refresh` to fill it.
   *
   * @param log Output channel that receives scan and stop messages.
   */
  constructor(private readonly log: vscode.LogOutputChannel) {}

  /**
   * Rows from the latest scan, in port order.
   *
   * @return Every row, including ones that cannot be stopped.
   */
  get apps(): readonly AppEntry[] {
    return this.entries;
  }

  /**
   * Rows that the safety rules allow to be stopped.
   *
   * @return Rows with a Stop button that are not already stopping.
   */
  get stoppable(): AppEntry[] {
    return this.entries.filter((e) => e.verdict.allowed && !e.stopping);
  }

  /**
   * Rescans /proc and the open terminals. Concurrent calls share one scan.
   *
   * @return A promise that resolves once the scan has finished and listeners have been told.
   */
  refresh(): Promise<void> {
    this.inFlight ??= this.doRefresh().finally(() => (this.inFlight = undefined));
    return this.inFlight;
  }

  /**
   * Scans, rebuilds the rows and notifies listeners if they changed. Scan errors are logged, not thrown.
   *
   * @return A promise that resolves when the rows are up to date.
   */
  private async doRefresh(): Promise<void> {
    try {
      const [snapshot, terminals] = await Promise.all([scan(), this.terminals()]);
      const ctx = this.context(snapshot, terminals.refs);
      const showOther = readSettings().showOtherListeners;
      const vscodeRoot = vscodeRootPid(snapshot, process.pid);
      const uid = process.getuid?.() ?? -1;
      const apps = findApps(snapshot, terminals.refs).filter(
        (app) => app.linked || showOther || classifyUnlinked(app, snapshot, vscodeRoot, uid) === 'leftover',
      );
      this.entries = apps.map((app) => ({
        app,
        verdict: app.root && app.linked ? checkApp(app.root, ctx) : { allowed: false, reason: 'not started from a terminal in this window' },
        terminal: app.terminal ? terminals.byId.get(app.terminal.id) : undefined,
        stopping: this.stopping.has(app.key),
      }));
      this.fireIfChanged();
    } catch (err) {
      this.log.error('Scan failed', err as Error);
    }
  }

  /**
   * Fires the change event only when the visible rows differ from the last notification.
   */
  private fireIfChanged(): void {
    const signature = JSON.stringify(
      this.entries.map((e) => [e.app.key, e.app.ports, e.app.terminal?.name, e.verdict, e.stopping]),
    );
    if (signature !== this.signature) {
      this.signature = signature;
      this.changeEmitter.fire();
    }
  }

  /**
   * Reads the process ID of every open terminal.
   *
   * @return References for the terminals whose process has started, and a lookup from reference ID to terminal.
   */
  private async terminals(): Promise<{ refs: TerminalRef[]; byId: Map<number, vscode.Terminal> }> {
    const list = vscode.window.terminals;
    const pids = await Promise.all(list.map((t) => Promise.resolve(t.processId).catch(() => undefined)));
    const refs: TerminalRef[] = [];
    const byId = new Map<number, vscode.Terminal>();
    list.forEach((terminal, i) => {
      const pid = pids[i];
      if (!pid) {
        return;
      }
      let id = this.terminalIds.get(terminal);
      if (id === undefined) {
        id = this.nextTerminalId++;
        this.terminalIds.set(terminal, id);
      }
      refs.push({ id, name: terminal.name, pid });
      byId.set(id, terminal);
    });
    return { refs, byId };
  }

  /**
   * Builds the safety context for a snapshot of the system.
   *
   * @param snapshot The processes and listeners to check against.
   * @param terminals The terminals open in this window.
   * @return The context the safety rules need.
   */
  private context(snapshot: Snapshot, terminals: TerminalRef[]): SafetyContext {
    return {
      snapshot,
      terminals,
      selfPid: process.pid,
      uid: process.getuid?.() ?? -1,
      protectedPorts: readSettings().protectedPorts,
    };
  }

  /**
   * Stops one app and everything below it. Never throws; the result says what happened.
   *
   * @param entry The row to stop.
   * @return What was signalled, what survived, and why the stop was refused, if it was.
   */
  async stop(entry: AppEntry): Promise<StopResult> {
    const { app } = entry;
    if (!app.root) {
      return { ok: false, terminated: [], forced: [], survivors: [], portsStillInUse: app.ports, refusedReason: 'owner not visible' };
    }
    this.stopping.add(app.key);
    entry.stopping = true;
    this.fireIfChanged();
    try {
      // Terminals can change between the scan and the click, so read them again.
      const terminals = await this.terminals();
      const result = await stopApp(app.root, app.ports, {
        /**
         * Scans /proc.
         *
         * @return A fresh snapshot of processes and listeners.
         */
        scan: () => scan(),
        /**
         * Reads one process.
         *
         * @param pid The process ID to read.
         * @return The process, or undefined when it has exited.
         */
        readProcess: (pid) => readProcess(pid),
        /**
         * Builds the safety context for a snapshot.
         *
         * @param snapshot The snapshot to check against.
         * @return The context for the safety rules, using terminals read just before the stop.
         */
        context: (snapshot) => this.context(snapshot, terminals.refs),
        /**
         * Sends a signal to a process.
         *
         * @param pid The process to signal.
         * @param signal The signal to send.
         */
        kill: (pid, signal) => {
          process.kill(pid, signal);
        },
        /**
         * Waits for a time.
         *
         * @param ms Milliseconds to wait.
         * @return A promise that resolves after the wait.
         */
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        gracePeriodMs: readSettings().gracePeriodSeconds * 1000,
        /**
         * Writes a line to the output channel.
         *
         * @param message The text to log.
         */
        log: (message) => {
          this.log.info(message);
        },
      });
      this.log.info(`Stop ${describe(app)}: ${JSON.stringify(result)}`);
      return result;
    } catch (err) {
      this.log.error(`Stop ${describe(app)} failed`, err as Error);
      return { ok: false, terminated: [], forced: [], survivors: [], portsStillInUse: app.ports, refusedReason: (err as Error).message };
    } finally {
      this.stopping.delete(app.key);
      await this.refresh();
    }
  }

  /**
   * Releases the change event emitter.
   */
  dispose(): void {
    this.changeEmitter.dispose();
  }
}
