import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";

const createChainableQuery = (resolvedValue: unknown) => {
  const query: Record<string, unknown> = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => ({
  Node: {
    findById: vi.fn(),
    findOneAndUpdate: vi.fn(),
    find: vi.fn(),
    bulkWrite: vi.fn(),
  },
}));

vi.mock("../../models/NodeRevision", () => ({
  NodeRevision: {
    findOne: vi.fn(),
    find: vi.fn(),
    create: vi.fn().mockResolvedValue({}),
  },
}));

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

vi.mock("../nodeAccess.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../nodeAccess.service")>();
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set(["root"])),
    assertNodeOwned: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../nodeMutation.helper", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../nodeMutation.helper")>();
  return {
    ...actual,
    allocateDeskSeq: vi.fn().mockResolvedValue(42),
    allocateDeskSeqs: vi.fn().mockResolvedValue(new Map([["root", 42]])),
    touchClonesLU: vi.fn().mockResolvedValue(undefined),
    cascadeTouchAffectedPages: vi.fn().mockResolvedValue(["root"]),
  };
});

import { Node } from "../../models/Node";
import { NodeRevision } from "../../models/NodeRevision";
import { assertNodeOwned, getUserOwnedPageIds } from "../nodeAccess.service";
import {
  isLargeTextShrink,
  maybeSaveNodeRevision,
  getNodeRevisions,
  restoreNodeRevision,
  REVISION_COALESCE_MS,
} from "../nodeRevision.service";
import { bulkSaveNodes } from "../node.service";

