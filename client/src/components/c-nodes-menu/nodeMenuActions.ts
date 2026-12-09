import { core } from "@/features/core/core";
import api from "@/features/core/api";
import type { LNode } from "@/features/nodes/LNode/LNode";
import type { LNode_OutProxy } from "@/features/nodes/LNode/LNode_OutProxy";

export interface SyncRepeatPayload {
  mode?: number | undefined;
  date?: string | null | undefined;
  hiddenBD?: boolean | undefined;
  clear?: boolean | undefined;
}

export async function syncRepeatFamilyWithServer(
  nodes: LNode[],
  payload: SyncRepeatPayload,
): Promise<boolean> {
  const sp = core.serverPersistence as unknown as
    | {
        refreshDelta?: (targetServerTime?: string) => Promise<void>;
        hasPendingDirtyNodes?: () => boolean;
        flushNow?: () => Promise<void>;
      }
    | undefined;
  if (!sp || typeof sp.refreshDelta !== "function") return false;

  const nodeIds = Array.from(
    new Set(
      nodes
        .filter((n) => !n.isOutGroupHeader)
        .map((n) => (n as LNode_OutProxy).remoteNodeId || n._id)
        .filter((id): id is string => Boolean(id && id.trim().length > 0)),
    ),
  );
  if (nodeIds.length === 0) return false;

  if (sp.hasPendingDirtyNodes?.()) {
    await sp.flushNow?.();
  }
  const res = await api.syncCloneFamilyRepeatMode({
    nodeIds,
    ...payload,
  });
  await sp.refreshDelta(res.serverTime);
  return true;
}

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
      clone.show();
      clone.vNode?.render();
    });
    node.repeatMode.mode = 0;
    node.repeatMode.date = null;
    node.show();
    node.vNode?.render();
  });

  void syncRepeatFamilyWithServer(selectedList, { clear: true }).then((synced) => {
    if (synced) return;
    selectedList.forEach((node) => {
      node.clones.doForAll((clone) => {
        if (clone === node) return;
        clone.save();
      });
      node.save();
    });
  });
}

export function setSelectedNodesRepeatDate(repeatDay: Date | null) {
  const selectedList = [...core.selectManager.selectedNodes];
  selectedList.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.date = repeatDay;
    });
    node.repeatMode.date = repeatDay;
    node.vNode?.render();
  });

  void syncRepeatFamilyWithServer(selectedList, {
    date: repeatDay ? repeatDay.toISOString() : null,
  }).then((synced) => {
    if (synced) return;
    selectedList.forEach((node) => {
      node.clones.doForAll((clone) => {
        if (clone === node) return;
        clone.save();
      });
      node.save();
    });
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
    });
    node.repeatMode.mode = targetMode;
  });

  void syncRepeatFamilyWithServer(selectedList, { mode: targetMode }).then(
    (synced) => {
      if (synced) return;
      selectedList.forEach((node) => {
        node.clones.doForAll((clone) => {
          if (clone === node) return;
          clone.save();
        });
        node.save();
      });
    },
  );
  return !allHaveDay;
}

export function setSelectedNodesRepeatDelay(delay: number) {
  const selectedList = [...core.selectManager.selectedNodes];
  const now = new Date();
  const targetDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + delay,
  );

  selectedList.forEach((node) => {
    node.clones.doForAll((clone) => {
      if (clone === node) return;
      clone.repeatMode.setDelay(delay);
    });
    node.repeatMode.setDelay(delay);
    node.vNode?.render();
  });

  void syncRepeatFamilyWithServer(selectedList, {
    date: targetDate.toISOString(),
    hiddenBD: true,
  }).then((synced) => {
    if (synced) return;
    selectedList.forEach((node) => {
      node.clones.doForAll((clone) => {
        if (clone === node) return;
        clone.save();
      });
      node.save();
    });
  });
}

export function calcDayDelay(targetDay: number, fromDate: Date = new Date()): number {
  const nowDay = fromDate.getDay();
  return nowDay < targetDay ? targetDay - nowDay : 7 - (nowDay - targetDay);
}
