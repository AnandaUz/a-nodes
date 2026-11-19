import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload, hashToken } from '../utils/jwt';
import { sseService } from '../services/sse.service';
import { User } from '../models/User';

export interface AuthRequest extends Request {
    user?: TokenPayload;
}

const tokenValidationCache = new Map<string, { hash: string; expiresAt: number }>();

export const invalidateUserTokenCache = (userId: string): void => {
    tokenValidationCache.delete(userId);
};

export const setUserTokenCache = (userId: string, hash: string): void => {
    tokenValidationCache.set(userId, { hash, expiresAt: Date.now() + 60_000 });
};

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
    // 1. Проверяем одноразовый SSE ticket
    const ticket = req.query?.['ticket'];
    if (typeof ticket === 'string' && req.method === 'GET' && req.path.endsWith('/events')) {
        const userId = sseService.consumeTicket(ticket);
        if (userId) {
            req.user = { id: userId, googleId: '' };
            return next();
        }
    }

    const authHeader = req.headers.authorization;
    let token: string | undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.split(' ')[1];
    } else if (
        typeof req.query?.['token'] === 'string' &&
        req.method === 'GET' &&
        req.path.endsWith('/events')
    ) {
        token = req.query['token'];
    }

    if (!token) {
        return res.status(401).json({ error: 'Не авторизован: отсутствует токен' });
    }

    const decoded = verifyToken(token);

    if (!decoded) {
        return res.status(401).json({ error: 'Не авторизован: невалидный токен' });
    }

    // 2. Проверяем отзыв токена (revocation) в БД/кэше
    const incomingHash = hashToken(token);
    const cached = tokenValidationCache.get(decoded.id);

    if (cached && cached.expiresAt > Date.now()) {
        if (cached.hash !== incomingHash) {
            return res.status(401).json({ error: 'Сессия отозвана' });
        }
    } else {
        const user = await User.findById(decoded.id).select('+token');
        if (!user || !user.token || user.token !== incomingHash) {
            tokenValidationCache.delete(decoded.id);
            return res.status(401).json({ error: 'Сессия отозвана' });
        }
        tokenValidationCache.set(decoded.id, { hash: incomingHash, expiresAt: Date.now() + 60_000 });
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
