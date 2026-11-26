# Быстрые записи (Quick Add Nodes)

## Контекст

- **Эндпоинты**: `GET /nodes/quick-targets`, `POST /nodes/quick-add`
- **Контроллер**: [node.controller.ts](file:///a:/a-node_2.0/server/src/controllers/node.controller.ts)
- **Сервис**: [nodeQuickAdd.service.ts](file:///a:/a-node_2.0/server/src/services/nodeQuickAdd.service.ts)
- **Роуты**: [node.routes.ts](file:///a:/a-node_2.0/server/src/routes/node.routes.ts)
- **Модель**: [Node.ts](file:///a:/a-node_2.0/server/src/models/Node.ts)
- **Термин в глоссарии**: [quick-notes.md](file:///a:/a-node_2.0/.agents/glossary/quick-notes.md)

---

## Авторизация

Запрос требует секретный ключ (`API_SECRET_KEY` из окружения).  
Передаётся в заголовке одним из двух способов:
- `x-api-key: <YOUR_API_SECRET_KEY>`
- `Authorization: Bearer <YOUR_API_SECRET_KEY>`

Опционально указывается владелец: `x-user-id: <USER_OBJECT_ID>` (по умолчанию используется `ADMIN_USER_ID`).

---

## Эндпоинты

### 1. Получение списка целевых нод (`GET /nodes/quick-targets`)

Возвращает список нод владельца, содержащих маркер `>>` (или кастомный `?q=...`), с их заголовками и `lID`:

```bash
curl -X GET "http://localhost:2010/nodes/quick-targets" \
  -H "x-api-key: <YOUR_API_SECRET_KEY>"
```

Параметры query:
- `q`: маркер поиска (по умолчанию `>>`, до 64 символов).
- `pageId` / `pI`: фильтр по странице (опционально; проверяется доступ владельца).

### 2. Создание ноды (`POST /nodes/quick-add`)

Поддерживаются `application/json` и `text/plain`.

```bash
curl -X POST http://localhost:2010/nodes/quick-add \
  -H "x-api-key: <YOUR_API_SECRET_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "text": "Купить молоко",
    "parentTitle": "Планы"
  }'
```

Поля JSON:
- `text` / `t` / `title` (обязательно): текст создаваемой ноды.
- `parentTitle` (опционально): поиск родителя по тексту (инициализирует `lID` родителя при отсутствии).
- `parentLID` (опционально): прямой `lID` родителя.
- `pageId` / `pI` (опционально): ID доски/страницы или `"root"`.
- `tab` (0..7, по умолчанию `1`), `index`, `s` (uint32), `userId` / `UI`.

---

## Формула упаковки поля `L`

Упаковка выполняется через `packL(targetTab, finalIndex, targetParentLID)` из [INodeDB.ts](file:///a:/a-node_2.0/shared/types/INodeDB.ts):
- `tab`: 3 бита (`0..7`)
- `index`: 12 бит (`<< 3`)
- `parentLID`: 17 бит (`<< 15`)
- Итог: `((t | (idx << 3) | (pLID << 15)) >>> 0)`

---

## Коды ответа

- `201 Created` — нода создана и отправлено SSE-уведомление на затронутые дески.
- `400 Bad Request` — пустой текст или невалидный DTO.
- `401 Unauthorized` — неверный API-ключ.
- `403 Forbidden` — нет прав доступа к указанной странице.
- `500 Internal Server Error` — ошибка записи в БД.
