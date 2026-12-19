import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";

const createChainableQuery = (resolvedValue: any) => {
  const query: any = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => {
  const MockNode: any = vi.fn().mockImplementation(function (this: any, data: any) {
    Object.assign(this, data);
    this.save = vi.fn().mockResolvedValue(this);
  });
  MockNode.find = vi.fn();
  MockNode.findById = vi.fn();
  MockNode.findOne = vi.fn();
  MockNode.distinct = vi.fn().mockResolvedValue([]);
  MockNode.findOneAndUpdate = vi.fn();
  MockNode.updateOne = vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
  MockNode.updateMany = vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
  MockNode.bulkWrite = vi.fn().mockResolvedValue({ upsertedIds: {} });
  return {
    Node: MockNode,
  };
});

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    insertMany: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("../../services/nodeAccess.service", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set()),
  };
});

import { Node } from "../../models/Node";
import { DeskChange } from "../../models/DeskChange";
import { getUserOwnedPageIds } from "../../services/nodeAccess.service";
import { bulkSaveNodes, deleteNodesByIds } from "../../services/node.service";
import { patchLIDInS, patchFlagInS, extractLIDFromS, extractFlagsFromS } from "../../../../shared/types/INodeDB";

describe("Конкурентная синхронизация и версионирование (Два браузера)", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
  });

  it("Браузер A правит текст + Браузер B двигает ноду (полевой merge)", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    // В базе документ уже обновлён Браузером A: ревизия v = 2, текст изменен на "Текст от A"
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 2,
            t: "Текст от Браузера A",
            x: 50,
            y: 50,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // Браузер B сохраняет ноду: его baseV = 1, он сдвинул координаты x=200, y=200, но не менял текст (t: undefined)
    await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          x: 200,
          y: 200,
          baseV: 1,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const updateOp = ops[0].updateOne;
    // Текст от Браузера A сохранён, координаты от Браузера B применены, ревизия инкрементируется
    expect(updateOp.update.$set.t).toBe("Текст от Браузера A");
    expect(updateOp.update.$set.x).toBe(200);
    expect(updateOp.update.$set.y).toBe(200);
    expect(updateOp.update.$inc.v).toBe(1);
  });

  it("Браузер A удаляет + Браузер B сохраняет (защита от воскрешения)", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    // В базе нода уже помечена Браузером A как inTrash = true
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 3,
            inTrash: true,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // Браузер B пытается сохранить ноду без restore: true
    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          t: "Правка из Браузера B",
        },
      ],
      userId,
    );

    // Нода не должна быть перезаписана в БД, а попадает в rejectedDeletedIds
    expect(res.rejectedDeletedIds).toContain(nodeId);
    expect(Node.bulkWrite).not.toHaveBeenCalled();
  });

  it("отправка inTrash: false без restore: true не воскрешает удалённую ноду; restore: true снимает inTrash", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 3,
            inTrash: true,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // 1. Попытка передать inTrash: false без restore: true отвергается
    const rejRes = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          inTrash: false,
        },
      ],
      userId,
    );
    expect(rejRes.rejectedDeletedIds).toContain(nodeId);
    expect(Node.bulkWrite).not.toHaveBeenCalled();

    // 2. С явным restore: true операция разрешается и снимает inTrash
    (Node.bulkWrite as any).mockResolvedValueOnce({
      insertedCount: 0,
      matchedCount: 1,
      modifiedCount: 1,
      deletedCount: 0,
      upsertedCount: 0,
      upsertedIds: {},
    });

    const allowRes = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          restore: true,
        },
      ],
      userId,
    );
    expect(allowRes.rejectedDeletedIds).not.toContain(nodeId);
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const writeOps = (Node.bulkWrite as any).mock.calls[0][0];
    const updateOp = writeOps[0]?.updateOne;
    expect(updateOp?.update?.$unset?.inTrash).toBe("");
    expect(updateOp?.update?.$set?.inTrash).toBeUndefined();
  });

  it("честный полевой merge через dirtyFields: полный объект с устаревшим текстом не затирает правку Браузера A и возвращает актуальный v", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    // В БД Браузер A уже обновил текст и стили, ревизия выросла до v = 2
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 2,
            t: "Обновлённый текст из Браузера A",
            x: 50,
            y: 50,
            exData: { bgColor: "#ffe4b5" },
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // Браузер B двигает ноду (baseV = 1) и отправляет полный снимок, где t и exData ещё старые,
    // но dirtyFields содержит только ["pos"]
    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          T: 1,
          t: "Старый текст из Браузера B",
          x: 420,
          y: 310,
          exData: { bgColor: "#ffffff" },
          baseV: 1,
          dirtyFields: ["pos"],
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const updateOp = ops[0].updateOne;

    // Текст и стили Браузера A не затрагиваются в $set, новые координаты Браузера B применены
    expect(updateOp.update.$set.t).toBeUndefined();
    expect(updateOp.update.$set.exData).toBeUndefined();
    expect(updateOp.update.$set.x).toBe(420);
    expect(updateOp.update.$set.y).toBe(310);
    expect(updateOp.update.$inc.v).toBe(1);
    expect(updateOp.update.$set.dirtyFields).toBeUndefined();
    expect(res.mergedNodes?.[0]).toMatchObject({
      _id: nodeId,
      t: "Обновлённый текст из Браузера A",
      exData: { bgColor: "#ffe4b5" },
      x: 420,
      y: 310,
      v: 3,
    });

    // Сервер возвращает новую версию v = 3 для актуализации клиента
    expect(res.versions).toEqual({ [nodeId]: 3 });
  });

  it("честный полевой merge через dirtyFields: правка текста в Браузере B не затирает координаты Браузера A", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    // В БД Браузер A уже сдвинул ноду в (600, 700), ревизия v = 5
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 5,
            t: "Исходный текст",
            x: 600,
            y: 700,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // Браузер B меняет только текст (dirtyFields: ["text"]), при этом его x/y ещё старые
    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          T: 1,
          t: "Новый текст от Браузера B",
          x: 10,
          y: 20,
          baseV: 4,
          dirtyFields: ["text"],
        },
      ],
      userId,
    );

    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const updateOp = ops[0].updateOne;

    expect(updateOp.update.$set.t).toBe("Новый текст от Браузера B");
    expect(updateOp.update.$set.x).toBeUndefined();
    expect(updateOp.update.$set.y).toBeUndefined();
    expect(res.mergedNodes?.[0]).toMatchObject({
      _id: nodeId,
      t: "Новый текст от Браузера B",
      x: 600,
      y: 700,
      v: 6,
    });
    expect(res.versions).toEqual({ [nodeId]: 6 });
  });

  it("частичный апдейт ноды без pI не помещает её в movedOutIdsByDesk и не затрагивает root", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: 1,
            t: "Старый текст",
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const res = await bulkSaveNodes(
      [{ _id: nodeId, t: "Обновлённый текст" }],
      userId,
    );

    expect(res.affectedPageIds).toEqual([pageId]);
    expect(res.movedOutIdsByDesk?.size ?? 0).toBe(0);
  });

  it("bulkSaveNodes не добавляет v, baseV и restore в $unset при передаче null (нет конфликта с $inc.v в MongoDB)", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            t: "Легаси нода без поля v",
          },
        ]);
      }
      return createChainableQuery([]);
    });

    await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          T: 1,
          t: "Обновлённый текст",
          v: null,
          baseV: null,
          restore: null,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const update = ops[0].updateOne.update;

    expect(update.$inc).toEqual({ v: 1 });
    expect(update.$unset?.v).toBeUndefined();
    expect(update.$unset?.baseV).toBeUndefined();
    expect(update.$unset?.restore).toBeUndefined();
  });

  it("bulkSaveNodes безопасно обновляет ревизию через $set.v = 1, если в БД у ноды v равно null", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: null,
            t: "Нода с v: null",
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          T: 1,
          t: "Новый текст",
          v: null,
          baseV: null,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const update = ops[0].updateOne.update;

    expect(update.$inc).toBeUndefined();
    expect(update.$set.v).toBe(1);
    expect(update.$unset?.v).toBeUndefined();
    expect(res.versions).toEqual({ [nodeId]: 1 });
  });

  it("возвращает mergedNodes при baseV < existingV и выполняет побитовый merge s по baseS", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    // Базовое состояние: lID = 10, hiddenBD = false, isFrame = false
    const baseS = patchLIDInS(0, 10);

    // В базе (сервер): Браузер A успел выставить hiddenBD = true (v = 5)
    const serverS = patchFlagInS(baseS, "hiddenBD", true);

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: 5,
            t: "Текст от сервера",
            s: serverS,
            x: 10,
            y: 20,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    // Браузер B сохраняет с baseV = 4: поменял lID = 25 и выставил isFrame = true
    const clientS = patchFlagInS(patchLIDInS(0, 25), "isFrame", true);

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          baseV: 4,
          baseS,
          s: clientS,
          dirtyFields: ["sFlags"],
        },
      ],
      userId,
    );

    expect(res.mergedNodes).toBeDefined();
    expect(res.mergedNodes?.length).toBe(1);
    const mergedDoc = res.mergedNodes![0];
    expect(mergedDoc._id).toBe(nodeId);
    expect(mergedDoc.v).toBe(6);

    // Смерженный s должен содержать: lID от клиента (25), isFrame от клиента (true) и hiddenBD от сервера (true)
    const mergedFlags = extractFlagsFromS(mergedDoc.s);
    expect(extractLIDFromS(mergedDoc.s)).toBe(25);
    expect(mergedFlags.isFrame).toBe(true);
    expect(mergedFlags.hiddenBD).toBe(true);

    const ops = (Node.bulkWrite as any).mock.calls.at(-1)[0];
    const updateOp = ops[0].updateOne;
    expect(updateOp.update.$set.s).toBe(mergedDoc.s);
  });

  it("CAS retry: при matchedCount: 0 на первой попытке перечитывается v=6, на второй попытке выполняется merge и возвращается versions[id]=7 + mergedNodes", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    let findCalls = 0;
    (Node.find as any).mockImplementation((filter: any) => {
      findCalls++;
      if (filter._id && filter._id.$in) {
        const v = findCalls === 1 ? 5 : 6;
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v,
            t: "Текст от сервера",
            x: 10,
            y: 20,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    vi.mocked(Node.bulkWrite)
      .mockResolvedValueOnce({ matchedCount: 0, upsertedIds: {} })
      .mockResolvedValueOnce({ matchedCount: 1, upsertedIds: {} });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          baseV: 4,
          x: 200,
          y: 300,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(2);
    expect(res.versions[nodeId]).toBe(7);
    expect(res.mergedNodes?.length).toBe(1);
    expect(res.mergedNodes![0].v).toBe(7);
    const secondCallOps = (Node.bulkWrite as any).mock.calls[1][0];
    expect(secondCallOps[0].updateOne.filter.v).toBe(6);
    expect(secondCallOps[0].updateOne.upsert).toBe(false);
  });

  it("CAS retry: при параллельном удалении во время гонки нода попадает в rejectedDeletedIds", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    let findCalls = 0;
    (Node.find as any).mockImplementation((filter: any) => {
      findCalls++;
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: findCalls === 1 ? 5 : 6,
            inTrash: findCalls > 1 ? true : undefined,
            t: "Удалённая нода",
          },
        ]);
      }
      return createChainableQuery([]);
    });

    vi.mocked(Node.bulkWrite).mockResolvedValueOnce({ matchedCount: 0, upsertedIds: {} });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          t: "Мой текст",
          baseV: 5,
        },
      ],
      userId,
    );

    expect(res.rejectedDeletedIds).toContain(nodeId);
    expect(res.versions[nodeId]).toBeUndefined();
  });

  it("CAS retry: при 11000 на создании переходит в update-ветку и сохраняется", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    let findCalls = 0;
    (Node.find as any).mockImplementation((filter: any) => {
      findCalls++;
      if (filter._id && filter._id.$in) {
        if (findCalls === 1) {
          // На старте ноды ещё нет
          return createChainableQuery([]);
        } else {
          // После 11000 нода уже создана другим процессом
          return createChainableQuery([
            {
              _id: new mongoose.Types.ObjectId(nodeId),
              pI: new mongoose.Types.ObjectId(pageId),
              T: 1,
              v: 1,
              t: "Параллельно создана",
            },
          ]);
        }
      }
      return createChainableQuery([]);
    });

    const dupKeyError: any = new Error("E11000 duplicate key error");
    dupKeyError.code = 11000;

    vi.mocked(Node.bulkWrite)
      .mockRejectedValueOnce(dupKeyError)
      .mockResolvedValueOnce({ matchedCount: 1, upsertedIds: {} });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          t: "Мой текст",
          baseV: 1,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(2);
    expect(res.versions[nodeId]).toBe(2);
  });

  it("серверная дедупликация lID: два разных _id с одинаковым lID = 42 на одном pI перемапливают второй и его детей", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));

    const node1Id = new mongoose.Types.ObjectId().toString();
    const node2Id = new mongoose.Types.ObjectId().toString();
    const childId = new mongoose.Types.ObjectId().toString();

    const { packL, unpackL } = await import("../../../../shared/types/INodeDB");

    (Node.find as any).mockImplementation((filter: any) => {
      return createChainableQuery([]);
    });

    vi.mocked(Node.bulkWrite).mockResolvedValueOnce({
      insertedCount: 0,
      matchedCount: 3,
      modifiedCount: 3,
      deletedCount: 0,
      upsertedCount: 0,
      upsertedIds: {},
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: node1Id,
          pI: pageId,
          s: 42,
          v: 1,
        },
        {
          _id: node2Id,
          pI: pageId,
          s: 42,
          v: 1,
        },
        {
          _id: childId,
          pI: pageId,
          L: packL(1, 0, 42),
          v: 1,
        },
      ],
      userId,
    );

    expect(res.reassignedLIDs).toBeDefined();
    expect(res.reassignedLIDs?.[node2Id]).toBeDefined();
    const newLID = res.reassignedLIDs![node2Id];
    expect(newLID).not.toBe(42);

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const writeOps = (Node.bulkWrite as any).mock.calls[0][0];
    const childOp = writeOps[2]?.updateOne;
    const childL = childOp?.update?.$set?.L;
    expect(unpackL(childL).parentLID).toBe(newLID);
  });

  it("полевой merge при baseV < v сохраняет серверный deadline, если клиент менял только planY", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 0,
            v: 3,
            deadline: "2026-12-30",
            planY: 50,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          deadline: null,
          planY: 220,
          dirtyFields: ["plan"],
          baseV: 2,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const updateOp = ops[0].updateOne;
    expect(updateOp.update.$set.deadline).toBeUndefined();
    expect(updateOp.update.$set.planY).toBe(220);
  });

  it("полевой merge сохраняет deadline, dayCount, planY и planReroute в БД и в mergedNodes при конкурентном обновлении text", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 5,
            t: "Старый текст",
            deadline: "2026-12-31",
            dayCount: 3,
            planY: 420,
            planReroute: true,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const result = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          t: "Новый текст",
          dirtyFields: ["text"],
          baseV: 2,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = (Node.bulkWrite as any).mock.calls[0][0];
    const setFields = ops[0].updateOne.update.$set;
    expect(setFields.t).toBe("Новый текст");
    expect(setFields.deadline).toBeUndefined();
    expect(setFields.dayCount).toBeUndefined();
    expect(setFields.planY).toBeUndefined();
    expect(setFields.planReroute).toBeUndefined();

    expect(result.mergedNodes).toHaveLength(1);
    expect(result.mergedNodes?.[0]).toMatchObject({
      _id: nodeId,
      t: "Новый текст",
      deadline: "2026-12-31",
      dayCount: 3,
      planY: 420,
      planReroute: true,
      v: 6,
    });
    expect(result.mergedNodes?.[0]?.lastOpId).toBeUndefined();
  });

  it("два параллельных батча bulkSaveNodes, меняющих разные поля одной ноды, сохраняют оба изменения через CAS (lastOpId) и merge", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const otherAttemptOpId = "other-batch-op-uuid";

    // Имитация состояния БД:
    // 1-я выборка (до 1-го bulkWrite) — оба батча видят v=1, t="Исходный", x=10.
    // На 1-й попытке нашего батча другой батч успел раньше: v стал 2, x=200, lastOpId=otherAttemptOpId.
    // Поэтому bulkWrite возвращает matchedCount: 0, а 2-я выборка возвращает свежий документ с lastOpId=otherAttemptOpId.
    // На 2-й попытке наш батч делает merge поверх x=200 и успешно пишет t="Обновлённый" с matchedCount: 1.
    let findCallCount = 0;
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        findCallCount++;
        if (findCallCount === 1) {
          return createChainableQuery([
            {
              _id: new mongoose.Types.ObjectId(nodeId),
              pI: null,
              UI: new mongoose.Types.ObjectId(userId),
              T: 1,
              v: 1,
              t: "Исходный",
              x: 10,
              y: 10,
            },
          ]);
        }
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 2,
            t: "Исходный",
            x: 200,
            y: 10,
            lU: new Date(),
            lastOpId: otherAttemptOpId,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    (Node.bulkWrite as any)
      .mockResolvedValueOnce({ matchedCount: 0, upsertedIds: {} })
      .mockResolvedValueOnce({ matchedCount: 1, upsertedIds: {} });

    const result = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          t: "Обновлённый",
          dirtyFields: ["text"],
          baseV: 1,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(2);
    const retryOps = (Node.bulkWrite as any).mock.calls[1][0];
    expect(retryOps[0].updateOne.filter.v).toBe(2);
    expect(retryOps[0].updateOne.update.$set.t).toBe("Обновлённый");
    expect(retryOps[0].updateOne.update.$set.x).toBeUndefined();
    expect(result.mergedNodes?.[0]).toMatchObject({
      _id: nodeId,
      t: "Обновлённый",
      x: 200,
      v: 3,
    });
    expect(result.versions[nodeId]).toBe(3);
  });

  it("deleteNodesByIds для нескольких нод на вложенной доске инкрементирует v и пишет точный deskId в DeskChange", async () => {
    const nestedPageId = new mongoose.Types.ObjectId().toString();
    const id1 = new mongoose.Types.ObjectId();
    const id2 = new mongoose.Types.ObjectId();
    const id3 = new mongoose.Types.ObjectId();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([nestedPageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          { _id: id1, pI: new mongoose.Types.ObjectId(nestedPageId), T: 1 },
          { _id: id2, pI: new mongoose.Types.ObjectId(nestedPageId), T: 1 },
          { _id: id3, pI: new mongoose.Types.ObjectId(nestedPageId), T: 1 },
        ]);
      }
      return createChainableQuery([]);
    });

    await deleteNodesByIds([id1.toString(), id2.toString(), id3.toString()], userId);

    expect(Node.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [id1, id2, id3] } },
      expect.objectContaining({
        $set: expect.objectContaining({ inTrash: true }),
        $inc: { v: 1 },
      }),
    );

    expect(DeskChange.insertMany).toHaveBeenCalledTimes(1);
    const changes = (DeskChange.insertMany as any).mock.calls[0][0];
    expect(changes).toHaveLength(3);
    for (const change of changes) {
      expect(change.deskId).toBe(nestedPageId);
      expect(change.op).toBe("delete");
    }
  });
});
