import { Request, Response } from "express";
import mongoose from "mongoose";
import { User } from "../models/User";
import { Node } from "../models/Node";
import { AuthRequest } from "../middleware/auth.middleware";
import {
  canUserAccessPage,
  invalidateUserPagesCache,
  isValidObjectId,
} from "../services/node.service";
// import { createUserSchema } from "../schemas/user.schema"; // проверь путь до своей модели

export const createUser = async (_req: Request, _res: Response) => {
  // try {
  //     // 1. Валидация (проверка) входящих данных
  //     // const validatedData = createUserSchema.parse(req.body);
  //     // 2. Создание записи из проверенных данных
  //     const newUser = new User(validatedData.body);
  //     const savedUser = await newUser.save();
  //     res.status(201).json(savedUser);
  // } catch (error: any) {
  //     // Если валидация найдет ошибку, она "выбросит" её сюда
  //     res.status(400).json({ error: error.errors || "Ошибка валидации" });
  // }
};
export const getAllUsers = async (_req: Request, res: Response) => {
  try {
    const users = await User.find({})
      .select("-__v -token -refreshTokenHash")
      .lean();
    const mappedUsers = users.map((u: any) => {
      const { _id, ...rest } = u;
      return { id: _id, ...rest };
    });
    res.status(200).json(mappedUsers);
  } catch (error) {
    res
      .status(500)
      .json({ message: "Не удалось получить пользователей", error });
  }
};
export const getUserById = async (req: AuthRequest, res: Response) => {
  try {
    const requesterId = req.user?.id;
    if (!requesterId) {
      return res.status(401).json({ error: "Не авторизован" });
    }
    const { id } = req.params; // Берем ID из URL: /api/users/123...
    const isAdmin = Boolean(
      process.env.ADMIN_USER_ID && requesterId === process.env.ADMIN_USER_ID,
    );
    if (id !== requesterId && !isAdmin) {
      return res
        .status(403)
        .json({ error: "Нет доступа к данным другого пользователя" });
    }
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(404).json({ message: "Пользователь не найден" });
    }

    const user = await User.findById(id)
      .select("-__v -token -refreshTokenHash")
      .lean();

    if (!user) {
      return res.status(404).json({ message: "Пользователь не найден" });
    }

    const { _id, ...rest } = user as any;
    res.json({ id: _id, ...rest });
  } catch (error) {
    res.status(500).json({ message: "Ошибка сервера", error });
  }
};

export const updateSettings = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: "Не авторизован" });
    }
    const { id } = req.params;
    if (id && id !== userId) {
      return res.status(403).json({
        error: "Нет доступа для изменения настроек другого пользователя",
      });
    }
    const { settings } = req.body;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return res.status(400).json({ error: "Некорректный формат настроек" });
    }

    const updateSet: Record<string, any> = {};
    if (settings.homeId !== undefined) {
      if (
        typeof settings.homeId !== "string" ||
        !isValidObjectId(settings.homeId)
      ) {
        return res
          .status(400)
          .json({ error: "Некорректный идентификатор домашней страницы" });
      }
      const targetNode = await Node.findById(settings.homeId)
        .select("_id")
        .lean();
      if (
        !targetNode ||
        !(await canUserAccessPage(settings.homeId, userId, "write"))
      ) {
        return res
          .status(403)
          .json({ error: "Нет прав на указанную домашнюю страницу" });
      }
      updateSet["settings.homeId"] = settings.homeId;
    }

    if (Object.keys(updateSet).length === 0) {
      const currentUser = await User.findById(userId).select("settings").lean();
      if (!currentUser) {
        return res.status(404).json({ message: "Пользователь не найден" });
      }
      return res.json(currentUser.settings ?? {});
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateSet },
      { returnDocument: "after", runValidators: true },
    );

    if (!updatedUser) {
      return res.status(404).json({ message: "Пользователь не найден" });
    }

    invalidateUserPagesCache(userId);
    return res.json(updatedUser.settings);
  } catch (error) {
    console.error("Ошибка обновления настроек:", error);
    res.status(500).json({ message: "Ошибка на сервере", error });
  }
};

export const recordPageView = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ error: "Не авторизован" });
    }

    await User.findByIdAndUpdate(userId, {
      $set: { lastActiveAt: new Date() },
      $inc: { pageViewsCount: 1 },
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: "Ошибка сохранения статистики" });
  }
};

export const getAdminUsersStats = async (_req: Request, res: Response) => {
  try {
    const users = await User.find({})
      .select("name email picture createdAt lastActiveAt pageViewsCount")
      .sort({ lastActiveAt: -1, createdAt: -1 })
      .lean();

    const mapped = users.map((u: any) => ({
      id: u._id.toString(),
      name: u.name,
      email: u.email,
      picture: u.picture,
      createdAt: u.createdAt,
      lastActiveAt: u.lastActiveAt || u.createdAt,
      pageViewsCount: u.pageViewsCount || 1,
    }));

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: "Ошибка получения статистики пользователей" });
  }
};
