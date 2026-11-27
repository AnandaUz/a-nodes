import type { LNode_TEClone } from "../LNode/LNode_TEClone";
import { escapeHtml } from "@/features/core/escapeHtml";
import VTextEdit from "./VTextEdit";

export default class VTextEditClone extends VTextEdit {
  elLineOfParentsTitle!: HTMLDivElement;
  declare node: LNode_TEClone;

  init(): void {
    super.init();
    this.body.classList.add("is-clone");
    this.elLineOfParentsTitle = this.body.querySelector(
      ".el-lineOfParentsTitle",
    ) as HTMLDivElement;
  }
  render(measure = true): void {
    super.render(false);
    this.node.setLineOfParentsTitle();

    const title =
      this.node.clones.sourceNode?.title || this.node.title || "$$$$$$";
    if (!this.node.isEditMode && title !== undefined && title !== null) {
      const str = escapeHtml(title).replace(/\n/g, "<br>");
      if (this.titleEl.innerHTML.replace(/<br\s*\/?>/gi, "<br>") !== str) {
        this.titleEl.innerHTML = str;
      }
    }
    this.refreshListBtns();
    if (measure) {
      this.refreshBodyRect();
    }
  }
  bodyInit() {
    super.bodyInit();
    this.body.innerHTML += `
    <div class="el-lineOfParentsTitle"></div>     
`;
  }
}
