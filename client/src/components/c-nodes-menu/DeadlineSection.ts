import { core } from "@/features/core/core";
import {
  createClearDeadlineCommand,
  createSetDayCountCommand,
  createSetDeadlineCommand,
} from "@/features/core/commands/planCommands";
import type { CStepper } from "a-ui/c-stepper";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { isRerouteNode } from "@/features/nodes/nodeGuards";
import { OptionsBlock } from "./MenuControls";

export class DeadlineSection {
  block: OptionsBlock;
  private inputEl: HTMLInputElement;
  private daysStepper: CStepper | null;

  constructor(container: HTMLElement) {
    const deadlineBlock = container.querySelector(
      ".deadline-block",
    ) as HTMLElement;
    this.block = new OptionsBlock(deadlineBlock);
    this.inputEl = deadlineBlock.querySelector(
      ".deadline-input",
    ) as HTMLInputElement;
    this.daysStepper = deadlineBlock.querySelector(
      ".deadline-days-stepper",
    ) as CStepper | null;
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

    const applyDayCount = (nextDayCount: number) => {
      const targetNodes =
        activeNodes.length > 0 ? activeNodes : getSelectedTargetNodes();
      if (targetNodes.length === 0) return;

      const cmd = createSetDayCountCommand(targetNodes, nextDayCount);
      if (!cmd) return;
      cmd.execute();
      core.history.push(cmd);
    };

    const clearDeadlineAll = () => {
      const targetNodes =
        activeNodes.length > 0 ? activeNodes : getSelectedTargetNodes();
      if (targetNodes.length === 0) return;

      const cmd = createClearDeadlineCommand(targetNodes);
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

    this.daysStepper?.addEventListener("focusin", () => {
      core.mode.textEditing = true;
      activeNodes = getSelectedTargetNodes();
    });

    this.daysStepper?.addEventListener("focusout", () => {
      core.mode.textEditing = false;
      activeNodes = [];
    });

    this.daysStepper?.addEventListener("keydown", (e) => {
      e.stopPropagation();
    });

    this.daysStepper?.addEventListener("change", (e: Event) => {
      const customEv = e as CustomEvent<{ value: number }>;
      const val = customEv.detail?.value ?? this.daysStepper?.value ?? 0;
      applyDayCount(val);
    });

    btnClear.addEventListener("click", () => {
      this.inputEl.value = "";
      if (this.daysStepper) {
        this.daysStepper.value = 0;
      }
      clearDeadlineAll();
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
    if (this.daysStepper && document.activeElement !== this.daysStepper) {
      const firstDays = selected[0]!.dayCount ?? 0;
      const allSameDays = selected.every((n) => (n.dayCount ?? 0) === firstDays);
      this.daysStepper.value = allSameDays ? firstDays : 0;
    }
  }

  hide() {
    this.block.hide();
  }
}
