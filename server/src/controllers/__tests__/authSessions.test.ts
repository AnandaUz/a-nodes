import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";

vi.hoisted(() => {
  process.env.JWT_SECRET = "test-jwt-secret-very-long-and-secure-12345";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret-very-long-and-secure-12345";
});

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
  },
}));

vi.mock("../../models/Node", () => ({
  Node: vi.fn(),
}));

import { User } from "../../models/User";
import { generateToken, verifyToken, generateRefreshToken, hashToken } from "../../utils/jwt";
import { sseService } from "../../services/sse.service";
import { authenticate } from "../../middleware/auth.middleware";
import { logout, refresh } from "../auth.controller";

describe("Модель сессий и авторизации (1.3)", () => {
  it("generateToken создает токен с временем жизни 1 час (3600с)", () => {
    const payload = {
      id: "507f1f77bcf86cd799439011",
      googleId: "google-123",
      email: "test@example.com",
    };
    const token = generateToken(payload);
    const decoded = verifyToken(token);

    expect(decoded).toBeDefined();
    expect(decoded?.id).toBe(payload.id);
    expect(decoded?.exp).toBeDefined();
    expect(decoded?.iat).toBeDefined();
    if (decoded?.exp && decoded?.iat) {
      expect(decoded.exp - decoded.iat).toBe(3600); // 1 час
    }
  });

  it("sseService создает одноразовый билет и сжигает его после первого использования", () => {
    const userId = "507f1f77bcf86cd799439011";
    const ticket = sseService.createTicket(userId);

    expect(ticket).toBeDefined();
    expect(typeof ticket).toBe("string");

    // Первое сжигание - успешно
    const consumedUserId = sseService.consumeTicket(ticket);
    expect(consumedUserId).toBe(userId);

    // Второе сжигание - не возвращает пользователя (одноразовый)
    const secondConsume = sseService.consumeTicket(ticket);
    expect(secondConsume).toBeNull();
  });

  it("hashToken производит детерминированный sha256 хеш", () => {
    const token = "my-secret-token";
    const hash1 = hashToken(token);
    const hash2 = hashToken(token);
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64);
  });

  describe("logout и refresh (ротация и отзыв сессий)", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("logout с переданным refreshToken отзывает только текущую сессию без глобального tokensRevokedBefore", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const accessToken = generateToken({ id: userId, googleId: "g-1" });
      const refreshToken = generateRefreshToken({ id: userId, googleId: "g-1" });

      vi.mocked(User.findByIdAndUpdate).mockResolvedValue({} as any);

      const req: any = {
        headers: { authorization: `Bearer ${accessToken}` },
        user: { id: userId, googleId: "g-1" },
        body: { refreshToken },
      };
      const res: any = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };

      await logout(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true });
      const updateArg = vi.mocked(User.findByIdAndUpdate).mock.calls[0]?.[1] as any;
      expect(updateArg.$pull).toEqual({
        refreshSessions: { hash: hashToken(refreshToken) },
      });
      expect(updateArg.$set?.tokensRevokedBefore).toBeUndefined();
    });

    it("logout без refreshToken очищает все сессии, выставляет tokensRevokedBefore и блокирует токен в кэше", async () => {
      vi.useFakeTimers();
      try {
        const baseTime = new Date("2026-11-26T10:00:00.000Z");
        vi.setSystemTime(baseTime);

        const userId = new mongoose.Types.ObjectId().toString();
        const accessToken = generateToken({ id: userId, googleId: "g-1" });

        vi.setSystemTime(new Date(baseTime.getTime() + 1000));
        vi.mocked(User.findByIdAndUpdate).mockResolvedValue({} as any);

        const req: any = {
          headers: { authorization: `Bearer ${accessToken}` },
          user: { id: userId, googleId: "g-1" },
          body: {},
        };
        const res: any = {
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        };

        await logout(req, res);

        expect(res.json).toHaveBeenCalledWith({ success: true });
        const updateArg = vi.mocked(User.findByIdAndUpdate).mock.calls[0]?.[1] as any;
        expect(updateArg.$set?.refreshSessions).toEqual([]);
        expect(updateArg.$set?.tokensRevokedBefore).toBeInstanceOf(Date);

        // Сразу после logout старый токен отклоняется через кэш без запроса к User.findById
        const authRes: any = {
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        };
        const next = vi.fn();
        await authenticate(
          { headers: { authorization: `Bearer ${accessToken}` }, method: "GET", path: "/nodes/root" } as any,
          authRes,
          next,
        );
        expect(authRes.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
        expect(User.findById).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("refresh в 30-секундном grace-окне возвращает новый accessToken без устаревающего refreshToken", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const oldRefresh = generateRefreshToken({ id: userId, googleId: "g-1" });
      const oldHash = hashToken(oldRefresh);

      const mockUser: any = {
        _id: new mongoose.Types.ObjectId(userId),
        googleId: "g-1",
        email: "u@example.com",
        name: "User",
        refreshSessions: [
          {
            hash: "already-rotated-new-hash",
            previousHash: oldHash,
            previousHashExpiresAt: new Date(Date.now() + 20_000),
            expiresAt: new Date(Date.now() + 60_000),
            createdAt: new Date(),
          },
        ],
        save: vi.fn(),
      };

      vi.mocked(User.findById).mockReturnValue({
        select: vi.fn().mockResolvedValue(mockUser),
      } as any);

      const req: any = { body: { refreshToken: oldRefresh } };
      const res: any = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };

      await refresh(req, res);

      expect(mockUser.save).not.toHaveBeenCalled();
      const responsePayload = res.json.mock.calls[0]?.[0];
      expect(responsePayload.token).toBeTruthy();
      expect(responsePayload.refreshToken).toBeUndefined();
    });
  });
});
