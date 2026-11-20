## Корзина / Trash Manager

Мягкое удаление узлов (`inTrash: true`) с каскадной отвязкой связей и возможностью восстановления через историю.

### Term Mapping

- **nodeTrashManager**: Клиентский менеджер перемещения нод и поддеревьев в корзину и возврата из неё.
- **inTrash**: Флаг мягкого удаления в `INodeDB` / MongoDB (индекс `{ pI: 1, inTrash: 1 }`).

### Code References

- **Client**:
  - [nodeTrashManager.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeTrashManager.ts) — Логика удаления/восстановления узлов, детей, фреймов и клонов.
  - [NodeManager.ts](file:///a:/a-node_2.0/client/src/features/nodes/NodeManager.ts) — Фасад операций удаления и синхронизации.
- **Server**:
  - [node.service.ts](file:///a:/a-node_2.0/server/src/services/node.service.ts) — Фильтрация `inTrash` при выборках и обновление статуса.
  - [clearTrash.ts](file:///a:/a-node_2.0/server/src/scripts/clearTrash.ts) — Служебный скрипт физической очистки корзины.

### Lifecycle

1. **Запрос удаления**: Команда пользователя передаёт выделенные ноды в `nodeTrashManager`.
2. **Каскад**: Собираются дочерние ветки/зависимые клоны, ноды помечаются `inTrash: true`.
3. **История**: Операция фиксируется в `core.history` для `Undo`.
4. **Синхронизация**: Изменённые ноды сохраняются на сервер и исключаются из обычных выборок доски.
