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
  MockNode.bulkWrite = vi.fn().mockResolvedValue({ upsertedIds: {}, matchedCount: 1 });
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
import { getUserOwnedPageIds } from "../../services/nodeAccess.service";
import { bulkSaveNodes } from "../../services/node.service";

describe("Блок 5: серверная обработка частичных патчей (node.service)", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
  });

  it("перемещение ноды с dirtyFields: ['pos'] обновляет только x и y, не затрагивая текст t и связи K в БД", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const bigText = "Б".repeat(50 * 1024);
    const links = [{ t: 7, c: "#123456" }];

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 4,
            t: bigText,
            x: 10,
            y: 20,
            K: links,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          v: 4,
          baseV: 4,
          dirtyFields: ["pos"],
          x: 300,
          y: 400,
          // Даже если клиент случайно передал t или K, без их группы они не должны писаться
          t: "IGNORED",
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as any[];
    expect(ops).toHaveLength(1);
    const update = ops[0].updateOne.update;
    expect(update.$set.x).toBe(300);
    expect(update.$set.y).toBe(400);
    expect(update.$set.t).toBeUndefined();
    expect(update.$set.K).toBeUndefined();
    expect(update.$set.pI).toBeUndefined();
    expect(update.$unset).toBeUndefined();
    expect(update.$inc).toEqual({ v: 1 });
    expect(res.versions[nodeId]).toBe(5);
  });

  it("очистка дедлайна (deadline: null, dayCount: null при dirtyFields: ['deadline']) делает $unset без затрагивания остальных полей", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 2,
            t: "Не трогать текст",
            x: 50,
            y: 60,
            deadline: "2026-12-25",
            dayCount: 3,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          v: 2,
          baseV: 2,
          dirtyFields: ["deadline"],
          deadline: null,
          dayCount: null,
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as any[];
    const update = ops[0].updateOne.update;
    expect(update.$unset).toEqual({ deadline: "", dayCount: "" });
    expect(update.$set.t).toBeUndefined();
    expect(update.$set.x).toBeUndefined();
    expect(update.$set.y).toBeUndefined();
    expect(update.$inc).toEqual({ v: 1 });
    expect(res.versions[nodeId]).toBe(3);
  });

  it("холостой сейв с пустым dirtyFields: [] пропускает запись в БД и возвращает текущую версию existingDoc.v", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
            v: 7,
            t: "Неизменённая нода",
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: "root",
          v: 7,
          baseV: 7,
          dirtyFields: [],
        },
      ],
      userId,
    );

    expect(Node.bulkWrite).not.toHaveBeenCalled();
    expect(Node.updateMany).not.toHaveBeenCalled();
    expect(res.ids).toEqual([nodeId]);
    expect(res.versions[nodeId]).toBe(7);
  });
});
