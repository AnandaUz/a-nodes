import { core, EVENTS } from "@features/core/core";
import type { LNode } from "../../nodes/LNode/LNode";
import { GRID } from "../CONST";
import { NODE_TYPES } from "../../nodes/node-registry";
import Tools from "../Tools";
import type { LNode_TextEdit } from "../../nodes/LNode/LNode_TextEdit";
import { deleteNodesFamilyWithHistory } from "../../nodes/nodeTrashManager";
import { BatchCommand } from "@features/core/history";
import { RemoveLinksCommand } from "./linkCommands";
import type { IDissolveInputLink } from "@features/links/linkDissolve";
import type { ILinkKey } from "@features/core/LinksManager";
import {
  beginMoveHistoryTransaction,
  commitMoveHistoryTransaction,
} from "./historyCommands";
import type { UICommand } from "./types";

export const nodeCreationCommands: UICommand[] = [
  {
    label: "Текстовую ноду",
    description: "Создать новую текстовую ноду",
    shortcuts: ["1"],
    execute: (e) => {
      if (core.mode.textEditing) return;
      Tools.stopEvent(e);

      const selectedNodes = Array.from(
        core.selectManager.selectedNodes.values(),
      );
      if (!core.mode.planMode && selectedNodes.length === 1) {
        const selectedNode = selectedNodes[0] as LNode_TextEdit;
        const isNodeInList = !!(
          selectedNode.list?.parentNode ||
          selectedNode.frame?.isInFrame ||
          selectedNode.frame?.isFrame ||
          (selectedNode.list?.hasChildren &&
            selectedNode.list.children!.size > 0)
        );
        if (isNodeInList) {
          const newNode =
            core.nodeManager.addTextEditNode_underSelected(selectedNode);
          if (newNode) {
            core.history.push({
              execute: () =>
                core.nodeManager.restoreNodeFromTrash(newNode),
              undo: () => core.nodeManager.putNodeInTrash(newNode),
            });
          }
          return;
        }
      }

      const newNode =
        core.nodeManager.createNodeWithTypeAndPositionFromCursor(
          NODE_TYPES.TEXT_EDIT.id,
        );
      if (newNode) {
        core.history.push({
          execute: () => core.nodeManager.restoreNodeFromTrash(newNode),
          undo: () => core.nodeManager.putNodeInTrash(newNode),
        });
      }
    },
  },
  {
    label: "страничную ноду",
    description: "Создать ноду-страницу",
    shortcuts: ["2"],
    execute: (e) => {
      if (core.mode.textEditing) return;
      Tools.stopEvent(e);
      const newNode =
        core.nodeManager.createNodeWithTypeAndPositionFromCursor(
          NODE_TYPES.PAGE.id,
        );
      if (newNode) {
        core.history.push({
          execute: () => core.nodeManager.restoreNodeFromTrash(newNode),
          undo: () => core.nodeManager.putNodeInTrash(newNode),
        });
      }
    },
  },
  {
    label: "Фрейм",
    description: "Создать ноду-фрейм",
    shortcuts: ["3"],
    execute: (e) => {
      if (core.mode.textEditing) return;
      Tools.stopEvent(e);
      const node =
        core.nodeManager.createNodeWithTypeAndPositionFromCursor(
          NODE_TYPES.TEXT_EDIT.id,
        );
      if (node && node.frame) {
        node.frame.turnOn_frameMode();
        node.save();
        core.history.push({
          execute: () => core.nodeManager.restoreNodeFromTrash(node),
          undo: () => core.nodeManager.putNodeInTrash(node),
        });
      }
    },
  },
  {
    label: "Шэйп",
    description: "Создать графическую ноду-шэйп",
    shortcuts: ["4"],
    execute: (e) => {
      if (core.mode.textEditing) return;
      Tools.stopEvent(e);
      const newNode =
        core.nodeManager.createNodeWithTypeAndPositionFromCursor(
          NODE_TYPES.SHAPE.id,
        );
      if (newNode) {
        core.history.push({
          execute: () => core.nodeManager.restoreNodeFromTrash(newNode),
          undo: () => core.nodeManager.putNodeInTrash(newNode),
        });
      }
    },
  },
];

