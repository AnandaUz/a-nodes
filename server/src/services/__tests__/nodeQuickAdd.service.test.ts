import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  extractLIDFromS,
  packL,
  patchLIDInS,
  unpackL,
} from "../../../../shared/types/INodeDB";

const createChainableQuery = (resolvedValue: unknown) => {
  const query: {
    select: ReturnType<typeof vi.fn>;
    lean: ReturnType<typeof vi.fn>;
  } = {
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

const savedInstances: Array<Record<string, unknown>> = [];

vi.mock("../../models/Node", () => {
  const MockNode: any = vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    data: Record<string, unknown>,
  ) {
    Object.assign(this, data);
    this._id = new mongoose.Types.ObjectId();
    this.save = vi.fn().mockImplementation(async () => {
      savedInstances.push(this);
      return this;
    });
  });
  MockNode.find = vi.fn();
  MockNode.findOne = vi.fn();
  MockNode.updateOne = vi
    .fn()
    .mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
  return { Node: MockNode };
});

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
  },
}));

vi.mock("../nodeAccess.service", async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set()),
  };
});

vi.mock("../nodeOutProjection.service", () => ({
  touchPagesForOutDelta: vi.fn().mockResolvedValue(undefined),
}));

import { Node } from "../../models/Node";
import { createQuickNode } from "../nodeQuickAdd.service";

describe("Блок 3.3: createQuickNode", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    savedInstances.length = 0;
  });

  it("на root фильтрует по UI при поиске maxLID родителя, инкрементирует v родителя и выделяет свободный lID", async () => {
    const parentId = new mongoose.Types.ObjectId();
    const parentDoc = {
      _id: parentId,
      pI: null,
      UI: new mongoose.Types.ObjectId(userId),
      s: 0, // lID ещё не назначен
    };

    (Node.findOne as ReturnType<typeof vi.fn>).mockResolvedValue(parentDoc);

    const findFilters: Array<Record<string, unknown>> = [];
    (Node.find as ReturnType<typeof vi.fn>).mockImplementation(
      (filter: Record<string, unknown>) => {
        findFilters.push(filter);
        // Первый вызов: поиск maxLID для родителя на root
        if (findFilters.length === 1) {
          return createChainableQuery([{ s: patchLIDInS(0, 7) }]);
        }
        // Второй вызов: ноды целевой доски
        return createChainableQuery([
          { _id: parentId, s: patchLIDInS(0, 8), L: packL(1, 0, undefined) },
          { s: patchLIDInS(0, 9), L: packL(1, 2, 8) },
        ]);
      },
    );

    const result = await createQuickNode({
      rawText: "Новая задача",
      customParentTitle: "Входящие",
      customPageId: "root",
      customUserId: userId,
    });

    // Фильтр при поиске maxLID для родителя на root обязан содержать UI
    expect(findFilters[0]!.pI).toBeNull();
    expect(String(findFilters[0]!.UI)).toBe(userId);

    // Родитель получил lID = 8, lU и атомарный $inc: { v: 1 }
    expect(Node.updateOne).toHaveBeenCalledTimes(1);
    const updateCall = (Node.updateOne as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(updateCall[0]).toEqual({ _id: parentId });
    expect(extractLIDFromS(updateCall[1].$set.s)).toBe(8);
    expect(updateCall[1].$set.lU).toBeInstanceOf(Date);
    expect(updateCall[1].$inc).toEqual({ v: 1 });

    // Новая нода получила v: 1, свободный lID = 10 и parentLID = 8, index = 3
    expect(savedInstances).toHaveLength(1);
    const created = savedInstances[0]!;
    expect(created.v).toBe(1);
    expect(extractLIDFromS(created.s as number)).toBe(10);
    expect(unpackL(created.L as number)).toEqual({
      tab: 1,
      index: 3,
      parentLID: 8,
    });
    expect(result.parentLID).toBe(8);
  });

  it("вне списка вычисляет свободные координаты x/y, ставит v: 1 и разрешает коллизию customS", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    (Node.find as ReturnType<typeof vi.fn>).mockImplementation(() =>
      createChainableQuery([
        { s: patchLIDInS(0, 4), L: packL(1, 0, undefined), x: 150, y: 200 },
        { s: patchLIDInS(0, 12), L: packL(1, 0, undefined), x: 300, y: 400 },
      ]),
    );

    await createQuickNode({
      rawText: "Свободная заметка",
      customPageId: pageId,
      customUserId: userId,
      customS: patchLIDInS(0, 4), // коллизия с существующим lID = 4
    });

    expect(savedInstances).toHaveLength(1);
    const created = savedInstances[0]!;
    expect(created.v).toBe(1);
    expect(extractLIDFromS(created.s as number)).toBe(13);
    expect(created.x).toBe(150);
    expect(created.y).toBe(520);
  });
});
