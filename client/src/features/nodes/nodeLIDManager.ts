import type { LNode } from "./LNode/LNode";
import { core } from "../core/core";

/**
 * @contract
 *   Предусловия: набор узлов nodes на доске.
 *   Постусловия: находит и возвращает наибольший использованный lID среди нод, их списков, фреймов и клонов.
 */
export function calculateMaxLID(nodes: Iterable<LNode>, currentMax: number): number {
  let max = currentMax;
  for (const node of nodes) {
    if (node.lID && node.lID > max) {
      max = node.lID;
    }
    if (node.list?.parentLID && node.list.parentLID > max) {
      max = node.list.parentLID;
    }
    const frame = node.frame;
    if (frame && Array.isArray(frame.parentsLID)) {
      for (const pid of frame.parentsLID) {
        if (typeof pid === "number" && pid > max) {
          max = pid;
        }
      }
    }
    if (node.clones?.mainNodeLID && node.clones.mainNodeLID > max) {
      max = node.clones.mainNodeLID;
    }
  }
  return max;
}

/**
 * Выделяет свободный lID в диапазоне 1..131071 с переиспользованием освобожденных ID.
 */
export function allocateFreeLID(nodes: Iterable<LNode>, currentMax: number): number {
  if (currentMax < 131071) {
    return currentMax + 1;
  }
  const used = new Set<number>();
  for (const node of nodes) {
    if (node.isLockedInOutFrame) continue;
    if (node.lID) used.add(node.lID);
    if (node.list?.parentLID) used.add(node.list.parentLID);
    const frame = node.frame;
    if (frame && Array.isArray(frame.parentsLID)) {
      for (const pid of frame.parentsLID) {
        if (typeof pid === "number") used.add(pid);
      }
    }
    if (node.clones?.mainNodeLID) used.add(node.clones.mainNodeLID);
  }

  for (let id = 1; id <= 131071; id++) {
    if (!used.has(id)) {
      return id;
    }
  }
  console.warn("Все 131071 LID исчерпаны!");
  return 131071;
}

/**
 * Единая процедура дедупликации lID с каскадным переназначением.
 */
export function deduplicateLIDs(
  nodes: Iterable<LNode>,
  nodesByLID: Map<number, LNode>,
  reassignFn: (node: LNode, newLID: number) => void,
  generateLIDFn: () => number,
): boolean {
  let hasReassigned = false;
  const seenLIDs = new Set<number>();
  for (const node of nodes) {
    if (node.isLockedInOutFrame || !node.lID) continue;
    if (seenLIDs.has(node.lID)) {
      const newLID = generateLIDFn();
      reassignFn(node, newLID);
      seenLIDs.add(newLID);
      hasReassigned = true;
    } else {
      seenLIDs.add(node.lID);
      nodesByLID.set(node.lID, node);
    }
  }
  return hasReassigned;
}

/**
 * @contract
 *   Предусловия: node существует в графе.
 *   Постусловия: каскадно переназначает lID узла, обновляет ссылки в дочерних узлах, связанных фреймах и клонах.
 * @invariants
 *   Все зависимые структуры обновляются каскадно без разрыва связей.
 */
export function reassignNodeLID(
  nodes: Iterable<LNode>,
  nodesByLID: Map<number, LNode>,
  node: LNode,
  newLID: number,
  getMaxLID: () => number,
  silent = false,
): void {
  const oldLID = node.lID;
  if (oldLID === newLID) return;

  // Проверяем, остаётся ли oldLID у другой реальной ноды (ситуация коллизии lID)
  let remainingOwner: LNode | undefined;
  if (oldLID) {
    for (const other of nodes) {
      if (other === node || other.isLockedInOutFrame) continue;
      if (other.lID === oldLID) {
        remainingOwner = other;
        break;
      }
    }
  }

  if (oldLID) {
    if (remainingOwner) {
      nodesByLID.set(oldLID, remainingOwner);
    } else if (nodesByLID.get(oldLID) === node) {
      nodesByLID.delete(oldLID);
    }
  }
  node.lID = newLID;
  nodesByLID.set(newLID, node);
  getMaxLID();

  // Каскадное обновление прямых детей этой ноды в списке
  node.list.children?.forEach((child) => {
    if (child.list && !child.isLockedInOutFrame) {
      child.list.parentLID = newLID;
      if (!silent) child.save();
    }
  });

  // Каскадное обновление прямых дочерних фреймов и клонов этой ноды
  if (oldLID) {
    node.frame?.children?.forEach((chFrame) => {
      if (
        !chFrame.isLockedInOutFrame &&
        chFrame.frame &&
        Array.isArray(chFrame.frame.parentsLID) &&
        chFrame.frame.parentsLID.includes(oldLID)
      ) {
        chFrame.frame.parentsLID = chFrame.frame.parentsLID.map((id: number) =>
          id === oldLID ? newLID : id,
        );
        if (!silent) chFrame.save();
      }
    });

    node.clones?.nodes?.forEach((clone) => {
      if (
        !clone.isLockedInOutFrame &&
        clone.clones &&
        clone.clones.mainNode === node
      ) {
        clone.clones.mainNodeLID = newLID;
        if (!silent) clone.save();
      }
    });
  }

  // Глобальный проход по старому oldLID выполняется только если нет коллизии (oldLID не остался у выжившей ноды)
  if (oldLID && !remainingOwner) {
    // Обновляем self-links на самой ноде
    if (node.links.items.length > 0) {
      let selfChanged = false;
      for (let i = 0; i < node.links.items.length; i++) {
        if (node.links.items[i]!.t === oldLID) {
          node.links.update(i, { t: newLID });
          selfChanged = true;
        }
      }
      if (selfChanged && !silent) {
        node.save();
      }
    }

    for (const other of nodes) {
      if (other === node || other.isLockedInOutFrame) continue;
      let changed = false;

      const frame = other.frame;
      if (
        frame &&
        Array.isArray(frame.parentsLID) &&
        frame.parentsLID.includes(oldLID)
      ) {
        frame.parentsLID = frame.parentsLID.map((id: number) =>
          id === oldLID ? newLID : id,
        );
        changed = true;
      }

      if (other.clones && other.clones.mainNodeLID === oldLID) {
        other.clones.mainNodeLID = newLID;
        changed = true;
      }

      if (other.list?.parentLID === oldLID) {
        other.list.parentLID = newLID;
        changed = true;
      }

      if (other.links.items.length > 0) {
        for (let i = 0; i < other.links.items.length; i++) {
          if (other.links.items[i]!.t === oldLID) {
            other.links.update(i, { t: newLID });
            changed = true;
          }
        }
      }

      if (changed && !silent) {
        other.save();
      }
    }

    core.links?.onNodeLIDReassigned(oldLID, newLID);
  }

  if (!silent) {
    node.save();
  }
}

