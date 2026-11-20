import { Router } from 'express';
import { getAllUsers, getUserById, updateSettings, recordPageView, getAdminUsersStats } from '../controllers/user.controller';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import { validateBody } from '../middleware/validate.middleware';
import { updateSettingsDtoSchema } from '../schemas/dto.schemas';

const router = Router();

// Фиксация просмотра страницы
router.post('/pageview', authenticate, recordPageView);

// Получение статистики пользователей администратором
router.get('/admin/stats', authenticate, requireAdmin, getAdminUsersStats);

router.get('/', authenticate, requireAdmin, getAllUsers);

router.get('/:id', authenticate, getUserById);

// Используем PUT для обновления
router.put('/:id/settings', authenticate, validateBody(updateSettingsDtoSchema), updateSettings);

export default router;

