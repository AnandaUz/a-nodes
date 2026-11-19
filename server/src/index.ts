import "./config";
import express from "express";
import cors from "cors";
import { connectDB, isDbReady, waitForDb } from "./db";
import userRoutes from "./routes/user.routes";
import authRoutes from "./routes/auth.routes";
import nodeRoutes from "./routes/node.routes";
import { runDailyBackup } from "./services/backup.service";
import { sseService } from "./services/sse.service";
import { authLimiter, apiLimiter } from "./middleware/rateLimiters";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

const port = process.env.PORT || 3000;

const allowedOrigins = (process.env.CLIENT_URL?.split(",") || []).map((s) => s.trim()).filter(Boolean);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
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

app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error("[Global Error Handler]:", err);
    const status = typeof err?.status === "number" ? err.status : 500;
    const message =
      status < 500 ? err.message || "Ошибка запроса" : "Внутренняя ошибка сервера";
    res.status(status).json({ error: message });
  },
);

const start = async () => {
  await connectDB();
  runDailyBackup().catch((err) => console.error("[backup] Ошибка фонового бэкапа:", err));
  const server = app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
  });

  const shutdown = () => {
    sseService.closeAll();
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};

start();
