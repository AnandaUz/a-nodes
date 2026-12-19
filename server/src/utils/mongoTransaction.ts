import mongoose, { type ClientSession } from "mongoose";

export interface RunInTransactionOptions {
  /** Существующая сессия для вложенных вызовов. */
  session?: ClientSession | undefined;
  /** Принудительно пытаться открыть сессию даже при readyState !== 1 (для тестов). */
  forceSession?: boolean | undefined;
}

const STANDALONE_TX_ERROR_CODES = new Set<number>([20, 263]);

const STANDALONE_TX_ERROR_PATTERNS: RegExp[] = [
  /Transaction numbers are only allowed on a replica set member or mongos/i,
  /sessions are not supported/i,
  /Standalone servers do not support transactions/i,
  /does not support retryable writes/i,
  /Cannot start a transaction/i,
];

/**
 * Определяет ошибку standalone-окружения MongoDB (отсутствие replica set / поддержки транзакций).
 */
export function isStandaloneTransactionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; codeName?: unknown; message?: unknown };
  if (typeof e.code === "number" && STANDALONE_TX_ERROR_CODES.has(e.code)) {
    return true;
  }
  if (e.codeName === "IllegalOperation") {
    return true;
  }
  const msg = typeof e.message === "string" ? e.message : "";
  return STANDALONE_TX_ERROR_PATTERNS.some((pattern) => pattern.test(msg));
}

function isMockedStartSession(): boolean {
  const fn = mongoose.startSession as unknown as Record<string, unknown> | undefined;
  return Boolean(fn && ("mock" in fn || typeof fn.mockReturnValue === "function"));
}

/**
 * Выполняет операцию внутри транзакционной сессии MongoDB (`withTransaction`).
 * При работе на standalone MongoDB или в unit-тестах без активного подключения
 * автоматически выполняет fallback без транзакционной сессии.
 */
export async function runInTransaction<T>(
  fn: (session?: ClientSession) => Promise<T>,
  options?: RunInTransactionOptions,
): Promise<T> {
  if (options?.session) {
    return await fn(options.session);
  }

  const canUseSession =
    options?.forceSession ||
    mongoose.connection.readyState === 1 ||
    isMockedStartSession();

  if (!canUseSession || typeof mongoose.startSession !== "function") {
    return await fn(undefined);
  }

  let session: ClientSession;
  try {
    session = await mongoose.startSession();
  } catch (err) {
    if (isStandaloneTransactionError(err)) {
      return await fn(undefined);
    }
    throw err;
  }

  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } catch (err) {
    if (isStandaloneTransactionError(err)) {
      return await fn(undefined);
    }
    throw err;
  } finally {
    await session.endSession().catch(() => {});
  }
}

/**
 * Прикрепляет сессию к Mongoose-запросу, если сессия передана и метод `.session` доступен.
 */
export function applySessionToQuery<T>(
  query: T,
  session?: ClientSession,
): T {
  if (
    session &&
    query &&
    typeof (query as { session?: unknown }).session === "function"
  ) {
    return (query as unknown as { session: (s: ClientSession) => T }).session(
      session,
    );
  }
  return query;
}

/**
 * Возвращает объект опций `{ session }` только при наличии активной сессии.
 */
export function sessionOptions(
  session?: ClientSession,
): { session?: ClientSession } {
  return session ? { session } : {};
}

/**
 * Возвращает кортеж с `{ session }` или пустой кортеж, чтобы не передавать лишний `{}` при отсутствии сессии.
 */
export function sessionArgs(
  session?: ClientSession,
): [{ session: ClientSession }] | [] {
  return session ? [{ session }] : [];
}
