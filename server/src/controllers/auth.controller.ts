import crypto from "crypto";
import { Request, Response } from "express";
import { LoginTicket, OAuth2Client } from "google-auth-library";
import { User, type IRefreshSession } from "../models/User";
import { Node } from "../models/Node";
import {
  generateToken,
  generateRefreshToken,
  verifyToken,
  verifyRefreshToken,
} from "../utils/jwt";
import {
  invalidateUserTokenCache,
  setUserTokenCache,
} from "../middleware/auth.middleware";
import { invalidateUserPagesCache } from "../services/node.service";

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const hashRefreshToken = (token: string): string =>
  crypto.createHash("sha256").update(token).digest("hex");

export const googleAuth = async (req: Request, res: Response) => {
  try {
    const { credential } = req.body || {};
    if (!credential || typeof credential !== "string") {
      return res.status(400).json({ error: "Невалидный токен Google" });
    }
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new Error("GOOGLE_CLIENT_ID не задан");

    const ticket = (await client.verifyIdToken({
      idToken: credential,
      audience: clientId,
    })) as LoginTicket;
    const payload = ticket.getPayload();

    if (!payload || !payload.email) {
      return res.status(400).json({ error: "Невалидный токен Google" });
    }

    // Поиск или создание пользователя в БД
    let isNew = false;
    let user = await User.findOne({ googleId: payload.sub });

    if (!user) {
      isNew = true;

      user = new User({
        googleId: payload.sub,
        email: payload.email,
        picture: payload.picture,
        name: payload.name || "Anonymous",
        isRegistered: false,
      });
      await user.save();
    } else {
      if (!user.isRegistered) {
        isNew = true;
        if (payload.name) {
          user.name = payload.name;
        }
      } else if (!user.settings?.homeId) {
        const homeNode = new Node({
          t: "♥️ Главная",
          T: 4,
          UI: user._id,
        });
        await homeNode.save();
        user.settings = { ...(user.settings || {}), homeId: homeNode._id.toString() };
        invalidateUserPagesCache(user._id.toString());
      }
      if (payload.picture) {
        user.picture = payload.picture;
      }
      if (payload.email) {
        user.email = payload.email;
      }
    }

    // Генерируем собственный JWT для сессии
    const token = generateToken({
      id: user._id.toString(),
      googleId: user.googleId,
      email: payload.email,
      name: user.name,
      ...(payload.picture && { picture: payload.picture }),
    });

    const refreshToken = generateRefreshToken({
      id: user._id.toString(),
      googleId: user.googleId,
    });
    const newRefreshHash = hashRefreshToken(refreshToken);
    const userAgent = (req.headers["user-agent"] as string) || "unknown";

    const currentSessions: IRefreshSession[] = Array.isArray((user as any).refreshSessions)
      ? (user as any).refreshSessions
      : [];

    const newSession: IRefreshSession = {
      hash: newRefreshHash,
      expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
      userAgent,
      createdAt: new Date(),
    };

    (user as any).refreshSessions = [...currentSessions, newSession].slice(-10);
    user.lastActiveAt = new Date();
    await user.save();
    setUserTokenCache(user._id.toString(), 0);

    return res.json({
      token,
      refreshToken,
      isNew,
      user: {
        id: user._id,
        googleId: user.googleId,
        email: payload.email,
        name: user.name,
        picture: payload.picture,
        isRegistered: user.isRegistered,
        settings: user.settings,
        isAdmin: user._id.toString() === process.env.ADMIN_USER_ID,
        lastActiveAt: user.lastActiveAt,
        pageViewsCount: user.pageViewsCount,
      },
    });
  } catch (error) {
    console.error("Ошибка верификации токена Google:", error);
    res.status(401).json({ error: "Ошибка авторизации" });
  }
};

