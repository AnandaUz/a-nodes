import { core, EVENTS } from "../core/core";
import api, { type RestoreTrashResult } from "../core/api";
import Tools from "../core/Tools";
import { BatchCommand } from "../core/history";
import { createDissolveLinksCommand } from "../core/commands/linkCommands";
import { NODE_TYPES } from "./node-registry";
import type { LNode } from "./LNode/LNode";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import type { LNode_OutProxy } from "./LNode/LNode_OutProxy";
import type { Command } from "../core/interfaces";
import type { NodeManager } from "./NodeManager";
import { syncNodeDOMVisibility } from "./nodeTreeUtils";

/**
 * @contract
 *   Предусловия: узел node зарегистрирован в NodeManager.
 *   Постусловия: помечает узел как inTrash (или обновляет дату повтора),
 *                удаляет из SpatialIndex и отключает зависимые элементы.
 * @invariants
 *   Если withClones=true, рекурсивно отправляет в корзину все клоны.
 */
export function putNodeInTrash(
  manager: NodeManager,
  node: LNode,
  withClones: boolean = false,
  syncPersistence: boolean = true,
): void {
  if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
    (node as any).cleanupHighlight?.();
  }
  const isOneTimeExpired =
    !node.repeatMode.mode &&
    node.repeatMode.date &&
    node.repeatMode.date <= new Date();

  if (isOneTimeExpired) {
    node.repeatMode.date = null;
  }

  if (node.repeatMode.mode > 0 || (node.repeatMode.date && !isOneTimeExpired)) {
    if (node.repeatMode.mode > 0) {
      const nextDate = Tools.getNextWeekday(node.repeatMode.mode);
      nextDate.setHours(0, 0, 0, 0);
      node.repeatMode.date = nextDate;
    }
    node.hide();
    if (syncPersistence) {
      node.save();
    }
    node.vNode?.remove();
    node.vNode = undefined;
  } else {
    node.inTrash = true;
    if (syncPersistence) {
      core.store.emit(EVENTS.node.inTrash, node);
    }
    manager.unregisterNode(node);
    manager.spatialIndex.remove(node);
    node.remove();
    node.vNode = undefined;
  }

  const clonesToTrash: LNode[] = [];
  if (withClones) {
    (node as LNode_TextEdit).clones?.doForAll((cloneNode) => {
      if (cloneNode !== node) {
        clonesToTrash.push(cloneNode);
      }
    });
  }

  if (node.clones?.mainNode) {
    node.clones.mainNode.clones.nodes.delete(node);
  }
  if (
    node.clones?.sourceNode &&
    node.clones.sourceNode !== node.clones?.mainNode
  ) {
    node.clones.sourceNode.clones.nodes.delete(node);
  }

  if (withClones) {
    for (const cloneNode of clonesToTrash) {
      putNodeInTrash(manager, cloneNode, false, syncPersistence);
    }
    return;
  }

  // отключаем паур кнопку
  if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id && node.clones?.mainNode) {
    const main = node.clones.mainNode;
    if (
      main.type === NODE_TYPES.TEXT_EDIT.id &&
      main.frame &&
      typeof node.frame?.frameLID === "number"
    ) {
      main.frame.turnOff_PowerBtn(node.frame.frameLID);
    }
  }
}

/**
 * @contract
 *   Предусловия: узел node находится в корзине (inTrash = true).
 *   Постусловия: восстанавливает узел, возвращает в SpatialIndex и восстанавливает родительские связи.
 */
export function restoreNodeFromTrash(
  manager: NodeManager,
  node: LNode,
  withClones: boolean = false,
): void {
  node.inTrash = false;
  node.pendingRestore = true;
  manager.registerNode(node);
  manager.spatialIndex.insert(node);

  if (node.hiddenBD) {
    node.hiddenBD = false;
  }
  node.hidden = false;
  syncNodeDOMVisibility(node);

  if (node.list?.parentLID) {
    const parentNode = manager.getNodeByLID(node.list.parentLID);
    if (parentNode && !parentNode.inTrash) {
      if (!parentNode.list.children) parentNode.list.children = new Set();
      parentNode.list.children.add(node);
      node.list.parentNode = parentNode;
      parentNode.vNode?.refreshListBtns?.();
    }
  }

  if (node.lID) {
    manager.nodes.forEach((other) => {
      if (other.list?.parentLID === node.lID && !other.inTrash) {
        if (!node.list.children) node.list.children = new Set();
        node.list.children.add(other);
        other.list.parentNode = node;
      }
    });
    node.vNode?.refreshListBtns?.();
  }

  const mainParent =
    node.list?.mainParent ||
    (node.list?.parentNode ? node.list.parentNode.list?.mainParent : null);
  if (mainParent) {
    mainParent.list.setPositionForChildren();
    mainParent.vNode?.renderSVG();
  } else {
    node.list?.setPositionForChildren();
    node.vNode?.renderSVG();
  }

  node.save();
  core.store.emit(EVENTS.node.created, node);

  if (node.clones?.mainNode) {
    node.clones.mainNode.clones.nodes.add(node);
  }
  if (node.clones?.sourceNode) {
    node.clones.sourceNode.clones.nodes.add(node);
  }

  if (withClones) {
    (node as LNode_TextEdit).clones?.doForAll((cloneNode) => {
      if (cloneNode !== node) {
        restoreNodeFromTrash(manager, cloneNode, false);
      }
    });
    return;
  }

  if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id && node.clones?.mainNode) {
    const main = node.clones.mainNode;
    if (main.type === NODE_TYPES.TEXT_EDIT.id) {
      main.frame?.setBtnsState();
    }
  }
}

