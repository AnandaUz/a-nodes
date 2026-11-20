import { Router } from 'express';
import { googleAuth, logout, refresh, registerUser, verifySession } from '../controllers/auth.controller';
import { validateBody } from '../middleware/validate.middleware';
import { registerUserDtoSchema } from '../schemas/dto.schemas';

const router = Router();

router.get('/verify', verifySession);

router.post('/google', googleAuth);
router.post('/register', validateBody(registerUserDtoSchema), registerUser);
router.post('/logout', logout);
router.post('/refresh', refresh);

export default router;

