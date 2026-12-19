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
  MockNode.findOne = vi.fn().mockImplementation(() => createChainableQuery(null));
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

vi.mock("../../models/DeskChange", () => {
  const MockDeskChange: any = vi.fn().mockImplementation(function (this: any, data: any) {
    Object.assign(this, data);
    this.save = vi.fn().mockResolvedValue(this);
  });
  MockDeskChange.find = vi.fn().mockImplementation(() => createChainableQuery([]));
  MockDeskChange.insertMany = vi.fn().mockResolvedValue([]);
  MockDeskChange.create = vi.fn().mockResolvedValue({});
  return {
    DeskChange: MockDeskChange,
  };
});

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
import { DeskChange } from "../../models/DeskChange";
import { getUserOwnedPageIds, getUserPageIds, canUserAccessPage } from "../../services/nodeAccess.service";
import {
  getNodesByParentNodeId,
  saveNodesController,
  deleteNodeController,
  quickAddNodeController,
  userEventsController,
  getDeskManifestController,
} from "../node.controller";

describe("node.controller: SSE-рассылка на родительские дески при мутациях", () => {
  let broadcastSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    (DeskChange.find as any).mockImplementation(() => createChainableQuery([]));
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
    const saveJson = res.json.mock.calls[0][0];
    expect(saveJson.affectedPageIds).toBeDefined();
    expect(saveJson.movedOutIdsByDesk).toBeDefined();
    expect(saveJson.serverTime).toBeDefined();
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
    const delJson = res.json.mock.calls[0][0];
    expect(delJson.affectedPageIds).toBeDefined();
    expect(delJson.serverTime).toBeDefined();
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
    const delJson = res.json.mock.calls[0][0];
    expect(delJson.affectedPageIds).toBeDefined();
    expect(delJson.serverTime).toBeDefined();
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

  it("перенос pI: A -> B пишет tombstone DeskChange (move_out), а GET /nodes/deskA?since= возвращает removedIds", async () => {
    const deskA = new mongoose.Types.ObjectId().toString();
    const deskB = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([deskA, deskB]));
    vi.mocked(getUserPageIds).mockResolvedValue(new Set([deskA, deskB]));

    // Исходно нода была на deskA
    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in) {
        return createChainableQuery([
          {
            _id: new mongoose.Types.ObjectId(nodeId),
            pI: new mongoose.Types.ObjectId(deskA),
            UI: new mongoose.Types.ObjectId(userId),
            v: 1,
            T: 1,
          },
        ]);
      }
      return createChainableQuery([]);
    });

    const saveReq: any = {
      body: {
        nodes: [{ _id: nodeId, pI: deskB, t: "Перемещенная нода" }],
      },
      user: { id: userId },
      headers: {},
    };
    const saveRes: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };
    await saveNodesController(saveReq, saveRes);

    // Проверяем, что зафиксирован tombstone move_out в DeskChange
    expect(DeskChange.insertMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          deskId: deskA,
          nodeId: new mongoose.Types.ObjectId(nodeId),
          op: "move_out",
        }),
      ]),
      expect.anything(),
    );

    // Теперь запрашиваем дельту по deskA
    (DeskChange.find as any).mockImplementation(() =>
      createChainableQuery([{ nodeId: new mongoose.Types.ObjectId(nodeId) }]),
    );

    const getReq: any = {
      params: { nodeId: deskA },
      query: { since: new Date(Date.now() - 5000).toISOString() },
      user: { id: userId },
    };
    const getRes: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };
    await getNodesByParentNodeId(getReq, getRes);

    expect(getRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        removedIds: [nodeId],
      }),
    );
  });

  it("удаление оригинала мастер-ноды обновляет lU у всех зависимых клонов", async () => {
    const masterId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set(["root"]));
    (Node.find as any).mockImplementation(() =>
      createChainableQuery([{ _id: new mongoose.Types.ObjectId(masterId), pI: null, UI: new mongoose.Types.ObjectId(userId) }]),
    );

    const req: any = {
      body: { ids: [masterId] },
      user: { id: userId },
      headers: {},
    };
    const res: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    await deleteNodeController(req, res);

    expect(Node.updateMany).toHaveBeenCalledWith(
      { c: { $in: [new mongoose.Types.ObjectId(masterId)] } },
      expect.objectContaining({ $set: expect.objectContaining({ lU: expect.any(Date) }) }),
    );
  });

  it("роут GET /nodes/:nodeId/manifest возвращает карту версий и проверяет права доступа", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const node1Id = new mongoose.Types.ObjectId().toString();
    const node2Id = new mongoose.Types.ObjectId().toString();

    // 1. Проверка отказа в доступе (403)
    vi.mocked(canUserAccessPage).mockResolvedValueOnce(false);
    const deniedReq: any = {
      params: { nodeId: pageId },
      user: { id: userId },
    };
    const deniedRes: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };
    await getDeskManifestController(deniedReq, deniedRes);
    expect(deniedRes.status).toHaveBeenCalledWith(403);

    // 2. Успешный возврат манифеста
    vi.mocked(canUserAccessPage).mockResolvedValueOnce(true);
    (Node.find as any).mockImplementation(() =>
      createChainableQuery([
        { _id: new mongoose.Types.ObjectId(node1Id), v: 2 },
        { _id: new mongoose.Types.ObjectId(node2Id), v: 5 },
      ]),
    );

    const allowReq: any = {
      params: { nodeId: pageId },
      user: { id: userId },
    };
    const allowRes: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };
    await getDeskManifestController(allowReq, allowRes);

    expect(allowRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        versions: {
          [node1Id]: 2,
          [node2Id]: 5,
        },
        serverTime: expect.any(String),
      }),
    );
  });

  it("идемпотентность по X-Mutation-Id: повторный запрос возвращает кэш без повторного bulkWrite", async () => {
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const mutationId = "mutation-uuid-12345";

    (Node.find as any).mockImplementation(() => createChainableQuery([]));

    const req: any = {
      body: {
        nodes: [{ _id: nodeId, pI: "root", t: "Идемпотентная нода" }],
      },
      user: { id: userId },
      header: (name: string) => (name.toLowerCase() === "x-mutation-id" ? mutationId : undefined),
      headers: { "x-mutation-id": mutationId },
    };
    const res1: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    // Первый вызов
    await saveNodesController(req, res1);
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);

    // Повторный вызов с тем же X-Mutation-Id
    const res2: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };
    await saveNodesController(req, res2);

    // Повторного bulkWrite не произошло, возвращен идентичный результат
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    expect(res2.json).toHaveBeenCalledWith(res1.json.mock.calls[0][0]);
  });

  it("оптимизация пустых дельт: при неизменном pageNode.lU возвращает pageNode: null", async () => {
    const pageId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const oldDate = new Date("2026-01-01T00:00:00.000Z");

    (Node.find as any).mockImplementation(() => createChainableQuery([]));
    (Node.findOne as any).mockImplementation(() =>
      createChainableQuery({ _id: new mongoose.Types.ObjectId(pageId), lU: oldDate, T: 4 }),
    );

    const req: any = {
      params: { nodeId: pageId },
      query: { since: "2026-01-02T00:00:00.000Z" },
      user: { id: userId },
    };
    const res: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    await getNodesByParentNodeId(req, res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        nodes: [],
        pageNode: null,
        unchanged: true,
      }),
    );
  });

  it("малый батч (<= 10 нод) включает inlineNodes без UI в SSE", async () => {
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
            t: "Маленький батч",
            T: 1,
            UI: userId,
          },
        ],
      },
      user: { id: userId },
      header: () => undefined,
      headers: {},
    };
    const res: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    await saveNodesController(req, res);

    expect(broadcastSpy).toHaveBeenCalledWith(
      deskId,
      expect.objectContaining({
        type: "nodes_updated",
        inlineNodes: expect.arrayContaining([
          expect.objectContaining({
            _id: nodeId,
            t: "Маленький батч",
          }),
        ]),
      }),
      undefined,
    );
    // Проверяем безопасность: UI вырезан из inlineNodes
    const callArgs = broadcastSpy.mock.calls.find((c: any[]) => c[0] === deskId);
    expect(callArgs[1].inlineNodes[0].UI).toBeUndefined();
  });

  it("saveNodesController не рассылает inlineNodes в родительский канал root при сохранении на вложенной доске", async () => {
    const childPageId = new mongoose.Types.ObjectId().toString();
    const nodeId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    vi.mocked(getUserOwnedPageIds).mockResolvedValue(new Set([childPageId]));
    vi.mocked(getUserPageIds).mockResolvedValue(new Set([childPageId]));

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter._id && filter._id.$in && !filter._id.$in.some) {
        return createChainableQuery([]);
      }
      // resolveParentDeskIds: childPageId лежит на root (pI: null)
      return createChainableQuery([
        {
          _id: new mongoose.Types.ObjectId(childPageId),
          pI: null,
        },
      ]);
    });

    const req: any = {
      body: {
        nodes: [
          {
            _id: nodeId,
            pI: childPageId,
            t: "Нода вложенной доски",
            T: 1,
            dirtyFields: ["text"],
            baseV: 1,
            baseS: 0,
          },
        ],
      },
      user: { id: userId },
      header: () => undefined,
      headers: {},
    };
    const res: any = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    await saveNodesController(req, res);

    // В канал вложенной доски inlineNodes прикреплены и очищены от служебных полей
    const childCall = broadcastSpy.mock.calls.find((c: any[]) => c[0] === childPageId);
    expect(childCall).toBeDefined();
    expect(childCall[1].inlineNodes).toHaveLength(1);
    expect(childCall[1].inlineNodes[0]._id).toBe(nodeId);
    expect(childCall[1].inlineNodes[0].dirtyFields).toBeUndefined();
    expect(childCall[1].inlineNodes[0].baseV).toBeUndefined();
    expect(childCall[1].inlineNodes[0].baseS).toBeUndefined();

    // В родительский канал root:<userId> inlineNodes НЕ рассылаются
    const rootCall = broadcastSpy.mock.calls.find((c: any[]) => c[0] === `root:${userId}`);
    expect(rootCall).toBeDefined();
    expect(rootCall[1].inlineNodes).toBeUndefined();

    // И в user:<userId> для deskId === "root" inlineNodes тоже отсутствуют
    const userRootCall = broadcastSpy.mock.calls.find(
      (c: any[]) => c[0] === `user:${userId}` && c[1]?.deskId === "root",
    );
    expect(userRootCall).toBeDefined();
    expect(userRootCall[1].inlineNodes).toBeUndefined();
  });
});