describe("NodeRevision и интеграция 3-way merge в bulkSaveNodes", () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const nodeId = new mongoose.Types.ObjectId().toString();
  const revId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
    vi.mocked(assertNodeOwned).mockResolvedValue(undefined);
  });

  it("isLargeTextShrink распознаёт крупное сокращение текста (>= 100 симв. или >= 50% от >= 40 симв.)", () => {
    expect(isLargeTextShrink("a".repeat(50), "a".repeat(20))).toBe(true);
    expect(isLargeTextShrink("a".repeat(150), "a".repeat(40))).toBe(true);
    expect(isLargeTextShrink("короткий", "кор")).toBe(false);
    expect(isLargeTextShrink("a".repeat(100), "a".repeat(90))).toBe(false);
  });

  it("maybeSaveNodeRevision сохраняет первую ревизию и коалесцирует мелкие правки в окне 5 минут", async () => {
    const t0 = new Date("2026-01-01T12:00:00.000Z");

    // Первая ревизия (предыдущих нет)
    vi.mocked(NodeRevision.findOne).mockReturnValueOnce(
      createChainableQuery(null) as never,
    );
    const saved1 = await maybeSaveNodeRevision({
      nodeId,
      userId,
      prevV: 1,
      prevText: "Исходный текст",
      nextText: "Исходный текст 2",
      now: t0,
    });
    expect(saved1).toBe(true);
    expect(NodeRevision.create).toHaveBeenCalledTimes(1);

    // Мелкая правка через 1 минуту -> должна быть пропущена
    const t1 = new Date(t0.getTime() + 60_000);
    vi.mocked(NodeRevision.findOne).mockReturnValueOnce(
      createChainableQuery({ createdAt: t0, t: "Исходный текст" }) as never,
    );
    const saved2 = await maybeSaveNodeRevision({
      nodeId,
      userId,
      prevV: 2,
      prevText: "Исходный текст 2",
      nextText: "Исходный текст 3",
      now: t1,
    });
    expect(saved2).toBe(false);
    expect(NodeRevision.create).toHaveBeenCalledTimes(1);

    // Правка через 5+ минут -> должна сохраниться
    const t2 = new Date(t0.getTime() + REVISION_COALESCE_MS + 1000);
    vi.mocked(NodeRevision.findOne).mockReturnValueOnce(
      createChainableQuery({ createdAt: t0, t: "Исходный текст" }) as never,
    );
    const saved3 = await maybeSaveNodeRevision({
      nodeId,
      userId,
      prevV: 3,
      prevText: "Исходный текст 3",
      nextText: "Исходный текст 4",
      now: t2,
    });
    expect(saved3).toBe(true);
    expect(NodeRevision.create).toHaveBeenCalledTimes(2);
  });

  it("maybeSaveNodeRevision сохраняет снимок при крупном сокращении текста даже внутри окна 5 минут", async () => {
    const t0 = new Date("2026-01-01T12:00:00.000Z");
    const t1 = new Date(t0.getTime() + 10_000);

    vi.mocked(NodeRevision.findOne).mockReturnValueOnce(
      createChainableQuery({ createdAt: t0, t: "Другой текст" }) as never,
    );

    const saved = await maybeSaveNodeRevision({
      nodeId,
      userId,
      prevV: 2,
      prevText: "Длинный важный абзац, который пользователь случайно удалил целиком.",
      nextText: "Упс",
      now: t1,
    });

    expect(saved).toBe(true);
    expect(NodeRevision.create).toHaveBeenCalledWith(
      expect.objectContaining({
        v: 2,
        t: "Длинный важный абзац, который пользователь случайно удалил целиком.",
      }),
    );
  });

  it("getNodeRevisions возвращает список ревизий и проверяет права доступа", async () => {
    vi.mocked(Node.findById).mockReturnValueOnce(
      createChainableQuery({ _id: nodeId, pI: null, UI: userId }) as never,
    );
    vi.mocked(NodeRevision.find).mockReturnValueOnce(
      createChainableQuery([
        {
          _id: revId,
          nodeId,
          v: 3,
          t: "Текст v3",
          createdAt: new Date("2026-01-01T12:05:00.000Z"),
        },
      ]) as never,
    );

    const list = await getNodeRevisions(nodeId, userId);
    expect(assertNodeOwned).toHaveBeenCalled();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      _id: revId,
      nodeId,
      v: 3,
      t: "Текст v3",
      createdAt: "2026-01-01T12:05:00.000Z",
    });
  });

  it("restoreNodeRevision сохраняет текущий текст в историю, откатывает t и инкрементирует v", async () => {
    vi.mocked(Node.findById).mockReturnValueOnce(
      createChainableQuery({
        _id: nodeId,
        pI: null,
        UI: userId,
        t: "Текущий текст",
        v: 5,
      }) as never,
    );
    vi.mocked(NodeRevision.findOne)
      .mockReturnValueOnce(
        createChainableQuery({
          _id: revId,
          nodeId,
          v: 2,
          t: "Старый текст v2",
        }) as never,
      )
      .mockReturnValueOnce(createChainableQuery(null) as never);

    vi.mocked(Node.findOneAndUpdate).mockReturnValueOnce(
      createChainableQuery({
        _id: nodeId,
        t: "Старый текст v2",
        v: 6,
      }) as never,
    );

    const res = await restoreNodeRevision(nodeId, revId, userId);
    expect(res.node).toMatchObject({
      _id: nodeId,
      t: "Старый текст v2",
      v: 6,
    });
    expect(NodeRevision.create).toHaveBeenCalledWith(
      expect.objectContaining({
        v: 5,
        t: "Текущий текст",
      }),
    );
  });

  it("bulkSaveNodes автоматически сливает непересекающиеся правки текста при baseV < existingDoc.v", async () => {
    const existingDoc = {
      _id: new mongoose.Types.ObjectId(nodeId),
      UI: new mongoose.Types.ObjectId(userId),
      pI: null,
      T: 1,
      t: "Абзац 1 (сервер)\n\nАбзац 2",
      v: 3,
      s: 1,
    };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([existingDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([]) as never);
    vi.mocked(Node.bulkWrite).mockResolvedValueOnce({
      matchedCount: 1,
      upsertedIds: {},
    } as never);
    vi.mocked(NodeRevision.findOne).mockReturnValueOnce(
      createChainableQuery(null) as never,
    );

    const res = await bulkSaveNodes(
      [
        {
          _id: nodeId,
          T: 1,
          t: "Абзац 1\n\nАбзац 2 (клиент)",
          baseT: "Абзац 1\n\nАбзац 2",
          baseV: 2,
          dirtyFields: ["text"],
        },
      ],
      userId,
    );

    expect(res.mergedNodes).toHaveLength(1);
    expect(res.mergedNodes?.[0]?.t).toBe("Абзац 1 (сервер)\n\nАбзац 2 (клиент)");
  });
});
