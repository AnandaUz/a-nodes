import { core } from "@features/core/core";
import type { LNode } from "@features/nodes/LNode/LNode";
import { SnapshotDiffCommand } from "./historyCommands";
import { toDB, type INodeSnapshot } from "@shared/types/INodeDB";
import type { UICommand } from "./types";
import Tools from "../Tools";

let lastHiddenNodes: LNode[] = [];

export function clearLastHiddenNodes(): void {
  lastHiddenNodes = [];
}

export const transformCommands: UICommand[] = [
  {
    label: "Трансформации",
    children: [
      {
        label: "Включить выключить режим фрейма",
        description: "Переключить отображение фрейма для ноды",
        shortcuts: ["f"],
        execute: (e: KeyboardEvent) => {
          if (core.mode.textEditing) return;
          e.preventDefault();
          const before = new Map<LNode, INodeSnapshot>();
          core.selectManager.selectedNodes.forEach((node) => {
            if (node.frame) before.set(node, toDB(node));
          });
          if (before.size === 0) return;

          core.selectManager.selectedNodes.forEach((node) => {
            const frame = node.frame;
            if (!frame) return;
            if (!frame.isFrame) {
              frame.turnOn_frameMode();
            } else {
              frame.turnOff_frameMode();
            }
            node.save();
            node.vNode?.render();
          });

          const after = new Map<LNode, INodeSnapshot>();
          before.forEach((_, node) => after.set(node, toDB(node)));
          const cmd = new SnapshotDiffCommand(before, after);
          if (cmd.hasChanges) {
            core.history.push(cmd);
          }
        },
      },
      {
        label: "Спрятать",
        description: "Скрыть выделенные дочерние ноды",
        shortcuts: ["h"],
        execute: (e: KeyboardEvent) => {
          if (core.mode.textEditing) return;
          e.preventDefault();
          const selected = Array.from(
            core.selectManager.selectedNodes.values(),
          );
          const toHide = selected.filter((node) =>
            Boolean(node.list.parentNode),
          );
          if (toHide.length > 0) {
            lastHiddenNodes = toHide;
            const before = new Map<LNode, INodeSnapshot>();
            toHide.forEach((node) => before.set(node, toDB(node)));

            toHide.forEach((node) => {
              node.hide(true, true);
            });

            const after = new Map<LNode, INodeSnapshot>();
            toHide.forEach((node) => after.set(node, toDB(node)));
            const cmd = new SnapshotDiffCommand(before, after);
            if (cmd.hasChanges && core.history) {
              core.history.push(cmd);
            }
          }
        },
      },
      {
        label: "Показать",
        description: "Показать скрытые ноды",
        shortcuts: ["ctrl+h"],
        execute: (e: KeyboardEvent) => {
          if (core.mode.textEditing) return;
          Tools.stopEvent(e);
          const selected = Array.from(
            core.selectManager.selectedNodes.values(),
          );
          const toShow = new Set<LNode>();

          const collectHiddenDescendants = (n: LNode) => {
            n.list.children?.forEach((child) => {
              if (child.hiddenBD || child.hidden) {
                toShow.add(child);
              }
              collectHiddenDescendants(child);
            });
          };

          if (selected.length > 0) {
            selected.forEach((node) => {
              if (node.hiddenBD || node.hidden) {
                toShow.add(node);
              }
              collectHiddenDescendants(node);
              if (node.list.parentNode?.list.children) {
                node.list.parentNode.list.children.forEach((sibling) => {
                  if (sibling.hiddenBD || sibling.hidden) {
                    toShow.add(sibling);
                  }
                });
              }
            });
          } else if (
            lastHiddenNodes.length > 0 &&
            lastHiddenNodes.some((n) => n.hiddenBD || n.hidden)
          ) {
            lastHiddenNodes.forEach((node) => {
              if (node.hiddenBD || node.hidden) {
                toShow.add(node);
              }
            });
            lastHiddenNodes = [];
          } else {
            core.nodeManager.nodes.forEach((node) => {
              if (node.hiddenBD || node.hidden) {
                toShow.add(node);
              }
            });
          }

          if (toShow.size === 0) return;

          const openedParents = new Set<LNode>();
          toShow.forEach((node) => {
            if (node.list.parentNode && !node.list.parentNode.list.isListOpen) {
              openedParents.add(node.list.parentNode);
            }
          });

          const affected = new Set<LNode>([...toShow, ...openedParents]);
          const before = new Map<LNode, INodeSnapshot>();
          affected.forEach((node) => before.set(node, toDB(node)));

          toShow.forEach((node) => {
            if (node.list.parentNode && !node.list.parentNode.list.isListOpen) {
              node.list.parentNode.list.isListOpen = true;
              node.list.parentNode.save();
            }
            node.show(true, true);
          });

          const after = new Map<LNode, INodeSnapshot>();
          affected.forEach((node) => after.set(node, toDB(node)));
          const cmd = new SnapshotDiffCommand(before, after);
          if (cmd.hasChanges && core.history) {
            core.history.push(cmd);
          }
        },
      },
      {
        label: "Отсортировать",
        shortcuts: ["ctrl+1"],
        execute: async () => {
          const popup = document.querySelector("c-popup-sort") as
            | (Element & { open?: () => void })
            | null;
          if (popup) {
            popup.open?.();
          }
        },
      },
    ],
  },
  {
    label: "Вид",
    children: [
      {
        label: "Масштаб",
        children: [
          {
            label: "50%",
            execute: () =>
              (
                core.desk?.viewport as
                  | { setScale?: (scale: number) => void }
                  | undefined
              )?.setScale?.(0.5),
          },
          {
            label: "100%",
            execute: () =>
              (
                core.desk?.viewport as
                  | { setScale?: (scale: number) => void }
                  | undefined
              )?.setScale?.(1),
          },
          {
            label: "150%",
            execute: () =>
              (
                core.desk?.viewport as
                  | { setScale?: (scale: number) => void }
                  | undefined
              )?.setScale?.(1.5),
          },
          {
            label: "200%",
            execute: () =>
              (
                core.desk?.viewport as
                  | { setScale?: (scale: number) => void }
                  | undefined
              )?.setScale?.(2),
          },
        ],
      },
    ],
  },
];
