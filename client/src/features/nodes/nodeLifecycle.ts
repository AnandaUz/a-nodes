import { core } from "../core/core";
import type { NodeManager } from "./NodeManager";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";

export function reInitAllNodes(manager: NodeManager): void {
  console.time("Перерендер всех нод страницы");
  core.desk.disconnectNodesEl();
  core.nodeRenderer.renderAll();
  core.desk.connectNodesEl();

  const hadLIDCollisions = manager.deduplicateLIDs(true);
  if (hadLIDCollisions) {
    core.serverPersistence?.syncLocalCacheOnly?.();
  }

  manager.nodes.forEach((node) => {
    node.repeatMode.refreshIndicator();
  });

  manager.nodes.forEach((node) => {
    if (node.type === 4) {
      node.checkOutNodesMode?.();
    }
  });

  manager.initCloneLinks();

  const frames = [...manager.nodes.values()].filter(
    (node: any) => node?.frame?.isFrame || node?.type === 4,
  ) as LNode_TextEdit[];

  frames.forEach((node) => {
    node.frame.init();
  });
  frames.forEach((node) => {
    node.frame.initBtns();
  });
  frames.forEach((node) => {
    node.frame.setBtnsState();
  });

  manager.nodes.forEach((node) => {
    node.vNode?.prepareMeasure();
  });
  manager.nodes.forEach((node) => {
    node.vNode?.readMeasure();
  });

  manager.setPositionForAllLinkedChildNodes();
  manager.nodes.forEach((node) => {
    node.vNode?.renderSVG();
  });

  frames.forEach((node) => {
    node.frame.bringToFront();
  });

  core.viewportCuller?.update();

  if (typeof document !== "undefined" && "fonts" in document) {
    document.fonts.ready.then(() => {
      manager.setPositionForAllLinkedChildNodes();
      manager.nodes.forEach((node) => {
        node.vNode?.renderSVG();
      });
      core.viewportCuller?.update();
    });
  }

  console.timeEnd("Перерендер всех нод страницы");
}

