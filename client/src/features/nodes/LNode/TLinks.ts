import type { ILinkDB } from "@shared/types/INodeDB";
import type { ILinks } from "@shared/types/ILNode";
import type { LNode } from "./LNode";

/** Нормализует запись связи, отбрасывая пустые опциональные поля. */
export function cloneLinkDB(link: ILinkDB): ILinkDB {
  const res: ILinkDB = { t: link.t };
  if (link.c !== undefined && link.c !== "") res.c = link.c;
  if (link.w !== undefined && Number.isFinite(link.w)) res.w = link.w;
  if (link.a !== undefined) res.a = link.a;
  if (link.d !== undefined) res.d = link.d;
  return res;
}

/** Компонент исходящих связей ноды (`INodeDB.K`). */
export default class TLinks implements ILinks {
  private owner: LNode;
  private _items: ILinkDB[] = [];

  constructor(owner: LNode) {
    this.owner = owner;
  }

  get items(): readonly ILinkDB[] {
    return this._items;
  }

  add(link: ILinkDB, at?: number): number {
    const normalized = cloneLinkDB(link);
    if (at !== undefined && Number.isFinite(at)) {
      const idx = Math.max(0, Math.min(this._items.length, Math.floor(at)));
      this._items.splice(idx, 0, normalized);
      return idx;
    }
    this._items.push(normalized);
    return this._items.length - 1;
  }

  removeAt(index: number): ILinkDB | undefined {
    if (index < 0 || index >= this._items.length) return undefined;
    const [removed] = this._items.splice(index, 1);
    return removed ? cloneLinkDB(removed) : undefined;
  }

  update(index: number, patch: Partial<ILinkDB>): boolean {
    const current = this._items[index];
    if (!current) return false;
    const next: ILinkDB = {
      ...current,
      ...patch,
      t: patch.t !== undefined ? patch.t : current.t,
    };
    this._items[index] = cloneLinkDB(next);
    return true;
  }

  clear(): void {
    this._items = [];
  }

  toDB(): ILinkDB[] | null {
    if (this._items.length === 0) return null;
    return this._items.map(cloneLinkDB);
  }

  fromDB(raw?: ILinkDB[] | null): void {
    if (!Array.isArray(raw) || raw.length === 0) {
      this._items = [];
      return;
    }
    this._items = raw
      .filter((item) => item && typeof item.t === "number" && Number.isFinite(item.t))
      .map(cloneLinkDB);
  }

  /** Вызывается при изменении связей для сохранения ноды (при необходимости). */
  markDirty(): void {
    this.owner.save();
  }
}
