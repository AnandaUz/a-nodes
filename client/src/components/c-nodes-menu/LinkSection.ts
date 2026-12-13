import type { ILinkDB } from "@shared/types/INodeDB";
import { core } from "@/features/core/core";
import { BatchCommand } from "@/features/core/history";
import { UpdateLinkCommand } from "@/features/core/commands/linkCommands";
import {
  DEFAULT_LINK_STYLE,
  type ILinkStyle,
} from "@/features/core/LinksManager";
import { OptionsBlock, BtnGroup, type IBtnData } from "./MenuControls";

const WIDTH_PRESETS = [1, 2, 3, 5] as const;

export class LinkSection {
  block: OptionsBlock;
  private colorGroup: BtnGroup;
  private widthGroup: BtnGroup;
  private arrowGroup: BtnGroup;
  private directionGroup: BtnGroup;

  constructor(container: HTMLElement) {
    const linkBlock = container.querySelector(".link-style-block") as HTMLElement;
    this.block = new OptionsBlock(linkBlock);

    const colorEl = container.querySelector(".link-color") as HTMLDivElement;
    const colorCount = 10;
    const colorBtns: IBtnData[] = [];
    for (let i = 0; i < colorCount; i++) {
      const v = Math.round((i * 360) / colorCount);
      const color = `hsl(${v}, 70%, 45%)`;
      colorBtns.push({
        value: color,
        bgColor: color,
      });
    }
    this.colorGroup = new BtnGroup(colorBtns, colorEl, (value) => {
      this.applyPatch({ c: value || undefined });
    });

    const widthEl = container.querySelector(".link-width") as HTMLDivElement;
    const widthBtns: IBtnData[] = WIDTH_PRESETS.map((w) => ({
      text: `${w}px`,
      value: String(w),
    }));
    this.widthGroup = new BtnGroup(widthBtns, widthEl, (value) => {
      const w = value ? Number(value) : DEFAULT_LINK_STYLE.w ?? 2;
      this.applyPatch({ w });
    });

    const arrowEl = container.querySelector(".link-arrow") as HTMLDivElement;
    const arrowBtns: IBtnData[] = [
      { text: "Без стрелки", value: "0" },
      { text: "Стрелка", value: "1" },
    ];
    this.arrowGroup = new BtnGroup(arrowBtns, arrowEl, (value) => {
      if (value === undefined) {
        this.render();
        return;
      }
      this.applyPatch({ a: Number(value) as 0 | 1 });
    });

    const dirEl = container.querySelector(".link-direction") as HTMLDivElement;
    const dirBtns: IBtnData[] = [
      { text: "Цель", value: "0" },
      { text: "Источ.", value: "1" },
      { text: "Оба", value: "2" },
    ];
    this.directionGroup = new BtnGroup(dirBtns, dirEl, (value) => {
      if (value === undefined) {
        this.render();
        return;
      }
      this.applyPatch({ d: Number(value) as 0 | 1 | 2 });
    });

    this.block.setRender(() => {
      const selected = core.links?.getSelectedLinks() ?? [];
      if (selected.length === 0) {
        this.block.hide();
        return;
      }

      this.block.show();
      const first = selected[0]!;
      const link = core.nodeManager?.getNodeByLID(first.sourceLID)?.links.items[
        first.index
      ];
      if (!link) return;

      this.colorGroup.setActiveBtn(link.c || "", true);
      this.widthGroup.setActiveBtn(
        String(link.w ?? DEFAULT_LINK_STYLE.w ?? 2),
        true,
      );
      this.arrowGroup.setActiveBtn(
        String(link.a ?? DEFAULT_LINK_STYLE.a),
        true,
      );
      this.directionGroup.setActiveBtn(
        String(link.d ?? DEFAULT_LINK_STYLE.d),
        true,
      );
    });
  }

  private applyPatch(patch: Partial<ILinkDB>): void {
    const selected = core.links?.getSelectedLinks() ?? [];
    if (selected.length === 0) return;

    const commands = selected.map(
      (key) => new UpdateLinkCommand(key.sourceLID, key.index, patch),
    );
    const cmd = commands.length === 1 ? commands[0]! : new BatchCommand(commands);
    core.history.execute(cmd);

    const stylePatch: Partial<ILinkStyle> = {};
    if ("c" in patch) stylePatch.c = patch.c;
    if ("w" in patch) stylePatch.w = patch.w;
    if (patch.a === 0 || patch.a === 1) stylePatch.a = patch.a;
    if (patch.d === 0 || patch.d === 1 || patch.d === 2) stylePatch.d = patch.d;
    core.links.setDefaultStyle(stylePatch);

    this.render();
  }

  render() {
    this.block.render();
  }

  hide() {
    this.block.hide();
  }
}
