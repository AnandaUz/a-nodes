import { core, EVENTS } from "@/features/core/core";
import { DisposableComponent } from "@/components/base/DisposableComponent";
import html from "./c-nodes-menu.html?raw";
import "./c-nodes-menu.scss";
import "@/components/c-tri-toggle";
import "a-ui/c-stepper";
import { StyleSection } from "./StyleSection";
import { ShapeSection } from "./ShapeSection";
import { FrameIoSection } from "./FrameIoSection";
import { PageOutSection } from "./PageOutSection";
import { UrlSection } from "./UrlSection";
import { RepeatSection } from "./RepeatSection";
import { DeadlineSection } from "./DeadlineSection";
import { LinkSection } from "./LinkSection";
import type { OptionsBlock } from "./MenuControls";
import { isRerouteNode, isShapeNode } from "@/features/nodes/nodeGuards";

export class CNodesMenu extends DisposableComponent {
  private shapeSection?: ShapeSection;
  private styleSection?: StyleSection;
  private frameIoSection?: FrameIoSection;
  private pageOutSection?: PageOutSection;
  private urlSection?: UrlSection;
  private repeatSection?: RepeatSection;
  private deadlineSection?: DeadlineSection;
  private linkSection?: LinkSection;

  get optionsBlocks(): OptionsBlock[] {
    const blocks: OptionsBlock[] = [];
    if (this.shapeSection) blocks.push(this.shapeSection.block);
    if (this.styleSection) blocks.push(this.styleSection.block);
    if (this.frameIoSection) blocks.push(this.frameIoSection.block);
    if (this.pageOutSection) blocks.push(this.pageOutSection.block);
    if (this.urlSection) blocks.push(this.urlSection.block);
    if (this.deadlineSection) blocks.push(this.deadlineSection.block);
    if (this.linkSection) blocks.push(this.linkSection.block);
    return blocks;
  }

  private syncSections(): void {
    const hasLinks = core.links?.hasSelection() ?? false;
    if (hasLinks) {
      this.shapeSection?.hide();
      this.styleSection?.hide();
      this.frameIoSection?.hide();
      this.pageOutSection?.hide();
      this.urlSection?.hide();
      this.repeatSection?.hide();
      this.deadlineSection?.hide();
      this.linkSection?.render();
      return;
    }

    this.linkSection?.hide();

    if (core.mode.selectedVNodeCount > 0) {
      const selected = Array.from(core.selectManager.selectedNodes.values());
      const nonReroute = selected.filter((n) => !isRerouteNode(n));
      if (nonReroute.length === 0) {
        this.shapeSection?.hide();
        this.styleSection?.hide();
        this.frameIoSection?.hide();
        this.pageOutSection?.hide();
        this.urlSection?.hide();
        this.repeatSection?.hide();
        this.deadlineSection?.hide();
        return;
      }
      const firstNode = nonReroute[0];
      if (isShapeNode(firstNode)) {
        this.shapeSection?.render(firstNode);
        this.styleSection?.hide();
        this.frameIoSection?.hide();
        this.pageOutSection?.hide();
        this.urlSection?.hide();
        this.repeatSection?.render();
        this.deadlineSection?.render();
        return;
      }
      this.shapeSection?.hide();
      this.styleSection?.render();
      this.frameIoSection?.render(firstNode);
      this.pageOutSection?.render(firstNode);
      this.urlSection?.render();
      this.repeatSection?.render();
      this.deadlineSection?.render();
      return;
    }

    this.shapeSection?.hide();
    this.styleSection?.hide();
    this.frameIoSection?.hide();
    this.pageOutSection?.hide();
    this.urlSection?.hide();
    this.repeatSection?.hide();
    this.deadlineSection?.hide();
  }

  connectedCallback() {
    this.listen(this, "pointerdown", (e) => e.stopPropagation());
    this.listen(this, "pointerup", (e) => e.stopPropagation());
    this.listen(this, "click", (e) => e.stopPropagation());
    this.innerHTML = html;

    this.shapeSection = new ShapeSection(this);
    this.styleSection = new StyleSection(this);
    this.frameIoSection = new FrameIoSection(this);
    this.pageOutSection = new PageOutSection(this);
    this.urlSection = new UrlSection(this);
    this.repeatSection = new RepeatSection(this);
    this.deadlineSection = new DeadlineSection(this);
    this.linkSection = new LinkSection(this);

    this.onStore(EVENTS.node.selected, () => this.syncSections());
    this.onStore(EVENTS.node.unselected, () => this.syncSections());
    this.onStore(EVENTS.link.selectionChanged, () => this.syncSections());

    this.syncSections();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
  }
}

if (!customElements.get("c-nodes-menu")) {
  customElements.define("c-nodes-menu", CNodesMenu);
}

if (import.meta.hot) {
  import.meta.hot.invalidate();
}
