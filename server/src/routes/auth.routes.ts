import { Router } from 'express';
import { googleAuth, logout, refresh, registerUser, verifySession } from '../controllers/auth.controller';
import { authenticate } from '../middleware/auth.middleware';
import { validateBody } from '../middleware/validate.middleware';
import { registerUserDtoSchema } from '../schemas/dto.schemas';

const router = Router();

router.get('/verify', authenticate, verifySession);

router.post('/google', googleAuth);
router.post('/register', authenticate, validateBody(registerUserDtoSchema), registerUser);
router.post('/logout', authenticate, logout);
router.post('/refresh', refresh);

export default router;

