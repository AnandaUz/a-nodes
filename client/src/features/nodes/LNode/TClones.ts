import { LNode } from "./LNode";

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
    return this._sourceNode || (this.nodes.size > 0 ? this.owner : undefined);
  }
  set sourceNode(node: LNode | undefined) {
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
    if (mainNode._id) {
      this.sourceNodeId = mainNode._id;
    }
  }
}
