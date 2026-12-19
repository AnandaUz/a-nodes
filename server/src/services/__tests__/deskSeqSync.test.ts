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
  return { Node: MockNode };
});

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
    findOneAndUpdate: vi.fn().mockImplementation(() => createChainableQuery({ deskSeq: 1 })),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    find: vi.fn().mockImplementation(() => createChainableQuery([])),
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
    isNodeOwnedByUser: vi.fn().mockResolvedValue(true),
  };
});

import { Node } from "../../models/Node";
import { User } from "../../models/User";
import { DeskChange } from "../../models/DeskChange";
import { getUserOwnedPageIds } from "../nodeAccess.service";
import { bulkSaveNodes, deleteNodeById, deleteNodesByIds } from "../node.service";
import { getNodesAndPageByNodeId } from "../nodeRead.service";

describe("Блок 7: курсорная синхронизация deskSeq на сервере", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("bulkSaveNodes атомарно увеличивает deskSeq страницы и записывает seq в изменённые ноды", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([pageId]));
    (Node.find as any).mockReturnValue(
      createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(nodeId),
          UI: new mongoose.Types.ObjectId(userId),
          pI: new mongoose.Types.ObjectId(pageId),
          v: 2,
          s: 1,
        },
      ]),
    );
    (Node.findOneAndUpdate as any).mockReturnValue(
      createChainableQuery({ deskSeq: 15 }),
    );
    (Node.bulkWrite as any).mockResolvedValue({ upsertedIds: {}, matchedCount: 1 });

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          pI: pageId,
          t: "Обновлённый текст",
          dirtyFields: ["t"],
          baseV: 2,
        },
      ],
      userId,
    );

    expect(Node.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(pageId), T: 4 },
      { $inc: { deskSeq: 1 } },
      { returnDocument: "after" },
    );
    const bulkOps = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as any[];
    expect(bulkOps[0].updateOne.update.$set.seq).toBe(15);
    expect(res.deskSeqByDesk).toEqual({ [pageId]: 15 });
  });

  it("bulkSaveNodes для root увеличивает deskSeq в User", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockReturnValue(createChainableQuery([]));
    (User.findOneAndUpdate as any).mockReturnValue(
      createChainableQuery({ deskSeq: 4 }),
    );
    (Node.bulkWrite as any).mockResolvedValue({
      upsertedIds: { 0: new mongoose.Types.ObjectId(nodeId) },
      matchedCount: 0,
    });

    const res = await bulkSaveNodes(
      [{ _id: nodeId, pI: "root", t: "На корне", T: 1 }],
      userId,
    );

    expect(User.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(userId) },
      { $inc: { deskSeq: 1 } },
      { returnDocument: "after" },
    );
    const bulkOps = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as any[];
    expect(bulkOps[0].updateOne.update.$set.seq).toBe(4);
    expect(res.deskSeqByDesk).toEqual({ root: 4 });
  });

  it("deleteNodeById и deleteNodesByIds сохраняют seq в Nodes и DeskChange", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    const nodeId1 = new mongoose.Types.ObjectId().toString();
    const nodeId2 = new mongoose.Types.ObjectId().toString();

    (Node.findById as any).mockReturnValue(
      createChainableQuery({
        _id: new mongoose.Types.ObjectId(nodeId1),
        pI: new mongoose.Types.ObjectId(pageId),
        UI: new mongoose.Types.ObjectId(userId),
        T: 1,
      }),
    );
    (Node.findOneAndUpdate as any)
      .mockReturnValueOnce(createChainableQuery({ deskSeq: 8 }))
      .mockReturnValueOnce(
        createChainableQuery({
          _id: new mongoose.Types.ObjectId(nodeId1),
          pI: new mongoose.Types.ObjectId(pageId),
          inTrash: true,
        }),
      );

    await deleteNodeById(nodeId1, userId);

    expect(DeskChange.insertMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          deskId: pageId,
          op: "delete",
          seq: 8,
        }),
      ],
      { ordered: false },
    );

    vi.clearAllMocks();
    (Node.find as any).mockReturnValue(
      createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(nodeId2),
          pI: new mongoose.Types.ObjectId(pageId),
          UI: new mongoose.Types.ObjectId(userId),
          T: 1,
        },
      ]),
    );
    (Node.findOneAndUpdate as any).mockReturnValue(
      createChainableQuery({ deskSeq: 9 }),
    );

    const batchRes = await deleteNodesByIds([nodeId2], userId);
    expect(batchRes.deskSeqByDesk).toEqual({ [pageId]: 9 });
    expect(Node.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [new mongoose.Types.ObjectId(nodeId2)] } },
      expect.objectContaining({
        $set: expect.objectContaining({ inTrash: true, seq: 9 }),
      }),
    );
    expect(DeskChange.insertMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          deskId: pageId,
          op: "delete",
          seq: 9,
        }),
      ],
      { ordered: false },
    );
  });

  it("getNodesAndPageByNodeId с afterSeq === currentDeskSeq мгновенно возвращает unchanged без чтения Nodes", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();

    (Node.findById as any).mockReturnValue(
      createChainableQuery({ deskSeq: 12, T: 4 }),
    );

    const res = await getNodesAndPageByNodeId(pageId, userId, undefined, 12);

    expect(res).toMatchObject({
      nodes: [],
      pageNode: null,
      removedIds: [],
      unchanged: true,
      deskSeq: 12,
    });
    expect(Node.find).not.toHaveBeenCalled();
    expect(DeskChange.find).not.toHaveBeenCalled();
  });

  it("getNodesAndPageByNodeId с afterSeq < currentDeskSeq запрашивает дельту по seq без окна 1000ms", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();
    const updatedNodeId = new mongoose.Types.ObjectId();
    const deletedNodeId = new mongoose.Types.ObjectId();

    (Node.findById as any).mockReturnValue(
      createChainableQuery({ deskSeq: 15, T: 4 }),
    );
    (Node.find as any).mockReturnValue(
      createChainableQuery([
        { _id: updatedNodeId, pI: new mongoose.Types.ObjectId(pageId), seq: 14, t: "new" },
      ]),
    );
    (Node.findOne as any).mockReturnValue(
      createChainableQuery({ _id: new mongoose.Types.ObjectId(pageId), T: 4, deskSeq: 15 }),
    );
    (DeskChange.find as any).mockReturnValue(
      createChainableQuery([{ nodeId: deletedNodeId, seq: 15 }]),
    );

    const res = await getNodesAndPageByNodeId(pageId, userId, undefined, 12);

    expect(Node.find).toHaveBeenCalledWith({
      pI: new mongoose.Types.ObjectId(pageId),
      seq: { $gt: 12 },
    });
    expect(DeskChange.find).toHaveBeenCalledWith({
      deskId: pageId,
      seq: { $gt: 12 },
    });
    expect(res.nodes).toHaveLength(1);
    expect(res.removedIds).toEqual([deletedNodeId.toString()]);
    expect(res.deskSeq).toBe(15);
    expect((res as any).unchanged).toBeUndefined();
  });

  it("getNodesAndPageByNodeId при afterSeq > currentDeskSeq делает полную загрузку доски", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const pageId = new mongoose.Types.ObjectId().toString();

    (Node.findById as any).mockReturnValue(
      createChainableQuery({ deskSeq: 5, T: 4 }),
    );
    (Node.find as any).mockReturnValue(
      createChainableQuery([
        { _id: new mongoose.Types.ObjectId(), pI: new mongoose.Types.ObjectId(pageId), t: "node" },
      ]),
    );
    (Node.findOne as any).mockReturnValue(
      createChainableQuery({ _id: new mongoose.Types.ObjectId(pageId), T: 4, deskSeq: 5 }),
    );

    const res = await getNodesAndPageByNodeId(pageId, userId, undefined, 99);

    expect(Node.find).toHaveBeenCalledWith({
      pI: new mongoose.Types.ObjectId(pageId),
      inTrash: { $ne: true },
    });
    expect(Array.isArray(res.breadcrumbs)).toBe(true);
    expect(res.deskSeq).toBe(5);
  });
});
