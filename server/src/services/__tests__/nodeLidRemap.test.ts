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
  MockNode.bulkWrite = vi.fn().mockResolvedValue({ upsertedIds: {}, matchedCount: 0 });
  return { Node: MockNode };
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
import {
  patchLIDInS,
  extractLIDFromS,
  packP,
  unpackP,
} from "../../../../shared/types/INodeDB";

describe("Блок 2.2: полный ремаппинг lID (K, P) и консистентность mergedNodes", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
  });

  it("переназначает K (link.t), P (selectedOutLID) и возвращает обновлённые поля в mergedNodes", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const outNodeId = new mongoose.Types.ObjectId().toString();
    const linkerNodeId = new mongoose.Types.ObjectId().toString();
    const occupantNodeId = new mongoose.Types.ObjectId().toString();

    const conflictLID = 5;
    const existingMaxLID = 10;
    const expectedNewLID = 11;

    (Node.find as any).mockImplementation((filter: any) => {
      // Загрузка существующих документов батча по _id
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(pageId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 4,
            v: 2,
            t: "Страница",
            s: patchLIDInS(0, 1),
            P: packP(conflictLID, 5),
          },
          {
            _id: new mongoose.Types.ObjectId(linkerNodeId),
            pI: new mongoose.Types.ObjectId(pageId),
            T: 1,
            v: 2,
            t: "Старый текст",
            s: patchLIDInS(0, 2),
            K: [{ t: conflictLID }, { t: conflictLID, tId: "external-node-id" }],
          },
        ]);
      }

      // Загрузка занятых lID на доске pageId
      if (filter.pI && String(filter.pI) === pageId) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(occupantNodeId),
            s: patchLIDInS(0, conflictLID),
          },
          {
            _id: new mongoose.Types.ObjectId(),
            s: patchLIDInS(0, existingMaxLID),
          },
        ]);
      }

      // Загрузка занятых lID на root
      return createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(pageId),
          s: patchLIDInS(0, 1),
        },
      ]);
    });

    let capturedOps: any[] = [];
    (Node.bulkWrite as any).mockImplementation(async (ops: any[]) => {
      capturedOps = ops;
      return {
        matchedCount: 2,
        upsertedIds: {},
      };
    });

    const res = await bulkSaveNodes(
      [
        // 1. Новая OUT-нода на доске pageId с конфликтующим lID = 5 -> должна получить 11
        {
          _id: outNodeId,
          pI: pageId,
          T: 1,
          t: "OUT-нода",
          s: patchLIDInS(0, conflictLID),
          o: true,
        },
        // 2. Существующая нода на доске pageId со ссылкой K на lID = 5 и устаревшим baseV=1 (триггер mergedNodes)
        {
          _id: linkerNodeId,
          pI: pageId,
          T: 1,
          t: "Новый текст",
          baseV: 1,
          dirtyFields: ["text", "links"],
          s: patchLIDInS(0, 2),
          K: [{ t: conflictLID }, { t: conflictLID, tId: "external-node-id" }],
        },
        // 3. Страница pageId с selectedOutLID = 5 и устаревшим baseV=1 (триггер mergedNodes)
        {
          _id: pageId,
          pI: "root",
          T: 4,
          t: "Страница",
          baseV: 1,
          dirtyFields: ["pageSettings"],
          s: patchLIDInS(0, 1),
          P: packP(conflictLID, 5),
        },
      ],
      userId,
    );

    expect(res.reassignedLIDs[outNodeId]).toBe(expectedNewLID);
    expect(capturedOps).toHaveLength(3);

    // Проверяем операции bulkWrite
    const outOp = capturedOps[0].updateOne.update.$set;
    expect(extractLIDFromS(outOp.s)).toBe(expectedNewLID);

    const linkerOp = capturedOps[1].updateOne.update.$set;
    expect(linkerOp.K).toEqual([
      { t: expectedNewLID },
      { t: conflictLID, tId: "external-node-id" },
    ]);

    const pageOp = capturedOps[2].updateOne.update.$set;
    expect(unpackP(pageOp.P)).toEqual({
      selectedOutLID: expectedNewLID,
      outLimit: 5,
    });

    // Проверяем mergedNodes: должны содержать уже переназначенные K и P
    const mergedLinker = res.mergedNodes?.find((m) => String(m._id) === linkerNodeId);
    expect(mergedLinker).toBeDefined();
    expect(mergedLinker?.K).toEqual([
      { t: expectedNewLID },
      { t: conflictLID, tId: "external-node-id" },
    ]);

    const mergedPage = res.mergedNodes?.find((m) => String(m._id) === pageId);
    expect(mergedPage).toBeDefined();
    expect(unpackP(mergedPage?.P)).toEqual({
      selectedOutLID: expectedNewLID,
      outLimit: 5,
    });
  });
});
