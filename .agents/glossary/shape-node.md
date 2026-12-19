## Нода-шэйп / Shape Node

Нода без текстового заголовка, отображающая выбранный SVG-пресет из каталога фигур.

- **Logic:** `LNode_Shape` ([LNode_Shape.ts](file:///a:/a-node_2.0/client/src/features/nodes/LNode/LNode_Shape.ts)), каталог пресетов `SHAPE_PRESETS` ([shapeCatalog.ts](file:///a:/a-node_2.0/client/src/features/nodes/shapeCatalog.ts))
- **View:** `VShape` ([VShape.ts](file:///a:/a-node_2.0/client/src/features/nodes/VNode/VShape.ts)), секция меню `ShapeSection` ([ShapeSection.ts](file:///a:/a-node_2.0/client/src/components/c-nodes-menu/ShapeSection.ts))
- **DB/Manager:** `exData.shape` ([IExData.ts](file:///a:/a-node_2.0/shared/types/IExData.ts)), сериализация `toDB`/`fromDB` ([INodeDB.ts](file:///a:/a-node_2.0/shared/types/INodeDB.ts)), схема Mongoose ([Node.ts](file:///a:/a-node_2.0/server/src/models/Node.ts))

### Lifecycle
1. При создании `LNode_Shape` инициализирует `exData.shape` значением `DEFAULT_SHAPE_ID` (`"wave"`).
2. `VShape` в `syncShapeSvg` берёт пресет по `node.exData?.shape` через `getShapePreset` и рендерит SVG.
3. При выборе варианта в `ShapeSection` вызывается `node.setShape(preset.id)`, который обновляет `exData.shape`, перерисовывает `VShape` и вызывает `this.save()`.
4. При сохранении и загрузке `exData.shape` сериализуется через `toDB()` и восстанавливается через `fromDB()`.