/**
 * @contract
 *   Создает команду для стека History с возможностью execute() (удаление) и undo() (восстановление).
 */
export function createDeleteCommand(
  manager: NodeManager,
  node: LNode,
  withClones: boolean = false,
  skipDissolve: boolean = false,
): Command {
  const parentNode = node.list?.parentNode;
  const parentLID = node.list?.parentLID;
  const index = node.list?.index ?? 0;
  const tab = node.list?.tab ?? 0;
  const childrenData = node.list?.children
    ? Array.from(node.list.children)
        .sort((a, b) => (a.list.index ?? 0) - (b.list.index ?? 0))
        .map((child) => ({
          child,
          index: child.list.index ?? 0,
          tab: child.list.tab ?? 0,
        }))
    : [];
  const posX = node.x;
  const posY = node.y;
  const savedRepeatMode = node.repeatMode.mode;
  const savedRepeatDate = node.repeatMode.date
    ? new Date(node.repeatMode.date)
    : null;
  const savedFrameLID = (node as any).frame?.frameLID;
  const isRepeatHide =
    node.repeatMode.mode > 0 ||
    Boolean(node.repeatMode.date && node.repeatMode.date > new Date());
  const dissolveCmd =
    !skipDissolve && !isRepeatHide ? createDissolveLinksCommand([node]) : null;

  return {
    execute: () => {
      dissolveCmd?.execute();
      putNodeInTrash(manager, node, withClones);
    },
    undo: () => {
      restoreNodeFromTrash(manager, node, withClones);
      dissolveCmd?.undo();
      node.x = posX;
      node.y = posY;
      node.repeatMode.mode = savedRepeatMode;
      node.repeatMode.date = savedRepeatDate;
      if (savedFrameLID !== undefined && (node as any).frame) {
        (node as any).frame.frameLID = savedFrameLID;
      }
      if (parentNode && !parentNode.inTrash) {
        node.list.setParent(parentNode, index);
        node.list.tab = tab;
      } else if (parentLID) {
        const p = manager.getNodeByLID(parentLID);
        if (p && !p.inTrash) {
          node.list.setParent(p, index);
          node.list.tab = tab;
        }
      }
      childrenData.forEach(({ child, index: chIndex, tab: chTab }) => {
        if (!child.inTrash) {
          child.list.setParent(node, chIndex);
          child.list.tab = chTab;
        }
      });
      const root = node.list?.mainParent || node;
      root.list?.setPositionForChildren();
      root.vNode?.renderSVG();
      node.save();
    },
  };
}

export function removeAllClones(manager: NodeManager, node: LNode): void {
  if (node.clones) {
    node.clones.nodes.forEach((clone) => {
      putNodeInTrash(manager, clone);
    });
    node.clones.removeAllClones();
  }
}

export function hardDeleteNode(manager: NodeManager, node: LNode): void {
  if (node.isLockedInOutFrame) return;
  core.links?.detachNodeLinks(node, false);
  if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
    (node as any).cleanupHighlight?.();
  }
  node.inTrash = true;
  core.store.emit(EVENTS.node.inTrash, node);
  const parent = node.list?.parentNode;
  const mainParent = node.list?.mainParent;

  if (node.clones?.mainNode) {
    node.clones.mainNode.clones.nodes.delete(node);
  }
  if (
    node.clones?.sourceNode &&
    node.clones.sourceNode !== node.clones?.mainNode
  ) {
    node.clones.sourceNode.clones.nodes.delete(node);
  }

  if (node.list) {
    node.list.clearParent();
  }

  core.serverPersistence?.deleteNode(node);
  core.selectManager?.unselectNode(node);
  manager.unregisterNode(node);
  manager.spatialIndex.remove(node);
  node.remove();
  node.vNode = undefined;

  if (mainParent) {
    mainParent.list?.setPositionForChildren();
    mainParent.vNode?.renderSVG();
  } else if (parent) {
    parent.list?.setPositionForChildren();
    parent.vNode?.renderSVG();
  }
}

/**
 * Восстанавливает ноду (и её детей) из модального окна корзины,
 * синхронизирует текущую доску и записывает операцию в стек Ctrl+Z.
 */
