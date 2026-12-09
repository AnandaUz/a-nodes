import { escapeHtml } from "@/features/core/escapeHtml";
import type { OutAncestorEntry } from "@shared/types/INodeDB";

export type BreadcrumbSeparator = "frame" | "parent";

export interface BreadcrumbItem {
  title: string;
  sepBefore?: BreadcrumbSeparator | undefined;
  className?: string | undefined;
}

export function mapOutAncestorsToBreadcrumbs(
  ancestors: OutAncestorEntry[],
): BreadcrumbItem[] {
  return ancestors.map((entry, idx) => {
    if (typeof entry === "string") {
      return {
        title: entry,
        sepBefore: idx > 0 ? "frame" : undefined,
      };
    }
    return {
      title: entry.title,
      sepBefore: idx > 0 ? (entry.sep ?? "frame") : undefined,
    };
  });
}

const pendingContainers = new Set<HTMLElement>();
let rafScheduled = false;
const hoverBound = new WeakSet<HTMLElement>();

export function updateLineOfParentsOverflow(container: HTMLElement): void {
  if (!container.isConnected) return;

  const inner = container.querySelector(
    ".el-lineOfParentsTitle-inner",
  ) as HTMLElement | null;
  if (!inner) {
    container.classList.remove("is-overflow");
    return;
  }

  if (container.classList.contains("is-overflow")) {
    try {
      if (container.matches(":hover")) return;
    } catch {
      // ignore selector errors in non-browser DOM environments
    }
  }

  const isOverflow = inner.scrollWidth > inner.clientWidth + 1;
  container.classList.toggle("is-overflow", isOverflow);
}

export function scheduleLineOfParentsOverflowCheck(
  container: HTMLElement,
): void {
  pendingContainers.add(container);

  if (typeof requestAnimationFrame !== "function") {
    pendingContainers.delete(container);
    updateLineOfParentsOverflow(container);
    return;
  }

  if (rafScheduled) return;
  rafScheduled = true;

  requestAnimationFrame(() => {
    const batch = Array.from(pendingContainers);
    pendingContainers.clear();
    rafScheduled = false;
    for (const el of batch) {
      updateLineOfParentsOverflow(el);
    }
  });
}

export function renderLineOfParentsTitle(
  container: HTMLElement,
  items: BreadcrumbItem[],
): void {
  container.style.width = "";
  if (items.length === 0) {
    container.innerHTML = "";
    container.classList.remove("is-overflow");
    return;
  }

  const htmlParts: string[] = [];
  for (const item of items) {
    if (item.sepBefore) {
      htmlParts.push(
        `<span class="crumb-sep sep-${item.sepBefore}" aria-hidden="true"></span>`,
      );
    }
    const cls = item.className
      ? `crumb-item ${escapeHtml(item.className)}`
      : "crumb-item";
    htmlParts.push(`<span class="${cls}">${escapeHtml(item.title)}</span>`);
  }

  container.innerHTML = `<div class="el-lineOfParentsTitle-inner">${htmlParts.join("")}</div>`;

  if (!hoverBound.has(container)) {
    hoverBound.add(container);
    container.addEventListener("mouseenter", () => {
      if (!container.classList.contains("is-overflow")) {
        updateLineOfParentsOverflow(container);
      }
      if (container.classList.contains("is-overflow") && container.offsetWidth > 0) {
        container.style.width = `${container.offsetWidth}px`;
      }
    });
    container.addEventListener("mouseleave", () => {
      container.style.width = "";
    });
  }

  scheduleLineOfParentsOverflowCheck(container);
}

export function syncLineOfParentsOverflowFromBody(body: HTMLElement): void {
  const el = body.querySelector(".el-lineOfParentsTitle") as HTMLElement | null;
  if (el && el.childElementCount > 0) {
    updateLineOfParentsOverflow(el);
  }
}
