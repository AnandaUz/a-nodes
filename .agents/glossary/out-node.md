## Аут-нода / Out Node

Узел или фрейм с активным режимом исходящих данных (`frame.isFrameOut`), дочерние элементы которого формируют слепок для внешнего отображения на родительской странице.

### Term Mapping

- **аут-нода / аут-фрейм**: Фрейм со свойством `frame.isFrameOut = true` (`o: true` в БД, CSS `.frame-out`).
- **слепок исходящих (`out`)**: Сериализованный массив данных `IOutFrameData[]`, сохраняемый в документе `LNode_Page`. Содержит имя аут-ноды (`t`), цепочку предков (`ancestors`) и список элементов с их полным путём предков (`outNodeTitle`, `ancestors`).
- **виртуальная аут-нода**: Временный узел (`isLockedInOutFrame: true`), создаваемый методом `checkOutNodesMode()` внутри `LNode_Page` на внешней доске с поддержкой отображения строки предков `.el-lineOfParentsTitle`.
- **разделитель группы**: Заголовочный узел группы (`isOutGroupHeader: true`) с заголовком аут-ноды.

### Code References

- **Logic**:
  - `nodes/LNode/TFrame.ts` — Переключение режима `mode = 'out'`, свойство `isFrameOut`.
  - `nodes/LNode/LNode_Page.ts` — Метод `checkOutNodesMode()`, развёртывание виртуальных нод из слепка `out`.
  - `nodes/nodeOutSync.ts` — Клиентский сбор слепка `syncCurrentPageOutData()`.
- **Server**:
  - `server/src/services/nodeOutSnapshot.service.ts` — Фоновый пересчёт слепка `syncPageOutSnapshot()`.
- **View / CSS**:
  - `nodes/VNode/styles/_frame.scss` — Стили и фон аут-фрейма `.frame-out`.
  - `components/c-nodes-menu/FrameIoSection.ts` — Кнопки переключения режима `[ IN | NORMAL | OUT ]`.
- **DB / Model**:
  - `server/src/models/Node.ts` — Поле `o: Boolean` (признак аута) и поле `out` у страницы.
  - `shared/types/INodeDB.ts` — Типы `IOutFrameData`, `IOutNodeItem`, сериализация флага `o`.

### Lifecycle

1. **Маркировка**: Пользователь переключает фрейм в режим OUT через меню или свойство `frame.isFrameOut = true`.
2. **Сборка слепка**: При изменениях дерева нод клиент (`nodeOutSync`) или сервер (`nodeOutSnapshot.service`) рекурсивно формирует массив элементов `out: IOutFrameData[]`.
3. **Сохранение**: Слепок записывается в документ страницы (`pageNode.out`), на которой расположен аут-фрейм.
4. **Виртуализация снаружи**: На внешней доске `LNode_Page` считывает `pageNode.out`, создаёт изолированные виртуальные узлы (`isLockedInOutFrame`) и рендерит их в границах своего фрейма.
5. **Очистка**: При сбросе режима OUT или удалении фрейма слепок очищается, а виртуальные ноды удаляются через `clearRenderedOutNodes()`.
