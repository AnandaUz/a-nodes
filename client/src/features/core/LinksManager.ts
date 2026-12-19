import {
  DEFAULT_LINK_COLOR,
  DEFAULT_LINK_STYLE,
  type ILinkDB,
  type ILinkStyle,
} from "@shared/types/INodeDB";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { core, EVENTS } from "./core";

export { DEFAULT_LINK_STYLE, type ILinkStyle };

export interface ILinkKey {
  sourceLID: number;
  index: number;
}

export interface ILinkRef extends ILinkKey {
  link: ILinkDB;
}

const STORAGE_KEY_DEFAULT_STYLE = "a-node:defaultLinkStyle:v2";
const LEGACY_STORAGE_KEY_DEFAULT_STYLE = "a-node:defaultLinkStyle";

function linkKeyStr(sourceLID: number, index: number): string {
  return `${sourceLID}:${index}`;
}

/**
 * Менеджер универсальных связей между нодами:
 * - обратный индекс «цель lID -> входящие sourceLID» в памяти
 * - операции add / remove / update с поддержкой индекса
 * - выделение связей и стиль последней выделенной связи
 */
export class LinksManager {
  /** targetLID -> Set<sourceLID> */
  private incomingByTarget = new Map<number, Set<number>>();
  private selected = new Map<string, ILinkKey>();
  private defaultStyle: ILinkStyle = { ...DEFAULT_LINK_STYLE };

  constructor() {
    this.loadDefaultStyle();
  }

