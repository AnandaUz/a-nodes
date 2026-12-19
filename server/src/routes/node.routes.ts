import { Router } from "express";
import {
  applyFamilySnapshotsController,
  clearTrashController,
  deleteNodeController,
  deleteNodesFamilyController,
  deskEventsController,
  getDeskManifestController,
  getNodeBodyController,
  getNodesByParentNodeId,
  getNodeRevisionsController,
  getPlanSubtreeController,
  getQuickTargetsController,
  getSSETicketController,
  getTrashNodesController,
  purgeTrashNodeController,
  quickAddNodeController,
  reorderOutNodesController,
  restoreNodeRevisionController,
  restoreTrashNodeController,
  saveNodesController,
  syncRepeatFamilyController,
  userEventsController,
} from "../controllers/node.controller";
import { authenticate } from "../middleware/auth.middleware";
import { quickApiLimiter, apiLimiter } from "../middleware/rateLimiters";
import { validateBody } from "../middleware/validate.middleware";
import {
  saveNodesDtoSchema,
  quickAddNodeDtoSchema,
  deleteNodesDtoSchema,
  reorderOutDtoSchema,
  deleteFamilyDtoSchema,
  applyFamilySnapshotsDtoSchema,
  repeatFamilyDtoSchema,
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
router.post("/delete-family", validateBody(deleteFamilyDtoSchema), deleteNodesFamilyController); // удаление с каскадом по клонам и промоутом
router.post("/apply-family-snapshots", validateBody(applyFamilySnapshotsDtoSchema), applyFamilySnapshotsController); // откат/повтор снимков семейства
router.put("/repeat-family", validateBody(repeatFamilyDtoSchema), syncRepeatFamilyController); // синхронизация repeatMode на всю семью клонов
router.get("/:nodeId/events", deskEventsController); // SSE поток событий деска
router.get("/:nodeId/manifest", getDeskManifestController); // Манифест версий деска
router.get("/:nodeId/plan-subtree", getPlanSubtreeController); // Дедлайны дочерних страниц для планёра
router.get("/:id/revisions", getNodeRevisionsController); // история текстовых ревизий ноды
router.post("/:id/revisions/:revId/restore", restoreNodeRevisionController); // восстановить текстовую ревизию
router.get("/:id/body", getNodeBodyController); // ленивая догрузка полного тела заметки
router.get("/:nodeId", getNodesByParentNodeId); // вложенный desk
router.put("/saveNodes", validateBody(saveNodesDtoSchema), saveNodesController); // сохранить
router.put("/reorder-out", validateBody(reorderOutDtoSchema), reorderOutNodesController); // порядок OUT-нод
router.delete("/", validateBody(deleteNodesDtoSchema), deleteNodeController); // пакетное удаление
router.delete("/:id", deleteNodeController); // удалить

export default router;
