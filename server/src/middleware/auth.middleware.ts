import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload } from '../utils/jwt';
import { sseService } from '../services/sse.service';
import { User } from '../models/User';

export interface AuthRequest extends Request {
    user?: TokenPayload;
}

const tokenRevocationCache = new Map<string, { revokedBefore: number; expiresAt: number }>();

export const invalidateUserTokenCache = (userId: string): void => {
    tokenRevocationCache.delete(userId);
};

export const setUserTokenCache = (userId: string, revokedBeforeTimestamp: number): void => {
    tokenRevocationCache.set(userId, { revokedBefore: revokedBeforeTimestamp, expiresAt: Date.now() + 60_000 });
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

    const authHeader = req.headers.authorization;
    let token: string | undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.split(' ')[1];
    }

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
        tokenRevocationCache.set(decoded.id, { revokedBefore, expiresAt: Date.now() + 60_000 });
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
