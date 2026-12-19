export interface MergeText3WayResult {
  merged: string;
  hasConflict: boolean;
}

interface TextHunk {
  start: number;
  end: number;
  lines: string[];
}

const MAX_LCS_CELLS = 4_000_000;

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Вычисляет список правок (hunks) для превращения `base` в `target`.
 */
function computeLineHunks(base: readonly string[], target: readonly string[]): TextHunk[] {
  let prefix = 0;
  while (prefix < base.length && prefix < target.length && base[prefix] === target[prefix]) {
    prefix++;
  }

  let baseEnd = base.length;
  let targetEnd = target.length;
  while (
    baseEnd > prefix &&
    targetEnd > prefix &&
    base[baseEnd - 1] === target[targetEnd - 1]
  ) {
    baseEnd--;
    targetEnd--;
  }

  if (prefix === baseEnd && prefix === targetEnd) {
    return [];
  }

  const m = baseEnd - prefix;
  const n = targetEnd - prefix;

  if (m === 0 || n === 0) {
    return [
      {
        start: prefix,
        end: baseEnd,
        lines: target.slice(prefix, targetEnd),
      },
    ];
  }

  // Защита от квадратичного взрыва на экстремально больших текстах
  if (m * n > MAX_LCS_CELLS) {
    return [
      {
        start: prefix,
        end: baseEnd,
        lines: target.slice(prefix, targetEnd),
      },
    ];
  }

  // LCS DP в плоском Uint32Array
  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i--) {
    const bLine = base[prefix + i];
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j--) {
      if (bLine === target[prefix + j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;

  while (i < m || j < n) {
    if (i < m && j < n && base[prefix + i] === target[prefix + j]) {
      i++;
      j++;
      continue;
    }

    const hunkBaseStart = prefix + i;
    const hunkTargetStart = j;

    while (i < m || j < n) {
      if (i < m && j < n && base[prefix + i] === target[prefix + j]) {
        break;
      }
      if (i < m && (j === n || (dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + j + 1] ?? 0))) {
        i++;
      } else if (j < n) {
        j++;
      }
    }

    hunks.push({
      start: hunkBaseStart,
      end: prefix + i,
      lines: target.slice(prefix + hunkTargetStart, prefix + j),
    });
  }

  return hunks;
}

function hunksOverlap(a: TextHunk, b: TextHunk): boolean {
  if (a.start === a.end && b.start === b.end) {
    return a.start === b.start;
  }
  if (a.start === a.end) {
    return a.start >= b.start && a.start <= b.end;
  }
  if (b.start === b.end) {
    return b.start >= a.start && b.start <= a.end;
  }
  return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

function applyHunksToSlice(
  base: readonly string[],
  start: number,
  end: number,
  hunks: readonly TextHunk[],
): string[] {
  const out: string[] = [];
  let cursor = start;
  for (const h of hunks) {
    while (cursor < h.start) {
      out.push(base[cursor] ?? "");
      cursor++;
    }
    for (const line of h.lines) {
      out.push(line);
    }
    cursor = h.end;
  }
  while (cursor < end) {
    out.push(base[cursor] ?? "");
    cursor++;
  }
  return out;
}

/**
 * Построчный/абзацный 3-way merge для поля `t`.
 * Непересекающиеся правки объединяются без потерь.
 * Одновременные вставки в одну точку (например, дописывание в конец) сохраняют оба блока.
 * При конфликтующем изменении одних и тех же строк выбирается клиентский вариант.
 */
export function mergeText3Way(
  base: string,
  server: string,
  client: string,
): MergeText3WayResult {
  if (server === client) {
    return { merged: server, hasConflict: false };
  }
  if (base === server) {
    return { merged: client, hasConflict: false };
  }
  if (base === client) {
    return { merged: server, hasConflict: false };
  }

  const baseLines = base.split(/\r?\n/);
  const serverLines = server.split(/\r?\n/);
  const clientLines = client.split(/\r?\n/);

  const serverHunks = computeLineHunks(baseLines, serverLines);
  const clientHunks = computeLineHunks(baseLines, clientLines);

  const mergedLines: string[] = [];
  let hasConflict = false;
  let baseCursor = 0;
  let si = 0;
  let ci = 0;

  while (si < serverHunks.length || ci < clientHunks.length) {
    const nextS = si < serverHunks.length ? serverHunks[si] : null;
    const nextC = ci < clientHunks.length ? clientHunks[ci] : null;

    let clusterStart: number;
    let clusterEnd: number;
    const clusterS: TextHunk[] = [];
    const clusterC: TextHunk[] = [];

    if (nextS && (!nextC || nextS.start < nextC.start || (nextS.start === nextC.start && nextS.end <= nextC.end))) {
      clusterStart = nextS.start;
      clusterEnd = nextS.end;
      clusterS.push(nextS);
      si++;
    } else if (nextC) {
      clusterStart = nextC.start;
      clusterEnd = nextC.end;
      clusterC.push(nextC);
      ci++;
    } else {
      break;
    }

    // Расширяем кластер, пока есть пересекающиеся ханки с любой стороны
    let expanded = true;
    while (expanded) {
      expanded = false;
      const virtualCluster: TextHunk = { start: clusterStart, end: clusterEnd, lines: [] };

      while (si < serverHunks.length) {
        const h = serverHunks[si];
        if (!h || !hunksOverlap(virtualCluster, h)) break;
        clusterS.push(h);
        if (h.end > clusterEnd) clusterEnd = h.end;
        virtualCluster.end = clusterEnd;
        si++;
        expanded = true;
      }

      while (ci < clientHunks.length) {
        const h = clientHunks[ci];
        if (!h || !hunksOverlap(virtualCluster, h)) break;
        clusterC.push(h);
        if (h.end > clusterEnd) clusterEnd = h.end;
        virtualCluster.end = clusterEnd;
        ci++;
        expanded = true;
      }
    }

    while (baseCursor < clusterStart) {
      mergedLines.push(baseLines[baseCursor] ?? "");
      baseCursor++;
    }

    if (clusterS.length > 0 && clusterC.length === 0) {
      const slice = applyHunksToSlice(baseLines, clusterStart, clusterEnd, clusterS);
      mergedLines.push(...slice);
    } else if (clusterC.length > 0 && clusterS.length === 0) {
      const slice = applyHunksToSlice(baseLines, clusterStart, clusterEnd, clusterC);
      mergedLines.push(...slice);
    } else {
      const serverSlice = applyHunksToSlice(baseLines, clusterStart, clusterEnd, clusterS);
      const clientSlice = applyHunksToSlice(baseLines, clusterStart, clusterEnd, clusterC);

      if (arraysEqual(serverSlice, clientSlice)) {
        mergedLines.push(...serverSlice);
      } else if (clusterStart === clusterEnd) {
        // Обе стороны вставили разный текст в одну и ту же позицию (например, в конец заметки)
        mergedLines.push(...serverSlice, ...clientSlice);
      } else {
        hasConflict = true;
        mergedLines.push(...clientSlice);
      }
    }

    baseCursor = clusterEnd;
  }

  while (baseCursor < baseLines.length) {
    mergedLines.push(baseLines[baseCursor] ?? "");
    baseCursor++;
  }

  return {
    merged: mergedLines.join("\n"),
    hasConflict,
  };
}
