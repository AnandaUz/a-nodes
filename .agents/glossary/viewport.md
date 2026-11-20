## Вьюпорт и холст / Viewport & Desk

Управление 2D-камерой бесконечного холста: панорамирование, зум, преобразование координат, отсечение невидимых нод и пространственный индекс.

### Term Mapping

- **desk.viewport**: Контроллер камеры (pan/zoom, сохранение позиции в `viewportStore`).
- **viewportTransform**: Чистая математика преобразования экранных координат в мировые и обратно.
- **ViewportCuller**: Скрытие/показ DOM-элементов нод за пределами видимой области.
- **SpatialIndex**: R-Tree индекс для быстрого поиска нод по прямоугольнику и точке.

### Code References

- **Logic / Math**:
  - [desk.viewport.ts](file:///a:/a-node_2.0/client/src/features/desk/desk.viewport.ts) — Состояние и управление камерой.
  - [viewportTransform.ts](file:///a:/a-node_2.0/client/src/features/desk/viewportTransform.ts) — Матрица трансформации и конвертация координат.
  - [viewportGestures.ts](file:///a:/a-node_2.0/client/src/features/desk/viewportGestures.ts) — Жесты мыши, колеса и тача.
  - [viewportCuller.ts](file:///a:/a-node_2.0/client/src/features/desk/viewportCuller.ts) — Виртуализация видимых узлов.
  - [SpatialIndex.ts](file:///a:/a-node_2.0/client/src/features/nodes/spatial/SpatialIndex.ts) — Пространственный индекс на базе `RTree.ts`.
  - [viewportStore.ts](file:///a:/a-node_2.0/client/src/services/storage/viewportStore.ts) — Сохранение позиции камеры по доскам.

### Lifecycle

1. **Жест**: `viewportGestures` перехватывает `wheel`/`pointer` события на холсте.
2. **Трансформация**: `viewportTransform` вычисляет новые `(x, y, scale)`.
3. **Рендер**: Применяется CSS `transform`, обновляются SVG-связи `DeskSVG`.
4. **Отсечение**: `ViewportCuller` запрашивает видимый bbox в `SpatialIndex` и обновляет видимость `VNode`.
