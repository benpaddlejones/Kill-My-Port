import * as vscode from 'vscode';
import type { AppsModel } from './appsModel';

/** Shows how many stoppable apps are running, such as `3 apps`. Hidden when there are none. */
export class AppsStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly subscription: vscode.Disposable;

  /**
   * Creates the status bar item and keeps it up to date with the model.
   *
   * @param model The model that holds the running apps.
   */
  constructor(private readonly model: AppsModel) {
    this.item = vscode.window.createStatusBarItem('killMyPort.status', vscode.StatusBarAlignment.Left, 10);
    this.item.name = 'Kill My Port';
    this.item.command = 'killMyPort.showPanel';
    this.subscription = model.onDidChange(() => this.update());
    this.update();
  }

  /**
   * Shows the number of running apps, or hides the item when there are none.
   */
  private update(): void {
    const count = this.model.apps.filter((e) => e.app.linked).length;
    if (count === 0) {
      this.item.hide();
      return;
    }
    this.item.text = `$(server-process) ${count} ${count === 1 ? 'app' : 'apps'}`;
    this.item.tooltip = `${count} running ${count === 1 ? 'app' : 'apps'} from your terminals. Click to show them.`;
    this.item.accessibilityInformation = { label: this.item.tooltip };
    this.item.show();
  }

  /**
   * Stops listening to the model and removes the status bar item.
   */
  dispose(): void {
    this.subscription.dispose();
    this.item.dispose();
  }
}
