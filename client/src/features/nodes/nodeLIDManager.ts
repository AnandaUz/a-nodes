import type { LNode } from "./LNode/LNode";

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
      child.save();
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
        chFrame.save();
      }
    });

    node.clones?.nodes?.forEach((clone) => {
      if (
        !clone.isLockedInOutFrame &&
        clone.clones &&
        clone.clones.mainNode === node
      ) {
        clone.clones.mainNodeLID = newLID;
        clone.save();
      }
    });
  }

  // Глобальный проход по старому oldLID выполняется только если нет коллизии (oldLID не остался у выжившей ноды)
  if (oldLID && !remainingOwner) {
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

      if (changed) {
        other.save();
      }
    }
  }

  node.save();
}

