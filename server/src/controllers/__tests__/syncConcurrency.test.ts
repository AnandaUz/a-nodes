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
});
