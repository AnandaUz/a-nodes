import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  packL,
  patchLIDInS,
  patchFlagInS,
} from "../../../../shared/types/INodeDB";

// Chainable query mock
const createChainableQuery = (resolvedValue: any) => {
  const query: any = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => {
  return {
    Node: {
      find: vi.fn(),
      findById: vi.fn(),
      findOne: vi.fn(),
      distinct: vi.fn().mockResolvedValue([]),
      updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
      updateMany: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    },
  };
});

vi.mock("../nodeAccess.service", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set()),
  };
});

import { Node } from "../../models/Node";
import {
  buildPagesOutProjections,
  invalidatePageOutCache,
  touchPagesForOutDelta,
  syncPageOutSnapshot,
} from "../nodeOutProjection.service";
import { getNodesAndPageByNodeId } from "../nodeRead.service";
import {
  resolveParentDeskIds,
  bulkSaveNodes,
  deleteNodeById,
} from "../node.service";

describe("nodeOutProjection.service: динамическая серверная проекция", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePageOutCache();
  });

  it("вычисляет имя аут-ноды, иерархию предков, totalItems и поддерживает несколько OUT-фреймов", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);

    // Структура на странице:
    // 1. Проект (LID=100)
    // 2. Аут-фрейм 1 (LID=200, parent=100, y=10)
    // 3. Подзадача 1-1 (LID=300, parent=200)
    // 4. Аут-фрейм 2 (LID=210, parent=100, y=20)
    // 5. Подзадача 2-1 (LID=310, parent=210)
    const projectDoc = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 100),
      L: packL(0, 0, 0),
      t: "Главный проект",
    };

    const outFrame1 = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 200), "isFrame", true),
      L: packL(0, 0, 100),
      t: "Аут-фрейм Задач",
      o: true,
      y: 10,
      x: 0,
    };

    const task1 = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 300),
      L: packL(1, 0, 200),
      t: "Реализовать фичу",
    };

    const outFrame2 = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 210), "isFrame", true),
      L: packL(0, 0, 100),
      t: "Аут-фрейм Багов",
      o: true,
      y: 20,
      x: 0,
    };

    const task2 = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 310),
      L: packL(1, 0, 210),
      t: "Починить баг",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) {
        return createChainableQuery([outFrame1, outFrame2]);
      }
      return createChainableQuery([projectDoc, outFrame1, task1, outFrame2, task2]);
    });

    const resultMap = await buildPagesOutProjections([pageId]);
    expect(resultMap.has(pageId)).toBe(true);

    const outFrames = resultMap.get(pageId)!;
    expect(outFrames).toHaveLength(2);

    // Проверка 1-го фрейма
    const f1 = outFrames[0];
    expect(f1.lID).toBe(200);
    expect(f1.t).toBe("Аут-фрейм Задач");
    expect(f1.ancestors).toEqual([{ title: "Главный проект" }]);
    expect(f1.items).toHaveLength(1);
    expect(f1.totalItems).toBe(1);
    expect(f1.items[0].lID).toBe(300);
    expect(f1.items[0].t).toBe("Реализовать фичу");
    expect(f1.items[0].outNodeTitle).toBe("Аут-фрейм Задач");
    expect(f1.items[0].ancestors).toEqual([{ title: "Главный проект" }]);

    // Проверка 2-го фрейма
    const f2 = outFrames[1];
    expect(f2.lID).toBe(210);
    expect(f2.t).toBe("Аут-фрейм Багов");
    expect(f2.ancestors).toEqual([{ title: "Главный проект" }]);
    expect(f2.items).toHaveLength(1);
    expect(f2.totalItems).toBe(1);
    expect(f2.items[0].lID).toBe(310);
    expect(f2.items[0].t).toBe("Починить баг");
  });

  it("серверный резолв текста клонов (item.c): подставляет актуальный заголовок оригинала", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);
    const origObjId = new mongoose.Types.ObjectId();

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "Фрейм спринта",
      o: true,
      y: 0,
      x: 0,
    };

    // Клон с пустым/устаревшим заголовком
    const cloneNode = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 20),
      L: packL(1, 0, 10),
      t: "",
      c: origObjId.toString(),
    };

    const origDoc = {
      _id: origObjId,
      t: "Актуальный заголовок из оригинала",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) {
        return createChainableQuery([outFrame]);
      }
      if (filter._id && filter._id.$in) {
        // Поиск оригиналов
        return createChainableQuery([origDoc]);
      }
      return createChainableQuery([outFrame, cloneNode]);
    });

    const resultMap = await buildPagesOutProjections([pageId]);
    const outFrames = resultMap.get(pageId)!;
    expect(outFrames).toHaveLength(1);
    expect(outFrames[0].items).toHaveLength(1);
    expect(outFrames[0].items[0].c).toBe(origObjId.toString());
    expect(outFrames[0].items[0].t).toBe("Актуальный заголовок из оригинала");
  });

  it("корректно фильтрует скрытых предков (hiddenBD) в цепочке ancestors и скрытые узлы", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);

    // 1. Скрытый родитель (LID=100, hiddenBD=true)
    const hiddenParent = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 100), "hiddenBD", true),
      L: packL(0, 0, 0),
      t: "Скрытый проект",
    };

    // 2. Аут-фрейм (LID=200, parent=100)
    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 200), "isFrame", true),
      L: packL(0, 0, 100),
      t: "Открытый фрейм",
      o: true,
      y: 0,
      x: 0,
    };

    // 3. Дочерняя нода (LID=300, parent=200)
    const childTask = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 300),
      L: packL(1, 0, 200),
      t: "Задача",
    };

    // 4. Скрытая дочерняя нода (LID=301, parent=200, hiddenBD=true)
    const hiddenChild = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 301), "hiddenBD", true),
      L: packL(1, 1, 200),
      t: "Скрытая задача",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) {
        return createChainableQuery([outFrame]);
      }
      return createChainableQuery([hiddenParent, outFrame, childTask, hiddenChild]);
    });

    const resultMap = await buildPagesOutProjections([pageId]);
    const outFrames = resultMap.get(pageId)!;
    expect(outFrames[0].ancestors).toBeUndefined(); // Скрытый родитель не должен попадать
    expect(outFrames[0].items).toHaveLength(1);
    expect(outFrames[0].items[0].lID).toBe(300);
    expect(outFrames[0].items[0].ancestors).toBeUndefined();
  });

  it("кэширует проекцию и инвалидирует её через invalidatePageOutCache", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "Фрейм 1",
      o: true,
      y: 0,
      x: 0,
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) return createChainableQuery([outFrame]);
      return createChainableQuery([outFrame]);
    });

    // 1-й вызов — запрос к БД
    await buildPagesOutProjections([pageId]);
    expect(Node.find).toHaveBeenCalled();

    (Node.find as any).mockClear();

    // 2-й вызов — из кэша, Node.find не вызывается
    const cachedResult = await buildPagesOutProjections([pageId]);
    expect(Node.find).not.toHaveBeenCalled();
    expect(cachedResult.get(pageId)).toHaveLength(1);

    // Инвалидация кэша
    invalidatePageOutCache([pageId]);

    // 3-й вызов — снова в БД
    await buildPagesOutProjections([pageId]);
    expect(Node.find).toHaveBeenCalled();
  });

  it("touchPagesForOutDelta обновляет только lU у документов страниц", async () => {
    const pageId1 = new mongoose.Types.ObjectId().toString();
    const pageId2 = new mongoose.Types.ObjectId().toString();
    const testNow = new Date("2026-11-26T12:00:00Z");

    await touchPagesForOutDelta([pageId1, pageId2], testNow);

    expect(Node.updateMany).toHaveBeenCalledWith(
      {
        _id: {
          $in: [
            new mongoose.Types.ObjectId(pageId1),
            new mongoose.Types.ObjectId(pageId2),
          ],
        },
      },
      { $set: { lU: testNow } },
    );
  });

  it("syncPageOutSnapshot выполняет инвалидацию, touch и возвращает проекцию", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "Фрейм",
      o: true,
      y: 0,
      x: 0,
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) return createChainableQuery([outFrame]);
      return createChainableQuery([outFrame]);
    });

    const res = await syncPageOutSnapshot(pageId);
    expect(res).toHaveLength(1);
    expect(Node.updateMany).toHaveBeenCalled();
  });

  it("интеграция getNodesAndPageByNodeId: исключает утечку missingSources для out-клонов и прикрепляет проекцию", async () => {
    const deskId = new mongoose.Types.ObjectId().toString();
    const childPageId = new mongoose.Types.ObjectId().toString();
    const foreignOrigId = new mongoose.Types.ObjectId().toString();

    // На текущей доске есть узел-страница T=4
    const pageNodeOnDesk = {
      _id: new mongoose.Types.ObjectId(childPageId),
      pI: new mongoose.Types.ObjectId(deskId),
      T: 4,
      t: "Дочерняя страница",
    };

    const outFrameOnChild = {
      _id: new mongoose.Types.ObjectId(),
      pI: new mongoose.Types.ObjectId(childPageId),
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "OUT Фрейм",
      o: true,
      y: 0,
      x: 0,
    };

    const cloneOnChild = {
      _id: new mongoose.Types.ObjectId(),
      pI: new mongoose.Types.ObjectId(childPageId),
      s: patchLIDInS(0, 20),
      L: packL(1, 0, 10),
      c: foreignOrigId,
      t: "",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      // 1. Поиск нод текущей доски
      if (filter.pI && filter.pI.equals?.(new mongoose.Types.ObjectId(deskId))) {
        return createChainableQuery([pageNodeOnDesk]);
      }
      // 2. Поиск OUT-фреймов дочерней страницы
      if (filter.o === true) {
        return createChainableQuery([outFrameOnChild]);
      }
      // 3. Поиск оригиналов клонов для проекции
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          { _id: new mongoose.Types.ObjectId(foreignOrigId), t: "Текст оригинала" },
        ]);
      }
      // 4. Поиск subNodes дочерней страницы
      return createChainableQuery([outFrameOnChild, cloneOnChild]);
    });

    (Node.findOne as any).mockReturnValue(
      createChainableQuery({
        _id: new mongoose.Types.ObjectId(deskId),
        t: "Главная доска",
      }),
    );

    const { nodes } = await getNodesAndPageByNodeId(deskId, undefined);

    // В nodes должен быть ТОЛЬКО pageNodeOnDesk, чужой оригинал foreignOrigId НЕ должен утекать в nodes!
    expect(nodes).toHaveLength(1);
    expect(nodes[0]._id.toString()).toBe(childPageId);

    // Проекция out прикреплена к ноде-странице
    expect(nodes[0].out).toBeDefined();
    expect(nodes[0].out).toHaveLength(1);
    expect(nodes[0].out[0].items).toHaveLength(1);
    expect(nodes[0].out[0].items[0].t).toBe("Текст оригинала");
  });

  it("resolveParentDeskIds резолвит родительские дески страниц (pI или root)", async () => {
    const pageId1 = new mongoose.Types.ObjectId().toString();
    const parentDeskId = new mongoose.Types.ObjectId().toString();
    const pageId2 = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockReturnValue(
      createChainableQuery([
        { _id: new mongoose.Types.ObjectId(pageId1), pI: new mongoose.Types.ObjectId(parentDeskId) },
        { _id: new mongoose.Types.ObjectId(pageId2), pI: null },
      ]),
    );

    const parentDesks = await resolveParentDeskIds([pageId1, pageId2]);
    expect(parentDesks).toHaveLength(2);
    expect(parentDesks).toContain(parentDeskId);
    expect(parentDesks).toContain("root");
  });

  it("bulkSaveNodes обновляет lU и инвалидирует кэш страниц с клонами сохранённых нод", async () => {
    const savedId = new mongoose.Types.ObjectId().toString();
    const clonePageId = new mongoose.Types.ObjectId().toString();

    (Node.bulkWrite as any) = vi.fn().mockResolvedValue({ upsertedIds: {} });
    (Node.find as any).mockReturnValue(createChainableQuery([]));
    (Node.distinct as any).mockResolvedValue([new mongoose.Types.ObjectId(clonePageId)]);

    const result = await bulkSaveNodes(
      [
        {
          _id: savedId,
          t: "Обновлённый заголовок оригинала",
          pI: "root",
        },
      ],
      new mongoose.Types.ObjectId().toString(),
    );

    expect(result.affectedPageIds).toContain(clonePageId);
    expect(Node.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [expect.any(mongoose.Types.ObjectId)] } },
      { $set: { lU: expect.any(Date) } },
    );
  });

  it("передаёт tenant-фильтр при загрузке оригиналов клонов c в buildPagesOutProjections с userId", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);
    const userId = new mongoose.Types.ObjectId().toString();
    const foreignOrigId = new mongoose.Types.ObjectId();

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "Аут",
      o: true,
      y: 0,
      x: 0,
    };

    const cloneNode = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 20),
      L: packL(1, 0, 10),
      t: "",
      c: foreignOrigId,
    };

    const capturedFilters: any[] = [];
    (Node.find as any).mockImplementation((filter: any) => {
      capturedFilters.push(filter);
      if (filter.o === true) return createChainableQuery([outFrame]);
      if (filter._id && filter._id.$in) return createChainableQuery([]);
      return createChainableQuery([outFrame, cloneNode]);
    });

    const resultMap = await buildPagesOutProjections([pageId], userId);
    const origFilter = capturedFilters.find((f) => f._id && f._id.$in);
    expect(origFilter).toBeDefined();
    expect(origFilter.$or).toBeDefined();
    expect(origFilter.$or).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pI: { $in: expect.any(Array) } }),
        { pI: null, UI: new mongoose.Types.ObjectId(userId) },
      ]),
    );
    expect(resultMap.get(pageId)?.[0]?.items[0]?.t).toBe("");
  });

  it("включает в проекцию дочерние ноды-листья без s (nodeLID === 0)", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const pageObjId = new mongoose.Types.ObjectId(pageId);

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 28), "isFrame", true),
      t: "Коммерческое дело",
      o: true,
      y: 0,
      x: 0,
    };

    const leafWithoutS = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      L: packL(1, 1, 28),
      t: "Лист без s",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) return createChainableQuery([outFrame]);
      return createChainableQuery([outFrame, leafWithoutS]);
    });

    const resultMap = await buildPagesOutProjections([pageId]);
    const items = resultMap.get(pageId)?.[0]?.items ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      _id: String(leafWithoutS._id),
      lID: 0,
      parentLID: 28,
      t: "Лист без s",
    });
  });

  it("собирает путь без досок (имя аут-фрейма + родитель) и путь первоисточника клона от ближайшего к дальнему", async () => {
    const pageObjId = new mongoose.Types.ObjectId();
    const origDeskId = new mongoose.Types.ObjectId();

    const outFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchFlagInS(patchLIDInS(0, 10), "isFrame", true),
      t: "Спринт",
      o: true,
      y: 0,
      x: 0,
    };

    const parentTask = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 20),
      L: packL(1, 0, 10),
      t: "Этап 1",
    };

    const origFrame = {
      _id: new mongoose.Types.ObjectId(),
      pI: origDeskId,
      s: patchFlagInS(patchLIDInS(0, 50), "isFrame", true),
      t: "Идеи",
    };

    const origParent = {
      _id: new mongoose.Types.ObjectId(),
      pI: origDeskId,
      s: patchLIDInS(0, 51),
      L: packL(1, 0, 50),
      t: "Группа идей",
    };

    const origNode = {
      _id: new mongoose.Types.ObjectId(),
      pI: origDeskId,
      s: patchLIDInS(0, 52),
      L: packL(2, 0, 51),
      t: "Первоисточник",
    };

    const cloneInOut = {
      _id: new mongoose.Types.ObjectId(),
      pI: pageObjId,
      s: patchLIDInS(0, 30),
      L: packL(2, 0, 20),
      t: "",
      c: origNode._id,
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) return createChainableQuery([outFrame]);
      if (filter._id && filter._id.$in) {
        const ids = filter._id.$in.map((id: any) => String(id));
        const allDocs = [origNode];
        return createChainableQuery(
          allDocs.filter((d) => ids.includes(String(d._id))),
        );
      }
      if (filter.pI && filter.pI.$in) {
        const pIds = filter.pI.$in.map((id: any) => String(id));
        const allSub = [outFrame, parentTask, cloneInOut, origFrame, origParent, origNode];
        return createChainableQuery(
          allSub.filter((d) => pIds.includes(String(d.pI))),
        );
      }
      return createChainableQuery([]);
    });

    const resultMap = await buildPagesOutProjections([String(pageObjId)]);
    const items = resultMap.get(String(pageObjId))?.[0]?.items ?? [];
    const cloneItem = items.find((i) => i.lID === 30);

    expect(cloneItem?.t).toBe("Первоисточник");
    expect(cloneItem?.ancestors).toEqual([
      { title: "Этап 1" },
      { title: "Группа идей", sep: "frame" },
      { title: "Идеи", sep: "parent" },
    ]);
  });
});
