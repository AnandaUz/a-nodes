import { LNode } from "./LNode";
import { core } from "@/features/core/core";
import { NODE_TYPES } from "@/features/nodes/node-registry";

export default class TClones {
  owner: LNode;

  /** нода родитель */
  protected _mainNode!: LNode;
  mainNodeLID = 0;
  sourceNodeId?: string;
  protected _sourceNode: LNode | undefined;

  nodes = new Set<LNode>();

  constructor(owner: LNode) {
    this.owner = owner;
  }
  removeAllClones() {
    this.nodes.clear();
  }
  get sourceNode(): LNode | undefined {
    if (this.owner.isLockedInOutFrame) return undefined;
    if (this._sourceNode) return this._sourceNode;
    if (this.owner.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
      if (this.sourceNodeId && typeof core !== "undefined" && core.nodeManager) {
        const found = core.nodeManager.getNodeById(this.sourceNodeId);
        if (found && found !== this.owner) {
          this._sourceNode = found;
          return found;
        }
      }
      return undefined;
    }
    return this.nodes.size > 0 ? this.owner : undefined;
  }
  set sourceNode(node: LNode | undefined) {
    if (this.owner.isLockedInOutFrame || node === this.owner) return;
    this._sourceNode = node;
    if (node?._id) {
      this.sourceNodeId = node._id;
    }
  }
  doForAll(fn: (node: LNode) => void) {
    const src = this.sourceNode;
    if (!src) return;
    if (src.clones.nodes.size === 0) return;

    const allNodes = new Set<LNode>();

    const refFunc = (cl: LNode) => {
      if (allNodes.has(cl)) return;
      allNodes.add(cl);

      cl.clones.nodes.forEach((node: LNode) => {
        refFunc(node);
      });
    };

    refFunc(src);

    allNodes.forEach((node) => {
      fn(node);
    });
  }
  get mainNode(): LNode {
    return this._mainNode;
  }
  set mainNode(mainNode: LNode) {
    this._mainNode = mainNode;
    this.mainNodeLID = mainNode.lID || 0;
    if (mainNode._id && !this.sourceNodeId) {
      this.sourceNodeId = mainNode._id;
    }
  }
}
