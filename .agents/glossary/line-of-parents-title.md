## Строка предков / Line of Parents Title

UI-элемент хлебных крошек над заголовком ноды-клона (`.el-lineOfParentsTitle`), отображающий накопленную цепочку родительских узлов и фреймов по всему пути клонирования с цветными точками-разделителями, ограничением ширины (fade-out) и раскрытием полного пути при наведении.

### Term Mapping

- **строка предков**: Контейнер `.el-lineOfParentsTitle` и внутренний трек `.el-lineOfParentsTitle-inner` в `VTextEditClone` / `VTextEdit`.
- **разделитель фреймов**: Точка `.crumb-sep.sep-frame` (`#ff8a3d`, оранжевый) на границе переходов между фреймами / звеньями клонов.
- **разделитель родителей**: Точка `.crumb-sep.sep-parent` (`hsl(156, 70%, 40%)`, зелёный) между родителями внутри одного списка.
- **переполнение и hover-оверлей**: Класс `.is-overflow` включает fade-out маску справа в пределах `--crumb-max-w` (чуть меньше `--f-start-width` фрейма) и раскрывает полную строку поверх ноды при наведении.

### Code References

- **Logic**:
  - `nodes/LNode/LNode_TEClone.ts` — `collectParentsBreadcrumbs()` и `setLineOfParentsTitle()` рекурсивно собирают цепочку предков от `clones.mainNode` (включая родителей по `list.parentNode` и фреймы).
  - `nodes/LNode/LNode_TextEdit.ts` — `refresh()` каскадно обновляет крошки по всей цепочке транзитивных клонов.
  - `nodes/LNode/LNode_OutProxy.ts` — `setLineOfParentsTitle()` рендерит кликабельные `outAncestors`.
- **View / CSS**:
  - `nodes/VNode/lineOfParentsTitle.ts` — `renderLineOfParentsTitle()`, `updateLineOfParentsOverflow()`, `syncLineOfParentsOverflowFromBody()`.
  - `nodes/VNode/VTextEditClone.ts`, `nodes/VNode/VTextEdit.ts` — монтирование `.el-lineOfParentsTitle` и вызов при `render()`.
  - `nodes/VNode/ResizeController.ts` — синхронизация `.is-overflow` после измерения размеров.
  - `nodes/VNode/styles/_textEdit.scss` — стили `.el-lineOfParentsTitle`, `.crumb-sep`, fade-out и hover-оверлея.

### Lifecycle

1. **Mount**: Создаётся в `VTextEditClone.bodyInit()` (или при наличии `outAncestors` в `VTextEdit.render()`).
2. **Resolve & Render**: `collectParentsBreadcrumbs()` строит цепочку от ближайшего звена к первоисточнику, `renderLineOfParentsTitle()` рендерит `.crumb-item` и `.crumb-sep` в `.el-lineOfParentsTitle-inner`.
3. **Overflow & Hover**: После замера ширины (`rAF` или `ResizeController.readMeasure`) ставится `.is-overflow`; при наведении ширина слота фиксируется и трек раскрывается поверх холста (`z-index: 9500`).
4. **Update**: `LNode_TextEdit.refresh()` каскадно перерисовывает крошки всем зависимым клонам в цепочке.
