import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import {
  setupNodeTestEnv,
  createTestTextNode,
  type NodeTestEnv,
} from "./testHelpers";

describe("TList (листГруппа - индикаторы)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupNodeTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("проверка на индикаторы дочерних элементов", () => {
    // 1. создаём ноду 1 2 3
    const node1 = createTestTextNode({ lID: 1, container: env.container });
    const node2 = createTestTextNode({ lID: 2, container: env.container });
    const node3 = createTestTextNode({ lID: 3, container: env.container });

    // 2. ноды 2 и 3 добавляем детьми к 1
    node2.list.setParent(node1, 1);
    node3.list.setParent(node1, 2);

    // 3. указываем что 2 спрятана
    node2.hiddenBD = true;
    node2.hidden = true;

    // 4. указываем 3 это отложенная задача и тоже прячется
    node3.repeatMode.mode = 1;
    node3.hiddenBD = true;
    node3.hidden = true;

    // Обновляем состояние индикаторов
    const vNode1 = node1.vNode!;
    vNode1.refreshListBtns();

    // 5. проверяем
    // - если в списке только скрытые, индикатора простого сворачивания нет
    expect(vNode1.btnOpen?.style.display).toBe("none");

    // - индикатор спрятанных есть
    expect(vNode1.btnHidden?.style.display).not.toBe("none");

    // 6. добавляем отложенную ноду, но не скрытую
    const node4 = createTestTextNode({ lID: 4, container: env.container });
    node4.repeatMode.mode = 1;
    node4.list.setParent(node1, 3);
    vNode1.refreshListBtns();

    // - теперь есть нескрытый отложенный пункт -> кнопка btnOpen отображается
    expect(vNode1.btnOpen?.style.display).not.toBe("none");
  });

  it("баг-сценарий: сворачивание списка 2, добавление и удаление ребенка 4 у ноды 1", () => {
    // 1. Создаем дерево: 1 -> 2 -> 3
    const node1 = createTestTextNode({ lID: 1, x: 0, y: 0, container: env.container });
    const node2 = createTestTextNode({ lID: 2, x: 50, y: 30, container: env.container });
    const node3 = createTestTextNode({ lID: 3, x: 100, y: 60, container: env.container });

    node2.list.setParent(node1, 0);
    node3.list.setParent(node2, 0);
    node1.list.setPositionForChildren();

    const vNode2 = node2.vNode!;
    vNode2.refreshListBtns();
    expect(vNode2.btnOpen).toBeDefined();
    expect(vNode2.btnOpen?.classList.contains("open")).toBe(true);

    // 2. Сворачиваем список 2
    vNode2.toggleListOpen();
    expect(node2.list.isListOpen).toBe(false);
    expect(node3.hidden).toBe(true);
    expect(vNode2.btnOpen?.classList.contains("open")).toBe(false);
    expect(vNode2.btnOpen?.style.display).not.toBe("none");

    // 3. Добавляем ребенка 4 к 1й ПЕРЕД нодой 2 (index 0)
    const node4 = createTestTextNode({ lID: 4, x: 50, y: 30, container: env.container });
    node4.list.setParent(node1, 0);
    node1.list.setPositionForChildren();

    // Сдвигаем node2 вниз (имитируя смещение от вставки ноды выше)
    node2.y = 90;

    // Вызываем checkTree: скрытая нода 3 не должна оторваться от ноды 2
    node1.list.checkTree();

    expect(node3.list.parentNode).toBe(node2);
    expect(node2.list.children?.has(node3)).toBe(true);
    expect(node2.list.hasChildren).toBe(true);
    expect(vNode2.btnOpen).toBeDefined();
    expect(vNode2.btnOpen?.classList.contains("open")).toBe(false);
    expect(vNode2.btnOpen?.style.display).not.toBe("none");

    // 4. Удаляем ребенка 4
    node4.remove();

    expect(node3.list.parentNode).toBe(node2);
    expect(node2.list.children?.has(node3)).toBe(true);
    expect(vNode2.btnOpen).toBeDefined();
    expect(vNode2.btnOpen?.classList.contains("open")).toBe(false);
  });

  it("смещение скрытых детей вместе с родителем: трансляция X и Y на всё скрытое поддерево", () => {
    // 1 -> 2 -> 3 -> 5
    const node1 = createTestTextNode({ lID: 1, x: 0, y: 0, container: env.container });
    const node2 = createTestTextNode({ lID: 2, x: 50, y: 30, container: env.container });
    const node3 = createTestTextNode({ lID: 3, x: 100, y: 60, container: env.container });
    const node5 = createTestTextNode({ lID: 5, x: 150, y: 90, container: env.container });

    node2.list.setParent(node1, 0);
    node3.list.setParent(node2, 0);
    node5.list.setParent(node3, 0);
    node1.list.setPositionForChildren();

    // Сворачиваем узел 2
    node2.vNode!.toggleListOpen();
    expect(node3.hidden).toBe(true);
    expect(node5.hidden).toBe(true);

    // Сдвигаем родителя 1 на новые координаты и перезапускаем лейаут
    node1.x = 200;
    node1.y = 300;
    node1.list.setPositionForChildren();

    // Скрытые потомки 3 и 5 должны получить синхронизированные X и Y относительно родителя
    expect(node2.x).toBe(250);
    expect(node3.x).toBe(300);
    expect(node5.x).toBe(350);
    expect(node3.y).toBe(node2.y);
    expect(node5.y).toBe(node3.y);
  });

  it("многоуровневая вложенность (1 -> 2 -> 3 -> 4): разворачивание родителя 2 сохраняет свернутое состояние поддерева 3", () => {
    const node1 = createTestTextNode({ lID: 1, x: 0, y: 0, container: env.container });
    const node2 = createTestTextNode({ lID: 2, x: 50, y: 30, container: env.container });
    const node3 = createTestTextNode({ lID: 3, x: 100, y: 60, container: env.container });
    const node4 = createTestTextNode({ lID: 4, x: 150, y: 90, container: env.container });

    node2.list.setParent(node1, 0);
    node3.list.setParent(node2, 0);
    node4.list.setParent(node3, 0);
    node1.list.setPositionForChildren();

    node2.vNode!.refreshListBtns();
    node3.vNode!.refreshListBtns();

    // 1. Сворачиваем список 3
    node3.vNode!.toggleListOpen();
    expect(node3.list.isListOpen).toBe(false);
    expect(node4.hidden).toBe(true);
    expect(node3.vNode!.btnOpen?.classList.contains("open")).toBe(false);

    // 2. Сворачиваем список 2
    node2.vNode!.toggleListOpen();
    expect(node2.list.isListOpen).toBe(false);
    expect(node3.hidden).toBe(true);
    expect(node4.hidden).toBe(true);

    // 3. Разворачиваем список 2
    node2.vNode!.toggleListOpen();
    expect(node2.list.isListOpen).toBe(true);
    expect(node3.hidden).toBe(false);

    // 4. Поддерево 3 обязано остаться свёрнутым, а узел 4 — скрытым
    expect(node3.list.isListOpen).toBe(false);
    expect(node4.hidden).toBe(true);
    expect(node3.vNode!.btnOpen?.classList.contains("open")).toBe(false);
  });

  it("добавление ноды под свернутый список автоматически открывает его", () => {
    const node1 = createTestTextNode({ lID: 1, x: 0, y: 0, container: env.container });
    const node2 = createTestTextNode({ lID: 2, x: 50, y: 30, container: env.container });
    node2.list.setParent(node1, 0);
    node1.list.setPositionForChildren();

    node2.vNode!.refreshListBtns();
    node2.vNode!.toggleListOpen();
    expect(node2.list.isListOpen).toBe(false);

    // Добавляем дочерний узел к node2 через addTextEditNodeUnderSelected
    core.selectManager.selectNode(node2);
    // При вызове на ноде с родителем добавляется как сиблинг к node1; если вызов на node1 (корень со свёрнутым списком):
    node1.vNode!.refreshListBtns();
    node1.vNode!.toggleListOpen();
    expect(node1.list.isListOpen).toBe(false);

    const newChild = core.nodeManager.addTextEditNode_underSelected(node1);
    expect(newChild).not.toBeNull();
    // node1 должен автоматически раскрыться, чтобы новый узел был видим
    expect(node1.list.isListOpen).toBe(true);
    expect(newChild!.hidden).toBe(false);
  });

  it("подклеивание ноды к свернутой ноде: скрывается и ставится в конец списка всех внутренних нод", () => {
    // Есть нода 1 у неё ребёнок 2 у неё ребёнок нода 3 и 4
    const node1 = createTestTextNode({ lID: 1, x: 0, y: 0, container: env.container });
    const node2 = createTestTextNode({ lID: 2, x: 50, y: 30, container: env.container });
    const node3 = createTestTextNode({ lID: 3, x: 100, y: 60, container: env.container });
    const node4 = createTestTextNode({ lID: 4, x: 100, y: 90, container: env.container });
    const node5 = createTestTextNode({ lID: 5, x: 100, y: 150, container: env.container });

    node2.list.setParent(node1, 0);
    node3.list.setParent(node2, 0);
    node4.list.setParent(node2, 1);
    node1.list.setPositionForChildren();

    // Ноду два сворачиваю
    node2.vNode!.refreshListBtns();
    node2.vNode!.toggleListOpen();
    expect(node2.list.isListOpen).toBe(false);
    expect(node3.hidden).toBe(true);
    expect(node4.hidden).toBe(true);

    // К ноде 2 подклеиваю ноду 5 (передаем index 0)
    node5.list.setParent(node2, 0);
    node1.list.setPositionForChildren();

    // Ожидаю: если нода свёрнута и к ней подклеивают другую,
    // то она скрывается и ставится в конец списка всех внутренних нод
    expect(node5.hidden).toBe(true);
    expect(node5.list.parentNode).toBe(node2);
    expect(node5.list.index).toBe(2);

    const sortedChildren = node2.list.getSortedChildren();
    expect(sortedChildren.map((n) => n.lID)).toEqual([3, 4, 5]);

    // При разворачивании ноды 2 все дети (включая 5 в конце) становятся видимыми
    node2.vNode!.toggleListOpen();
    expect(node2.list.isListOpen).toBe(true);
    expect(node3.hidden).toBe(false);
    expect(node4.hidden).toBe(false);
    expect(node5.hidden).toBe(false);
    expect(node2.list.getSortedChildren().map((n) => n.lID)).toEqual([3, 4, 5]);
  });
});
