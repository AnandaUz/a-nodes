import type { ILinkDB } from "@shared/types/INodeDB";
import type { Command } from "@features/core/interfaces";
import { BatchCommand } from "@features/core/history";
import { core } from "@features/core/core";
import { cloneLinkDB } from "@features/nodes/LNode/TLinks";
import type { LNode } from "@features/nodes/LNode/LNode";
import { NODE_TYPES } from "@features/nodes/node-registry";
import { REROUTE_SIZE } from "@features/nodes/VNode/VReroute";
import {
  computeDissolvePlan,
  type IDissolveInputLink,
} from "@features/links/linkDissolve";

export class AddLinkCommand implements Command {
  private sourceLID: number;
  private sourceId?: string | undefined;
  private link: ILinkDB;
  private at?: number | undefined;
  private insertedIndex?: number | undefined;

  constructor(sourceLID: number, link: ILinkDB, at?: number, sourceId?: string) {
    this.sourceLID = sourceLID;
    this.sourceId = sourceId;
    this.link = cloneLinkDB(link);
    this.at = at;
  }

  execute(): void {
    const sourceNode =
      (this.sourceId ? core.nodeManager?.getNodeById(this.sourceId) : undefined) ??
      core.nodeManager?.getNodeByLID(this.sourceLID);
    if (!sourceNode || !core.links) return;
    this.insertedIndex = core.links.add(sourceNode, this.link, this.at);
  }

  undo(): void {
    const sourceNode =
      (this.sourceId ? core.nodeManager?.getNodeById(this.sourceId) : undefined) ??
      core.nodeManager?.getNodeByLID(this.sourceLID);
    if (!sourceNode || !core.links || this.insertedIndex === undefined) return;
    core.links.removeAt(sourceNode, this.insertedIndex);
  }
}

export class RemoveLinksCommand implements Command {
  private entries: IDissolveInputLink[];

  constructor(entries: IDissolveInputLink[]) {
    this.entries = entries.map((e) => ({
      sourceLID: e.sourceLID,
      index: e.index,
      link: cloneLinkDB(e.link),
    }));
  }

  execute(): void {
    if (!core.nodeManager || !core.links || this.entries.length === 0) return;

    const bySource = new Map<number, IDissolveInputLink[]>();
    for (const entry of this.entries) {
      let arr = bySource.get(entry.sourceLID);
      if (!arr) {
        arr = [];
        bySource.set(entry.sourceLID, arr);
      }
      arr.push(entry);
    }

    for (const [sourceLID, list] of bySource) {
      const sourceNode = core.nodeManager.getNodeByLID(sourceLID);
      if (!sourceNode) continue;
      const sortedDesc = [...list].sort((a, b) => b.index - a.index);
      for (const item of sortedDesc) {
        core.links.removeAt(sourceNode, item.index, false);
      }
      sourceNode.save();
    }
  }

  undo(): void {
    if (!core.nodeManager || !core.links || this.entries.length === 0) return;

    const bySource = new Map<number, IDissolveInputLink[]>();
    for (const entry of this.entries) {
      let arr = bySource.get(entry.sourceLID);
      if (!arr) {
        arr = [];
        bySource.set(entry.sourceLID, arr);
      }
      arr.push(entry);
    }

    for (const [sourceLID, list] of bySource) {
      const sourceNode = core.nodeManager.getNodeByLID(sourceLID);
      if (!sourceNode) continue;
      const sortedAsc = [...list].sort((a, b) => a.index - b.index);
      for (const item of sortedAsc) {
        core.links.add(sourceNode, item.link, item.index, false);
      }
      sourceNode.save();
    }
  }
}

export class UpdateLinkCommand implements Command {
  private sourceLID: number;
  private index: number;
  private patch: Partial<ILinkDB>;
  private before?: ILinkDB | undefined;

  constructor(sourceLID: number, index: number, patch: Partial<ILinkDB>) {
    this.sourceLID = sourceLID;
    this.index = index;
    this.patch = { ...patch };
    const sourceNode = core.nodeManager?.getNodeByLID(sourceLID);
    const current = sourceNode?.links.items[index];
    if (current) {
      this.before = cloneLinkDB(current);
    }
  }

  execute(): void {
    const sourceNode = core.nodeManager?.getNodeByLID(this.sourceLID);
    if (!sourceNode || !core.links) return;
    if (!this.before) {
      const current = sourceNode.links.items[this.index];
      if (current) {
        this.before = cloneLinkDB(current);
      }
    }
    core.links.update(sourceNode, this.index, this.patch);
  }

  undo(): void {
    const sourceNode = core.nodeManager?.getNodeByLID(this.sourceLID);
    if (!sourceNode || !core.links || !this.before) return;
    core.links.update(sourceNode, this.index, {
      t: this.before.t,
      c: this.before.c,
      w: this.before.w,
      a: this.before.a,
      d: this.before.d,
    });
  }
}

