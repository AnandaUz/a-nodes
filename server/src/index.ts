import "./config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import mongoose from "mongoose";
import { connectDB, isDbReady, waitForDb } from "./db";
import userRoutes from "./routes/user.routes";
import authRoutes from "./routes/auth.routes";
import nodeRoutes from "./routes/node.routes";
import digestRoutes from "./routes/digest.routes";
import adminRoutes from "./routes/admin.routes";
import attachmentRoutes from "./routes/attachment.routes";
import backupRoutes from "./routes/backup.routes";
import { sseService } from "./services/sse.service";
import {
  startDbIntegrityWorker,
  stopDbIntegrityWorker,
} from "./services/dbIntegrity.service";
import { authLimiter, apiLimiter } from "./middleware/rateLimiters";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }),
);

// Health check до проверок БД (для Kubernetes / Cloud Run / Docker)
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    db: isDbReady() ? "connected" : "connecting",
    timestamp: new Date().toISOString(),
  });
});

const port = process.env.PORT || 3000;

const allowedOrigins = (process.env.CLIENT_URL?.split(",") || []).map((s) => s.trim()).filter(Boolean);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        const corsErr = new Error("Not allowed by CORS") as Error & { status?: number };
        corsErr.status = 403;
        callback(corsErr);
      }
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: "1mb" }));
app.use(express.text({ limit: "1mb" }));

// Rate limiters до тяжелых проверок БД
app.use("/api/auth", authLimiter);
app.use("/api/users", apiLimiter);

app.use(async (_req, res, next) => {
  if (isDbReady() || (await waitForDb(6000))) return next();
  res.status(503).json({
    error: "DB_UNAVAILABLE",
    message: "База данных недоступна. Проверьте IP whitelist в MongoDB Atlas.",
  });
});

app.use("/api/users", userRoutes);
app.use("/api/auth", authRoutes);
app.use("/nodes", nodeRoutes);
app.use("/api/digest", digestRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/attachments", attachmentRoutes);
app.use("/api/backup", backupRoutes);

app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const isProd = process.env.NODE_ENV === "production";
    const status = typeof err?.status === "number" ? err.status : 500;
    if (status >= 500) {
      console.error("[Global Error Handler]:", err);
    }
    const message =
      status < 500
        ? err.message || "Ошибка запроса"
        : isProd
          ? "Внутренняя ошибка сервера"
          : err.message || "Внутренняя ошибка сервера";

    res.status(status).json({
      error: message,
      ...(isProd ? {} : { stack: err.stack }),
    });
  },
);

const start = async () => {
  await connectDB();
  startDbIntegrityWorker();
  const server = app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
  });

  const shutdown = () => {
    const forceTimer = setTimeout(() => {
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    stopDbIntegrityWorker();
    sseService.closeAll();
    server.close(async () => {
      try {
        await mongoose.connection.close();
      } catch (err) {
        console.error("Error closing mongoose connection:", err);
      } finally {
        process.exit(0);
      }
    });
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};

start();
