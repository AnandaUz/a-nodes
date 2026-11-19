import { core } from "@features/core/core";
import type { LNode } from "@features/nodes/LNode/LNode";
import { BatchCommand } from "../history";
import type { Command as IHistoryCommand } from "../interfaces";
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
          const frameCommands: IHistoryCommand[] = [];
          core.selectManager.selectedNodes.forEach((node) => {
            const frame = node.frame;
            if (!frame) return;
            const wasFrame = frame.isFrame;
            if (!wasFrame) {
              frame.turnOn_frameMode();
            } else {
              frame.turnOff_frameMode();
            }

            node.save();
            node.vNode?.render();
            frameCommands.push({
              execute: () => {
                if (wasFrame) frame.turnOff_frameMode();
                else frame.turnOn_frameMode();
                node.save();
                node.vNode?.render();
              },
              undo: () => {
                if (wasFrame) frame.turnOn_frameMode();
                else frame.turnOff_frameMode();
                node.save();
                node.vNode?.render();
              },
            });
          });
          if (frameCommands.length > 0) {
            core.history.push(new BatchCommand(frameCommands));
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
            toHide.forEach((node) => {
              node.hide(true, true);
            });
            if (core.history) {
              core.history.push({
                execute: () => {
                  toHide.forEach((node) => node.hide(true, true));
                },
                undo: () => {
                  toHide.forEach((node) => node.show(true, true));
                },
              });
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

          const openedParents = new Set<LNode>();
          toShow.forEach((node) => {
            if (node.list.parentNode && !node.list.parentNode.list.isListOpen) {
              node.list.parentNode.list.isListOpen = true;
              node.list.parentNode.save();
              openedParents.add(node.list.parentNode);
            }
            node.show(true, true);
          });

          if (core.history && toShow.size > 0) {
            const nodesArr = Array.from(toShow);
            const parentsArr = Array.from(openedParents);
            core.history.push({
              execute: () => {
                parentsArr.forEach((p) => {
                  p.list.isListOpen = true;
                  p.save();
                });
                nodesArr.forEach((node) => node.show(true, true));
              },
              undo: () => {
                nodesArr.forEach((node) => node.hide(true, true));
              },
            });
          }
        },
      },
      {
        label: "Порядок ступеньками",
        shortcuts: ["alt+q"],
        execute: () => {},
      },
      {
        label: "Порядок в линию друг за другом",
        shortcuts: ["alt+w"],
        execute: () => {},
      },
      {
        label: "Порядок в линию",
        shortcuts: ["alt+e"],
        execute: () => {},
      },
      {
        label: "Отсортировать",
        shortcuts: ["ctrl+1"],
        execute: async () => {
          const popup = document.querySelector("c-popup-sort") as any;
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
            execute: () => (core.desk?.viewport as any)?.setScale?.(0.5),
          },
          {
            label: "100%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(1),
          },
          {
            label: "150%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(1.5),
          },
          {
            label: "200%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(2),
          },
        ],
      },
    ],
  },
];
