import { LNode } from "./LNode";
import { LNode_TextEdit } from "./LNode_TextEdit";
import VTextEditClone from "../VNode/VTextEditClone";
import { core } from "@/features/core/core";
import { escapeHtml } from "@/features/core/escapeHtml";
import { createTitleHistoryCommand } from "@/features/core/commands/historyCommands";
import type VTextEdit from "../VNode/VTextEdit";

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

  setLineOfParentsTitle() {
    const vNode = this.vNode;
    if (!vNode || !vNode.elLineOfParentsTitle) return;
    vNode.elLineOfParentsTitle.innerHTML = "";

    if (
      this.isLockedInOutFrame &&
      this.outAncestors &&
      this.outAncestors.length > 0
    ) {
      vNode.elLineOfParentsTitle.innerHTML = this.outAncestors
        .map((s) => `<span>${escapeHtml(s)}</span>`)
        .join("");
      return;
    }

    const mainNode = this.clones.mainNode;
    if (!mainNode) return;

    const getTitle = (node: LNode): string => {
      if (node instanceof LNode_TextEdit) {
        return node.clones?.sourceNode?.title || node.title || "";
      }
      return node.title || "";
    };

    const parentsTitles: string[] = [];
    let sNode: LNode = mainNode;
    let t = 10;
    while (sNode.list.parentNode) {
      sNode = sNode.list.parentNode;
      const title = getTitle(sNode);
      if (title && !parentsTitles.includes(title)) parentsTitles.push(title);
      if (t-- < 0) break;
    }

    if (parentsTitles.length === 0) {
      const mainParent = mainNode.list?.mainParent;
      if (mainParent && mainParent !== mainNode) {
        const title = getTitle(mainParent);
        if (title && !parentsTitles.includes(title)) {
          parentsTitles.push(title);
        }
      }
    }

    if (parentsTitles.length === 0) {
      const frameNode = (mainNode as LNode_TextEdit).frame?.frameNode;
      if (frameNode && frameNode !== mainNode) {
        const title = getTitle(frameNode);
        if (title && !parentsTitles.includes(title)) {
          parentsTitles.push(title);
        }
      }
    }

    if (parentsTitles.length === 0) {
      const subFrame = (this.list.parentNode ||
        this.list.mainParent) as LNode_TextEdit | null;
      if (subFrame?.frame) {
        if (subFrame.frame.parents.size > 0) {
          for (const p of subFrame.frame.parents) {
            const title = getTitle(p.node);
            if (title && !parentsTitles.includes(title)) {
              parentsTitles.push(title);
            }
          }
        }
        if (
          parentsTitles.length === 0 &&
          subFrame.frame.parentsLID.length > 0
        ) {
          for (const lid of subFrame.frame.parentsLID) {
            const pNode = core.nodeManager?.getNodeByLID(lid);
            if (pNode) {
              const title = getTitle(pNode);
              if (title && !parentsTitles.includes(title)) {
                parentsTitles.push(title);
              }
            }
          }
        }
      }
    }

    vNode.elLineOfParentsTitle.innerHTML = parentsTitles
      .map((s) => `<span>${escapeHtml(s)}</span>`)
      .join("");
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