export const nodeActionCommands: UICommand[] = [
  {
    label: "перемещение",
    description: "Режим свободного перемещения выделенной ноды (G)",
    shortcuts: ["g"],
    execute: () => {
      if (core.mode.textEditing) return;
      core.selectManager.transformMove.start();
    },
  },
  {
    label: "связать",
    description: "Провести связь от выделенных нод (Q)",
    shortcuts: ["q"],
    execute: (e) => {
      if (core.mode.textEditing) return;
      Tools.stopEvent(e);
      core.linkDraw?.start();
    },
  },
  {
    label: "удаление",
    description: "Удалить выделенные ноды и связи",
    shortcuts: ["x", "delete"],
    execute: async () => {
      if (core.mode.textEditing) return;
      const nodes = Array.from(core.selectManager.selectedNodes.values());
      const selectedLinks = core.links?.getSelectedLinks() ?? [];
      if (nodes.length === 0 && selectedLinks.length === 0) return;

      const linkEntries = collectLinkEntriesForRemoval(selectedLinks);
      const removeLinksCmd =
        linkEntries.length > 0 ? new RemoveLinksCommand(linkEntries) : null;

      if (selectedLinks.length > 0) {
        core.links.clearSelection();
      }

      if (nodes.length === 0) {
        if (removeLinksCmd) {
          core.history.execute(new BatchCommand([removeLinksCmd]));
        }
        return;
      }

      if (removeLinksCmd) {
        removeLinksCmd.execute();
      }
      core.selectManager.clearSelection();
      core.store?.emit(EVENTS.node.unselected, null);
      await deleteNodesFamilyWithHistory(
        core.nodeManager,
        nodes,
        false,
        removeLinksCmd ? [removeLinksCmd] : undefined,
      );
    },
  },
  {
    label: "удалить c клонами",
    description: "Удалить ноды со всеми связанными клонами",
    shortcuts: ["shift+x", "shift+delete"],
    execute: async () => {
      if (core.mode.textEditing) return;
      const nodes = Array.from(core.selectManager.selectedNodes.values());
      if (nodes.length === 0) return;
      core.selectManager.clearSelection();
      await deleteNodesFamilyWithHistory(core.nodeManager, nodes, true);
    },
  },
  {
    label: "увеличить отступ в списке",
    description: "Сдвинуть ноду вправо в дереве списка",
    shortcuts: ["tab"],
    when: "always",
    execute: (e?: any) => {
      let selected = Array.from(core.selectManager.selectedNodes.values());
      if (selected.length === 0 && core.mode.textEditing) {
        const activeEl = document.activeElement as HTMLElement | null;
        const nodeEl = activeEl?.closest(".el-node, .vNode") as HTMLElement | null;
        const id = nodeEl?.dataset?.id;
        const lid = nodeEl?.dataset?.lid ? Number(nodeEl.dataset.lid) : undefined;
        if (id) {
          const node = core.nodeManager?.getNodeById(id);
          if (node) selected = [node];
        } else if (lid !== undefined) {
          const node = core.nodeManager?.getNodeByLID(lid);
          if (node) selected = [node];
        }
      }
      if (selected.length === 0) return;
      e?.preventDefault?.();
      beginMoveHistoryTransaction(selected);
      selected.forEach((node) => {
        if (node.isOutGroupHeader) return;
        if (node.list.parentNode) {
          const siblings = node.list.parentNode.list.getSortedChildren();
          const myIdx = siblings.indexOf(node);
          if (myIdx > 0) {
            const prevSibling = siblings[myIdx - 1];
            if (prevSibling && !prevSibling.isOutGroupHeader) {
              node.x = prevSibling.x + GRID.x;
              node.list.setParent(
                prevSibling,
                prevSibling.list.children?.size ?? 0,
              );
              const root = node.list.mainParent || prevSibling;
              if (root) {
                root.list.setPositionForChildren();
                root.vNode?.renderSVG();
              }
              node.save();
            }
          } else if (node.list.tab < 2) {
            node.list.tab = node.list.tab + 1;
            node.x = node.list.parentNode.x + GRID.x * node.list.tab;
            const root = node.list.mainParent || node.list.parentNode;
            if (root) {
              root.list.setPositionForChildren();
              root.vNode?.renderSVG();
            }
            node.save();
          }
        } else {
          const nodeFrame = (node as unknown as { frame?: { isInFrame: boolean; frameNode?: unknown } }).frame?.isInFrame
            ? (node as unknown as { frame?: { frameNode?: unknown } }).frame?.frameNode
            : null;
          const candidates = Array.from(core.nodeManager?.nodes || [])
            .filter((n) => {
              if (
                n === node ||
                n.list.parentNode ||
                n.inTrash ||
                n.hiddenBD ||
                n.y >= node.y ||
                Math.abs(n.x - node.x) >= GRID.x * 2
              ) {
                return false;
              }
              const nFrame = (n as unknown as { frame?: { isInFrame: boolean; frameNode?: unknown } }).frame?.isInFrame
                ? (n as unknown as { frame?: { frameNode?: unknown } }).frame?.frameNode
                : null;
              return nFrame === nodeFrame;
            })
            .sort((a, b) => b.y - a.y);
          const prevRoot = candidates[0];
          if (prevRoot) {
            node.x = prevRoot.x + GRID.x;
            node.list.setParent(
              prevRoot,
              prevRoot.list.children?.size ?? 0,
            );
            const root = prevRoot.list.mainParent || prevRoot;
            if (root) {
              root.list.setPositionForChildren();
              root.vNode?.renderSVG();
            }
            node.save();
          } else {
            node.moveTo({ x: node.x + GRID.x, y: node.y });
            if (node.list.children?.size) {
              node.list.setPositionForChildren();
              node.vNode?.renderSVG();
            }
          }
        }
      });
      commitMoveHistoryTransaction(selected);
      syncOutOrderForNodes(selected);
    },
  },
  {
    label: "уменьшить отступ в списке",
    description: "Сдвинуть ноду влево в дереве списка",
    shortcuts: ["shift+tab"],
    when: "always",
    execute: (e?: any) => {
      let selected = Array.from(core.selectManager.selectedNodes.values());
      if (selected.length === 0 && core.mode.textEditing) {
        const activeEl = document.activeElement as HTMLElement | null;
        const nodeEl = activeEl?.closest(".el-node, .vNode") as HTMLElement | null;
        const id = nodeEl?.dataset?.id;
        const lid = nodeEl?.dataset?.lid ? Number(nodeEl.dataset.lid) : undefined;
        if (id) {
          const node = core.nodeManager?.getNodeById(id);
          if (node) selected = [node];
        } else if (lid !== undefined) {
          const node = core.nodeManager?.getNodeByLID(lid);
          if (node) selected = [node];
        }
      }
      if (selected.length === 0) return;
      e?.preventDefault?.();
      beginMoveHistoryTransaction(selected);
      selected.forEach((node) => {
        if (node.isOutGroupHeader) return;
        const parent = node.list.parentNode;
        if (!parent) {
          node.moveTo({ x: node.x - GRID.x, y: node.y });
          if (node.list.children?.size) {
            node.list.setPositionForChildren();
            node.vNode?.renderSVG();
          }
          return;
        }
        if (parent.list.parentNode) {
          const grandParent = parent.list.parentNode;
          const parentIdx = grandParent.list.getSortedChildren().indexOf(parent);
          node.x = parent.x;
          node.list.setParent(grandParent, parentIdx + 1);
          const root = node.list.mainParent || grandParent;
          if (root) {
            root.list.setPositionForChildren();
            root.vNode?.renderSVG();
          }
          node.save();
        } else if (node.list.tab > (node.isLockedInOutFrame && parent.type === 4 ? 1 : 0)) {
          node.list.tab = node.list.tab - 1;
          node.x = parent.x + GRID.x * node.list.tab;
          const root = node.list.mainParent || parent;
          if (root) {
            root.list.setPositionForChildren();
            root.vNode?.renderSVG();
          }
          node.save();
        } else if (!node.isLockedInOutFrame) {
          const oldRoot = node.list.mainParent || parent;
          node.list.clearParent();
          const targetY = (parent.y ?? 0) + (parent.vNode?.height || 25);
          node.moveTo({ x: parent.x, y: Math.max(node.y ?? 0, targetY) });
          if (oldRoot) {
            oldRoot.list.setPositionForChildren();
            oldRoot.vNode?.renderSVG();
          }
          if (node.list.children?.size) {
            node.list.setPositionForChildren();
            node.vNode?.renderSVG();
          }
          node.save();
        }
      });
      commitMoveHistoryTransaction(selected);
      syncOutOrderForNodes(selected);
    },
  },
];

