import { describe, it, expect } from "vitest";
import { areSnapshotsEqual } from "../snapshotUtils";
import type { DeskSnapshot } from "../../core/interfaces";

describe("areSnapshotsEqual (!хлебныеКрошки)", () => {
  it("возвращает true если снимки идентичны включая хлебные крошки", () => {
    const snapA: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [{ id: "1", title: "Планы" }],
    };
    const snapB: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [{ id: "1", title: "Планы" }],
    };
    expect(areSnapshotsEqual(snapA, snapB)).toBe(true);
  });

  it("возвращает false если хлебные крошки отличаются (порядок или элементы)", () => {
    const snapWithOldBreadcrumbs: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [
        { id: "circle", title: "Круг близких" },
        { id: "plans", title: "Планы" },
      ],
    };
    const snapWithFreshBreadcrumbs: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [{ id: "plans", title: "Планы" }],
    };
    expect(areSnapshotsEqual(snapWithOldBreadcrumbs, snapWithFreshBreadcrumbs)).toBe(false);
  });

  it("возвращает true если хлебные крошки пусты в разных представлениях (undefined и [])", () => {
    const snapA: DeskSnapshot = {
      nodes: [],
      pageNode: null,
    };
    const snapB: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [],
    };
    expect(areSnapshotsEqual(snapA, snapB)).toBe(true);
  });

  it("возвращает false если у одного снимка есть крошки, а у другого нет", () => {
    const snapWithBreadcrumbs: DeskSnapshot = {
      nodes: [],
      pageNode: null,
      breadcrumbs: [{ id: "plans", title: "Планы" }],
    };
    const snapWithoutBreadcrumbs: DeskSnapshot = {
      nodes: [],
      pageNode: null,
    };
    expect(areSnapshotsEqual(snapWithBreadcrumbs, snapWithoutBreadcrumbs)).toBe(false);
  });
});
