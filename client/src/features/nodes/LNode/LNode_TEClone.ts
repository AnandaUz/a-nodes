import { LNode } from "./LNode";
import { LNode_TextEdit } from "./LNode_TextEdit";
import VTextEditClone from "../VNode/VTextEditClone";
import { core } from "@/features/core/core";
import { createTitleHistoryCommand } from "@/features/core/commands/historyCommands";
import type VTextEdit from "../VNode/VTextEdit";
import {
  mapOutAncestorsToBreadcrumbs,
  renderLineOfParentsTitle,
  type BreadcrumbItem,
  type BreadcrumbSeparator,
} from "../VNode/lineOfParentsTitle";

export class LNode_TEClone extends LNode_TextEdit {
  declare vNode?: VTextEditClone;

  constructor() {
    super();

    this.list.onTotalIndexChanged((v: number) => {
      this.setRating(v);
    });
  }
  init(): void {
    super.init();
    this.forCompatibility(Boolean(core.nodeManager?.isHydrating));
  }
  setRating(v: number) {
    const vNode = this.vNode;
    if (!vNode) return;

    (this.clones.mainNode?.vNode as VTextEdit)?.setRating(
      v,
      this.list.mainParent?.lID ?? 0,
    );
  }

  collectParentsBreadcrumbs(): BreadcrumbItem[] {
    if (
      this.isLockedInOutFrame &&
      this.outAncestors &&
      this.outAncestors.length > 0
    ) {
      return mapOutAncestorsToBreadcrumbs(this.outAncestors);
    }

    const startMain =
      this.clones.mainNode ||
      (this.clones.mainNodeLID
        ? core.nodeManager?.getNodeByLID(this.clones.mainNodeLID)
        : undefined);
    if (!startMain) return [];

    const getTitle = (node: LNode): string => {
      if (node instanceof LNode_TextEdit) {
        return node.clones?.sourceNode?.title || node.title || "";
      }
      return node.title || "";
    };

    const items: BreadcrumbItem[] = [];
    const visitedClones = new Set<LNode>([this]);
    const visitedAncestors = new Set<LNode>();

    const pushCrumb = (title: string, sep: BreadcrumbSeparator) => {
      if (!title) return;
      if (items.length > 0 && items[items.length - 1]?.title === title) return;
      items.push({
        title,
        sepBefore: items.length > 0 ? sep : undefined,
      });
    };

    let currentClone: LNode = this;
    let currentMain: LNode | undefined = startMain;
    let cloneDepth = 20;

    while (currentMain && cloneDepth-- > 0) {
      visitedClones.add(currentMain);

      const stepNodes: LNode[] = [];
      let isFrameFallback = false;

      const stepVisited = new Set<LNode>([currentMain]);
      let sNode: LNode = currentMain;
      let depth = 20;
      while (sNode.list.parentNode && depth-- > 0) {
        sNode = sNode.list.parentNode;
        if (stepVisited.has(sNode)) break;
        stepVisited.add(sNode);
        stepNodes.push(sNode);
      }

      if (stepNodes.length === 0) {
        const mainParent = currentMain.list?.mainParent;
        if (mainParent && mainParent !== currentMain) {
          stepNodes.push(mainParent);
        }
      }

      if (stepNodes.length === 0) {
        const frameNode = (currentMain as LNode_TextEdit).frame?.frameNode;
        if (frameNode && frameNode !== currentMain) {
          stepNodes.push(frameNode);
        }
      }

      if (stepNodes.length === 0 && items.length === 0 && currentClone === this) {
        const subFrame = (this.list.parentNode ||
          this.list.mainParent) as LNode_TextEdit | null;
        if (subFrame?.frame) {
          isFrameFallback = true;
          if (subFrame.frame.parents.size > 0) {
            for (const p of subFrame.frame.parents) {
              stepNodes.push(p.node);
            }
          }
          if (stepNodes.length === 0 && subFrame.frame.parentsLID.length > 0) {
            for (const lid of subFrame.frame.parentsLID) {
              const pNode = core.nodeManager?.getNodeByLID(lid);
              if (pNode) {
                stepNodes.push(pNode);
              }
            }
          }
        }
      }

      let addedFirstInStep = false;
      for (const node of stepNodes) {
        if (visitedAncestors.has(node)) continue;
        visitedAncestors.add(node);
        const title = getTitle(node);
        if (!title) continue;
        const sep: BreadcrumbSeparator =
          !addedFirstInStep || isFrameFallback ? "frame" : "parent";
        pushCrumb(title, sep);
        addedFirstInStep = true;
      }

      if (currentMain.isLockedInOutFrame) {
        if (currentMain.outAncestors && currentMain.outAncestors.length > 0) {
          const mapped = mapOutAncestorsToBreadcrumbs(currentMain.outAncestors);
          mapped.forEach((item, idx) => {
            pushCrumb(
              item.title,
              idx === 0 ? "frame" : (item.sepBefore ?? "frame"),
            );
          });
        }
        break;
      }

      let nextMain: LNode | undefined = currentMain.clones?.mainNode;
      if (!nextMain && currentMain.clones?.mainNodeLID) {
        nextMain = core.nodeManager?.getNodeByLID(currentMain.clones.mainNodeLID);
      }
      if (!nextMain || visitedClones.has(nextMain)) break;

      currentClone = currentMain;
      currentMain = nextMain;
    }

    return items;
  }

