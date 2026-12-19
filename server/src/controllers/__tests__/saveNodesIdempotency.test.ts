import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("../../services/node.service", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    bulkSaveNodes: vi.fn(),
    isValidObjectId: (id: unknown) =>
      typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id),
  };
});

vi.mock("../../services/sse.service", () => ({
  sseService: {
    broadcast: vi.fn(),
    broadcastToDesk: vi.fn(),
    subscribe: vi.fn(),
  },
}));

vi.mock("../../services/nodeAccess.service", () => ({
  canUserAccessPage: vi.fn().mockResolvedValue(true),
  getPageShareParticipants: vi.fn().mockResolvedValue([]),
  isValidObjectId: (id: unknown) =>
    typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id),
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    create: vi.fn().mockResolvedValue({}),
    insertMany: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../models/Node", () => ({
  Node: {
    find: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      }),
    }),
    findById: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      }),
    }),
  },
}));

import { bulkSaveNodes } from "../../services/node.service";
import { saveNodesController } from "../node.controller";

function createMockReq(
  userId: string,
  mutationId?: string,
  nodes: any[] = [{ _id: "654321654321654321654321", t: "Test", pI: "root" }],
): Request {
  const headers: Record<string, string> = {};
  if (mutationId !== undefined) {
    headers["x-mutation-id"] = mutationId;
  }
  return {
    user: { id: userId },
    body: { nodes },
    headers,
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined as any,
    status: vi.fn().mockImplementation(function (this: any, code: number) {
      this.statusCode = code;
      return this;
    }),
    json: vi.fn().mockImplementation(function (this: any, payload: any) {
      this.body = payload;
      return this;
    }),
  };
  return res as Response & { statusCode: number; body: any };
}

describe("Идемпотентность saveNodesController (X-Mutation-Id)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("изолирует кэш X-Mutation-Id между разными пользователями", async () => {
    const sharedMutationId = "shared-mut-1";
    const userA = "654321654321654321654301";
    const userB = "654321654321654321654302";

    vi.mocked(bulkSaveNodes)
      .mockResolvedValueOnce({
        ids: ["654321654321654321654321"],
        versions: { "654321654321654321654321": 2 },
        serverTime: new Date("2026-12-19T12:00:00.000Z"),
        affectedPageIds: ["root"],
        rejectedDeletedIds: [],
      } as any)
      .mockResolvedValueOnce({
        ids: ["654321654321654321654322"],
        versions: { "654321654321654321654322": 5 },
        serverTime: new Date("2026-12-19T12:00:01.000Z"),
        affectedPageIds: ["root"],
        rejectedDeletedIds: [],
      } as any);

    const resA = createMockRes();
    await saveNodesController(
      createMockReq(userA, sharedMutationId, [{ _id: "654321654321654321654321", t: "A" }]),
      resA,
    );

    const resB = createMockRes();
    await saveNodesController(
      createMockReq(userB, sharedMutationId, [{ _id: "654321654321654321654322", t: "B" }]),
      resB,
    );

    expect(bulkSaveNodes).toHaveBeenCalledTimes(2);
    expect(resA.body.ids).toEqual(["654321654321654321654321"]);
    expect(resB.body.ids).toEqual(["654321654321654321654322"]);
    expect(resB.body.versions).toEqual({ "654321654321654321654322": 5 });
  });

  it("дедуплицирует параллельный in-flight и повторный запрос одного пользователя без двойного вызова bulkSaveNodes", async () => {
    const userId = "654321654321654321654303";
    const mutationId = "parallel-mut-1";
    let resolveSave!: (val: any) => void;
    const pendingSave = new Promise((resolve) => {
      resolveSave = resolve;
    });

    vi.mocked(bulkSaveNodes).mockReturnValueOnce(pendingSave as any);

    const res1 = createMockRes();
    const res2 = createMockRes();

    const p1 = saveNodesController(createMockReq(userId, mutationId), res1);
    const p2 = saveNodesController(createMockReq(userId, mutationId), res2);

    resolveSave({
      ids: ["654321654321654321654321"],
      versions: { "654321654321654321654321": 3 },
      serverTime: new Date("2026-12-19T12:05:00.000Z"),
      affectedPageIds: ["root"],
      rejectedDeletedIds: [],
    });

    await Promise.all([p1, p2]);

    expect(bulkSaveNodes).toHaveBeenCalledTimes(1);
    expect(res1.body.versions).toEqual({ "654321654321654321654321": 3 });
    expect(res2.body.versions).toEqual({ "654321654321654321654321": 3 });

    // Повторный последовательный запрос после завершения первого берётся из кэша
    const res3 = createMockRes();
    await saveNodesController(createMockReq(userId, mutationId), res3);
    expect(bulkSaveNodes).toHaveBeenCalledTimes(1);
    expect(res3.body.versions).toEqual({ "654321654321654321654321": 3 });
  });

  it("удаляет in-flight ключ при ошибке bulkSaveNodes, позволяя выполнить следующий ретрай", async () => {
    const userId = "654321654321654321654304";
    const mutationId = "error-mut-1";

    vi.mocked(bulkSaveNodes)
      .mockRejectedValueOnce(new Error("Transient DB error"))
      .mockResolvedValueOnce({
        ids: ["654321654321654321654321"],
        versions: { "654321654321654321654321": 2 },
        serverTime: new Date("2026-12-19T12:10:00.000Z"),
        affectedPageIds: ["root"],
        rejectedDeletedIds: [],
      } as any);

    const res1 = createMockRes();
    await saveNodesController(createMockReq(userId, mutationId), res1);
    expect(res1.statusCode).toBe(500);

    const res2 = createMockRes();
    await saveNodesController(createMockReq(userId, mutationId), res2);
    expect(res2.statusCode).toBe(200);
    expect(res2.body.versions).toEqual({ "654321654321654321654321": 2 });
    expect(bulkSaveNodes).toHaveBeenCalledTimes(2);
  });

  it("отклоняет X-Mutation-Id длиннее 128 символов со статусом 400", async () => {
    const userId = "654321654321654321654305";
    const tooLongId = "x".repeat(129);
    const res = createMockRes();

    await saveNodesController(createMockReq(userId, tooLongId), res);

    expect(res.statusCode).toBe(400);
    expect(bulkSaveNodes).not.toHaveBeenCalled();
  });
});
