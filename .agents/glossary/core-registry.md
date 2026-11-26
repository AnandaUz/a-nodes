# Карта сущностей / Core Symbol Registry

Быстрый доступ к ключевым модулям ядра `core.*` без предварительного поиска.

| Символ | Путь к файлу | Роль |
|---|---|---|
| `core.nodeManager` | [NodeManager.ts](file:///a:/a-node_2.0/client/src/features/nodes/NodeManager.ts) | Логические ноды (`nodes`), CRUD, клоны |
| `core.nodeRenderer` | [nodeRenderer.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeRenderer.ts) | DOM-представления нод (`vNodes`) и рендер |
| `core.selectManager` | [SelectManager.ts](file:///a:/a-node_2.0/client/src/features/core/SelectManager/SelectManager.ts) | Выделение, drag-выборка, рамка |
| `core.desk` | [desk.ts](file:///a:/a-node_2.0/client/src/features/desk/desk.ts) | Рабочая область, зум, панорамирование, SVG-слой |
| `core.history` | [history.ts](file:///a:/a-node_2.0/client/src/features/core/history.ts) | Undo/Redo стек команд |
| `core.clipboard` | [Clipboard.ts](file:///a:/a-node_2.0/client/src/features/core/Clipboard.ts) | Буфер обмена (copy/paste нод) |
| `core.serverPersistence` | [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) | Синхронизация данных с `/nodes` |
| `core.store` | [store.ts](file:///a:/a-node_2.0/client/src/features/core/store.ts) | Шина событий и реактивные события (`EVENTS`) |
| `core.popupSort` | [c-popup-sort.ts](file:///a:/a-node_2.0/client/src/components/c-popup-sort/c-popup-sort.ts) | Меню сортировки |
| `core.nodeContextMenu` | [c-node-context-menu.ts](file:///a:/a-node_2.0/client/src/components/c-node-context-menu/c-node-context-menu.ts) | Контекстное меню ноды |
| `commands` | [commands.ts](file:///a:/a-node_2.0/client/src/features/core/commands.ts) | Горячие клавиши и диспетчер команд |
