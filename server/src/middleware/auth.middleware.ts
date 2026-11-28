import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload } from '../utils/jwt';
import { sseService } from '../services/sse.service';
import { User } from '../models/User';

export interface AuthRequest extends Request {
    user?: TokenPayload;
}

const MAX_REVOCATION_CACHE_SIZE = 10_000;
export const tokenRevocationCache = new Map<string, { revokedBefore: number; expiresAt: number }>();

export const cleanExpiredRevocationCache = (): void => {
    const now = Date.now();
    for (const [key, val] of tokenRevocationCache.entries()) {
        if (val.expiresAt <= now) {
            tokenRevocationCache.delete(key);
        }
    }
};

const cleanupInterval = setInterval(cleanExpiredRevocationCache, 60_000);
cleanupInterval.unref();

export const invalidateUserTokenCache = (userId: string): void => {
    tokenRevocationCache.delete(userId);
};

export const setUserTokenCache = (userId: string, revokedBeforeTimestamp: number): void => {
    if (tokenRevocationCache.size >= MAX_REVOCATION_CACHE_SIZE) {
        cleanExpiredRevocationCache();
        if (tokenRevocationCache.size >= MAX_REVOCATION_CACHE_SIZE) {
            const firstKey = tokenRevocationCache.keys().next().value;
            if (firstKey) tokenRevocationCache.delete(firstKey);
        }
    }
    tokenRevocationCache.set(userId, { revokedBefore: revokedBeforeTimestamp, expiresAt: Date.now() + 60_000 });
};

export const extractBearerToken = (req: Request): string | null => {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') return null;
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    return token || null;
};

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
    // 1. Проверяем одноразовый SSE ticket (безопасное подключение без токена в URL)
    const ticket = req.query?.['ticket'];
    if (typeof ticket === 'string' && req.method === 'GET' && req.path.endsWith('/events')) {
        const userId = sseService.consumeTicket(ticket);
        if (userId) {
            req.user = { id: userId, googleId: '' };
            return next();
        }
        return res.status(401).json({ error: 'Недействительный или просроченный SSE билет' });
    }

    const token = extractBearerToken(req);

    if (!token) {
        return res.status(401).json({ error: 'Не авторизован: отсутствует токен' });
    }

    const decoded = verifyToken(token);

    if (!decoded) {
        return res.status(401).json({ error: 'Не авторизован: невалидный или просроченный токен' });
    }

    // 2. Проверяем отзыв токена (revocation) по tokensRevokedBefore в кэше/БД
    const tokenIatMs = (decoded.iat || 0) * 1000;
    const cached = tokenRevocationCache.get(decoded.id);

    if (cached && cached.expiresAt > Date.now()) {
        if (tokenIatMs < cached.revokedBefore) {
            return res.status(401).json({ error: 'Сессия отозвана' });
        }
    } else {
        const user = await User.findById(decoded.id).select('+tokensRevokedBefore');
        if (!user) {
            tokenRevocationCache.delete(decoded.id);
            return res.status(401).json({ error: 'Пользователь не найден' });
        }
        const revokedBefore = user.tokensRevokedBefore ? user.tokensRevokedBefore.getTime() : 0;
        setUserTokenCache(decoded.id, revokedBefore);
        if (tokenIatMs < revokedBefore) {
            return res.status(401).json({ error: 'Сессия отозвана' });
        }
    }

    req.user = decoded;
    next();
};

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || req.user.id !== process.env.ADMIN_USER_ID) {
        return res.status(403).json({ error: 'Доступ запрещён: требуются права администратора' });
    }
    next();
};
