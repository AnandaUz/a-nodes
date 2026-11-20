import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;

if (!JWT_SECRET || !JWT_REFRESH_SECRET) {
  throw new Error('JWT_SECRET и JWT_REFRESH_SECRET должны быть заданы в переменных окружения');
}

export const hashToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

export interface TokenPayload {
  id: string;
  googleId: string;
  email?: string | undefined;
  name?: string | undefined;
  picture?: string | undefined;
  iat?: number;
  exp?: number;
}

export const generateToken = (payload: TokenPayload): string => {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });
};

export const generateRefreshToken = (payload: TokenPayload): string => {
  return jwt.sign({ id: payload.id }, JWT_REFRESH_SECRET, { expiresIn: '60d' });
};

export const verifyToken = (token: string): TokenPayload | null => {
  try {
    return jwt.verify(token, JWT_SECRET) as TokenPayload;
  } catch {
    return null;
  }
};

export const verifyRefreshToken = (token: string): { id: string } | null => {
  try {
    return jwt.verify(token, JWT_REFRESH_SECRET) as { id: string };
  } catch {
    return null;
  }
};