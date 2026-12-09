import type { LNode } from "./LNode/LNode";
import { core } from "../core/core";

export function getRectForNodes(nodes: Iterable<LNode>): DOMRect {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  let count = 0;

  for (const node of nodes) {
    const vNode = node.vNode;
    if (!vNode) continue;
    const r = vNode.bodyRect;
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
    count++;
  }
  if (count === 0) {
    return new DOMRect(0, 0, 0, 0);
  }
  return new DOMRect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
}

export function gatherSubtree(
  node: LNode,
  visited: Set<LNode> = new Set(),
  result: Set<LNode> = new Set(),
): Set<LNode> {
  if (!node || visited.has(node)) return result;
  visited.add(node);

  if (node.list.children) {
    for (const child of node.list.children) {
      result.add(child);
      gatherSubtree(child, visited, result);
    }
  }
  return result;
}

export function syncNodeDOMVisibility(node: LNode): void {
  if (node.hidden || node.inTrash) {
    node.vNode?.hide?.();
  } else {
    if (!node.vNode && core.nodeRenderer) {
      core.nodeRenderer.createVNode(node);
    } else {
      node.vNode?.show?.();
    }
  }
}

export function applyTreeVisibility(parent: LNode): void {
  if (!parent.list.children?.size) return;
  const list = parent.list;
  parent.list.children.forEach((child) => {
    if (parent.hidden || !list.isListOpen) {
      child.hidden = true;
    } else {
      if (child.hiddenBD && list.isHiddenOpen) {
        child.hidden = false;
      } else if (child.hiddenBD) {
        child.hidden = true;
      } else {
        child.hidden = false;
      }
    }
    syncNodeDOMVisibility(child);
    applyTreeVisibility(child);
  });
}

export function findNodeByLID(
  nodes: Iterable<LNode>,
  lID: number,
): LNode | undefined {
  for (const node of nodes) {
    if (node.lID === lID) {
      return node;
    }
  }
  return undefined;
}

export function getMaxLID(nodes: Iterable<LNode>): number {
  let max = 1;
  for (const node of nodes) {
    if (node.lID && node.lID > max) {
      max = node.lID;
    }
  }
  return max;
}

export function generateLID(nodes: Iterable<LNode>): number {
  return getMaxLID(nodes) + 1;
}

export function ensureLID(nodes: Iterable<LNode>, node: LNode): number {
  if (core.nodeManager) {
    return core.nodeManager.ensureLID(node);
  }
  if (!node.lID) {
    node.lID = generateLID(nodes);
    node.save();
  }
  return node.lID;
}
