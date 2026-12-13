import type { ILinkDB } from "@shared/types/INodeDB";

export interface IDissolveInputLink {
  sourceLID: number;
  index: number;
  link: ILinkDB;
}

export interface IDissolveNewLink {
  sourceLID: number;
  link: ILinkDB;
}

export interface IDissolvePlan {
  /** Связи, которые нужно удалить (исходящие и входящие для удаляемых нод). */
  toRemove: IDissolveInputLink[];
  /** Новые обходные связи A -> B (стиль берётся от исходящей связи). */
  toAdd: IDissolveNewLink[];
}

function copyLink(link: ILinkDB): ILinkDB {
  const res: ILinkDB = { t: link.t };
  if (link.c !== undefined && link.c !== "") res.c = link.c;
  if (link.w !== undefined && Number.isFinite(link.w)) res.w = link.w;
  if (link.a !== undefined) res.a = link.a;
  if (link.d !== undefined) res.d = link.d;
  return res;
}

/**
 * Рассчитывает план замыкания связей (dissolve) при удалении набора нод:
 * - удаляются все исходящие и входящие связи удаляемых нод;
 * - для каждой удаляемой ноды N и каждой пары (входящая от A -> N) × (исходящая N -> B)
 *   создаётся обходная связь A -> B со стилем исходящей связи N -> B;
 * - пары с A = B, а также с A или B из удаляемого набора пропускаются.
 */
export function computeDissolvePlan(
  deletedLIDs: ReadonlySet<number>,
  affectedLinks: Iterable<IDissolveInputLink>,
): IDissolvePlan {
  const uniqueMap = new Map<string, IDissolveInputLink>();
  for (const item of affectedLinks) {
    if (!item.sourceLID || !item.link) continue;
    const key = `${item.sourceLID}:${item.index}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, {
        sourceLID: item.sourceLID,
        index: item.index,
        link: copyLink(item.link),
      });
    }
  }

  const uniqueLinks = Array.from(uniqueMap.values());
  const toRemove: IDissolveInputLink[] = [];

  for (const entry of uniqueLinks) {
    if (deletedLIDs.has(entry.sourceLID) || deletedLIDs.has(entry.link.t)) {
      toRemove.push(entry);
    }
  }

  const toAdd: IDissolveNewLink[] = [];
  for (const midLID of deletedLIDs) {
    const incomingFromOutside = toRemove.filter(
      (l) => l.link.t === midLID && !deletedLIDs.has(l.sourceLID),
    );
    const outgoingToOutside = toRemove.filter(
      (l) => l.sourceLID === midLID && !deletedLIDs.has(l.link.t),
    );

    for (const inc of incomingFromOutside) {
      for (const out of outgoingToOutside) {
        if (inc.sourceLID === out.link.t) continue;
        toAdd.push({
          sourceLID: inc.sourceLID,
          link: copyLink(out.link),
        });
      }
    }
  }

  return { toRemove, toAdd };
}