export async function restoreFromTrashModal(
  id: string,
): Promise<RestoreTrashResult> {
  const result = await api.restoreTrashNode(id);
  const currentDeskId = core.serverPersistence?.deskId || "root";
  const isCurrentDesk =
    result.deskId === currentDeskId ||
    result.affectedPageIds.includes(currentDeskId);

  if (isCurrentDesk && core.serverPersistence) {
    await core.serverPersistence.refreshDelta(result.serverTime);

    const manager = core.nodeManager;
    if (manager && core.history && result.restoredIds.length > 0) {
      const restoredNodes = result.restoredIds
        .map((rId) => manager.getNodeById(rId))
        .filter((n): n is LNode => Boolean(n));

      if (restoredNodes.length > 0) {
        core.history.push({
          execute: () => {
            for (const n of restoredNodes) {
              restoreNodeFromTrash(manager, n, false);
            }
          },
          undo: () => {
            for (let i = restoredNodes.length - 1; i >= 0; i--) {
              const n = restoredNodes[i];
              if (n && !n.inTrash) {
                putNodeInTrash(manager, n, false);
              }
            }
          },
        });
      }
    }
  }

  return result;
}

/**
 * Удаляет выделенные ноды (включая элементы внутри !нодПайдж / LNode_OutProxy)
 * с серверной поддержкой каскада по клонам, промоута ближайшего клона и Ctrl+Z/Ctrl+Y.
 * В офлайн/тестовом окружении без serverPersistence.refreshDelta выполняет локальное удаление.
 */
export async function deleteNodesFamilyWithHistory(
  manager: NodeManager,
  nodes: LNode[],
  withClones: boolean,
  preCommands?: Command[],
): Promise<void> {
  const eligible = nodes.filter((n) => !n.isOutGroupHeader);
  if (eligible.length === 0) {
    if (preCommands && preCommands.length > 0) {
      core.history?.push(new BatchCommand(preCommands));
    }
    return;
  }

  const sp = core.serverPersistence as unknown as
    | {
        refreshDelta?: (targetServerTime?: string) => Promise<void>;
        hasPendingDirtyNodes?: () => boolean;
        flushNow?: () => Promise<void>;
      }
    | undefined;
  const canUseServer = Boolean(sp && typeof sp.refreshDelta === "function");

  const targetIds = Array.from(
    new Set(
      eligible
        .map((n) => (n as LNode_OutProxy).remoteNodeId || n._id)
        .filter((id): id is string => Boolean(id && id.trim().length > 0)),
    ),
  );

  if (canUseServer && targetIds.length > 0 && sp) {
    const optimisticNodes = eligible.filter(
      (n) => !n.isLockedInOutFrame && !n.inTrash,
    );
    for (const n of optimisticNodes) {
      if (!n.inTrash) {
        putNodeInTrash(manager, n, withClones, false);
      }
    }

    try {
      if (sp.hasPendingDirtyNodes?.()) {
        await sp.flushNow?.();
      }
      const res = await api.deleteNodesFamily(targetIds, withClones);
      await sp.refreshDelta?.(res.serverTime);

      if (res.beforeSnapshots.length > 0 && core.history) {
        const serverCmd: Command = {
          undo: () => {
            void api
              .applyFamilySnapshots(res.beforeSnapshots)
              .then((r) => core.serverPersistence?.refreshDelta(r.serverTime));
          },
          execute: () => {
            void api
              .applyFamilySnapshots(res.afterSnapshots)
              .then((r) => core.serverPersistence?.refreshDelta(r.serverTime));
          },
        };
        core.history.push(
          preCommands && preCommands.length > 0
            ? new BatchCommand([...preCommands, serverCmd])
            : serverCmd,
        );
      } else if (preCommands && preCommands.length > 0 && core.history) {
        core.history.push(new BatchCommand(preCommands));
      }
    } catch (error) {
      for (const n of optimisticNodes) {
        if (n.inTrash) {
          restoreNodeFromTrash(manager, n, withClones);
        }
      }
      throw error;
    }
    return;
  }

  const localNodes = eligible.filter((n) => !n.isLockedInOutFrame);
  if (localNodes.length === 0) {
    if (preCommands && preCommands.length > 0) {
      core.history?.push(new BatchCommand(preCommands));
    }
    return;
  }
  const nodesToDissolve = localNodes.filter((n) => {
    const isRepeatHide =
      n.repeatMode.mode > 0 ||
      Boolean(n.repeatMode.date && n.repeatMode.date > new Date());
    return !isRepeatHide;
  });
  const dissolveCmd = createDissolveLinksCommand(nodesToDissolve);
  const deleteCommands = localNodes.map((n) =>
    createDeleteCommand(manager, n, withClones, true),
  );
  dissolveCmd?.execute();
  for (const n of localNodes) {
    putNodeInTrash(manager, n, withClones);
  }
  const batchList: Command[] = [];
  if (preCommands && preCommands.length > 0) {
    batchList.push(...preCommands);
  }
  if (dissolveCmd) batchList.push(dissolveCmd);
  batchList.push(...deleteCommands);
  core.history?.push(new BatchCommand(batchList));
}