  setLineOfParentsTitle() {
    const vNode = this.vNode;
    if (!vNode || !vNode.elLineOfParentsTitle) return;
    renderLineOfParentsTitle(
      vNode.elLineOfParentsTitle,
      this.collectParentsBreadcrumbs(),
    );
  }
  onInput(_inputType?: string) {
    const vNode = this.vNode;
    // this.setTitleText(vNode.titleEl.innerText);
    const sourceNode = this.clones.sourceNode;
    if (sourceNode && vNode && sourceNode instanceof LNode_TextEdit) {
      const rawText = vNode.titleEl.innerText;
      const normalized = rawText.trim() === "" ? "" : rawText;
      sourceNode.setTitleText(normalized, true, this);
      sourceNode.title = normalized;
      sourceNode.save();
    }
  }

  getVNodeType() {
    return VTextEditClone;
  }
  override turnOn_EditTitleMode() {
    if (this.isLockedInOutFrame || !this.clones.sourceNode) return;
    super.turnOn_EditTitleMode();
  }
  turnOff_EditTitleMode() {
    if (!this.editState.transition("committing")) return;
    try {
      this.commitCloneEdit();
    } finally {
      this.editState.transition("idle");
    }
  }

  private commitCloneEdit() {
    core.mode.textEditing = false;
    core.mode.textNode = false;
    document.removeEventListener("keydown", this.turnOf_edit_byEsc);

    const vNode = this.vNode;
    if (vNode) {
      vNode.body.classList.remove("is-editing");
      vNode.titleEl.contentEditable = "false";
      vNode.render(false);
      vNode.refreshBodyRect();
    }

    if (this.isLockedInOutFrame || !this.clones.sourceNode) {
      this.startTitle = undefined;
      return;
    }

    const sourceNode = this.clones.sourceNode as LNode_TextEdit;
    const text = (sourceNode.title || "").trim();
    if (!text) {
      core.nodeManager.hardDeleteNode(this);
      core.nodeManager.hardDeleteNode(sourceNode);
      this.startTitle = undefined;
      return;
    }

    sourceNode.save();
    const oldTitle = sourceNode.startTitle ?? this.startTitle;
    const newTitle = sourceNode.title;
    if (oldTitle !== undefined && oldTitle !== newTitle && core.history) {
      core.history.push(
        createTitleHistoryCommand(sourceNode, oldTitle, newTitle ?? ""),
      );
    }
    sourceNode.startTitle = undefined;
    this.startTitle = undefined;
  }
  protected _cachedTitle: string | undefined;

  // перезаписываю родительские title getters/setters
  set title(v: string | undefined) {
    this._cachedTitle = v;
  }
  get title(): string | undefined {
    const src = this.clones?.sourceNode;
    if (src && src !== this) {
      return src.title ?? this._cachedTitle;
    }
    return this._cachedTitle;
  }

  selectPost() {
    const sourceNode = (this.clones.sourceNode || this.clones.mainNode) as
      | LNode_TextEdit
      | undefined;
    sourceNode?.highlight();
    sourceNode?.clones.doForAll((node) =>
      (node as LNode_TextEdit).highlight(),
    );
  }

  unselect() {
    super.unselect();
    this.cleanupHighlight();
  }

  override remove() {
    this.cleanupHighlight();
    if (core.selectManager) {
      core.selectManager.unselectNode(this);
    } else {
      this.unselect();
    }
    super.remove();
  }

  cleanupHighlight() {
    const sourceNode = (this.clones.sourceNode || this.clones.mainNode) as
      | LNode_TextEdit
      | undefined;
    if (!sourceNode) return;

    const hasOtherSelectedClone = Array.from(
      sourceNode.clones?.nodes || [],
    ).some((node) => node !== this && node.isSelected);

    if (!sourceNode.isSelected && !hasOtherSelectedClone) {
      sourceNode.unhighlight();
      sourceNode.clones?.doForAll((node) => {
        if (!node.isSelected) {
          (node as LNode_TextEdit).unhighlight();
        }
      });
    }
  }
}
