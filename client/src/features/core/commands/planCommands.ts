import type { Command } from "@features/core/interfaces";
import { BatchCommand } from "@features/core/history";
import type { LNode } from "@features/nodes/LNode/LNode";

function normalizeDeadlineValue(deadline: string | null | undefined): string | null {
  if (typeof deadline !== "string") return null;
  const trimmed = deadline.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

function normalizePlanYValue(y: number): number {
  return Number.isFinite(y) ? Math.round(y) : 0;
}

function normalizeDayCountValue(dayCount: number): number {
  return Number.isFinite(dayCount) && dayCount > 0 ? Math.floor(dayCount) : 0;
}

export class SetDeadlineCommand implements Command {
  private readonly node: LNode;
  private readonly prevDeadline: string | null;
  private readonly nextDeadline: string | null;

  constructor(
    node: LNode,
    nextDeadline: string | null,
    prevDeadline?: string | null,
  ) {
    this.node = node;
    this.prevDeadline =
      prevDeadline !== undefined
        ? normalizeDeadlineValue(prevDeadline)
        : normalizeDeadlineValue(node.deadline);
    this.nextDeadline = normalizeDeadlineValue(nextDeadline);
  }

  execute(): void {
    this.node.setDeadline(this.nextDeadline, true);
  }

  undo(): void {
    this.node.setDeadline(this.prevDeadline, true);
  }
}

export function createSetDeadlineCommand(
  nodes: readonly LNode[],
  nextDeadline: string | null,
): Command | null {
  const normalizedNext = normalizeDeadlineValue(nextDeadline);
  const commands: Command[] = [];
  for (const node of nodes) {
    const current = normalizeDeadlineValue(node.deadline);
    if (current === normalizedNext) continue;
    commands.push(new SetDeadlineCommand(node, normalizedNext, current));
  }
  if (commands.length === 0) return null;
  return commands.length === 1 ? commands[0]! : new BatchCommand(commands);
}

export interface IPlanMoveEntry {
  node: LNode;
  nextDeadline: string | null;
  nextPlanY: number;
  prevDeadline?: string | null | undefined;
  prevPlanY?: number | undefined;
}

export class MovePlanCoordsCommand implements Command {
  private readonly node: LNode;
  private readonly prevDeadline: string | null;
  private readonly prevPlanY: number;
  private readonly nextDeadline: string | null;
  private readonly nextPlanY: number;

  constructor(
    node: LNode,
    nextDeadline: string | null,
    nextPlanY: number,
    prevDeadline?: string | null,
    prevPlanY?: number,
  ) {
    this.node = node;
    this.prevDeadline =
      prevDeadline !== undefined
        ? normalizeDeadlineValue(prevDeadline)
        : normalizeDeadlineValue(node.deadline);
    this.prevPlanY =
      prevPlanY !== undefined
        ? normalizePlanYValue(prevPlanY)
        : normalizePlanYValue(node.planY);
    this.nextDeadline = normalizeDeadlineValue(nextDeadline);
    this.nextPlanY = normalizePlanYValue(nextPlanY);
  }

  execute(): void {
    this.node.setPlanCoords(this.nextDeadline, this.nextPlanY, true);
  }

  undo(): void {
    this.node.setPlanCoords(this.prevDeadline, this.prevPlanY, true);
  }
}

export function createMovePlanCoordsCommand(
  entries: readonly IPlanMoveEntry[],
): Command | null {
  const commands: Command[] = [];
  for (const entry of entries) {
    const prevDeadline =
      entry.prevDeadline !== undefined
        ? normalizeDeadlineValue(entry.prevDeadline)
        : normalizeDeadlineValue(entry.node.deadline);
    const prevPlanY =
      entry.prevPlanY !== undefined
        ? normalizePlanYValue(entry.prevPlanY)
        : normalizePlanYValue(entry.node.planY);
    const nextDeadline = normalizeDeadlineValue(entry.nextDeadline);
    const nextPlanY = normalizePlanYValue(entry.nextPlanY);

    if (prevDeadline === nextDeadline && prevPlanY === nextPlanY) continue;
    commands.push(
      new MovePlanCoordsCommand(
        entry.node,
        nextDeadline,
        nextPlanY,
        prevDeadline,
        prevPlanY,
      ),
    );
  }
  if (commands.length === 0) return null;
  return commands.length === 1 ? commands[0]! : new BatchCommand(commands);
}

export class SetDayCountCommand implements Command {
  private readonly node: LNode;
  private readonly prevDayCount: number;
  private readonly nextDayCount: number;

  constructor(
    node: LNode,
    nextDayCount: number,
    prevDayCount?: number,
  ) {
    this.node = node;
    this.prevDayCount =
      prevDayCount !== undefined
        ? normalizeDayCountValue(prevDayCount)
        : normalizeDayCountValue(node.dayCount);
    this.nextDayCount = normalizeDayCountValue(nextDayCount);
  }

  execute(): void {
    this.node.setDayCount(this.nextDayCount, true);
  }

  undo(): void {
    this.node.setDayCount(this.prevDayCount, true);
  }
}

export function createSetDayCountCommand(
  nodes: readonly LNode[],
  nextDayCount: number,
): Command | null {
  const normalizedNext = normalizeDayCountValue(nextDayCount);
  const commands: Command[] = [];
  for (const node of nodes) {
    const current = normalizeDayCountValue(node.dayCount);
    if (current === normalizedNext) continue;
    commands.push(new SetDayCountCommand(node, normalizedNext, current));
  }
  if (commands.length === 0) return null;
  return commands.length === 1 ? commands[0]! : new BatchCommand(commands);
}

export function createClearDeadlineCommand(
  nodes: readonly LNode[],
): Command | null {
  const commands: Command[] = [];
  for (const node of nodes) {
    const currentDeadline = normalizeDeadlineValue(node.deadline);
    if (currentDeadline !== null) {
      commands.push(new SetDeadlineCommand(node, null, currentDeadline));
    }
    const currentDayCount = normalizeDayCountValue(node.dayCount);
    if (currentDayCount !== 0) {
      commands.push(new SetDayCountCommand(node, 0, currentDayCount));
    }
  }
  if (commands.length === 0) return null;
  return commands.length === 1 ? commands[0]! : new BatchCommand(commands);
}
