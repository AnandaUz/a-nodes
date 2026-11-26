## Аут-нода / Out Node

Узел или фрейм с активным режимом исходящих данных (`frame.isFrameOut`), дочерние элементы которого формируют динамическую проекцию для внешнего отображения на родительской ноде-странице.

### Term Mapping

- **аут-нода / аут-фрейм**: Фрейм со свойством `frame.isFrameOut = true` (`o: true` в БД, CSS `.frame-out`). Поддерживается мульти-OUT (несколько независимых аут-фреймов на одной странице).
- **динамическая проекция исходящих (`out`)**: Вычисляемый на лету массив данных `IOutFrameData[]`, кэшируемый в памяти сервера и передаваемый в DTO ноды-страницы (в MongoDB поле `out` не сохраняется).
- **LNode_OutProxy**: Выделенный класс виртуального узла (`isLockedInOutFrame: true`), создаваемый методом `checkOutNodesMode()` внутри `LNode_Page` на внешней доске. Регистрируется только в `virtualNodes`, блокирует редактирование, связи и отправку на сервер в `ServerPersistence`.
- **разделитель группы**: Заголовочный узел группы (`isOutGroupHeader: true`) с заголовком аут-ноды и кнопкой клонирования.
- **быстрое переключение `ok`**: Интерактивный чекбокс снаружи через `PATCH /api/nodes/:id/toggle-ok` с оптимистичным UI и SSE-рассылкой на целевую и родительские доски.

### Code References

- **Logic**:
  - `nodes/LNode/TFrame.ts` — Переключение режима `mode = 'out'`, свойство `isFrameOut` (мульти-OUT).
  - `nodes/LNode/LNode_Page.ts` — Метод `checkOutNodesMode()`, развёртывание виртуальных нод из проекции `out`, срез `outLimit` с целостностью дерева.
  - `nodes/LNode/LNode_OutProxy.ts` — Изолированный виртуальный узел, чекбокс `ok` и навигация к оригиналу.
- **Server**:
  - `server/src/services/nodeOutProjection.service.ts` — Вычисление динамической проекции `buildPagesOutProjections()`, `touchPagesForOutDelta()`, кэш в памяти и каскадная инвалидация.
  - `server/src/services/node.service.ts` — Каскадный поиск десков клонов, `toggleNodeOk()`.
  - `server/src/controllers/node.controller.ts` — Контроллеры мутаций и `toggleOkController`, рассылка SSE `nodes_updated` на родительские дески через `resolveParentDeskIds`.
- **View / CSS**:
  - `nodes/VNode/styles/_frame.scss` — Стили и фон аут-фрейма `.frame-out`.
  - `nodes/VNode/styles/_page.scss` — Стили для `.el-out-checkbox`, `.is-done`, `.out-more-items`, `.out-ancestor-link`.
  - `components/c-nodes-menu/PageOutSection.ts`, `FrameIoSection.ts` — Выбор отображаемого аут-фрейма (`selectedOutLID`) и лимита (`outLimit`).
- **DB / Model**:
  - `server/src/models/Node.ts` — Поле `o: Boolean` (признак аута) у фрейма.
  - `shared/types/INodeDB.ts` — Типы `IOutFrameData`, `IOutNodeItem`, битовые маски поля `P` (`selectedOutLID`, `outLimit`).

### Lifecycle

1. **Маркировка**: Пользователь переключает один или несколько фреймов в режим OUT (`frame.isFrameOut = true`).
2. **Динамическая проекция**: Сервер на лету собирает дерево элементов аут-фреймов (`getPageOutProjection`), резолвит текст клонов и пробуждает повторяющиеся задачи, кэшируя результат.
3. **Инвалидация и реактивность**: Любая мутация на доске или изменение оригинала клона инвалидирует кэш проекций, обновляет `lU` страницы (`touchPagesForOutDelta`) и рассылает SSE `nodes_updated` на родительские доски.
4. **Виртуализация снаружи**: `LNode_Page` получает проекцию `out`, фильтрует по `selectedOutLID`, режет по `outLimit` с сохранением целостности дерева и создаёт изолированные экземпляры `LNode_OutProxy`.
5. **Внешняя интерактивность**: Клик по чекбоксу задачи вызывает `PATCH /api/nodes/:id/toggle-ok` с оптимистичным обновлением состояния.
6. **Очистка**: При смене источника, отключении режима OUT или удалении страницы все `LNode_OutProxy` удаляются через `clearRenderedOutNodes()`.
