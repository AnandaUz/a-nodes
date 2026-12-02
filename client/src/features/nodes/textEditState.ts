/**
 * Состояние редактирования текстовой ноды как конечный автомат:
 *
 *   idle → editing → committing → idle
 *
 * Заменяет набор разрозненных флагов: `isEditMode` теперь производное значение
 * (`phase === "editing"`) и обновляется автоматом, а не присваивается вручную.
 */
export type TextEditPhase = "idle" | "editing" | "committing";

const ALLOWED_TRANSITIONS: Readonly<Record<TextEditPhase, readonly TextEditPhase[]>> = {
  idle: ["editing"],
  editing: ["committing"],
  committing: ["idle"],
};

export function canTransitionTextEdit(
  from: TextEditPhase,
  to: TextEditPhase,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export class TextEditStateMachine {
  phase: TextEditPhase = "idle";
  private readonly onChange:
    | ((phase: TextEditPhase, prev: TextEditPhase) => void)
    | undefined;

  constructor(onChange?: (phase: TextEditPhase, prev: TextEditPhase) => void) {
    this.onChange = onChange;
  }

  get isEditing(): boolean {
    return this.phase === "editing";
  }

  get isIdle(): boolean {
    return this.phase === "idle";
  }

  /** Выполняет переход; недопустимый переход игнорируется и возвращает false. */
  transition(to: TextEditPhase): boolean {
    const prev = this.phase;
    if (prev === to || !canTransitionTextEdit(prev, to)) return false;
    this.phase = to;
    this.onChange?.(to, prev);
    return true;
  }
}
