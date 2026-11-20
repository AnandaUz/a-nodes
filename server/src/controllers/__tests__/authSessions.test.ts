import { describe, it, expect, vi } from "vitest";

vi.hoisted(() => {
  process.env.JWT_SECRET = "test-jwt-secret-very-long-and-secure-12345";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret-very-long-and-secure-12345";
});

import { generateToken, verifyToken, generateRefreshToken, hashToken } from "../../utils/jwt";
import { sseService } from "../../services/sse.service";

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
});
