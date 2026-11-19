import { core } from "@/features/core/core";
import type { LNode } from "@/features/nodes/LNode/LNode";

export function updateSelectedNodesEx(
  mutator: (node: LNode) => void,
  options: { updateChildrenPosition?: boolean; renderVNode?: boolean } = {},
) {
  core.selectManager.selectedNodes.forEach((node) => {
    if (!node.exData) {
      node.exData = {};
    }
    mutator(node);
    node.save();
    if (options.renderVNode !== false) {
      node.vNode?.render();
    }
    if (options.updateChildrenPosition) {
      const mainP = node.list.mainParent || node;
      mainP.list.setPositionForChildren();
    }
  });
}

export function clearSelectedNodesRepeat() {
  const selectedList = [...core.selectManager.selectedNodes];
  selectedList.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.mode = 0;
      clone.repeatMode.date = null;
      clone.save();
      clone.show();
      clone.vNode?.render();
    });
    node.repeatMode.mode = 0;
    node.repeatMode.date = null;
    node.save();
    node.show();
    node.vNode?.render();
  });
}

export function setSelectedNodesRepeatDate(repeatDay: Date | null) {
  core.selectManager.selectedNodes.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.date = repeatDay;
      clone.save();
    });
    node.repeatMode.date = repeatDay;
    node.save();
    node.vNode?.render();
  });
}

export function toggleSelectedNodesRepeatDay(dayIndex: number): boolean {
  const selectedList = [...core.selectManager.selectedNodes];
  const allHaveDay =
    selectedList.length > 0 &&
    selectedList.every((node) => node.repeatMode.mode === dayIndex);
  const targetMode = allHaveDay ? 0 : dayIndex;

  selectedList.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.mode = targetMode;
      clone.save();
    });
    node.repeatMode.mode = targetMode;
    node.save();
  });
  return !allHaveDay;
}

export function setSelectedNodesRepeatDelay(delay: number) {
  const selectedList = [...core.selectManager.selectedNodes];
  selectedList.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.setDelay(delay);
      clone.save();
    });
    node.repeatMode.setDelay(delay);
    node.save();
    node.vNode?.render();
  });
}

export function calcDayDelay(targetDay: number, fromDate: Date = new Date()): number {
  const nowDay = fromDate.getDay();
  return nowDay < targetDay ? targetDay - nowDay : 7 - (nowDay - targetDay);
}
