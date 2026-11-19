import type { LNode } from "./LNode";

export default class TRepeatMode {
  private owner: LNode;
  private _mode = 0;
  private _date: Date | null = null;

  set mode(v: number) {
    this._mode = v;
    this.refreshIndicator();
  }
  get mode() {
    return this._mode;
  }

  constructor(owner: LNode) {
    this.owner = owner;
  }

  setDelay(delay: number) {
    const now = new Date();
    this.date = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + delay,
    );
    this.owner.hide();
  }
  get date() {
    return this._date;
  }
  set date(v: Date | null) {
    if (v && !Number.isNaN(v.getTime())) {
      this._date = new Date(v.getFullYear(), v.getMonth(), v.getDate());
    } else {
      this._date = null;
    }

    this.refreshIndicator();
  }
  refreshIndicator() {
    const vNode = this.owner.vNode;
    if (vNode) {
      if (this.mode > 0 || this._date) {
        vNode.repeatMode?.showIndicator?.();
      } else {
        vNode.repeatMode?.hideIndicator?.();
      }
    }
    const parentNode = this.owner.list.parentNode;
    if (parentNode) {
      parentNode.vNode?.refreshListBtns?.();
    }
  }
  // set showAtDay(date: Date) {}
}
