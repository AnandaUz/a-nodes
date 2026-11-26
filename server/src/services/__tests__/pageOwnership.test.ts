import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";

// Mock mongoose models
const createChainableQuery = (resolvedValue: any) => {
  const query: any = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    distinct: vi.fn().mockResolvedValue([]),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => {
  return {
    Node: {
      findOne: vi.fn(),
      findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
      find: vi.fn(),
      distinct: vi.fn().mockResolvedValue([]),
      updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
      updateMany: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
      bulkWrite: vi.fn().mockResolvedValue({}),
    },
  };
});

vi.mock("../../models/User", () => {
  return {
    User: {
      findById: vi.fn(),
    },
  };
});

import { Node } from "../../models/Node";
import { User } from "../../models/User";
import {
  canUserAccessPage,
  getUserPageIds,
  bulkSaveNodes,
  findQuickTargets,
} from "../node.service";
import { PUBLIC_READONLY_PAGE_IDS } from "../nodeAccess.service";

describe("Проверка доступа к страницам и владения (Option 3)", () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const otherUserId = new mongoose.Types.ObjectId().toString();
  const pageId = new mongoose.Types.ObjectId().toString();
  const parentPageId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("canUserAccessPage", () => {
    it("возвращает true для root ноды", async () => {
      const access = await canUserAccessPage("root", userId);
      expect(access).toBe(true);
    });

    it("возвращает false для некорректного userId или pageId", async () => {
      expect(await canUserAccessPage(pageId, "")).toBe(false);
      expect(await canUserAccessPage("invalid-id", userId)).toBe(false);
    });

    it("разрешает доступ, если UI документа страницы совпадает с userId", async () => {
      vi.mocked(Node.findOne).mockReturnValue(
        createChainableQuery({
          _id: new mongoose.Types.ObjectId(pageId),
          UI: new mongoose.Types.ObjectId(userId),
          T: 4,
        }),
      );

      const access = await canUserAccessPage(pageId, userId);
      expect(access).toBe(true);
    });

    it("запрещает доступ, если UI страницы принадлежит другому пользователю", async () => {
      vi.mocked(Node.findOne).mockReturnValue(
        createChainableQuery({
          _id: new mongoose.Types.ObjectId(pageId),
          UI: new mongoose.Types.ObjectId(otherUserId),
          T: 4,
        }),
      );

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const access = await canUserAccessPage(pageId, userId);
      expect(access).toBe(false);
    });

    it("самовосстанавливает UI (self-healing), если у дочерней страницы UI отсутствует, но родитель принадлежит пользователю", async () => {
      // 1-й вызов для pageId: UI отсутствует, есть pI
      // 2-й вызов для parentPageId: UI совпадает с userId
      vi.mocked(Node.findOne)
        .mockReturnValueOnce(
          createChainableQuery({
            _id: new mongoose.Types.ObjectId(pageId),
            pI: new mongoose.Types.ObjectId(parentPageId),
            T: 4,
          }),
        )
        .mockReturnValueOnce(
          createChainableQuery({
            _id: new mongoose.Types.ObjectId(parentPageId),
            UI: new mongoose.Types.ObjectId(userId),
            T: 4,
          }),
        );

      vi.mocked(Node.updateOne).mockResolvedValue({ acknowledged: true, modifiedCount: 1 } as any);

      const access = await canUserAccessPage(pageId, userId);
      expect(access).toBe(true);
      expect(Node.updateOne).toHaveBeenCalledWith(
        { _id: new mongoose.Types.ObjectId(pageId) },
        { $set: { UI: new mongoose.Types.ObjectId(userId) } },
      );
    });

    it("не присваивает UI читающему пользователю для дочерней страницы внутри публичной readonly-страницы", async () => {
      const publicPageId = [...PUBLIC_READONLY_PAGE_IDS][0]!;
      const childPageWithoutUI = new mongoose.Types.ObjectId().toString();

      vi.mocked(Node.findOne).mockImplementation((filter: any) => {
        const idStr = String(filter?._id);
        if (idStr === childPageWithoutUI) {
          return createChainableQuery({
            _id: new mongoose.Types.ObjectId(childPageWithoutUI),
            pI: new mongoose.Types.ObjectId(publicPageId),
            T: 4,
          });
        }
        return createChainableQuery({
          _id: new mongoose.Types.ObjectId(publicPageId),
          UI: new mongoose.Types.ObjectId(otherUserId),
          T: 4,
        });
      });

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const readAccess = await canUserAccessPage(childPageWithoutUI, userId, "read");
      expect(readAccess).toBe(true);
      expect(Node.updateOne).not.toHaveBeenCalled();

      const writeAccess = await canUserAccessPage(childPageWithoutUI, userId, "write");
      expect(writeAccess).toBe(false);
      expect(Node.updateOne).not.toHaveBeenCalled();
    });

    it("защищён от бесконечной рекурсии при цикле pI между страницами без UI", async () => {
      const cycleA = new mongoose.Types.ObjectId().toString();
      const cycleB = new mongoose.Types.ObjectId().toString();

      vi.mocked(Node.findOne).mockImplementation((filter: any) => {
        const idStr = String(filter?._id);
        if (idStr === cycleA) {
          return createChainableQuery({
            _id: new mongoose.Types.ObjectId(cycleA),
            pI: new mongoose.Types.ObjectId(cycleB),
            T: 4,
          });
        }
        return createChainableQuery({
          _id: new mongoose.Types.ObjectId(cycleB),
          pI: new mongoose.Types.ObjectId(cycleA),
          T: 4,
        });
      });

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const access = await canUserAccessPage(cycleA, userId, "read");
      expect(access).toBe(false);
      expect(Node.updateOne).not.toHaveBeenCalled();
    });
  });

  describe("findQuickTargets - изоляция multi-tenancy", () => {
    it("возвращает пустой список без запроса ко всей БД, если не указаны pageId, userId и ADMIN_USER_ID", async () => {
      const prevAdmin = process.env.ADMIN_USER_ID;
      delete process.env.ADMIN_USER_ID;
      try {
        const targets = await findQuickTargets(">>");
        expect(targets).toEqual([]);
        expect(Node.find).not.toHaveBeenCalled();
      } finally {
        if (prevAdmin !== undefined) process.env.ADMIN_USER_ID = prevAdmin;
      }
    });
  });

  describe("getUserPageIds", () => {
    it("возвращает список ID страниц пользователя по T: 4 и UI", async () => {
      const pageId1 = new mongoose.Types.ObjectId();
      const pageId2 = new mongoose.Types.ObjectId();

      vi.mocked(Node.find).mockReturnValue(
        createChainableQuery([{ _id: pageId1 }, { _id: pageId2 }]),
      );

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const pageIds = await getUserPageIds(userId);
      expect(pageIds.has(pageId1.toString())).toBe(true);
      expect(pageIds.has(pageId2.toString())).toBe(true);
      expect(pageIds.size).toBe(2);
    });
  });

  describe("bulkSaveNodes - разделение UI между страницами и нодами", () => {
    it("сохраняет UI для страницы (T=4), но не сохраняет UI для обычной дочерней ноды (T=1)", async () => {
      // Node.find вызовы:
      // 1-й: getUserOwnedPageIds -> parentPageId
      // 2-й: existingDocs -> []
      // 3-й+: syncPageOutSnapshot -> []
      vi.mocked(Node.find).mockImplementation((() => {
        let callCount = 0;
        return () => {
          callCount++;
          if (callCount === 1) {
            return createChainableQuery([{ _id: new mongoose.Types.ObjectId(parentPageId) }]);
          }
          return createChainableQuery([]);
        };
      })());

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      vi.mocked(Node.bulkWrite).mockResolvedValue({} as any);

      const pageNodeId = new mongoose.Types.ObjectId().toString();
      const textNodeId = new mongoose.Types.ObjectId().toString();

      await bulkSaveNodes(
        [
          // Страница с родителем (подстраница)
          {
            _id: pageNodeId,
            T: 4,
            pI: parentPageId,
            t: "Subpage",
          },
          // Обычная текстовая нода внутри страницы
          {
            _id: textNodeId,
            T: 1,
            pI: pageNodeId,
            t: "Leaf text node",
          },
        ],
        userId,
      );

      expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
      const ops = vi.mocked(Node.bulkWrite).mock.calls[0][0] as any[];

      // Первая операция (страница): должна иметь UI
      const pageOp = ops.find((op) => op.updateOne.filter._id.toString() === pageNodeId);
      expect(pageOp).toBeDefined();
      expect(pageOp.updateOne.update.$set.UI).toBeDefined();
      expect(pageOp.updateOne.update.$set.UI.toString()).toBe(userId);

      // Вторая операция (текстовая нода): НЕ должна иметь $set.UI
      const textOp = ops.find((op) => op.updateOne.filter._id.toString() === textNodeId);
      expect(textOp).toBeDefined();
      expect(textOp.updateOne.update.$set.UI).toBeUndefined();
    });

    it("отклоняет сохранение без авторизованного userId", async () => {
      await expect(
        bulkSaveNodes([{ _id: new mongoose.Types.ObjectId().toString(), T: 1, t: "Test" }], ""),
      ).rejects.toThrow("Не указан авторизованный пользователь");
      expect(Node.bulkWrite).not.toHaveBeenCalled();
    });

    it("не допускает запись ноды в чужую страницу (multi-tenancy изоляция)", async () => {
      const foreignPageId = new mongoose.Types.ObjectId().toString();
      const foreignNodeId = new mongoose.Types.ObjectId().toString();

      vi.mocked(Node.find).mockReturnValue(createChainableQuery([]));
      vi.mocked(Node.findOne).mockReturnValue(
        createChainableQuery({
          _id: new mongoose.Types.ObjectId(foreignPageId),
          UI: new mongoose.Types.ObjectId(otherUserId),
          T: 4,
        }),
      );
      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const res = await bulkSaveNodes(
        [{ _id: foreignNodeId, T: 1, pI: foreignPageId, t: "Hacked" }],
        userId,
      );

      expect(res.ids).toEqual([]);
      expect(Node.bulkWrite).not.toHaveBeenCalled();
    });

    it("игнорирует поле out от клиента при сохранении страницы (не пишет в $set и $unset)", async () => {
      vi.mocked(Node.find).mockReturnValue(createChainableQuery([]));
      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);
      vi.mocked(Node.bulkWrite).mockResolvedValue({} as any);

      const pageNodeId = new mongoose.Types.ObjectId().toString();
      await bulkSaveNodes(
        [
          {
            _id: pageNodeId,
            T: 4,
            t: "Page with legacy out",
            out: [{ lID: 1, items: [] }],
          },
          {
            _id: new mongoose.Types.ObjectId().toString(),
            T: 4,
            t: "Page with null out",
            out: null,
          },
        ],
        userId,
      );

      expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
      const ops = vi.mocked(Node.bulkWrite).mock.calls[0][0] as any[];
      for (const op of ops) {
        expect(op.updateOne.update.$set?.out).toBeUndefined();
        expect(op.updateOne.update.$unset?.out).toBeUndefined();
      }
    });

    it("не сохраняет поле c (клон), если оригинал принадлежит другому пользователю (IDOR-защита)", async () => {
      const ownNodeId = new mongoose.Types.ObjectId().toString();
      const foreignOrigId = new mongoose.Types.ObjectId().toString();
      const foreignPageId = new mongoose.Types.ObjectId().toString();

      vi.mocked(Node.find).mockImplementation((filter: any) => {
        const ids = (filter?._id?.$in || []).map((id: any) => String(id));
        if (ids.includes(foreignOrigId)) {
          return createChainableQuery([
            {
              _id: new mongoose.Types.ObjectId(foreignOrigId),
              pI: new mongoose.Types.ObjectId(foreignPageId),
              UI: new mongoose.Types.ObjectId(otherUserId),
            },
          ]);
        }
        return createChainableQuery([]);
      });
      vi.mocked(Node.findOne).mockReturnValue(
        createChainableQuery({
          _id: new mongoose.Types.ObjectId(foreignPageId),
          UI: new mongoose.Types.ObjectId(otherUserId),
          T: 4,
        }),
      );
      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);
      vi.mocked(Node.bulkWrite).mockResolvedValue({} as any);

      await bulkSaveNodes(
        [{ _id: ownNodeId, T: 1, pI: "root", t: "Клон", c: foreignOrigId }],
        userId,
      );

      expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
      const ops = vi.mocked(Node.bulkWrite).mock.calls[0][0] as any[];
      expect(ops[0].updateOne.update.$set?.c).toBeUndefined();
    });
  });
});
