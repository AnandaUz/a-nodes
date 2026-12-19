import { Router } from "express";
import { authenticate } from "../middleware/auth.middleware";
import { apiLimiter } from "../middleware/rateLimiters";
import { validateBody } from "../middleware/validate.middleware";
import {
  confirmAttachmentUploadDtoSchema,
  requestAttachmentUploadDtoSchema,
} from "../schemas/dto.schemas";
import {
  confirmUploadController,
  deleteAttachmentController,
  getDownloadUrlController,
  getQuotaController,
  requestUploadUrlController,
} from "../controllers/attachment.controller";

const router = Router();

router.use(apiLimiter);
router.use(authenticate);

router.get("/quota", getQuotaController);
router.post(
  "/upload-url",
  validateBody(requestAttachmentUploadDtoSchema),
  requestUploadUrlController,
);
router.post(
  "/:id/confirm",
  validateBody(confirmAttachmentUploadDtoSchema),
  confirmUploadController,
);
router.get("/:id/download-url", getDownloadUrlController);
router.delete("/:id", deleteAttachmentController);

export default router;
