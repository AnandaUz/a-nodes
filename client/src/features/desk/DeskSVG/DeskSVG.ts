import bgFrameUrl from "@/assets/bg-m-2.svg";
import { FRAME_BG_PATTERN } from "@/features/core/CONST";

const BASE_FRAME_PATTERN_ID = "bg-frame-pattern-base";

export class DeskSVG {
  private defs!: SVGDefsElement;
  private patterns = new WeakMap<SVGElement, SVGPatternElement>();
  private patternSeq = 0;
  svg: SVGElement;
  linksSvg: SVGElement;
  private bgLayer: SVGGElement;
  arrowLayer: SVGGElement;
  linksLayer: SVGGElement;

  constructor(container: HTMLElement, linksContainer?: HTMLElement) {
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("desk-svg-layer");
    this.svg.style.cssText =
      "position:absolute;top:0;left:0;overflow:visible;pointer-events:none;";

    this.linksSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.linksSvg.classList.add("desk-links-svg");
    this.linksSvg.style.cssText =
      "position:absolute;top:0;left:0;overflow:visible;pointer-events:none;z-index:9100;";

    this.bgLayer = this.createGroup("bg-layer");
    this.arrowLayer = this.createGroup("arrow-layer");
    this.linksLayer = this.createGroup("links-layer");

    this.defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    this.initBaseFramePattern();
    this.svg.append(this.defs, this.bgLayer, this.arrowLayer);
    this.linksSvg.append(this.linksLayer);
    container.prepend(this.svg); // под нодами
    (linksContainer ?? container).append(this.linksSvg); // над подложками фреймов
  }

  private createGroup(cls: string): SVGGElement {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.classList.add(cls);
    return g;
  }

  /** базовый паттерн фона фрейма в <defs> (создаётся один раз) */
  private initBaseFramePattern(): void {
    const ns = "http://www.w3.org/2000/svg";
    const { w, h, color } = FRAME_BG_PATTERN;
    const pattern = document.createElementNS(ns, "pattern");
    pattern.setAttribute("id", BASE_FRAME_PATTERN_ID);
    pattern.setAttribute("patternUnits", "userSpaceOnUse");
    pattern.setAttribute("width", String(w));
    pattern.setAttribute("height", String(h));
    const bg = document.createElementNS(ns, "rect");
    bg.setAttribute("width", String(w));
    bg.setAttribute("height", String(h));
    bg.setAttribute("fill", color);
    const img = document.createElementNS(ns, "image");
    img.setAttribute("href", bgFrameUrl);
    img.setAttribute("width", String(w));
    img.setAttribute("height", String(h));
    pattern.append(bg, img);
    this.defs.appendChild(pattern);
  }

  /** облегчённый паттерн фона фрейма со ссылкой на базовый и сдвигом через patternTransform */
  private createFramePattern(id: string, x = 0, y = 0): SVGPatternElement {
    const ns = "http://www.w3.org/2000/svg";
    const pattern = document.createElementNS(ns, "pattern");
    pattern.setAttribute("id", id);
    pattern.setAttribute("href", `#${BASE_FRAME_PATTERN_ID}`);
    pattern.setAttribute("patternTransform", `translate(${x}, ${y})`);
    this.defs.appendChild(pattern);
    return pattern;
  }
  /** фон фрейма: прямоугольник с паттерном, привязанным к его левому верхнему углу */
  drawFrameRect(x: number, y: number, w: number, h: number) {
    const id = "bg-frame-pattern-" + ++this.patternSeq;
    const rect = this.drawRect(x, y, w, h, `url(#${id})`);
    rect.dataset.frame = "1";
    const pattern = this.createFramePattern(id, x, y);
    this.patterns.set(rect, pattern);
    this.moveRect(rect, x, y, w, h);
    return rect;
  }
  /** обновляет геометрию прямоугольника (и смещение паттерна у фрейма) */
  moveRect(rect: SVGElement, x: number, y: number, w: number, h: number) {
    rect.setAttribute("x", x.toString());
    rect.setAttribute("y", y.toString());
    rect.setAttribute("width", w.toString());
    rect.setAttribute("height", h.toString());
    const p = this.patterns.get(rect);
    if (p) {
      p.setAttribute("patternTransform", `translate(${x}, ${y})`);
    }
  }
  /** удаляет прямоугольник вместе с его паттерном */
  removeRect(rect: SVGElement) {
    this.patterns.get(rect)?.remove();
    this.patterns.delete(rect);
    rect.remove();
  }
  /** рисуем простой прямогуольник, со скругленными углами с заданым цветом */
  drawRect(x: number, y: number, w: number, h: number, color: string) {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", x.toString());
    rect.setAttribute("y", y.toString());
    rect.setAttribute("width", w.toString());
    rect.setAttribute("height", h.toString());
    rect.setAttribute("rx", "5");
    rect.setAttribute("ry", "5");
    rect.setAttribute("fill", color);
    this.bgLayer.appendChild(rect);
    return rect;
  }

  // рисует фон под блоком
  drawBlockBg(
    x: number,
    y: number,
    w: number,
    h: number,
    images: { top: string; main: string; bottom: string },
  ) {
    const foreignObject = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "foreignObject",
    );
    foreignObject.setAttribute("x", x.toString());
    foreignObject.setAttribute("y", y.toString());
    foreignObject.setAttribute("width", w.toString());
    foreignObject.setAttribute("height", h.toString());

    const container = document.createElement("div");
    container.style.width = "100%";
    container.style.height = "100%";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.pointerEvents = "none"; // чтобы фон не перехватывал клики

    if (images?.top) {
      const topImg = document.createElement("img");
      topImg.src = images.top;
      topImg.style.width = "100%";
      topImg.style.objectFit = "cover";
      topImg.style.display = "block";
      container.appendChild(topImg);
    }

    if (images?.main) {
      const mainDiv = document.createElement("div");
      mainDiv.style.flex = "1";
      mainDiv.style.width = "100%";
      mainDiv.style.backgroundImage = `url(${images.main})`;
      mainDiv.style.backgroundSize = "100% auto";
      mainDiv.style.backgroundRepeat = "repeat-y";
      container.appendChild(mainDiv);
    }

    if (images?.bottom) {
      const bottomImg = document.createElement("img");
      bottomImg.src = images.bottom;
      bottomImg.style.width = "100%";
      bottomImg.style.objectFit = "cover";
      bottomImg.style.display = "block";
      container.appendChild(bottomImg);
    }

    foreignObject.appendChild(container);
    this.bgLayer.appendChild(foreignObject);
  }

  clear() {
    this.bgLayer.innerHTML = "";
    this.arrowLayer.innerHTML = "";
    this.defs.innerHTML = "";
    this.initBaseFramePattern();
  }
  destroy() {
    this.svg.remove();
  }
}
