import * as vscode from "vscode";
import { DIMS, Scores } from "../evaluator/flags";

/**
 * The status-bar chip.
 *  - boot state: plain "AX"
 *  - scored: "AX 4·3·5·4" + "⚠" when any dimension is flagged
 *
 * Neutral color by default (Goodhart guard); only a flagged chip tints.
 * Click → opens the sidebar panel.
 */
export class StatusBar {
  private item: vscode.StatusBarItem;

  constructor(private context: vscode.ExtensionContext) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    context.subscriptions.push(this.item);
  }

  showBoot(): void {
    this.item.text = "AX";
    this.item.tooltip = "AX Score: booted — no turn scored yet";
    this.item.color = undefined;
    this.item.show();
  }

  /** Transient "scoring in flight" state. */
  showScoring(): void {
    this.item.text = "$(sync~spin) AX";
    this.item.tooltip = "AX Score: scoring…";
    this.item.color = undefined;
    this.item.show();
  }

  /** Update the chip from the latest evaluated scores. */
  show(scores: Scores, flagged: boolean, tooltip: string): void {
    this.item.text = "AX " + DIMS.map((d) => scores[d]).join("·") + (flagged ? " ⚠" : "");
    this.item.tooltip = tooltip;
    this.item.color = flagged
      ? new vscode.ThemeColor("statusBarItem.errorForeground")
      : undefined;
    this.item.command = "ax.openPanel";
    this.item.show();
  }

  /** Hide the chip entirely (adapter off / master switch off). */
  hide(): void {
    this.item.hide();
  }
}
