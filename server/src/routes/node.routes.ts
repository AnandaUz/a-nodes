import { Router } from "express";
import {
  clearTrashController,
  deleteNodeController,
  deskEventsController,
  getDeskManifestController,
  getNodesByParentNodeId,
  getQuickTargetsController,
  getSSETicketController,
  getTrashNodesController,
  purgeTrashNodeController,
  quickAddNodeController,
  restoreTrashNodeController,
  saveNodesController,
  userEventsController,
} from "../controllers/node.controller";
import { authenticate } from "../middleware/auth.middleware";
import { quickApiLimiter, apiLimiter } from "../middleware/rateLimiters";
import { validateBody } from "../middleware/validate.middleware";
import {
  saveNodesDtoSchema,
  quickAddNodeDtoSchema,
  deleteNodesDtoSchema,
} from "../schemas/dto.schemas";

const router = Router();

// Быстрое добавление и получение целевых нод (авторизация по API-ключу в заголовке x-api-key или Bearer)
router.get("/quick-targets", quickApiLimiter, getQuickTargetsController);
router.post(
  "/quick-add",
  quickApiLimiter,
  validateBody(quickAddNodeDtoSchema),
  quickAddNodeController,
);

// Все остальные роуты требуют общего лимитера и авторизации
router.use(apiLimiter);
router.use(authenticate);

router.post("/sse-ticket", getSSETicketController); // Одноразовый короткоживущий билет для безопасного SSE
router.post("/:nodeId/events-ticket", getSSETicketController); // Алиас билета для деска
router.get("/events", userEventsController); // SSE поток событий пользователя (единое соединение на браузер)
router.get("/trash", getTrashNodesController); // список нод в корзине
router.post("/trash/:id/restore", restoreTrashNodeController); // восстановить ноду с детьми из корзины
router.delete("/trash", clearTrashController); // полностью очистить корзину
router.delete("/trash/:id", purgeTrashNodeController); // удалить ноду полностью из базы
router.get("/:nodeId/events", deskEventsController); // SSE поток событий деска
router.get("/:nodeId/manifest", getDeskManifestController); // Манифест версий деска
router.get("/:nodeId", getNodesByParentNodeId); // вложенный desk
router.put("/saveNodes", validateBody(saveNodesDtoSchema), saveNodesController); // сохранить
router.delete("/", validateBody(deleteNodesDtoSchema), deleteNodeController); // пакетное удаление
router.delete("/:id", deleteNodeController); // удалить

export default router;
