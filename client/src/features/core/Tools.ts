import { GRID } from "./CONST";

export default {
  stopEvent(e: Event) {
    e.preventDefault();
    e.stopPropagation();
  },
  getCursorIndex(container: HTMLElement, range: Range): number {
    let index = 0;
    if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      const parent = range.startContainer as Element;
      for (let i = 0; i < range.startOffset && i < parent.childNodes.length; i++) {
        const child = parent.childNodes[i];
        if (child) {
          index += child.textContent?.length ?? 0;
        }
      }
      return index;
    }

    const walk = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);

    let node = walk.nextNode();
    while (node) {
      if (node === range.startContainer) {
        index += range.startOffset;
        break;
      }

      index += node.textContent?.length ?? 0;

      // считаем все <br> между этим узлом и следующим текстовым
      let sibling = node.nextSibling;
      while (sibling && sibling.nodeType !== Node.TEXT_NODE) {
        if (sibling instanceof HTMLElement && sibling.tagName === "BR") {
          index += 1;
        }
        sibling = sibling.nextSibling;
      }

      node = walk.nextNode();
    }
    return index;
  },
  getNextWeekday(dayOfWeek: number): Date {
    // 0 = пн, 1 = вт, 2 = ср, 3 = чт, 4 = пт, 5 = сб, 6 = вс
    const today = new Date();
    const current = (today.getDay() + 6) % 7; // конвертируем JS (вс=0) в (пн=0)
    const targetDay = (dayOfWeek - 1 + 7) % 7;
    const diff = (targetDay - current + 7) % 7 || 7;
    const result = new Date(today);
    result.setDate(today.getDate() + diff);
    return result;
  },
  formatDate(date: Date): string {
    const dd = String(date.getDate()).padStart(2, "0");
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const yy = String(date.getFullYear()).slice(-2);
    return `${dd}.${mm}.${yy}`;
  },
  parseDate(str: string | undefined): Date | null {
    if (!str) return null;
    const parts = str.split(".");
    const day = parseInt(parts[0] ?? str);
    const month = parts[1] ? parseInt(parts[1]) - 1 : new Date().getMonth();
    const year = parts[2]
      ? parseInt(parts[2]) < 100
        ? 2000 + parseInt(parts[2])
        : parseInt(parts[2])
      : new Date().getFullYear();

    const d = new Date(year, month, day);
    if (Number.isNaN(d.getTime())) return null;
    return d;
  },
  /** Определяет тип ввода - мышка или тачпад, а также ширину экрана */
  getInputMode() {
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const narrow = window.matchMedia("(max-width: 768px)").matches;
    return { coarse, narrow };
  },
  getDiskPosition(x: number) {
    return Math.round(x / GRID.x) * GRID.x;
  },
  generateObjectId(): string {
    const timestamp = Math.floor(Date.now() / 1000)
      .toString(16)
      .padStart(8, "0");
    const randomBytes = new Uint8Array(8);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(randomBytes);
    } else {
      for (let i = 0; i < 8; i++) {
        randomBytes[i] = Math.floor(Math.random() * 256);
      }
    }
    let randomHex = "";
    for (let i = 0; i < 8; i++) {
      randomHex += randomBytes[i]!.toString(16).padStart(2, "0");
    }
    return timestamp + randomHex;
  },
};
