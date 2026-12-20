// Password fields in frames of another origin but the same site. The page's own script cannot read such
// a frame (its document is closed to it), but the debugger can, so these helpers read the frame tree and
// the pierced DOM that Chromium gives. They work on plain command results and touch no page.

import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { websiteMatchesOrigin } from "./password-vault";

/** The HTTPS origin of a frame that may hold a password of `pageOrigin`: the same origin, or the same registrable domain. */
export function frameOriginAllowed(pageOrigin: string, frameOrigin: string): boolean {
  if (!frameOrigin.startsWith("https://") || !pageOrigin.startsWith("https://")) return false;
  return frameOrigin === pageOrigin || websiteMatchesOrigin({ url: pageOrigin, autofill: "anywhere" }, frameOrigin);
}

function originOfFrame(frame: DynamicRecord): string {
  const security = isString(frame.securityOrigin) ? frame.securityOrigin : "";
  if (security.startsWith("https://")) return security;
  try {
    return new URL(isString(frame.url) ? frame.url : "").origin;
  } catch {
    return "";
  }
}

/**
 * The frames of a `Page.getFrameTree` result whose origin may hold a password of `pageOrigin`, with the
 * origin of each. A frame below one that is not allowed is left out too.
 */
export function allowedFrames(pageOrigin: string, frameTree: unknown): Map<string, string> {
  const allowed = new Map<string, string>();
  const visit = (tree: unknown, root: boolean) => {
    if (!isDynamicRecord(tree) || !isDynamicRecord(tree.frame)) return;
    const id = isString(tree.frame.id) ? tree.frame.id : "";
    const origin = originOfFrame(tree.frame);
    if (!id || (!root && !frameOriginAllowed(pageOrigin, origin))) return;
    allowed.set(id, origin);
    if (Array.isArray(tree.childFrames)) for (const child of tree.childFrames) visit(child, false);
  };
  visit(isDynamicRecord(frameTree) ? frameTree.frameTree : null, true);
  return allowed;
}

export interface FramePasswordNode {
  backendNodeId: number;
  frameId: string;
}

/**
 * The password inputs inside frames of `allowed` that the pierced DOM `root` (a `DOM.getDocument` result
 * with `pierce`) holds, in document order, each with its frame. Fields of the page's own document and of
 * frames that are not allowed are left out: the page's own script covers the first, and the second are
 * never filled.
 */
export function framePasswordNodes(root: unknown, allowed: ReadonlyMap<string, string>): FramePasswordNode[] {
  const found: FramePasswordNode[] = [];
  const visit = (node: unknown, frameId: string | null, depth: number) => {
    if (!isDynamicRecord(node) || depth > 200) return;
    if (node.nodeName === "INPUT" && frameId !== null && Array.isArray(node.attributes)) {
      const attributes: unknown[] = node.attributes;
      const at = attributes.findIndex((entry, index) => index % 2 === 0 && entry === "type");
      const value = at >= 0 ? attributes[at + 1] : "";
      if (isString(value) && value.toLowerCase() === "password" && typeof node.backendNodeId === "number")
        found.push({ backendNodeId: node.backendNodeId, frameId });
    }
    const children: unknown[] = [
      ...(Array.isArray(node.children) ? node.children : []),
      ...(Array.isArray(node.shadowRoots) ? node.shadowRoots : []),
      ...(isDynamicRecord(node.templateContent) ? [node.templateContent] : []),
    ];
    for (const child of children) visit(child, frameId, depth + 1);
    if (isDynamicRecord(node.contentDocument)) {
      // The frame element names the frame it holds; the document node of a frame does not always.
      const inner = isString(node.frameId)
        ? node.frameId
        : isString(node.contentDocument.frameId)
          ? node.contentDocument.frameId
          : "";
      if (inner && allowed.has(inner)) visit(node.contentDocument, inner, depth + 1);
    }
  };
  visit(isDynamicRecord(root) ? root.root : null, null, 0);
  return found;
}
