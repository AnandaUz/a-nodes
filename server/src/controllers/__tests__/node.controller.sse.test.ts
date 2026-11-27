import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import { sseService } from "../../services/sse.service";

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
    findById: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(null),
    }),
  },
}));

vi.mock("../../services/nodeAccess.service", async (importOriginal) => {
  const actual: any = await importOriginal();
  const mockGetPages = vi.fn().mockResolvedValue(new Set());
  return {
    ...actual,
    canUserAccessPage: vi.fn().mockResolvedValue(true),
    getUserPageIds: mockGetPages,
    getUserOwnedPageIds: mockGetPages,
    isNodeOwnedByUser: vi.fn().mockResolvedValue(true),
    assertNodeOwned: vi.fn().mockResolvedValue(undefined),
  };
});

import { Node } from "../../models/Node";
import { getUserOwnedPageIds, getUserPageIds } from "../../services/nodeAccess.service";
import {
  getNodesByParentNodeId,
  saveNodesController,
  deleteNodeController,
  quickAddNodeController,
  userEventsController,
} from "../node.controller";

describe("node.controller: SSE-рассылка на родительские дески при мутациях", () => {
  let broadcastSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    broadcastSpy = vi.spyOn(sseService, "broadcastToDesk").mockImplementation(() => {});
  });

  it("saveNodesController рассылает nodes_updated на деск страницы и на родительский деск", async () => {
    const parentDeskId = new mongoose.Types.ObjectId().toString();
    const childPageId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    const getUserOwnedPageIdsMock = vi.mocked(getUserOwnedPageIds);
    getUserOwnedPageIdsMock.mockResolvedValue(new Set([childPageId]));
    vi.mocked(getUserPageIds).mockResolvedValue(new Set([childPageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      // Поиск существующих документов перед bulkSave
      if (filter._id && filter._id.$in && !filter._id.$in.some) {
        return createChainableQuery([]);
      }
      // resolveParentDeskIds: поиск страницы childPageId
      return createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(childPageId),
          pI: new mongoose.Types.ObjectId(parentDeskId),
        },
      ]);
    });

    const req: any = {
      body: {
        nodes: [
          {
            _id: nodeId,
            pI: childPageId,
            t: "Задача внутри дочерней страницы",
          },
        ],
      },
      user: { id: userId },
      headers: { "x-client-id": "client-1" },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await saveNodesController(req, res);

    expect(res.json).toHaveBeenCalled();
    const broadcastChannels = broadcastSpy.mock.calls.map((c: any[]) => c[0]);
    // Должен оповестить и дочерний деск childPageId, и родительский деск parentDeskId
    expect(broadcastChannels).toContain(childPageId);
    expect(broadcastChannels).toContain(parentDeskId);
  });

  it("deleteNodeController рассылает nodes_updated на целевой и родительский дески", async () => {
    const parentDeskId = new mongoose.Types.ObjectId().toString();
    const childPageId = new mongoose.Types.ObjectId().toString();
    const deletedId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserPageIds).mockResolvedValue(new Set([childPageId]));
    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([childPageId]));

    (Node.findById as any).mockReturnValue(
      createChainableQuery({
        _id: new mongoose.Types.ObjectId(deletedId),
        pI: new mongoose.Types.ObjectId(childPageId),
        UI: new mongoose.Types.ObjectId(userId),
        T: 1,
      }),
    );

    (Node.findOneAndUpdate as any).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: new mongoose.Types.ObjectId(deletedId),
        pI: new mongoose.Types.ObjectId(childPageId),
        T: 1,
      }),
    });

    (Node.find as any).mockImplementation(() => {
      return createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(childPageId),
          pI: new mongoose.Types.ObjectId(parentDeskId),
        },
      ]);
    });

    const req: any = {
      params: { id: deletedId },
      user: { id: userId },
      headers: { "x-client-id": "client-2" },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await deleteNodeController(req, res);

    expect(res.json).toHaveBeenCalled();
    const broadcastChannels = broadcastSpy.mock.calls.map((c: any[]) => c[0]);
    expect(broadcastChannels).toContain(childPageId);
    expect(broadcastChannels).toContain(parentDeskId);
  });

  it("quickAddNodeController рассылает nodes_updated на целевой и родительский дески", async () => {
    process.env["API_SECRET_KEY"] = "test-secret";
    const parentDeskId = new mongoose.Types.ObjectId().toString();
    const childPageId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      // resolveParentDeskIds
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(childPageId),
            pI: new mongoose.Types.ObjectId(parentDeskId),
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const req: any = {
      body: {
        text: "Быстрая задача",
        pI: childPageId,
      },
      headers: {
        "x-api-key": "test-secret",
        "x-user-id": userId,
      },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await quickAddNodeController(req, res);

    expect(res.status).toHaveBeenCalledWith(201);
    const broadcastChannels = broadcastSpy.mock.calls.map((c: any[]) => c[0]);
    expect(broadcastChannels).toContain(childPageId);
    expect(broadcastChannels).toContain(parentDeskId);
  });

  it("deleteNodeController пакетное удаление корневой ноды рассылает nodes_updated в канал root:${userId}", async () => {
    const deletedId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(deletedId),
            pI: null,
            UI: new mongoose.Types.ObjectId(userId),
            T: 1,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const req: any = {
      body: { ids: [deletedId] },
      user: { id: userId },
      headers: { "x-client-id": "client-batch" },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await deleteNodeController(req, res);

    expect(res.json).toHaveBeenCalled();
    const broadcastChannels = broadcastSpy.mock.calls.map((c: any[]) => c[0]);
    expect(broadcastChannels).toContain(`root:${userId}`);
  });

  it("saveNodesController при смене pI ноды передает removedIds в SSE старой доски", async () => {
    const oldDeskId = new mongoose.Types.ObjectId().toString();
    const newDeskId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    const getUserOwnedPageIdsMock = vi.mocked(getUserOwnedPageIds);
    getUserOwnedPageIdsMock.mockResolvedValue(new Set([oldDeskId, newDeskId]));

    (Node.find as any).mockImplementation((filter: any) => {
      // Существующий документ со старым pI
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(oldDeskId),
            T: 1,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const req: any = {
      body: {
        nodes: [
          {
            _id: nodeId,
            pI: newDeskId,
            t: "Перенесённая нода",
          },
        ],
      },
      user: { id: userId },
      headers: { "x-client-id": "client-move" },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await saveNodesController(req, res);

    expect(res.json).toHaveBeenCalled();
    const oldDeskCall = broadcastSpy.mock.calls.find((c: any[]) => c[0] === oldDeskId);
    expect(oldDeskCall).toBeDefined();
    expect(oldDeskCall[1]).toMatchObject({
      type: "nodes_updated",
      removedIds: [nodeId],
    });
  });

  it("getNodesByParentNodeId возвращает 400 при невалидном параметре since", async () => {
    const req: any = {
      params: { nodeId: "root" },
      query: { since: "not-a-valid-date" },
      user: { id: new mongoose.Types.ObjectId().toString() },
    };
    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await getNodesByParentNodeId(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Некорректный параметр since" }),
    );
  });

  it("quickAddNodeController при добавлении на root шлёт SSE только в root:${userId}, без безадресного root", async () => {
    process.env["API_SECRET_KEY"] = "test-secret";
    const userId = new mongoose.Types.ObjectId().toString();

    (Node.find as any).mockImplementation(() => createChainableQuery([]));

    const req: any = {
      body: {
        text: "Корневая быстрая задача",
        pI: "root",
      },
      headers: {
        "x-api-key": "test-secret",
        "x-user-id": userId,
      },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await quickAddNodeController(req, res);

    expect(res.status).toHaveBeenCalledWith(201);
    const broadcastChannels = broadcastSpy.mock.calls.map((c: any[]) => c[0]);
    expect(broadcastChannels).toContain(`root:${userId}`);
    expect(broadcastChannels).not.toContain("root");
  });

  it("userEventsController подключает клиента к пользовательскому каналу user:${userId}", async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const subscribeSpy = vi.spyOn(sseService, "subscribe").mockReturnValue(() => {});

    const req: any = {
      user: { id: userId },
      query: { clientId: "tab-leader-1" },
      on: vi.fn(),
    };
    const written: string[] = [];
    const headers: Record<string, string> = {};
    const res: any = {
      setHeader: vi.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      flushHeaders: vi.fn(),
      write: vi.fn((chunk: string) => {
        written.push(chunk);
      }),
      on: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    await userEventsController(req, res);

    expect(headers["Content-Type"]).toBe("text/event-stream");
    expect(subscribeSpy).toHaveBeenCalledWith(
      `user:${userId}`,
      expect.objectContaining({ userId, clientId: "tab-leader-1" }),
    );
    expect(written).toContain(": connected\n\n");
  });

  it("saveNodesController включает deskId и рассылает событие в канал user:${userId}", async () => {
    const deskId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([deskId]));
    vi.mocked(getUserPageIds).mockResolvedValue(new Set([deskId]));
    (Node.find as any).mockImplementation(() => createChainableQuery([]));

    const req: any = {
      body: {
        nodes: [
          {
            _id: nodeId,
            pI: deskId,
            t: "Новая нода",
          },
        ],
      },
      user: { id: userId },
      headers: { "x-client-id": "client-test-user" },
    };

    const res: any = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await saveNodesController(req, res);

    const userCalls = broadcastSpy.mock.calls.filter((c: any[]) => c[0] === `user:${userId}`);
    expect(userCalls.length).toBeGreaterThan(0);
    expect(userCalls[0][1]).toMatchObject({
      type: "nodes_updated",
      deskId,
    });
  });
});
