import { describe, it, expect, vi } from "vitest";
import { diffDeskSnapshot } from "../nodeSnapshotDiff";
import { NodeManager } from "../NodeManager";
import { core } from "@/features/core/core";

describe("nodeSnapshotDiff: изоляция корневой доски (root)", () => {
  it("направляет входящие ноды с чужим pI в upsertExternalCloneSource и не рендерит их на root", () => {
    const prevRenderer = core.nodeRenderer;
    core.nodeRenderer = { createVNode: vi.fn() } as any;
    try {
    const manager = new NodeManager();
    manager.pageNode = undefined;
    const upsertSpy = vi
      .spyOn(manager, "upsertExternalCloneSource")
      .mockImplementation(() => {});

    diffDeskSnapshot(
      manager,
      {
        pageNode: null,
        serverTime: new Date().toISOString(),
        nodes: [
          {
            _id: "foreign-node-1",
            pI: "65f000000000000000000001",
            T: 1,
            t: "Чужая нода",
            x: 100,
            y: 100,
            v: 1,
          },
          {
            _id: "root-node-1",
            pI: "root",
            T: 1,
            t: "Корневая нода",
            x: 10,
            y: 20,
            v: 1,
          },
        ],
      },
      { isDelta: true },
    );

    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "foreign-node-1",
        pI: "65f000000000000000000001",
      }),
    );
    expect(Array.from(manager.nodes).map((n) => n._id)).toEqual(["root-node-1"]);
    } finally {
      core.nodeRenderer = prevRenderer;
    }
  });
});
