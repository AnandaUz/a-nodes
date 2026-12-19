import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import {
  type BackupObjectInfo,
  type ICloudBackupStorage,
  parseEjsonGzip,
  restoreDesk,
  restoreUser,
  rotateCloudBackups,
  runCloudBackup,
  runCloudFullBackup,
  runCloudIncrementalBackup,
  setBackupStorageAdapter,
} from "../backup.service";

class InMemoryBackupStorage implements ICloudBackupStorage {
  readonly provider = "local" as const;
  readonly bucket = "test-bucket";
  readonly objects = new Map<string, Buffer>();

  async putObject(key: string, body: Buffer): Promise<void> {
    this.objects.set(key, Buffer.from(body));
  }

  async getObject(key: string): Promise<Buffer> {
    const found = this.objects.get(key);
    if (!found) {
      throw new Error(`Not found: ${key}`);
    }
    return Buffer.from(found);
  }

  async listObjects(prefix: string): Promise<BackupObjectInfo[]> {
    const list: BackupObjectInfo[] = [];
    for (const [key, buf] of this.objects.entries()) {
      if (key.startsWith(prefix)) {
        list.push({ key, size: buf.byteLength });
      }
    }
    return list.sort((a, b) => a.key.localeCompare(b.key));
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

interface MockCollectionHandle {
  find: ReturnType<typeof vi.fn>;
  bulkWrite: ReturnType<typeof vi.fn>;
}

function setupMockMongoDb(initialData: Record<string, Record<string, unknown>[]>) {
  const handles = new Map<string, MockCollectionHandle>();
  const bulkCalls: Array<{ collection: string; ops: unknown[] }> = [];

  for (const [name, docs] of Object.entries(initialData)) {
    const findFn = vi.fn((filter: Record<string, unknown> = {}) => {
      const filtered = docs.filter((doc) => {
        if (filter.lU && typeof filter.lU === "object" && "$gte" in filter.lU) {
          const cutoff = (filter.lU as { $gte: Date }).$gte.getTime();
          const val = doc.lU ? new Date(String(doc.lU)).getTime() : 0;
          return val >= cutoff;
        }
        if (filter.at && typeof filter.at === "object" && "$gte" in filter.at) {
          const cutoff = (filter.at as { $gte: Date }).$gte.getTime();
          const val = doc.at ? new Date(String(doc.at)).getTime() : 0;
          return val >= cutoff;
        }
        if (
          filter.updatedAt &&
          typeof filter.updatedAt === "object" &&
          "$gte" in filter.updatedAt
        ) {
          const cutoff = (filter.updatedAt as { $gte: Date }).$gte.getTime();
          const val = doc.updatedAt
            ? new Date(String(doc.updatedAt)).getTime()
            : 0;
          return val >= cutoff;
        }
        return true;
      });
      return {
        sort: vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue(filtered.map((d) => ({ ...d }))),
        }),
      };
    });

    const bulkWriteFn = vi.fn(async (ops: unknown[]) => {
      bulkCalls.push({ collection: name, ops });
      return { ok: 1 };
    });

    handles.set(name, { find: findFn, bulkWrite: bulkWriteFn });
  }

  const fakeDb = {
    listCollections: vi.fn(() => ({
      toArray: vi
        .fn()
        .mockResolvedValue(
          Object.keys(initialData).map((name) => ({ name })),
        ),
    })),
    collection: vi.fn((name: string) => {
      if (!handles.has(name)) {
        handles.set(name, {
          find: vi.fn(),
          bulkWrite: vi.fn(async (ops: unknown[]) => {
            bulkCalls.push({ collection: name, ops });
            return { ok: 1 };
          }),
        });
      }
      return handles.get(name)!;
    }),
  };

  Object.defineProperty(mongoose.connection, "readyState", {
    value: 1,
    configurable: true,
  });
  Object.defineProperty(mongoose.connection, "db", {
    value: fakeDb,
    configurable: true,
  });

