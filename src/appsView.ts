import * as vscode from 'vscode';
import type { AppEntry, AppsModel } from './appsModel';
import { commandLabel } from './ownership';
import { sanitizeForCodeBlock } from './text';

export type Node = { kind: 'app'; entry: AppEntry } | { kind: 'unlinked'; entries: AppEntry[] };

/** Tree data for the Running Apps panel. */
export class AppsTreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  /**
   * Creates the provider and refreshes the tree whenever the model changes.
   *
   * @param model The model that holds the running apps.
   */
  constructor(private readonly model: AppsModel) {
    this.subscription = model.onDidChange(() => this.changeEmitter.fire(undefined));
  }

  /**
   * Returns the rows under a node, or the top-level rows when no node is given.
   *
   * @param element The parent node, or undefined for the root.
   * @return The child nodes; empty when there is nothing to show, so the welcome view appears.
   */
  getChildren(element?: Node): Node[] {
    if (element?.kind === 'unlinked') {
      return element.entries.map((entry) => ({ kind: 'app', entry }));
    }
    if (element) {
      return [];
    }
    const linked = this.model.apps.filter((e) => e.app.linked);
    const unlinked = this.model.apps.filter((e) => !e.app.linked);
    const nodes: Node[] = linked.map((entry) => ({ kind: 'app', entry }));
    // With nothing at all to show, return [] so the welcome view appears.
    if (unlinked.length > 0) {
      nodes.push({ kind: 'unlinked', entries: unlinked });
    }
    return nodes;
  }

  /**
   * Turns a node into the row that VS Code draws.
   *
   * @param node The node to draw.
   * @return The label, icon, tooltip and context menu flags for the node.
   */
  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'unlinked') {
      const item = new vscode.TreeItem('Not linked to a terminal', vscode.TreeItemCollapsibleState.Collapsed);
      item.id = 'unlinked';
      item.description = String(node.entries.length);
      item.iconPath = new vscode.ThemeIcon('question');
      item.tooltip = 'Your apps that are not running in an open terminal, for example because the terminal was closed or they run in tmux. These cannot be stopped from here.';
      return item;
    }
    return appItem(node.entry);
  }

  /**
   * Stops listening to the model and releases the change event emitter.
   */
  dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}

/**
 * Builds the row for one app.
 *
 * The context value lists flags (`canStop`, `hasTerminal`, `hasPort`) that decide which buttons and menu entries appear.
 *
 * @param entry The app and whether it may be stopped.
 * @return The tree item for the app.
 */
function appItem(entry: AppEntry): vscode.TreeItem {
  const { app, verdict } = entry;
  const ports = app.ports.map((p) => `:${p}`).join(' ');
  const item = new vscode.TreeItem(ports, vscode.TreeItemCollapsibleState.None);
  item.id = app.key;

  const command = app.root ? commandLabel(app.root) : 'owner not visible';
  item.description = app.terminal ? `${command}  (terminal: ${app.terminal.name})` : app.root ? `${command}  (pid ${app.root.pid})` : command;

  // Process data is untrusted: no HTML, no command links, and only plain text from other programs.
  const tooltip = new vscode.MarkdownString(undefined, true);
  tooltip.isTrusted = false;
  tooltip.supportHtml = false;
  tooltip.appendMarkdown(`**Ports:** ${app.ports.join(', ')}\n\n`);
  if (app.root) {
    tooltip.appendMarkdown(`**Process:** ${app.root.pid}\n\n`);
    tooltip.appendCodeblock(sanitizeForCodeBlock(app.root.cmdline.join(' ') || app.root.comm), 'shell');
  }
  if (app.terminal) {
    tooltip.appendMarkdown('**Terminal:** ').appendText(app.terminal.name).appendMarkdown('\n\n');
  }
  if (verdict.allowed) {
    if (app.ports.length > 1) {
      tooltip.appendMarkdown(`Stopping this app frees **all** of these ports.\n\n`);
    }
  } else {
    tooltip.appendMarkdown(`$(lock) No Stop button: ${verdict.reason}.`);
  }
  item.tooltip = tooltip;

  if (entry.stopping) {
    item.iconPath = new vscode.ThemeIcon('loading~spin');
  } else if (verdict.allowed) {
    item.iconPath = new vscode.ThemeIcon('server-process');
  } else {
    item.iconPath = new vscode.ThemeIcon('lock', new vscode.ThemeColor('disabledForeground'));
  }

  const flags = ['app'];
  if (verdict.allowed && !entry.stopping) {
    flags.push('canStop');
  }
  if (entry.terminal) {
    flags.push('hasTerminal');
  }
  if (app.ports.length > 0) {
    flags.push('hasPort');
  }
  item.contextValue = flags.join(' ');
  item.accessibilityInformation = {
    label: `Port ${app.ports.join(', ')}, ${command}${app.terminal ? `, terminal ${app.terminal.name}` : ''}${verdict.allowed ? '' : ', cannot be stopped'}`,
  };
  return item;
}
