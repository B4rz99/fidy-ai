import type { LayoutNode, LeafNode } from "~/dashboard/model.pure";

export const layoutLeaves = (node: Readonly<LayoutNode>): ReadonlyArray<LeafNode> =>
  node.kind === "leaf" ? [node] : node.children.flatMap((child) => layoutLeaves(child.node));
