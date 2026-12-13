import { describe, expect, it } from "vitest";
import { LNode } from "../../nodes/LNode/LNode";
import { NODE_TYPES } from "../../nodes/node-registry";
import { dateToPlanX } from "../planScale";
import {
  buildPlanListAncestorBreadcrumbs,
  getEffectiveNodeCoords,
  isNodeVisibleInMode,
} from "../planVisibility";

describe("planVisibility — фильтрация и координаты на !стрПлан", () => {
  it("показывает на !стрПлан только ноды с дедлайном и planReroute", () => {
    const withDeadline = new LNode();
    withDeadline.type = NODE_TYPES.TEXT_EDIT.id;
    withDeadline.deadline = "2026-01-05";

    const withoutDeadline = new LNode();
    withoutDeadline.type = NODE_TYPES.TEXT_EDIT.id;

    const hiddenInCollapsedList = new LNode();
    hiddenInCollapsedList.type = NODE_TYPES.TEXT_EDIT.id;
    hiddenInCollapsedList.deadline = "2026-01-06";
    hiddenInCollapsedList.hidden = true;

    const deferredHidden = new LNode();
    deferredHidden.type = NODE_TYPES.TEXT_EDIT.id;
    deferredHidden.deadline = "2026-01-06";
    deferredHidden.hiddenBD = true;

    const normalReroute = new LNode();
    normalReroute.type = NODE_TYPES.REROUTE.id;
    normalReroute.planReroute = false;

    const planReroute = new LNode();
    planReroute.type = NODE_TYPES.REROUTE.id;
    planReroute.planReroute = true;

    expect(isNodeVisibleInMode(withDeadline, true)).toBe(true);
    expect(isNodeVisibleInMode(withoutDeadline, true)).toBe(false);
    expect(isNodeVisibleInMode(hiddenInCollapsedList, true)).toBe(true);
    expect(isNodeVisibleInMode(deferredHidden, true)).toBe(false);
    expect(isNodeVisibleInMode(normalReroute, true)).toBe(false);
    expect(isNodeVisibleInMode(planReroute, true)).toBe(true);

    // В обычном режиме planReroute скрыт, а обычный reroute видим
    expect(isNodeVisibleInMode(normalReroute, false)).toBe(true);
    expect(isNodeVisibleInMode(planReroute, false)).toBe(false);
  });

  it("вычисляет эффективные координаты в зависимости от режима", () => {
    const node = new LNode();
    node.type = NODE_TYPES.TEXT_EDIT.id;
    node.x = 120;
    node.y = 340;
    node.deadline = "2026-01-03";
    node.planY = -50;

    expect(getEffectiveNodeCoords(node, false)).toEqual({ x: 120, y: 340 });
    expect(getEffectiveNodeCoords(node, true)).toEqual({
      x: dateToPlanX("2026-01-03")!,
      y: -50,
    });
  });

  it("строит !строкаПредков для элемента списка на !стрПлан", () => {
    const root = new LNode();
    root.title = "Проект";
    const group = new LNode();
    group.title = "Этап 1";
    group.list.parentNode = root;
    const item = new LNode();
    item.title = "Задача";
    item.list.parentNode = group;

    expect(buildPlanListAncestorBreadcrumbs(root)).toEqual([]);
    expect(buildPlanListAncestorBreadcrumbs(item)).toEqual([
      { title: "Проект", sepBefore: undefined },
      { title: "Этап 1", sepBefore: "parent" },
    ]);
  });
});
