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
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    find: vi.fn(),
    bulkWrite: vi.fn(),
  },
}));

vi.mock("../../models/NodeBody", () => ({
  NodeBody: {
    findOne: vi.fn(),
    find: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock("../../models/NodeRevision", () => ({
  NodeRevision: {
    findOne: vi.fn().mockImplementation(() => createChainableQuery(null)),
    find: vi.fn().mockImplementation(() => createChainableQuery([])),
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn().mockImplementation(() => createChainableQuery(null)),
    findOneAndUpdate: vi.fn().mockResolvedValue({ deskSeq: 1 }),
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
    getUserOwnedPageIds: vi.fn().mockResolvedValue([]),
    isNodeOwnedByUser: vi.fn().mockResolvedValue(true),
  };
});

vi.mock("../nodeOutProjection.service", () => ({
  syncPageOutSnapshot: vi.fn().mockResolvedValue(undefined),
  invalidatePageOutCache: vi.fn(),
  touchPagesForOutDelta: vi.fn().mockResolvedValue(undefined),
  buildPagesOutProjections: vi.fn().mockResolvedValue(new Map()),
}));

import { Node } from "../../models/Node";
import { NodeBody } from "../../models/NodeBody";
import {
  getNodeBodyForUser,
  splitNodeTextForStorage,
} from "../nodeBody.service";
import { bulkSaveNodes } from "../node.service";
import { NODE_BODY_THRESHOLD_BYTES } from "../../../../shared/utils/nodeBody";

describe("NodeBodies: разделение горячего графа и холодного контента", () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const pageId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("выносит текст свыше 4 КБ в NodeBodies и оставляет превью для Nodes.t", () => {
    const shortText = "Короткая заметка";
    const shortSplit = splitNodeTextForStorage(shortText);
    expect(shortSplit.shouldOffload).toBe(false);
    expect(shortSplit.previewText).toBe(shortText);

    const longLines = Array.from(
      { length: 80 },
      (_, i) => `Строка ${i + 1}: ${"а".repeat(80)}`,
    );
    const longText = longLines.join("\n");
    expect(Buffer.byteLength(longText, "utf8")).toBeGreaterThan(
      NODE_BODY_THRESHOLD_BYTES,
    );

    const longSplit = splitNodeTextForStorage(longText);
    expect(longSplit.shouldOffload).toBe(true);
    expect(longSplit.fullText).toBe(longText);
    expect(longSplit.previewText.length).toBeLessThanOrEqual(500);
    expect(longSplit.previewText.startsWith("Строка 1:")).toBe(true);
    expect(longSplit.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("возвращает полное тело из NodeBodies через getNodeBodyForUser", async () => {
    const nodeId = new mongoose.Types.ObjectId();
    const fullText = "Длинный лонгрид\n".repeat(400);

    vi.mocked(Node.findById).mockReturnValueOnce(
      createChainableQuery({
        _id: nodeId,
        UI: new mongoose.Types.ObjectId(userId),
        pI: new mongoose.Types.ObjectId(pageId),
        t: "Длинный лонгрид",
        hasBody: true,
        lU: new Date("2026-01-01T00:00:00.000Z"),
      }) as never,
    );
    vi.mocked(NodeBody.findOne).mockReturnValueOnce(
      createChainableQuery({
        fullText,
        hash: "abc123",
        byteLength: Buffer.byteLength(fullText, "utf8"),
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
      }) as never,
    );

    const res = await getNodeBodyForUser(nodeId.toString(), userId);
    expect(res.nodeId).toBe(nodeId.toString());
    expect(res.fullText).toBe(fullText);
    expect(res.hash).toBe("abc123");
    expect(res.updatedAt).toBe("2026-01-02T00:00:00.000Z");
  });

  it("при bulkSaveNodes выносит текст > 4 КБ в NodeBodies и пишет превью + hasBody: true в Nodes", async () => {
    const nodeId = new mongoose.Types.ObjectId();
    const longText = "Большая заметка с длинным текстом. ".repeat(200);

    vi.mocked(Node.find).mockReturnValue(createChainableQuery([]) as never);
    vi.mocked(Node.findOneAndUpdate).mockResolvedValue({
      maxLID: 1,
      deskSeq: 1,
    } as never);
    vi.mocked(Node.bulkWrite).mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedIds: { 0: nodeId },
    } as never);
    vi.mocked(NodeBody.findOneAndUpdate).mockResolvedValue({} as never);

    await bulkSaveNodes(
      [
        {
          _id: nodeId.toString(),
          pI: pageId,
          T: 1,
          t: longText,
          x: 100,
          y: 200,
        },
      ],
      userId,
    );

    const bulkOps = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
      updateOne: { update: { $set: Record<string, unknown> } };
    }>;
    const savedSet = bulkOps[0]!.updateOne.update.$set;
    expect(savedSet.hasBody).toBe(true);
    expect(String(savedSet.t).length).toBeLessThanOrEqual(500);

    expect(NodeBody.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const bodyUpdateCall = vi.mocked(NodeBody.findOneAndUpdate).mock.calls[0]!;
    expect((bodyUpdateCall[1] as { $set: { fullText: string } }).$set.fullText).toBe(
      longText,
    );
  });

  it("не затирает NodeBodies при слепом пересохранении превью без dirtyFields text", async () => {
    const nodeId = new mongoose.Types.ObjectId();
    const preview = "Начало длинного текста...";

    vi.mocked(Node.find).mockReturnValue(
      createChainableQuery([
        {
          _id: nodeId,
          UI: new mongoose.Types.ObjectId(userId),
          pI: new mongoose.Types.ObjectId(pageId),
          T: 1,
          t: preview,
          hasBody: true,
          v: 2,
          x: 10,
          y: 20,
        },
      ]) as never,
    );
    vi.mocked(NodeBody.find).mockReturnValue(
      createChainableQuery([
        { nodeId, fullText: preview + " и много всего остального".repeat(200) },
      ]) as never,
    );
    vi.mocked(Node.findOneAndUpdate).mockResolvedValue({
      maxLID: 1,
      deskSeq: 2,
    } as never);
    vi.mocked(Node.bulkWrite).mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
      upsertedIds: {},
    } as never);

    await bulkSaveNodes(
      [
        {
          _id: nodeId.toString(),
          pI: pageId,
          T: 1,
          t: preview,
          hasBody: true,
          x: 150,
          y: 250,
          v: 2,
          baseV: 2,
          dirtyFields: ["pos"],
        },
      ],
      userId,
    );

    expect(NodeBody.deleteMany).not.toHaveBeenCalled();
    expect(NodeBody.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("удаляет запись из NodeBodies и снимает hasBody при сокращении текста <= 4 КБ", async () => {
    const nodeId = new mongoose.Types.ObjectId();
    const fullOldText = "Длинный текст. ".repeat(400);

    vi.mocked(Node.find).mockReturnValue(
      createChainableQuery([
        {
          _id: nodeId,
          UI: new mongoose.Types.ObjectId(userId),
          pI: new mongoose.Types.ObjectId(pageId),
          T: 1,
          t: "Длинный текст.",
          hasBody: true,
          v: 3,
        },
      ]) as never,
    );
    vi.mocked(NodeBody.find).mockReturnValue(
      createChainableQuery([{ nodeId, fullText: fullOldText }]) as never,
    );
    vi.mocked(Node.findOneAndUpdate).mockResolvedValue({
      maxLID: 1,
      deskSeq: 3,
    } as never);
    vi.mocked(Node.bulkWrite).mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
      upsertedIds: {},
    } as never);
    vi.mocked(NodeBody.deleteMany).mockResolvedValue({ deletedCount: 1 } as never);

    await bulkSaveNodes(
      [
        {
          _id: nodeId.toString(),
          pI: pageId,
          T: 1,
          t: "Теперь короткий текст",
          v: 3,
          baseV: 3,
          dirtyFields: ["text"],
        },
      ],
      userId,
    );

    const bulkOps = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
      updateOne: {
        update: {
          $set: Record<string, unknown>;
          $unset?: Record<string, string>;
        };
      };
    }>;
    expect(bulkOps[0]!.updateOne.update.$unset?.hasBody).toBe("");
    expect(NodeBody.deleteMany).toHaveBeenCalledTimes(1);
  });
});
