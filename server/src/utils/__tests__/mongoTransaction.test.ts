import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import {
  applySessionToQuery,
  isStandaloneTransactionError,
  runInTransaction,
  sessionArgs,
  sessionOptions,
} from "../mongoTransaction";

describe("Блок 11.1: Транзакционный хелпер MongoDB (mongoTransaction)", () => {
  const originalStartSession = mongoose.startSession;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    mongoose.startSession = originalStartSession;
  });

  it("выполняет операцию внутри startSession + withTransaction и закрывает сессию", async () => {
    const endSession = vi.fn().mockResolvedValue(undefined);
    const withTransaction = vi.fn(async (cb: () => Promise<void>) => {
      await cb();
    });
    const fakeSession = {
      withTransaction,
      endSession,
    } as unknown as mongoose.ClientSession;

    mongoose.startSession = vi.fn().mockResolvedValue(fakeSession);

    const result = await runInTransaction(
      async (session) => {
        expect(session).toBe(fakeSession);
        return "committed";
      },
      { forceSession: true },
    );

    expect(result).toBe("committed");
    expect(mongoose.startSession).toHaveBeenCalledTimes(1);
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it("переиспользует переданную внешнюю сессию без создания новой", async () => {
    const outerSession = { id: "outer" } as unknown as mongoose.ClientSession;
    mongoose.startSession = vi.fn();

    const result = await runInTransaction(
      async (session) => {
        expect(session).toBe(outerSession);
        return 42;
      },
      { session: outerSession },
    );

    expect(result).toBe(42);
    expect(mongoose.startSession).not.toHaveBeenCalled();
  });

  it("выполняет fallback без транзакции при ошибке standalone MongoDB (code 20 / IllegalOperation)", async () => {
    const endSession = vi.fn().mockResolvedValue(undefined);
    const withTransaction = vi.fn(async () => {
      const err = new Error(
        "Transaction numbers are only allowed on a replica set member or mongos",
      ) as Error & { code?: number; codeName?: string };
      err.code = 20;
      err.codeName = "IllegalOperation";
      throw err;
    });
    const fakeSession = {
      withTransaction,
      endSession,
    } as unknown as mongoose.ClientSession;

    mongoose.startSession = vi.fn().mockResolvedValue(fakeSession);

    const seenSessions: Array<mongoose.ClientSession | undefined> = [];
    const result = await runInTransaction(
      async (session) => {
        seenSessions.push(session);
        return "standalone-ok";
      },
      { forceSession: true },
    );

    expect(result).toBe("standalone-ok");
    expect(seenSessions).toEqual([undefined]);
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it("пробрасывает обычные ошибки, не относящиеся к standalone-режиму", async () => {
    const endSession = vi.fn().mockResolvedValue(undefined);
    const withTransaction = vi.fn(async () => {
      throw new Error("Validation failed");
    });
    const fakeSession = {
      withTransaction,
      endSession,
    } as unknown as mongoose.ClientSession;

    mongoose.startSession = vi.fn().mockResolvedValue(fakeSession);

    await expect(
      runInTransaction(async () => "never", { forceSession: true }),
    ).rejects.toThrow("Validation failed");
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it("выполняет fallback без startSession при отключённом подключении MongoDB", async () => {
    const result = await runInTransaction(async (session) => {
      expect(session).toBeUndefined();
      return "no-db";
    });
    expect(result).toBe("no-db");
  });

  it("корректно распознаёт standalone-ошибки и формирует опции сессии", () => {
    expect(isStandaloneTransactionError({ code: 20 })).toBe(true);
    expect(isStandaloneTransactionError({ codeName: "IllegalOperation" })).toBe(
      true,
    );
    expect(
      isStandaloneTransactionError(
        new Error("Sessions are not supported by this deployment"),
      ),
    ).toBe(true);
    expect(isStandaloneTransactionError(new Error("E11000 duplicate key"))).toBe(
      false,
    );

    const fakeSession = { id: "s1" } as unknown as mongoose.ClientSession;
    expect(sessionOptions(undefined)).toEqual({});
    expect(sessionOptions(fakeSession)).toEqual({ session: fakeSession });
    expect(sessionArgs(undefined)).toEqual([]);
    expect(sessionArgs(fakeSession)).toEqual([{ session: fakeSession }]);

    const queryMock = { session: vi.fn().mockReturnThis() };
    applySessionToQuery(queryMock, undefined);
    expect(queryMock.session).not.toHaveBeenCalled();
    applySessionToQuery(queryMock, fakeSession);
    expect(queryMock.session).toHaveBeenCalledWith(fakeSession);
  });
});
