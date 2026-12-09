import { LNode_TextEdit } from "./LNode_TextEdit";
import VTextEdit from "../VNode/VTextEdit";
import VTextEditClone from "../VNode/VTextEditClone";
import {
  mapOutAncestorsToBreadcrumbs,
  renderLineOfParentsTitle,
} from "../VNode/lineOfParentsTitle";

export class LNode_OutProxy extends LNode_TextEdit {
  targetPageId?: string | undefined;
  remoteNodeId?: string | undefined;
  cloneSourceId?: string | null | undefined;

  constructor() {
    super();
    this.isLockedInOutFrame = true;
  }

  override getVNodeType() {
    return this.cloneSourceId ? VTextEditClone : VTextEdit;
  }

  override save(): void {
    // no-op: read-only virtual proxy never persists
  }

  override turnOn_EditTitleMode(): void {
    // no-op: virtual proxy title is read-only
  }

  override turnOff_EditTitleMode(): void {
    // no-op
  }

  override hide(withChildren: boolean = true, _isSelf: boolean = true): void {
    this.hidden = true;
    this.vNode?.hide();
    if (withChildren && this.list.children?.size) {
      this.list.children.forEach((child) => child.hide(true, false));
    }
  }

  override show(withChildren: boolean = true, _isSelf: boolean = true): void {
    this.hidden = false;
    this.vNode?.show();
    if (withChildren && this.list.children?.size && this.list.isListOpen) {
      this.list.children.forEach((child) => child.show(true, false));
    }
  }

  setLineOfParentsTitle(): void {
    const vNode = this.vNode as VTextEditClone | undefined;
    if (!vNode || !vNode.elLineOfParentsTitle) return;

    const items = mapOutAncestorsToBreadcrumbs(this.outAncestors ?? []);
    renderLineOfParentsTitle(vNode.elLineOfParentsTitle, items);
  }
}
