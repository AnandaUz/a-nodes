export type DeadlineStatus = "overdue" | "today" | "soon" | "later";

export interface ParsedDeadline {
  year: number;
  month: number;
  day: number;
}

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDeadlineISO(
  deadline: string | null | undefined,
): ParsedDeadline | null {
  if (typeof deadline !== "string") return null;
  const match = ISO_DATE_RE.exec(deadline.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

export function toLocalDateISO(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDeadlineShort(
  deadline: string | null | undefined,
): string {
  const parsed = parseDeadlineISO(deadline);
  if (!parsed) return "";
  const dd = String(parsed.day).padStart(2, "0");
  const mm = String(parsed.month).padStart(2, "0");
  return `${dd}.${mm}`;
}

export function getDeadlineStatus(
  deadline: string | null | undefined,
  today: Date = new Date(),
): DeadlineStatus | null {
  const parsed = parseDeadlineISO(deadline);
  if (!parsed) return null;

  const todayUtc = Date.UTC(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const targetUtc = Date.UTC(parsed.year, parsed.month - 1, parsed.day);
  const diffDays = Math.round((targetUtc - todayUtc) / MS_PER_DAY);

  if (diffDays < 0) return "overdue";
  if (diffDays === 0) return "today";
  if (diffDays <= 2) return "soon";
  return "later";
}
