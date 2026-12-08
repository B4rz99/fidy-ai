import type { LayoutNode, LeafNode } from "~/core/dashboard/contract";

export const layoutLeaves = (node: Readonly<LayoutNode>): ReadonlyArray<LeafNode> =>
  node.kind === "leaf" ? [node] : node.children.flatMap((child) => layoutLeaves(child.node));

export const mapLayoutLeaves =
  (map: (leaf: Readonly<LeafNode>) => LeafNode) =>
  (node: Readonly<LayoutNode>): LayoutNode => {
    if (node.kind === "leaf") return map(node);

    const [first, second, ...rest] = node.children;

    const mapChild = <Child extends (typeof node.children)[number]>(child: Child): Child => ({
      ...child,
      node: mapLayoutLeaves(map)(child.node),
    });

    return { ...node, children: [mapChild(first), mapChild(second), ...rest.map(mapChild)] };
  };
