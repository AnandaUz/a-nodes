# Архитектурная карта проекта a-node_2.0

Краткий навигатор по слоям, ответственности модулей и потокам данных.

## Схема слоев и взаимодействия

```text
       [Пользователь / Указатель / Клавиатура]
                         │
                         ▼
        ┌───────────────────────────────────┐
        │       View Layer (VNode / Desk)   │ ◄─── Чистый DOM, SVG, SCSS, pointer-events
        │   VTextEdit, SelectionRect, SVG   │      (Без бизнес-логики и мутаций графа)
        └─────────────────┬─────────────────┘
                          │ (делегирование команд / событий)
                          ▼
        ┌───────────────────────────────────┐
        │   Coordination & History Layer    │ ◄─── SelectManager, History, Core Store
        │  TransformMove, HistoryCommands   │      (Управление выделением и Undo/Redo)
        └─────────────────┬─────────────────┘
                          │
                          ▼
        ┌───────────────────────────────────┐
        │       Logic Model (LNode)         │ ◄─── LNode_TextEdit, LNode_TEClone, LNode_Page, LNode_Reroute
        │  TList, TFrame, bitmasks (s, L)   │      (Иерархия, инварианты, геометрия графа)
        └─────────────────┬─────────────────┘
                          │ (save dirty / batch sync)
                          ▼
        ┌───────────────────────────────────┐
        │     Manager & Persistence Layer   │ ◄─── NodeManager, SpatialIndex, ServerPersistence
        │     toDB() / fromDB(), REST API   │      (Упаковка битовых масок, Mongoose/MongoDB)
        └───────────────────────────────────┘
```

## Зоны ответственности директорий

| Путь | Назначение и ограничения |
|---|---|
| `client/src/features/core/` | Ядро приложения: шина `core.store`, `core.history`, `SelectManager`, `LinksManager`, `ServerPersistence`, команды и хоткеи. |
| `client/src/features/links/` | Универсальные связи между нодами: геометрия (`linkGeometry`), рендер (`LinksRenderer`), рисование по `Q` (`LinkDrawController`), нож (`LinkCutController`), замыкание обходом (`linkDissolve`). |
| `client/src/features/nodes/LNode/` | Логическая модель: базовый `LNode`, `TList` (списки), `TFrame` (фреймы), `TClones`, `TRepeatMode`, `TLinks`. |
| `client/src/features/nodes/VNode/` | Визуальное представление: `VTextEdit`, `VTextEditClone`, `VPage` (OUT-фреймы), нативный DOM/SVG. |
| `client/src/features/nodes/spatial/` | `SpatialIndex` (`RTree.ts`) для быстрого пространственного поиска и `ViewportCuller`. |
| `client/src/features/nodes/` | Менеджеры графа: `NodeManager`, `nodeHierarchy`, `nodeSerialization`, `nodeTrashManager`, `nodeDiagnostics`. |
| `client/src/features/desk/` | Вьюпорт (`desk.viewport`, `viewportTransform`, `viewportGestures`, `viewportCuller`), `DeskSVG` (`Ge_Path`), сетка (`GRID.x = 50`). |
| `client/src/services/storage/` | Локальное хранение: `deskSnapshotStore` (IndexedDB-кэш и офлайн-очередь), `viewportStore`. |
| `shared/types/` | Контракты и битовая упаковка: `INodeDB.ts` (`s`, `L`, `A`, `D`, `P`, `inTrash`, `out`), `IExData.ts`, `ILNode.ts`. |
| `server/src/` | Express 5 + Mongoose: многопользовательская изоляция (`UI`), `node.service`, `sse.service` (realtime), Zod-схемы. |

## Ключевые инварианты потока данных

1. **Мутации графа:** Строго через методы `LNode.list` (`setParent`, `clearParent`, `setPositionForChildren`) или команды истории (`ICommand`).
2. **Битовые поля:** Изменение состояния нод — только через типизированные свойства модели (`node.lID`, `node.frame.isFrame`, `node.hiddenBD`, `node.list.tab`, `node.list.index`, `node.list.parentLID`, `node.clones.mainNodeLID`, `node.repeatMode`, `node.selectedOutLID`, `node.outLimit`). Упаковка сырых чисел (`s`, `L`, `A`, `D`, `P`) разрешена только в `toDB()`.
3. **Персистентность:** Нода помечается грязной (`node.save()`), кэшируется в `deskSnapshotStore` (IndexedDB) и синхронизируется дебаунсом через `ServerPersistence` + realtime-обновления через SSE.

