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
  MockNode.schema = { indexes: vi.fn().mockReturnValue([]) };
  return { Node: MockNode };
});

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    insertMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
  },
}));

vi.mock("../nodeAccess.service", async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set(["root"])),
  };
});

import { Node } from "../../models/Node";
import { User } from "../../models/User";
import { DeskChange } from "../../models/DeskChange";
import { getUserOwnedPageIds } from "../nodeAccess.service";
import { bulkSaveNodes } from "../node.service";
import {
  allocateDeskFreeLID,
  createDeskLIDAllocator,
  recordDeskChanges,
  clearDeskDeleteChanges,
} from "../nodeMutation.helper";
import {
  patchLIDInS,
  patchFlagInS,
  extractLIDFromS,
} from "../../../../shared/types/INodeDB";

describe("Блок 6: единое ядро мутаций, быстрая аллокация lID и DeskChange", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
    vi.mocked(User.findById).mockImplementation(() => createChainableQuery(null));
    vi.mocked(Node.findById).mockImplementation(() => createChainableQuery(null));
  });

  it("не сканирует все s доски при обычном обновлении текста/координат существующей ноды", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root", pageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: 3,
            t: "Старый текст",
            x: 10,
            y: 20,
            s: patchLIDInS(0, 7),
          },
        ]);
      }
      throw new Error("Неожиданный скан коллекции Nodes по доске!");
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          v: 3,
          baseV: 3,
          dirtyFields: ["text", "pos"],
          t: "Новый текст",
          x: 100,
          y: 200,
        },
      ],
      userId,
    );

    expect(res.versions[nodeId]).toBe(4);
    expect(Node.find).toHaveBeenCalledTimes(1);
    expect(Node.findById).not.toHaveBeenCalled();
  });

  it("не сканирует доску при изменении флагов sFlags без изменения lID существующей ноды", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root", pageId]));

    const baseS = patchLIDInS(0, 12);
    const nextS = patchFlagInS(baseS, "isFrame", true);

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: 1,
            s: baseS,
          },
        ]);
      }
      throw new Error("Неожиданный скан коллекции Nodes при неизменном lID!");
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          v: 1,
          baseV: 1,
          dirtyFields: ["sFlags"],
          s: nextS,
        },
      ],
      userId,
    );

    expect(res.versions[nodeId]).toBe(2);
    expect(Node.find).toHaveBeenCalledTimes(1);
  });

  it("использует метаданные maxLID страницы (T === 4) и пользователя (root) без полного скана доски", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    vi.mocked(Node.findById).mockImplementation(() =>
      createChainableQuery({ T: 4, maxLID: 41 }),
    );
    vi.mocked(User.findById).mockImplementation(() =>
      createChainableQuery({ maxLID: 9 }),
    );
    (Node.find as any).mockImplementation(() => {
      throw new Error("Скан доски не должен вызываться при наличии maxLID в метаданных!");
    });

    const pageNextLID = await allocateDeskFreeLID(pageId, userId);
    const rootNextLID = await allocateDeskFreeLID("root", userId);

    expect(pageNextLID).toBe(42);
    expect(rootNextLID).toBe(10);
    expect(Node.find).not.toHaveBeenCalled();
    expect(Node.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(pageId), T: 4 },
      { $max: { maxLID: 42 } },
    );
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(userId) },
      { $max: { maxLID: 10 } },
    );
  });

  it("createDeskLIDAllocator лениво инициализирует maxLID при отсутствии метаданных и разрешает коллизии", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const occupantId = new mongoose.Types.ObjectId().toString();
    const newNodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation(() =>
      createChainableQuery([
        { _id: new mongoose.Types.ObjectId(occupantId), s: patchLIDInS(0, 5) },
        { _id: new mongoose.Types.ObjectId(), s: patchLIDInS(0, 15) },
      ]),
    );

    const allocator = createDeskLIDAllocator(userId);
    const conflictRes = await allocator.resolveLID(pageId, newNodeId, 5, false);
    const fastRes = await allocator.resolveLID(
      pageId,
      new mongoose.Types.ObjectId().toString(),
      20,
      false,
    );
    await allocator.flushMaxLIDs();

    expect(conflictRes).toEqual({ finalLID: 16, reassignedFrom: 5 });
    expect(fastRes).toEqual({ finalLID: 20 });
    expect(Node.find).toHaveBeenCalledTimes(1);
    expect(Node.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(pageId), T: 4 },
      { $max: { maxLID: 20 } },
    );
  });

  it("пакетно записывает и очищает DeskChange с точным scoped deskId", async () => {
    const nodeA = new mongoose.Types.ObjectId();
    const nodeB = new mongoose.Types.ObjectId();
    const pageId = new mongoose.Types.ObjectId().toString();
    const now = new Date("2026-01-01T00:00:00.000Z");

    await recordDeskChanges(
      [
        { deskId: "root", nodeId: nodeA, op: "delete" },
        { deskId: pageId, nodeId: nodeB, op: "move_out" },
      ],
      userId,
      now,
    );

    expect(DeskChange.insertMany).toHaveBeenCalledWith(
      [
        { deskId: `root:${userId}`, nodeId: nodeA, op: "delete", at: now },
        { deskId: pageId, nodeId: nodeB, op: "move_out", at: now },
      ],
      { ordered: false },
    );

    await clearDeskDeleteChanges([nodeA, nodeB]);
    expect(DeskChange.deleteMany).toHaveBeenCalledWith({
      nodeId: { $in: [nodeA, nodeB] },
      op: "delete",
    });
  });

  it("bulkSaveNodes с новой нодой, имеющей lID > maxLID из метаданных, не сканирует доску", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const newNodeId = new mongoose.Types.ObjectId().toString();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root", pageId]));
    vi.mocked(Node.findById).mockImplementation(() =>
      createChainableQuery({ T: 4, maxLID: 10 }),
    );
    vi.mocked(Node.bulkWrite).mockResolvedValue({
      upsertedIds: { 0: new mongoose.Types.ObjectId(newNodeId) },
      matchedCount: 0,
    } as any);

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([]);
      }
      throw new Error("Не должен сканировать все s доски при incomingLID > maxLID!");
    });

    const res = await bulkSaveNodes(
      [
        {
          _id: newNodeId,
          pI: pageId,
          T: 1,
          t: "Новая нода",
          s: patchLIDInS(0, 11),
        },
      ],
      userId,
    );

    expect(res.ids).toEqual([newNodeId]);
    expect(extractLIDFromS(patchLIDInS(0, 11))).toBe(11);
    expect(Node.find).toHaveBeenCalledTimes(1);
    expect(Node.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(pageId), T: 4 },
      { $max: { maxLID: 11 } },
    );
  });
});