export const registerUser = async (req: Request, res: Response) => {
  try {
    const { name } = req.body;

    if (typeof name !== "string" || name.trim().length < 2) {
      return res.status(400).json({ error: "Имя слишком короткое" });
    }

    // Берём пользователя из токена
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: "Нет токена" });

    const token = authHeader.split(" ")[1] as string;
    const payload = verifyToken(token);
    if (!payload) return res.status(401).json({ error: "Невалидный токен" });

    // Обновляем пользователя в базе
    const user = await User.findById(payload.id).select("+tokensRevokedBefore");
    if (!user) return res.status(404).json({ error: "Пользователь не найден" });
    if (user.tokensRevokedBefore && (payload.iat || 0) * 1000 < user.tokensRevokedBefore.getTime()) {
      invalidateUserTokenCache(payload.id);
      return res.status(401).json({ error: "Сессия отозвана или недействительна" });
    }

    user.name = name.trim();
    user.isRegistered = true;

    // Создание рабочего стола для пользователя
    if (!user.settings?.homeId) {
      const homeNode = new Node({
        t: "♥️ Главная",
        T: 4,
        UI: user._id,
      });
      await homeNode.save();
      user.settings = { ...(user.settings || {}), homeId: homeNode._id.toString() };
    }

    await user.save();

    // Генерируем новый токен с обновлённым именем
    const newToken = generateToken({
      id: user._id.toString(),
      googleId: user.googleId,
      email: payload.email,
      name: user.name,
      ...(payload.picture && { picture: payload.picture }),
    });

    return res.json({
      token: newToken,
      user: {
        id: user._id,
        googleId: user.googleId,
        email: payload.email,
        name: user.name,
        picture: payload.picture,
        isRegistered: user.isRegistered,
        settings: user.settings,
        isAdmin: user._id.toString() === process.env.ADMIN_USER_ID,
        lastActiveAt: user.lastActiveAt,
        pageViewsCount: user.pageViewsCount,
      },
    });
  } catch (error) {
    console.error("Ошибка регистрации:", error);
    res.status(500).json({ error: "Ошибка сервера" });
  }
};
export const verifySession = async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: "Нет токена" });

    const token = authHeader.split(" ")[1] as string;
    const payload = verifyToken(token);
    if (!payload)
      return res.status(401).json({ error: "Токен недействителен" });

    const user = await User.findById(payload.id).select("+tokensRevokedBefore");
    if (!user) return res.status(404).json({ error: "Пользователь не найден" });
    if (user.tokensRevokedBefore && (payload.iat || 0) * 1000 < user.tokensRevokedBefore.getTime()) {
      invalidateUserTokenCache(payload.id);
      return res.status(401).json({ error: "Сессия отозвана или недействительна" });
    }

    if (!user.picture && payload.picture) {
      user.picture = payload.picture;
    }
    if (!user.email && payload.email) {
      user.email = payload.email;
    }

    user.lastActiveAt = new Date();
    await user.save();

    return res.json({
      valid: true,
      user: {
        id: user._id.toString(),
        googleId: user.googleId,
        email: user.email || payload.email,
        name: user.name,
        picture: user.picture || payload.picture,
        isRegistered: user.isRegistered,
        settings: user.settings,
        isAdmin: user._id.toString() === process.env.ADMIN_USER_ID,
        lastActiveAt: user.lastActiveAt,
        pageViewsCount: user.pageViewsCount,
      },
    });
  } catch (error) {
    res.status(401).json({ error: "Ошибка проверки токена" });
  }
};
export const logout = async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: "Нет токена" });

    const token = authHeader.split(" ")[1] as string;
    const payload = verifyToken(token);
    if (!payload) return res.status(401).json({ error: "Невалидный токен" });

    invalidateUserTokenCache(payload.id);

    const refreshToken = typeof req.body?.refreshToken === "string" ? req.body.refreshToken : undefined;
    const incomingHash = refreshToken ? hashRefreshToken(refreshToken) : null;

    if (incomingHash) {
      await User.findByIdAndUpdate(payload.id, {
        $pull: { refreshSessions: { hash: incomingHash } },
        $set: { tokensRevokedBefore: new Date() },
      });
    } else {
      await User.findByIdAndUpdate(payload.id, {
        $set: { refreshSessions: [], tokensRevokedBefore: new Date() },
        $unset: { token: "", refreshTokenHash: "", refreshTokenHashes: "" },
      });
    }

    return res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: "Ошибка сервера" });
  }
};
export const refresh = async (req: Request, res: Response) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken || typeof refreshToken !== "string")
      return res.status(401).json({ error: "Нет refresh токена" });

    const payload = verifyRefreshToken(refreshToken);
    if (!payload)
      return res.status(401).json({ error: "Невалидный refresh токен" });

    const user = await User.findById(payload.id).select(
      "+refreshSessions +refreshTokenHash +refreshTokenHashes",
    );
    if (!user) return res.status(404).json({ error: "Пользователь не найден" });

    const incomingHash = hashRefreshToken(refreshToken);
    const sessions: IRefreshSession[] = Array.isArray((user as any).refreshSessions)
      ? (user as any).refreshSessions
      : [];
    const now = new Date();

    // 1. Поиск активной сессии или сессии в пределах 30s grace window (от параллельных запросов вкладок)
    let matchedSession = sessions.find((s) => s.hash === incomingHash);
    let isGraceMatch = false;

    if (!matchedSession) {
      matchedSession = sessions.find(
        (s) =>
          s.previousHash === incomingHash &&
          s.previousHashExpiresAt &&
          new Date(s.previousHashExpiresAt) > now,
      );
      if (matchedSession) {
        isGraceMatch = true;
      }
    }

    // Обратная совместимость с легаси refreshTokenHash / refreshTokenHashes
    if (!matchedSession && (user.refreshTokenHash === incomingHash || (user as any).refreshTokenHashes?.includes(incomingHash))) {
      matchedSession = {
        hash: incomingHash,
        expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
        createdAt: new Date(),
      };
      sessions.push(matchedSession);
    }

    if (!matchedSession) {
      return res
        .status(401)
        .json({ error: "Refresh токен отозван или недействителен" });
    }

    const newToken = generateToken({
      id: user._id.toString(),
      googleId: user.googleId,
      email: user.email,
      name: user.name,
      ...(user.picture && { picture: user.picture }),
    });

    let newRefreshToken = refreshToken;

    if (!isGraceMatch) {
      newRefreshToken = generateRefreshToken({
        id: user._id.toString(),
        googleId: user.googleId,
      });
      const newRefreshHash = hashRefreshToken(newRefreshToken);
      matchedSession.previousHash = incomingHash;
      matchedSession.previousHashExpiresAt = new Date(Date.now() + 30_000); // 30s grace window
      matchedSession.hash = newRefreshHash;
      matchedSession.expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
      user.lastActiveAt = new Date();
      (user as any).refreshSessions = sessions.slice(-10);
      await user.save();
    }

    return res.json({
      token: newToken,
      refreshToken: newRefreshToken,
    });
  } catch (error) {
    res.status(401).json({ error: "Ошибка обновления токена" });
  }
};
