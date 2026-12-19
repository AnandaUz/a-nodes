import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { Store } from "@/features/core/store";
import { History, BatchCommand } from "@/features/core/history";
import { LinksManager, DEFAULT_LINK_STYLE } from "@/features/core/LinksManager";
import { NodeManager } from "@/features/nodes/NodeManager";
import { SelectManager } from "@/features/core/SelectManager/SelectManager";
import { LNode } from "@/features/nodes/LNode/LNode";
import {
  toDB,
  fromDB,
  computeDirtyFieldGroups,
  type INodeDB,
  type ILinkDB,
} from "@shared/types/INodeDB";
import { computeDissolvePlan } from "@/features/links/linkDissolve";
import {
  AddLinkCommand,
  RemoveLinksCommand,
  UpdateLinkCommand,
} from "@/features/core/commands/linkCommands";
import { createDeleteCommand } from "@/features/nodes/nodeTrashManager";
import { instantiateSubgraph } from "@/features/nodes/nodeInstantiate";

function makeNode(lid: number, title = `node-${lid}`): LNode {
  const node = core.nodeManager.addNode(0);
  node._id = `id_${lid}`;
  node.lID = lid;
  node.title = title;
  core.nodeManager.registerNode(node);
  return node;
}

describe("Модель связей (Блок А)", () => {
  beforeEach(() => {
    core.store = new Store();
    core.history = new History();
    core.nodeManager = new NodeManager();
    core.nodeManager.init();
    core.selectManager = new SelectManager();
    core.links = new LinksManager();
    core.desk = {
      nodesEl: document.createElement("div"),
      disconnectNodesEl: () => {},
      connectNodesEl: () => {},
      svgLayer: {
        svg: document.createElementNS("http://www.w3.org/2000/svg", "svg"),
      },
      viewport: {
        screenToWorld: (x: number, y: number) => ({ x, y }),
        state: { x: 0, y: 0 },
      },
      pointer: { x: 0, y: 0 },
    } as any;
    core.nodeRenderer = {
      renderAll: () => {},
      createVNode: () => undefined,
    } as any;
    try {
      localStorage.clear();
    } catch {
      // ignore
    }
  });

  afterEach(() => {
    core.links?.unmount();
    core.nodeManager?.unmount();
    core.history?.clear();
  });

  it("сериализует K туда-обратно и обрабатывает старые ноды без K", () => {
    const node = makeNode(10);
    const links: ILinkDB[] = [
      { t: 20, c: "#ff0000", w: 3, a: 1, d: 0 },
      { t: 20, a: 0, d: 2 }, // дубликат к той же цели разрешён
    ];
    node.links.add(links[0]!);
    node.links.add(links[1]!);

    const db = toDB(node);
    expect(db.K).toEqual([
      { t: 20, c: "#ff0000", w: 3 },
      { t: 20, a: 0, d: 2 },
    ]);

    const restored = new LNode();
    fromDB(db, restored);
    expect(restored.links.items).toEqual(db.K);

    // Старая нода без поля K
    const legacyDB: INodeDB = { _id: "old", T: 0, t: "legacy" };
    fromDB(legacyDB, restored);
    expect(restored.links.items).toEqual([]);

    // computeDirtyFieldGroups фиксирует изменение K как группу "links"
    const base = toDB(node);
    node.links.removeAt(1);
    const curr = toDB(node);
    expect(computeDirtyFieldGroups(base, curr)).toContain("links");
  });

  it("обновляет обратный индекс и сохраняет стиль последней выделенной связи", () => {
    const n1 = makeNode(1);
    const n2 = makeNode(2);

    const idx = core.links.add(n1, { t: 2, c: "#123456", w: 4, a: 1, d: 2 });
    expect(idx).toBe(0);
    expect(core.links.getIncoming(2)).toHaveLength(1);
    expect(core.links.getIncoming(2)[0]!.sourceLID).toBe(1);

    core.links.selectLink({ sourceLID: 1, index: 0 });
    expect(core.links.isSelected(1, 0)).toBe(true);
    expect(core.links.getDefaultStyle()).toEqual({
      c: "#123456",
      w: 4,
      a: 1,
      d: 2,
    });

    // Новый LinksManager подхватывает стиль из localStorage
    const freshManager = new LinksManager();
    expect(freshManager.getDefaultStyle()).toEqual({
      c: "#123456",
      w: 4,
      a: 1,
      d: 2,
    });

    core.links.removeAt(n1, 0);
    expect(core.links.getIncoming(2)).toHaveLength(0);
    expect(core.links.hasSelection()).toBe(false);
    expect(n2.links.items).toHaveLength(0);
    expect(DEFAULT_LINK_STYLE.a).toBe(1);
  });

  it("каскадно обновляет t и обратный индекс при reassignNodeLID", () => {
    const n1 = makeNode(1);
    const n2 = makeNode(2);
    core.links.add(n1, { t: 2 });
    core.links.add(n2, { t: 2 }); // self-link

    core.nodeManager.reassignNodeLID(n2, 99);

    expect(n2.lID).toBe(99);
    expect(n1.links.items[0]!.t).toBe(99);
    expect(n2.links.items[0]!.t).toBe(99);
    expect(core.links.getIncoming(2)).toHaveLength(0);
    expect(core.links.getIncoming(99)).toHaveLength(2);
  });

  it("удаляет связи без обхода при detachNodeLinks и создаёт копии без связей", () => {
    const a = makeNode(1);
    const m = makeNode(2);
    const b = makeNode(3);

    core.links.add(a, { t: 2 });
    core.links.add(m, { t: 3 });

    core.links.detachNodeLinks(m);
    expect(m.links.items).toHaveLength(0);
    expect(a.links.items).toHaveLength(0); // A->B не создаётся
    expect(b.links.items).toHaveLength(0);

    // Копия/вставка через instantiateSubgraph создаётся без связей
    core.links.add(a, { t: 3, c: "#abc" });
    const raw = [toDB(a)];
    const clones = instantiateSubgraph(core.nodeManager, raw, { x: 10, y: 10 });
    expect(clones).toHaveLength(1);
    expect(clones[0]!.links.items).toHaveLength(0);
  });

  it("рассчитывает замыкание обходом (много входящих × много исходящих, пропуск A=B и удаляемых)", () => {
    const deleted = new Set<number>([10, 20]);
    const links = [
      { sourceLID: 1, index: 0, link: { t: 10, c: "#111" } },
      { sourceLID: 2, index: 0, link: { t: 10, c: "#222" } },
      { sourceLID: 10, index: 0, link: { t: 3, c: "#out1", w: 3 } },
      { sourceLID: 10, index: 1, link: { t: 1, c: "#self" } }, // вернётся к A=1 -> пропуск
      { sourceLID: 10, index: 2, link: { t: 4, c: "#out2", w: 5 } },
      { sourceLID: 10, index: 3, link: { t: 20, c: "#mid" } }, // B=20 в удаляемых -> пропуск
    ];

    const plan = computeDissolvePlan(deleted, links);
    expect(plan.toRemove).toHaveLength(6);
    // Для 1: 1→3, 1→4 (1→1 пропущена как A=B); для 2: 2→3, 2→1, 2→4; 10→20 пропущена
    expect(plan.toAdd).toEqual([
      { sourceLID: 1, link: { t: 3, c: "#out1", w: 3 } },
      { sourceLID: 1, link: { t: 4, c: "#out2", w: 5 } },
      { sourceLID: 2, link: { t: 3, c: "#out1", w: 3 } },
      { sourceLID: 2, link: { t: 1, c: "#self" } },
      { sourceLID: 2, link: { t: 4, c: "#out2", w: 5 } },
    ]);
  });

  it("поддерживает undo/redo для команд связей и удаления ноды с замыканием обходом", () => {
    const a = makeNode(1);
    const m = makeNode(2);
    makeNode(3);

    core.history.execute(new AddLinkCommand(1, { t: 2, c: "#aaa" }));
    core.history.execute(new AddLinkCommand(2, { t: 3, c: "#bbb", w: 4 }));
    core.history.execute(new UpdateLinkCommand(2, 0, { c: "#ccc" }));

    expect(m.links.items[0]!.c).toBe("#ccc");

    // Удаление средней ноды M с замыканием обходом A -> B
    const delCmd = createDeleteCommand(core.nodeManager, m);
    core.history.execute(delCmd);

    expect(m.inTrash).toBe(true);
    expect(m.links.items).toHaveLength(0);
    expect(a.links.items).toEqual([{ t: 3, c: "#ccc", w: 4 }]);
    expect(core.links.getIncoming(3).map((r) => r.sourceLID)).toEqual([1]);

    // Undo возвращает M и исходные связи, убирая обходную A -> B
    core.history.undo();
    expect(m.inTrash).toBe(false);
    expect(a.links.items).toEqual([{ t: 2, c: "#aaa" }]);
    expect(m.links.items).toEqual([{ t: 3, c: "#ccc", w: 4 }]);
    expect(core.links.getIncoming(2).map((r) => r.sourceLID)).toEqual([1]);
    expect(core.links.getIncoming(3).map((r) => r.sourceLID)).toEqual([2]);

    // Redo снова удаляет M и замыкает A -> B
    core.history.redo();
    expect(m.inTrash).toBe(true);
    expect(a.links.items).toEqual([{ t: 3, c: "#ccc", w: 4 }]);

    // RemoveLinksCommand в BatchCommand: пакетное удаление и откат с сохранением индексов
    core.history.undo(); // вернули M
    core.history.execute(
      new BatchCommand([
        new RemoveLinksCommand([
          { sourceLID: 1, index: 0, link: a.links.items[0]! },
          { sourceLID: 2, index: 0, link: m.links.items[0]! },
        ]),
      ]),
    );
    expect(a.links.items).toHaveLength(0);
    expect(m.links.items).toHaveLength(0);
    core.history.undo();
    expect(a.links.items).toHaveLength(1);
    expect(m.links.items).toHaveLength(1);
  });

  it("не сохраняет поля стиля, равные значениям по умолчанию, и подставляет их при чтении", () => {
    const n1 = makeNode(1);
    makeNode(2);

    core.links.add(n1, {
      t: 2,
      c: "#64748b",
      w: DEFAULT_LINK_STYLE.w,
      a: DEFAULT_LINK_STYLE.a,
      d: DEFAULT_LINK_STYLE.d,
    });

    expect(n1.links.items).toEqual([{ t: 2 }]);
    expect(toDB(n1).K).toEqual([{ t: 2 }]);

    // При выделении связи подставляются значения по умолчанию
    core.links.selectLink({ sourceLID: 1, index: 0 });
    expect(core.links.getDefaultStyle()).toEqual({
      c: undefined,
      w: DEFAULT_LINK_STYLE.w,
      a: DEFAULT_LINK_STYLE.a,
      d: DEFAULT_LINK_STYLE.d,
    });

    // После изменения на кастомные и возврата к дефолтным поля снова удаляются
    core.history.execute(
      new UpdateLinkCommand(1, 0, { c: "#ef4444", w: 3, a: 0, d: 2 }),
    );
    expect(n1.links.items).toEqual([{ t: 2, c: "#ef4444", w: 3, a: 0, d: 2 }]);

    core.history.execute(
      new UpdateLinkCommand(1, 0, {
        c: undefined,
        w: DEFAULT_LINK_STYLE.w,
        a: DEFAULT_LINK_STYLE.a,
        d: DEFAULT_LINK_STYLE.d,
      }),
    );
    expect(n1.links.items).toEqual([{ t: 2 }]);
    expect(toDB(n1).K).toEqual([{ t: 2 }]);
  });
});