function collectLinkEntriesForRemoval(
  keys: ILinkKey[],
): IDissolveInputLink[] {
  const entries: IDissolveInputLink[] = [];
  if (!core.nodeManager) return entries;
  for (const key of keys) {
    const sourceNode = core.nodeManager.getNodeByLID(key.sourceLID);
    const link = sourceNode?.links.items[key.index];
    if (link) {
      entries.push({
        sourceLID: key.sourceLID,
        index: key.index,
        link,
      });
    }
  }
  return entries;
}

function syncOutOrderForNodes(nodes: LNode[]): void {
  const synced = new Set<string>();
  for (const node of nodes) {
    if (node.isLockedInOutFrame && !node.isOutGroupHeader && node.outFrameLID) {
      const pageNode = node.list.mainParent;
      if (pageNode && pageNode.type === 4) {
        const key = `${pageNode._id}:${node.outFrameLID}`;
        if (!synced.has(key)) {
          synced.add(key);
          (pageNode as unknown as { syncOutFrameOrder?: (lid: number) => void })
            .syncOutFrameOrder?.(node.outFrameLID);
        }
      }
    }
  }
}

export const nodeCommands: UICommand[] = [
  {
    label: "Нода",
    children: [
      {
        label: "Создать",
        children: nodeCreationCommands,
      },
      ...nodeActionCommands,
    ],
  },
];
