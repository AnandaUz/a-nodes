/**
 * Рантайм-инварианты модели нод (dev-режим).
 *
 * По умолчанию нарушение только фиксируется (console.error, `window.__nodeInvariantViolations`
 * и лог textEdit) и не ломает работу приложения. В тестах режим можно переключить на `throw`.
 */
import { logTextEdit } from "./textEditDebugLogger";

export interface InvariantViolation {
  name: string;
  details?: Record<string, unknown> | undefined;
  time: number;
}

declare global {
  interface Window {
    __nodeInvariantViolations?: InvariantViolation[];
  }
}

type InvariantMode = "off" | "log" | "throw";

function defaultMode(): InvariantMode {
  try {
    const env = (import.meta as { env?: { DEV?: boolean } }).env;
    return env?.DEV ? "log" : "off";
  } catch {
    return "off";
  }
}

let mode: InvariantMode = defaultMode();
const MAX_VIOLATIONS = 200;

export function setInvariantMode(next: InvariantMode): void {
  mode = next;
}

export function getInvariantMode(): InvariantMode {
  return mode;
}

export function clearInvariantViolations(): void {
  if (typeof window !== "undefined") window.__nodeInvariantViolations = [];
}

export function getInvariantViolations(): InvariantViolation[] {
  return (typeof window !== "undefined" && window.__nodeInvariantViolations) || [];
}

export function assertInvariant(
  condition: boolean,
  name: string,
  node?: unknown,
  details?: Record<string, unknown>,
): void {
  if (condition || mode === "off") return;
  const violation: InvariantViolation = { name, details, time: Date.now() };
  if (typeof window !== "undefined") {
    const list = (window.__nodeInvariantViolations ??= []);
    list.push(violation);
    if (list.length > MAX_VIOLATIONS) list.shift();
  }
  logTextEdit(`invariant:${name}`, node, details);
  if (mode === "throw") {
    throw new Error(`[invariant] ${name}: ${JSON.stringify(details ?? {})}`);
  }
  console.error(`[invariant] ${name}`, details);
}