  private loadDefaultStyle(): void {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(LEGACY_STORAGE_KEY_DEFAULT_STYLE);
      const raw = localStorage.getItem(STORAGE_KEY_DEFAULT_STYLE);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<ILinkStyle>;
      this.defaultStyle = {
        c:
          typeof parsed.c === "string" &&
          parsed.c !== "" &&
          parsed.c !== DEFAULT_LINK_COLOR
            ? parsed.c
            : undefined,
        w:
          typeof parsed.w === "number" && Number.isFinite(parsed.w) && parsed.w > 0
            ? parsed.w
            : DEFAULT_LINK_STYLE.w,
        a: parsed.a === 0 || parsed.a === 1 ? parsed.a : DEFAULT_LINK_STYLE.a,
        d:
          parsed.d === 0 || parsed.d === 1 || parsed.d === 2
            ? parsed.d
            : DEFAULT_LINK_STYLE.d,
      };
    } catch {
      // Игнорируем ошибки доступа/парсинга localStorage
    }
  }

  private persistDefaultStyle(): void {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(
        STORAGE_KEY_DEFAULT_STYLE,
        JSON.stringify(this.defaultStyle),
      );
    } catch {
      // Игнорируем ошибки доступа к localStorage
    }
  }

  getDefaultStyle(): ILinkStyle {
    return { ...this.defaultStyle };
  }

  setDefaultStyle(patch: Partial<ILinkStyle>): void {
    this.defaultStyle = {
      c:
        "c" in patch
          ? patch.c && patch.c !== DEFAULT_LINK_COLOR
            ? patch.c
            : undefined
          : this.defaultStyle.c,
      w:
        "w" in patch
          ? patch.w && Number.isFinite(patch.w) && patch.w > 0
            ? patch.w
            : DEFAULT_LINK_STYLE.w
          : this.defaultStyle.w,
      a:
        patch.a === 0 || patch.a === 1
          ? patch.a
          : this.defaultStyle.a,
      d:
        patch.d === 0 || patch.d === 1 || patch.d === 2
          ? patch.d
          : this.defaultStyle.d,
    };
    this.persistDefaultStyle();
  }

  clear(): void {
    this.incomingByTarget.clear();
    const hadSelection = this.selected.size > 0;
    this.selected.clear();
    core.linksRenderer?.clearDom();
    if (hadSelection) {
      core.store?.emit(EVENTS.link.selectionChanged, undefined);
    }
  }

  /** Полностью перестраивает обратный индекс по всем нодам текущей страницы. */
  rebuildIndex(): void {
    this.incomingByTarget.clear();
    const nodes = core.nodeManager?.nodes;
    if (!nodes) return;

    for (const node of nodes) {
      const sourceLID = node.lID;
      if (!sourceLID) continue;
      for (const link of node.links.items) {
        this.addToIncomingIndex(sourceLID, link.t);
      }
    }
    core.linksRenderer?.scheduleRenderAll();
  }

  private addToIncomingIndex(sourceLID: number, targetLID: number): void {
    if (!sourceLID || !targetLID) return;
    let set = this.incomingByTarget.get(targetLID);
    if (!set) {
      set = new Set<number>();
      this.incomingByTarget.set(targetLID, set);
    }
    set.add(sourceLID);
  }

  private syncSourceToTargetIndex(sourceNode: LNode, targetLID: number): void {
    const sourceLID = sourceNode.lID;
    if (!sourceLID || !targetLID) return;
    const stillHasTarget = sourceNode.links.items.some((l) => l.t === targetLID);
    if (stillHasTarget) {
      this.addToIncomingIndex(sourceLID, targetLID);
    } else {
      const set = this.incomingByTarget.get(targetLID);
      if (set) {
        set.delete(sourceLID);
        if (set.size === 0) {
          this.incomingByTarget.delete(targetLID);
        }
      }
    }
  }

  /** Возвращает все входящие связи к целевой ноде `targetLID`. */
  getIncoming(targetLID: number): ILinkRef[] {
    const sourceLIDs = this.incomingByTarget.get(targetLID);
    if (!sourceLIDs || sourceLIDs.size === 0 || !core.nodeManager) return [];

    const result: ILinkRef[] = [];
    for (const sourceLID of sourceLIDs) {
      const sourceNode = core.nodeManager.getNodeByLID(sourceLID);
      if (!sourceNode) continue;
      const items = sourceNode.links.items;
      for (let index = 0; index < items.length; index++) {
        const link = items[index]!;
        if (link.t === targetLID) {
          result.push({ sourceLID, index, link });
        }
      }
    }
    return result;
  }

  add(sourceNode: LNode, link: ILinkDB, at?: number, save = true): number {
    const index = sourceNode.links.add(link, at);
    if (sourceNode.lID) {
      this.addToIncomingIndex(sourceNode.lID, link.t);
    }
    if (save) {
      sourceNode.save();
    }
    if (sourceNode.lID) {
      core.linksRenderer?.scheduleUpdateForSourceLID(sourceNode.lID);
    }
    return index;
  }

  removeAt(
    sourceNode: LNode,
    index: number,
    save = true,
  ): ILinkDB | undefined {
    const removed = sourceNode.links.removeAt(index);
    if (!removed) return undefined;
    this.syncSourceToTargetIndex(sourceNode, removed.t);
    if (sourceNode.lID) {
      this.removeSelectionForSource(sourceNode.lID);
    }
    if (save) {
      sourceNode.save();
    }
    if (sourceNode.lID) {
      core.linksRenderer?.scheduleUpdateForSourceLID(sourceNode.lID);
    }
    return removed;
  }

  update(
    sourceNode: LNode,
    index: number,
    patch: Partial<ILinkDB>,
    save = true,
  ): boolean {
    const prev = sourceNode.links.items[index];
    if (!prev) return false;
    const prevTarget = prev.t;
    const updated = sourceNode.links.update(index, patch);
    if (!updated) return false;

    if (patch.t !== undefined && patch.t !== prevTarget) {
      this.syncSourceToTargetIndex(sourceNode, prevTarget);
      if (sourceNode.lID) {
        this.addToIncomingIndex(sourceNode.lID, patch.t);
      }
    }
    if (save) {
      sourceNode.save();
    }
    if (sourceNode.lID) {
      core.linksRenderer?.scheduleUpdateForSourceLID(sourceNode.lID);
    }
    return true;
  }

  /**
   * Удаляет все исходящие и входящие связи ноды без замыкания обходом
   * (например, при переносе ноды на другую страницу).
   */
  detachNodeLinks(node: LNode, save = true): void {
    const hadOutgoing = node.links.items.length > 0;
    if (hadOutgoing) {
      const targets = new Set(node.links.items.map((l) => l.t));
      node.links.clear();
      for (const targetLID of targets) {
        this.syncSourceToTargetIndex(node, targetLID);
      }
      if (node.lID) {
        this.removeSelectionForSource(node.lID);
      }
      if (save) {
        node.save();
      }
    }

    const targetLID = node.lID;
    if (!targetLID) return;

    const incoming = this.getIncoming(targetLID);
    if (incoming.length === 0) return;

    // Группируем по sourceLID и удаляем с конца, чтобы не сбивать индексы
    const bySource = new Map<number, number[]>();
    for (const ref of incoming) {
      let arr = bySource.get(ref.sourceLID);
      if (!arr) {
        arr = [];
        bySource.set(ref.sourceLID, arr);
      }
      arr.push(ref.index);
    }

    for (const [sourceLID, indices] of bySource) {
      const sourceNode = core.nodeManager?.getNodeByLID(sourceLID);
      if (!sourceNode) continue;
      indices.sort((a, b) => b - a);
      for (const idx of indices) {
        this.removeAt(sourceNode, idx, false);
      }
      if (save) {
        sourceNode.save();
      }
    }
  }

  /** Обновляет обратный индекс при смене lID ноды. */
  onNodeLIDReassigned(oldLID: number, newLID: number): void {
    if (!oldLID || !newLID || oldLID === newLID) return;

    // Переносим записи, где нода была целью
    const incomingSources = this.incomingByTarget.get(oldLID);
    if (incomingSources) {
      this.incomingByTarget.delete(oldLID);
      let newSet = this.incomingByTarget.get(newLID);
      if (!newSet) {
        newSet = new Set<number>();
        this.incomingByTarget.set(newLID, newSet);
      }
      for (const src of incomingSources) {
        newSet.add(src === oldLID ? newLID : src);
      }
    }

    // Переносим записи, где нода была источником
    for (const [, sources] of this.incomingByTarget) {
      if (sources.has(oldLID)) {
        sources.delete(oldLID);
        sources.add(newLID);
      }
    }

    // Обновляем ключи выделения
    if (this.selected.size > 0) {
      const updatedSelection: ILinkKey[] = [];
      for (const key of this.selected.values()) {
        updatedSelection.push({
          sourceLID: key.sourceLID === oldLID ? newLID : key.sourceLID,
          index: key.index,
        });
      }
      this.selected.clear();
      for (const key of updatedSelection) {
        this.selected.set(linkKeyStr(key.sourceLID, key.index), key);
      }
    }
  }

  // --- Выделение связей ---

  selectLink(key: ILinkKey, additive = false): void {
    if (!additive) {
      this.selected.clear();
    }
    this.selected.set(linkKeyStr(key.sourceLID, key.index), { ...key });

    const sourceNode = core.nodeManager?.getNodeByLID(key.sourceLID);
    const link = sourceNode?.links.items[key.index];
    if (link) {
      this.setDefaultStyle({
        c: link.c,
        w: link.w ?? DEFAULT_LINK_STYLE.w,
        a: link.a ?? DEFAULT_LINK_STYLE.a,
        d: link.d ?? DEFAULT_LINK_STYLE.d,
      });
    }
    core.store?.emit(EVENTS.link.selectionChanged, undefined);
  }

  unselectLink(key: ILinkKey): void {
    if (this.selected.delete(linkKeyStr(key.sourceLID, key.index))) {
      core.store?.emit(EVENTS.link.selectionChanged, undefined);
    }
  }

  clearSelection(): void {
    if (this.selected.size === 0) return;
    this.selected.clear();
    core.store?.emit(EVENTS.link.selectionChanged, undefined);
  }

  private removeSelectionForSource(sourceLID: number): void {
    let changed = false;
    for (const [strKey, key] of this.selected) {
      if (key.sourceLID === sourceLID) {
        this.selected.delete(strKey);
        changed = true;
      }
    }
    if (changed) {
      core.store?.emit(EVENTS.link.selectionChanged, undefined);
    }
  }

  isSelected(sourceLID: number, index: number): boolean {
    return this.selected.has(linkKeyStr(sourceLID, index));
  }

  getSelectedLinks(): ILinkKey[] {
    return Array.from(this.selected.values());
  }

  hasSelection(): boolean {
    return this.selected.size > 0;
  }

  unmount(): void {
    this.clear();
  }
}
