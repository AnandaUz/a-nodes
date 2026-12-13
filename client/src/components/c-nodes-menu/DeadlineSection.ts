import { core } from "@/features/core/core";
import { createSetDeadlineCommand } from "@/features/core/commands/planCommands";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { isRerouteNode } from "@/features/nodes/nodeGuards";
import { OptionsBlock } from "./MenuControls";

export class DeadlineSection {
  block: OptionsBlock;
  private inputEl: HTMLInputElement;

  constructor(container: HTMLElement) {
    const deadlineBlock = container.querySelector(
      ".deadline-block",
    ) as HTMLElement;
    this.block = new OptionsBlock(deadlineBlock);
    this.inputEl = deadlineBlock.querySelector(
      ".deadline-input",
    ) as HTMLInputElement;
    const btnClear = deadlineBlock.querySelector(
      ".btn-clear",
    ) as HTMLButtonElement;

    let activeNodes: LNode[] = [];

    const getSelectedTargetNodes = (): LNode[] =>
      Array.from(core.selectManager.selectedNodes.values()).filter(
        (n) => !isRerouteNode(n),
      );

    const applyDeadline = (nextDeadline: string | null) => {
      const targetNodes =
        activeNodes.length > 0 ? activeNodes : getSelectedTargetNodes();
      if (targetNodes.length === 0) return;

      const cmd = createSetDeadlineCommand(targetNodes, nextDeadline);
      if (!cmd) return;
      cmd.execute();
      core.history.push(cmd);
    };

    this.inputEl.addEventListener("focus", () => {
      core.mode.textEditing = true;
      activeNodes = getSelectedTargetNodes();
    });

    this.inputEl.addEventListener("blur", () => {
      core.mode.textEditing = false;
      activeNodes = [];
    });

    this.inputEl.addEventListener("change", () => {
      const value = this.inputEl.value.trim();
      applyDeadline(value.length > 0 ? value : null);
    });

    btnClear.addEventListener("click", () => {
      this.inputEl.value = "";
      applyDeadline(null);
    });
  }

  render() {
    const selected = Array.from(core.selectManager.selectedNodes.values()).filter(
      (n) => !isRerouteNode(n),
    );
    if (selected.length === 0) {
      this.block.hide();
      return;
    }

    this.block.show();
    if (document.activeElement !== this.inputEl) {
      const first = selected[0]!.deadline ?? null;
      const allSame = selected.every((n) => (n.deadline ?? null) === first);
      this.inputEl.value = allSame && first ? first : "";
    }
  }

  hide() {
    this.block.hide();
  }
}