function collectNodesLinks(nodes: Iterable<LNode>): IDissolveInputLink[] {
  const seen = new Set<string>();
  const affectedLinks: IDissolveInputLink[] = [];
  if (!core.links) return affectedLinks;

  for (const node of nodes) {
    const lid = node.lID;
    if (!lid) continue;

    const outgoing = node.links.items;
    for (let i = 0; i < outgoing.length; i++) {
      const key = `${lid}:${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      affectedLinks.push({
        sourceLID: lid,
        index: i,
        link: outgoing[i]!,
      });
    }

    const incoming = core.links.getIncoming(lid);
    for (const ref of incoming) {
      const key = `${ref.sourceLID}:${ref.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      affectedLinks.push({
        sourceLID: ref.sourceLID,
        index: ref.index,
        link: ref.link,
      });
    }
  }
  return affectedLinks;
}

/**
 * Создаёт команды замены связи A -> B на две связи A -> N и N -> B
 * с сохранением стиля исходной связи (для вставки ноды в связь и re-route).
 */
export function createSplitLinkCommands(
  entry: IDissolveInputLink,
  middleNode: LNode,
): Command[] {
  const middleLID = core.nodeManager?.ensureLID(middleNode);
  if (!middleLID) return [];
  if (entry.sourceLID === middleLID || entry.link.t === middleLID) {
    return [];
  }

  const linkAN: ILinkDB = {
    ...cloneLinkDB(entry.link),
    t: middleLID,
  };
  const linkNB: ILinkDB = {
    ...cloneLinkDB(entry.link),
    t: entry.link.t,
  };

  return [
    new RemoveLinksCommand([entry]),
    new AddLinkCommand(entry.sourceLID, linkAN, entry.index),
    new AddLinkCommand(middleLID, linkNB),
  ];
}

/**
 * Создаёт reroute-ноду в указанных мировых координатах и разбивает связь A -> B
 * на A -> R и R -> B с сохранением стиля в одной записи истории.
 */
export function createRerouteOnLink(
  sourceLID: number,
  index: number,
  worldX: number,
  worldY: number,
): LNode | null {
  const manager = core.nodeManager;
  if (!manager || !core.links) return null;

  const sourceNode = manager.getNodeByLID(sourceLID);
  const link = sourceNode?.links.items[index];
  if (!sourceNode || !link) return null;

  const half = REROUTE_SIZE / 2;
  const x = Math.round(worldX - half);
  const y = Math.round(worldY - half);
  const isPlanMode = Boolean(core.mode?.planMode);

  const rerouteNode = manager.createNode({
    x,
    y: isPlanMode ? 0 : y,
    type: NODE_TYPES.REROUTE.id,
    planY: isPlanMode ? y : undefined,
    planReroute: isPlanMode ? true : undefined,
  });
  rerouteNode.x = x;
  rerouteNode.y = isPlanMode ? 0 : y;
  if (isPlanMode) {
    rerouteNode.planY = y;
    rerouteNode.planReroute = true;
  }

  core.nodeRenderer?.createVNode(rerouteNode);
  rerouteNode.save();

  const splitCmds = createSplitLinkCommands(
    { sourceLID, index, link },
    rerouteNode,
  );
  if (splitCmds.length === 0) {
    manager.putNodeInTrash(rerouteNode, false);
    return null;
  }

  for (const cmd of splitCmds) {
    cmd.execute();
  }

  core.links.clearSelection();
  if (core.selectManager) {
    core.selectManager.clearSelection();
    core.selectManager.selectNode(rerouteNode);
  }

  const createNodeCmd: Command = {
    execute: () => manager.restoreNodeFromTrash(rerouteNode),
    undo: () => manager.putNodeInTrash(rerouteNode, false),
  };

  core.history.push(new BatchCommand([createNodeCmd, ...splitCmds]));
  return rerouteNode;
}

/**
 * Создаёт команду удаления всех входящих и исходящих связей переданных нод
 * без замыкания обходом (используется при выносе ноды с зажатым Alt).
 */
export function createDetachNodesLinksCommand(
  nodes: Iterable<LNode>,
): RemoveLinksCommand | null {
  const affectedLinks = collectNodesLinks(nodes);
  if (affectedLinks.length === 0) return null;
  return new RemoveLinksCommand(affectedLinks);
}

/**
 * Создаёт команду удаления связей удаляемых нод с замыканием обходом A -> B.
 * Возвращает `null`, если у нод нет ни входящих, ни исходящих связей.
 */
export function createDissolveLinksCommand(nodes: LNode[]): Command | null {
  if (!core.links) return null;

  const deletedLIDs = new Set<number>();
  for (const node of nodes) {
    if (node.lID) {
      deletedLIDs.add(node.lID);
    }
  }
  if (deletedLIDs.size === 0) return null;

  const affectedLinks = collectNodesLinks(nodes);

  const plan = computeDissolvePlan(deletedLIDs, affectedLinks);
  if (plan.toRemove.length === 0 && plan.toAdd.length === 0) {
    return null;
  }

  const commands: Command[] = [];
  if (plan.toRemove.length > 0) {
    commands.push(new RemoveLinksCommand(plan.toRemove));
  }
  for (const item of plan.toAdd) {
    commands.push(new AddLinkCommand(item.sourceLID, item.link));
  }

  return new BatchCommand(commands);
}