  return { fakeDb, handles, bulkCalls };
}

describe("Блок 11.2: Облачный инкрементальный бэкап и точечное восстановление", () => {
  let storage: InMemoryBackupStorage;
  const origReadyDesc = Object.getOwnPropertyDescriptor(
    mongoose.connection,
    "readyState",
  );
  const origDbDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "db");

  beforeEach(() => {
    storage = new InMemoryBackupStorage();
    setBackupStorageAdapter(storage);
  });

  afterEach(() => {
    setBackupStorageAdapter(null);
    if (origReadyDesc) {
      Object.defineProperty(mongoose.connection, "readyState", origReadyDesc);
    }
    if (origDbDesc) {
      Object.defineProperty(mongoose.connection, "db", origDbDesc);
    }
    vi.restoreAllMocks();
  });

  it("выгружает полный снапшот в сжатом EJSON (gzip) и очищает секреты пользователей", async () => {
    const userId = new mongoose.Types.ObjectId();
    const nodeId = new mongoose.Types.ObjectId();
    const now = new Date("2026-12-19T10:00:00.000Z");

    setupMockMongoDb({
      users: [
        {
          _id: userId,
          email: "u@test.dev",
          password: "secret-hash",
          refreshTokenHash: "rt-hash",
          updatedAt: now,
        },
      ],
      Nodes: [
        {
          _id: nodeId,
          UI: userId,
          T: 1,
          t: "Заметка",
          lU: now,
        },
      ],
    });

    const res = await runCloudFullBackup({ now });

    expect(res.ok).toBe(true);
    expect(res.type).toBe("full");
    expect(res.totalDocs).toBe(2);
    expect(res.snapshotPrefix).toBe("backups/full/2026-12-19T10-00-00Z");

    const usersGz = await storage.getObject(
      `${res.snapshotPrefix}/users.ejson.gz`,
    );
    const parsedUsers = parseEjsonGzip<Record<string, unknown>[]>(usersGz);
    expect(parsedUsers).toHaveLength(1);
    expect(parsedUsers[0]?.email).toBe("u@test.dev");
    expect(parsedUsers[0]?.password).toBeUndefined();
    expect(parsedUsers[0]?.refreshTokenHash).toBeUndefined();

    const nodesGz = await storage.getObject(
      `${res.snapshotPrefix}/Nodes.ejson.gz`,
    );
    const parsedNodes = parseEjsonGzip<Record<string, unknown>[]>(nodesGz);
    expect(parsedNodes[0]?._id).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(parsedNodes[0]?.lU).toBeInstanceOf(Date);
  });

  it("выгружает часовой инкремент (lU >= lastBackupAt + DeskChange) и автоматически выбирает режим в auto", async () => {
    const userId = new mongoose.Types.ObjectId();
    const oldNodeId = new mongoose.Types.ObjectId();
    const changedNodeId = new mongoose.Types.ObjectId();
    const deletedNodeId = new mongoose.Types.ObjectId();

    const t0 = new Date("2026-12-19T10:00:00.000Z");
    const t1 = new Date("2026-12-19T11:00:00.000Z");

    const dataset = {
      Nodes: [
        { _id: oldNodeId, UI: userId, T: 1, t: "Старая", lU: new Date("2026-12-19T08:00:00Z") },
        { _id: changedNodeId, UI: userId, T: 1, t: "Новая", lU: new Date("2026-12-19T10:30:00Z") },
      ],
      deskchanges: [
        {
          _id: new mongoose.Types.ObjectId(),
          deskId: `root:${userId.toHexString()}`,
          nodeId: deletedNodeId,
          op: "delete",
          at: new Date("2026-12-19T10:45:00Z"),
        },
      ],
    };
    setupMockMongoDb(dataset);

    // Первый запуск auto -> делает full
    const fullRes = await runCloudBackup({ mode: "auto", now: t0 });
    expect(fullRes.type).toBe("full");

    // Второй запуск auto через 1 час -> делает incremental
    const incRes = await runCloudBackup({ mode: "auto", now: t1 });
    expect(incRes.type).toBe("incremental");
    expect(incRes.collections.Nodes).toBe(1);
    expect(incRes.collections.deskchanges).toBe(1);

    const incNodes = parseEjsonGzip<Record<string, unknown>[]>(
      await storage.getObject(`${incRes.snapshotPrefix}/Nodes.ejson.gz`),
    );
    expect(incNodes).toHaveLength(1);
    expect(String(incNodes[0]?._id)).toBe(changedNodeId.toHexString());
  });

  it("удаляет устаревшие full и incremental снапшоты при ротации глубины хранения", async () => {
    await storage.putObject(
      "backups/full/2026-11-01T00-00-00Z/Nodes.ejson.gz",
      Buffer.from("old-full"),
    );
    await storage.putObject(
      "backups/full/2026-12-18T00-00-00Z/Nodes.ejson.gz",
      Buffer.from("fresh-full"),
    );
    await storage.putObject(
      "backups/incremental/2026-12-10T00-00-00Z/Nodes.ejson.gz",
      Buffer.from("old-inc"),
    );
    await storage.putObject(
      "backups/incremental/2026-12-19T09-00-00Z/Nodes.ejson.gz",
      Buffer.from("fresh-inc"),
    );

    const deleted = await rotateCloudBackups({
      now: new Date("2026-12-19T12:00:00Z"),
      fullRetentionDays: 30,
      incrementalRetentionHours: 48,
    });

    expect(deleted).toBe(2);
    expect(
      storage.objects.has("backups/full/2026-11-01T00-00-00Z/Nodes.ejson.gz"),
    ).toBe(false);
    expect(
      storage.objects.has(
        "backups/incremental/2026-12-10T00-00-00Z/Nodes.ejson.gz",
      ),
    ).toBe(false);
    expect(
      storage.objects.has("backups/full/2026-12-18T00-00-00Z/Nodes.ejson.gz"),
    ).toBe(true);
    expect(
      storage.objects.has(
        "backups/incremental/2026-12-19T09-00-00Z/Nodes.ejson.gz",
      ),
    ).toBe(true);
  });

  it("restoreDesk точечно восстанавливает доску в новую или исходную доску, учитывая инкремент и DeskChange", async () => {
    const userA = new mongoose.Types.ObjectId();
    const userB = new mongoose.Types.ObjectId();
    const deskA = new mongoose.Types.ObjectId();
    const deskB = new mongoose.Types.ObjectId();
    const newTargetDesk = new mongoose.Types.ObjectId();

    const origNodeId = new mongoose.Types.ObjectId();
    const cloneNodeId = new mongoose.Types.ObjectId();
    const deletedNodeId = new mongoose.Types.ObjectId();
    const otherUserNodeId = new mongoose.Types.ObjectId();

    const t0 = new Date("2026-12-19T10:00:00Z");
    const t1 = new Date("2026-12-19T11:00:00Z");

    setupMockMongoDb({
      Nodes: [
        { _id: origNodeId, UI: userA, pI: deskA, T: 1, t: "Оригинал v1", lU: t0 },
        { _id: cloneNodeId, UI: userA, pI: deskA, T: 3, c: origNodeId, t: "Клон", lU: t0 },
        { _id: deletedNodeId, UI: userA, pI: deskA, T: 1, t: "Удалённая", lU: t0 },
        { _id: otherUserNodeId, UI: userB, pI: deskB, T: 1, t: "Чужая нода", lU: t0 },
      ],
      NodeBodies: [
        {
          _id: new mongoose.Types.ObjectId(),
          nodeId: origNodeId,
          UI: userA,
          fullText: "Длинный текст",
          hash: "h1",
          byteLength: 25,
          updatedAt: t0,
        },
      ],
      deskchanges: [],
    });

    await runCloudFullBackup({ now: t0 });

    // В инкременте обновился origNodeId и удалился deletedNodeId
    setupMockMongoDb({
      Nodes: [
        { _id: origNodeId, UI: userA, pI: deskA, T: 1, t: "Оригинал v2", lU: t1 },
      ],
      NodeBodies: [],
      deskchanges: [
        {
          _id: new mongoose.Types.ObjectId(),
          deskId: deskA.toHexString(),
          nodeId: deletedNodeId,
          op: "delete",
          at: t1,
        },
      ],
    });

    await runCloudIncrementalBackup({ now: t1 });

    const { bulkCalls } = setupMockMongoDb({ Nodes: [], NodeBodies: [] });

    const restored = await restoreDesk({
      sourceDeskId: deskA.toHexString(),
      targetDeskId: newTargetDesk.toHexString(),
      userId: userA.toHexString(),
    });

    expect(restored.ok).toBe(true);
    expect(restored.restoredNodesCount).toBe(2);
    expect(restored.restoredBodiesCount).toBe(1);
    expect(restored.skippedDeletedCount).toBe(1);

    const nodesWrite = bulkCalls.find((c) => c.collection === "Nodes");
    expect(nodesWrite).toBeDefined();
    const ops = nodesWrite!.ops as Array<{
      replaceOne: { replacement: Record<string, unknown> };
    }>;
    expect(ops).toHaveLength(2);

    const restoredOrig = ops.find(
      (o) => o.replaceOne.replacement.t === "Оригинал v2",
    )?.replaceOne.replacement;
    const restoredClone = ops.find(
      (o) => o.replaceOne.replacement.t === "Клон",
    )?.replaceOne.replacement;

    expect(restoredOrig).toBeDefined();
    expect(String(restoredOrig!.pI)).toBe(newTargetDesk.toHexString());
    expect(String(restoredOrig!._id)).not.toBe(origNodeId.toHexString());
    // Ссылка клона перепривязана на новый _id восстановленного оригинала
    expect(String(restoredClone!.c)).toBe(String(restoredOrig!._id));
    // Чужая нода userB не попала в восстановление
    expect(
      ops.some(
        (o) => String(o.replaceOne.replacement._id) === otherUserNodeId.toHexString(),
      ),
    ).toBe(false);
  });

  it("restoreUser восстанавливает только страницы и ноды целевого пользователя", async () => {
    const userA = new mongoose.Types.ObjectId();
    const userB = new mongoose.Types.ObjectId();
    const pageA = new mongoose.Types.ObjectId();
    const nodeOnPageA = new mongoose.Types.ObjectId();
    const nodeB = new mongoose.Types.ObjectId();
    const t0 = new Date("2026-12-19T10:00:00Z");

    setupMockMongoDb({
      Nodes: [
        { _id: pageA, UI: userA, pI: null, T: 4, t: "Страница A", lU: t0 },
        { _id: nodeOnPageA, UI: userA, pI: pageA, T: 1, t: "Нода A", lU: t0 },
        { _id: nodeB, UI: userB, pI: null, T: 1, t: "Чужая нода B", lU: t0 },
      ],
      NodeBodies: [],
      deskchanges: [],
    });

    await runCloudFullBackup({ now: t0 });
    const { bulkCalls } = setupMockMongoDb({ Nodes: [], NodeBodies: [] });

    const res = await restoreUser({ userId: userA.toHexString() });

    expect(res.ok).toBe(true);
    expect(res.restoredPagesCount).toBe(1);
    expect(res.restoredNodesCount).toBe(2);

    const nodesWrite = bulkCalls.find((c) => c.collection === "Nodes");
    const ops = nodesWrite!.ops as Array<{
      replaceOne: { replacement: Record<string, unknown> };
    }>;
    expect(ops).toHaveLength(2);
    expect(
      ops.every((o) => String(o.replaceOne.replacement.UI) === userA.toHexString()),
    ).toBe(true);
  });
});
