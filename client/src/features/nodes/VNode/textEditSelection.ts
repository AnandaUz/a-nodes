export function setCaretFromPoint(x: number, y: number): void {
  try {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };

    let range: Range | null = null;
    if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode) {
        const maxOffset =
          pos.offsetNode.nodeType === Node.TEXT_NODE
            ? (pos.offsetNode as Text).length
            : pos.offsetNode.childNodes.length;
        const safeOffset = Math.min(Math.max(0, pos.offset), maxOffset);
        range = document.createRange();
        range.setStart(pos.offsetNode, safeOffset);
        range.collapse(true);
      }
    } else if (doc.caretRangeFromPoint) {
      range = doc.caretRangeFromPoint(x, y);
    }

    if (range) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  } catch {}
}
