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

vi.mock("../../services/nodeAccess.service", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set()),
  };
});

import { Node } from "../../models/Node";
import { getUserOwnedPageIds } from "../../services/nodeAccess.service";
import { bulkSaveNodes, toggleNodeOk } from "../../services/node.service";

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

    // Текст и стили Браузера A сохранены, новые координаты Браузера B применены
    expect(updateOp.update.$set.t).toBe("Обновлённый текст из Браузера A");
    expect(updateOp.update.$set.exData).toEqual({ bgColor: "#ffe4b5" });
    expect(updateOp.update.$set.x).toBe(420);
    expect(updateOp.update.$set.y).toBe(310);
    expect(updateOp.update.$inc.v).toBe(1);
    expect(updateOp.update.$set.dirtyFields).toBeUndefined();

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
    expect(updateOp.update.$set.x).toBe(600);
    expect(updateOp.update.$set.y).toBe(700);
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

  it("toggleNodeOk переключает статус ok и инкрементирует ревизию v", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockReturnValue(
      createChainableQuery([{ _id: new mongoose.Types.ObjectId(pageId) }]),
    );
    (Node.findById as any).mockReturnValue(
      createChainableQuery({
        _id: new mongoose.Types.ObjectId(nodeId),
        pI: new mongoose.Types.ObjectId(pageId),
        T: 1,
        ok: false,
      }),
    );

    const res = await toggleNodeOk(nodeId, userId);

    expect(res.ok).toBe(true);
    expect(Node.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(nodeId) },
      { $set: { ok: true, lU: expect.any(Date) }, $inc: { v: 1 } },
    );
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
});
