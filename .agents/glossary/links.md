## Связи / Links

Универсальные направленные связи между нодами на одной странице, хранящиеся списком исходящих в поле `INodeDB.K`.

### Маппинг сущностей
- **Контракт и сериализация:** `ILinkDB`, `INodeDB.K`, `DirtyFieldGroup ("links")` в [INodeDB.ts](file:///a:/a-node_2.0/shared/types/INodeDB.ts)
- **Логическая модель:** `TLinks` (`LNode.links`) в [TLinks.ts](file:///a:/a-node_2.0/client/src/features/nodes/LNode/TLinks.ts)
- **Менеджер и обратный индекс:** `LinksManager` (`core.links`) в [LinksManager.ts](file:///a:/a-node_2.0/client/src/features/core/LinksManager.ts)
- **Геометрия, рендер и жесты (`Q`, нож):** `linkGeometry.ts` в [linkGeometry.ts](file:///a:/a-node_2.0/client/src/features/links/linkGeometry.ts), `LinksRenderer` (`core.linksRenderer`) в [LinksRenderer.ts](file:///a:/a-node_2.0/client/src/features/links/LinksRenderer.ts), `LinkDrawController` (`core.linkDraw`) в [LinkDrawController.ts](file:///a:/a-node_2.0/client/src/features/links/LinkDrawController.ts), `LinkCutController` (`core.linkCut`) в [LinkCutController.ts](file:///a:/a-node_2.0/client/src/features/links/LinkCutController.ts), слой `DeskSVG.linksLayer` в [DeskSVG.ts](file:///a:/a-node_2.0/client/src/features/desk/DeskSVG/DeskSVG.ts)
- **Меню настроек связи:** `LinkSection` в [LinkSection.ts](file:///a:/a-node_2.0/client/src/components/c-nodes-menu/LinkSection.ts) и [c-nodes-menu.ts](file:///a:/a-node_2.0/client/src/components/c-nodes-menu/c-nodes-menu.ts)
- **История и замыкание обходом:** `AddLinkCommand`, `RemoveLinksCommand`, `UpdateLinkCommand`, `createSplitLinkCommands`, `createRerouteOnLink` в [linkCommands.ts](file:///a:/a-node_2.0/client/src/features/core/commands/linkCommands.ts), `computeDissolvePlan` в [linkDissolve.ts](file:///a:/a-node_2.0/client/src/features/links/linkDissolve.ts)
- **Re-route нода:** `NODE_TYPES.REROUTE` в [node-registry.ts](file:///a:/a-node_2.0/client/src/features/nodes/node-registry.ts), `LNode_Reroute` в [LNode_Reroute.ts](file:///a:/a-node_2.0/client/src/features/nodes/LNode/LNode_Reroute.ts), `VReroute` в [VReroute.ts](file:///a:/a-node_2.0/client/src/features/nodes/VNode/VReroute.ts)
- **Сервер и синхронизация:** `linkSchema` в [Node.ts](file:///a:/a-node_2.0/server/src/models/Node.ts), `linkItemSchema` в [dto.schemas.ts](file:///a:/a-node_2.0/server/src/schemas/dto.schemas.ts), `DIRTY_GROUP_FIELDS.links` в [node.service.ts](file:///a:/a-node_2.0/server/src/services/node.service.ts)

### Жизненный цикл (Lifecycle)
1. При гидрации страницы (`loadDeskSnapshot` / `diffDeskSnapshot`) `fromDB()` распаковывает `K` в `node.links`, а `core.links.rebuildIndex()` строит обратный индекс «цель `lID` → входящие `sourceLID`».
2. Мутации связей выполняются через `LinksManager` и команды истории (`AddLinkCommand`, `RemoveLinksCommand`, `UpdateLinkCommand`), поддерживая обратный индекс и стиль по умолчанию в `localStorage`.
3. При `reassignNodeLID` каскадно обновляются целевые `t` во всех связях страницы и обратный индекс; при копировании/вставке или `detachNodeLinks` связи сбрасываются без обхода.
4. При удалении ноды (в т.ч. в корзину) через `createDeleteCommand` / `deleteNodesFamilyWithHistory` входящие и исходящие связи удаляются с расчётом замыкания обходом `A → B` (`computeDissolvePlan`), а `undo` восстанавливает ноду и исходные связи.
5. Синхронизация с сервером отслеживает изменения `K` через группу `dirtyFields: ["links"]` с разрешением конфликтов (`baseV < v`) в пользу версии клиента целиком.
