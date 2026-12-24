import { BigInt as EffectBigInt, Option } from "effect";
import {
  type DashboardEdit,
  type LayoutNodeFor,
  SplitWeight,
  maximumSplitWeight,
  minimumSplitWeight,
} from "@/transport/client";
import type { DashboardWidget, DashboardWidgetView } from "./presentation";

export type PendingWidget = Readonly<{ kind: "pending-widget"; widget: DashboardWidget }>;

export type PlacementLayout = LayoutNodeFor<DashboardWidgetView | PendingWidget>;

type Leaf = Extract<PlacementLayout, { kind: "leaf" }>;

type Split = Extract<PlacementLayout, { kind: "split" }>;

type Child = Split["children"][number];

const weightPrecision = 1000;

const integerWeight = (weight: number): bigint => BigInt(Math.round(weight * weightPrecision));

const flattenSplit = (split: Split): Split => {
  const denominated = split.children.map((child) => ({
    child,
    denominator:
      child.node.kind === "split"
        ? child.node.children.reduce((sum, nested) => sum + integerWeight(nested.weight), 0n)
        : 1n,
  }));

  const common = denominated.reduce((product, { denominator }) => product * denominator, 1n);

  const expanded = denominated.flatMap(({ child, denominator }) =>
    child.node.kind === "split" && child.node.axis === split.axis
      ? child.node.children.map((nested) => ({
          node: nested.node,
          weight:
            integerWeight(child.weight) * integerWeight(nested.weight) * (common / denominator),
        }))
      : [{ node: child.node, weight: integerWeight(child.weight) * common }]
  );

  const divisor = expanded.reduce((gcd, child) => EffectBigInt.gcd(gcd, child.weight), 0n);

  if (expanded.some(({ weight }) => weight / divisor > 1000n)) return split;
  const [first, second, ...rest] = expanded;

  if (first === undefined || second === undefined) return split;

  const child = (value: typeof first): Child => ({
    node: value.node,
    weight: SplitWeight.make(Number(value.weight / divisor)),
  });

  return { ...split, children: [child(first), child(second), ...rest.map(child)] };
};

const find = (node: PlacementLayout, id: string): Option.Option<Leaf> => {
  if (node.kind === "leaf") return node.widget.widget.id === id ? Option.some(node) : Option.none();

  return Option.fromUndefinedOr(
    node.children.flatMap(({ node: child }) => Option.toArray(find(child, id)))[0]
  );
};

const map = (
  node: PlacementLayout,
  change: (leaf: Leaf) => PlacementLayout,
  flatten = false
): PlacementLayout => {
  if (node.kind === "leaf") return change(node);
  const child = (value: Child): Child => ({ ...value, node: map(value.node, change, flatten) });
  const [first, second, ...rest] = node.children;
  const split: Split = { ...node, children: [child(first), child(second), ...rest.map(child)] };

  return flatten ? flattenSplit(split) : split;
};

const remove = (node: PlacementLayout, id: string): Option.Option<PlacementLayout> => {
  if (node.kind === "leaf") return node.widget.widget.id === id ? Option.none() : Option.some(node);

  const children = node.children.flatMap((child) =>
    remove(child.node, id).pipe(
      Option.map((remaining) => ({ ...child, node: remaining })),
      Option.toArray
    )
  );

  const [first, second, ...rest] = children;

  if (first === undefined) return Option.none();

  return Option.some(
    second === undefined
      ? first.node
      : flattenSplit({ ...node, children: [first, second, ...rest] })
  );
};

const beside = (
  previous: PlacementLayout,
  added: Leaf,
  placement: Readonly<{ axis: Split["axis"]; before: boolean }>
): Split => {
  const oldChild = { weight: SplitWeight.make(1), node: previous };
  const newChild = { weight: SplitWeight.make(1), node: added };

  return {
    kind: "split",
    axis: placement.axis,
    children: placement.before ? [newChild, oldChild] : [oldChild, newChild],
  };
};

const insert = (
  layout: PlacementLayout,
  added: Leaf,
  at: Extract<DashboardEdit, { op: "add-widget" }>["at"]
): PlacementLayout => {
  if (at === "top" || at === "bottom") {
    if (layout.kind === "split" && layout.axis === "column") {
      const child = { weight: SplitWeight.make(1), node: added };

      return {
        ...layout,
        children: at === "top" ? [child, ...layout.children] : [...layout.children, child],
      };
    }

    return beside(layout, added, { axis: "column", before: at === "top" });
  }

  return map(
    layout,
    (leaf) =>
      leaf.widget.widget.id === at.besideWidget
        ? beside(leaf, added, { axis: at.axis, before: at.side === "before" })
        : leaf,
    true
  );
};

const projectSwap = (
  layout: PlacementLayout,
  edit: Extract<DashboardEdit, { op: "swap-widgets" }>
): PlacementLayout => {
  const first = find(layout, edit.widgetId);
  const second = find(layout, edit.withWidgetId);

  if (Option.isNone(first) || Option.isNone(second)) return layout;

  return map(layout, (leaf) => {
    if (leaf.widget.widget.id === edit.widgetId) return second.value;

    return leaf.widget.widget.id === edit.withWidgetId ? first.value : leaf;
  });
};

const projectMove = (
  layout: PlacementLayout,
  edit: Extract<DashboardEdit, { op: "move-widget" }>
): PlacementLayout => {
  const source = find(layout, edit.widgetId);
  const remaining = remove(layout, edit.widgetId);

  return Option.isSome(source) && Option.isSome(remaining)
    ? insert(remaining.value, source.value, edit.at)
    : layout;
};

const ratioParts = {
  "one-quarter": { numerator: 1, denominator: 4 },
  "one-third": { numerator: 1, denominator: 3 },
  "one-half": { numerator: 1, denominator: 2 },
  "two-thirds": { numerator: 2, denominator: 3 },
  "three-quarters": { numerator: 3, denominator: 4 },
} as const;

const leafWidgetIds = (node: PlacementLayout): ReadonlyArray<string> => {
  if (node.kind === "leaf") return [node.widget.widget.id];

  return node.children.flatMap(({ node: child }) => leafWidgetIds(child));
};

const regionMatches = (node: PlacementLayout, widgetIds: ReadonlyArray<string>): boolean => {
  const ids = leafWidgetIds(node);

  return ids.length === widgetIds.length && ids.every((id, index) => id === widgetIds[index]);
};

const withChildren = (
  children: Split["children"],
  adjust: (child: Child, index: number) => Child
): Split["children"] => {
  const next = children.map((child, index) => adjust(child, index));
  const [first, second, ...rest] = next;

  if (first === undefined || second === undefined) return children;

  return [first, second, ...rest];
};

const resizeWeighted = (
  children: Split["children"],
  resizedIndex: number,
  weight: number
): Split["children"] => {
  const adjacentIndex = resizedIndex < children.length - 1 ? resizedIndex + 1 : resizedIndex - 1;
  const resized = children[resizedIndex];
  const adjacent = children[adjacentIndex];

  if (resized === undefined || adjacent === undefined) return children;

  const pairWeight = resized.weight + adjacent.weight;

  const resizedWeight = SplitWeight.make(
    Math.round(
      Math.min(
        maximumSplitWeight,
        pairWeight - minimumSplitWeight,
        Math.max(minimumSplitWeight, pairWeight - maximumSplitWeight, weight)
      ) * weightPrecision
    ) / weightPrecision
  );

  const adjacentWeight = SplitWeight.make(
    Math.round((pairWeight - resizedWeight) * weightPrecision) / weightPrecision
  );

  return withChildren(children, (child, index) => {
    if (index === resizedIndex) return { ...child, weight: resizedWeight };

    if (index === adjacentIndex) return { ...child, weight: adjacentWeight };

    return child;
  });
};

const resizeRatio = (
  children: Split["children"],
  resizedIndex: number,
  ratio: keyof typeof ratioParts
): Split["children"] => {
  const parts = ratioParts[ratio];
  const siblingCount = children.length - 1;
  const targetWeight = SplitWeight.make(parts.numerator * siblingCount);
  const siblingWeight = SplitWeight.make(parts.denominator - parts.numerator);

  return withChildren(children, (child, index) =>
    index === resizedIndex
      ? { ...child, weight: targetWeight }
      : { ...child, weight: siblingWeight }
  );
};

const resizeChildren = (
  children: Split["children"],
  resizedIndex: number,
  size: Extract<DashboardEdit, { readonly op: "resize-region" }>["size"]
): Split["children"] =>
  size.kind === "weight"
    ? resizeWeighted(children, resizedIndex, size.weight)
    : resizeRatio(children, resizedIndex, size.ratio);

const resizeRegion = (
  node: PlacementLayout,
  edit: Extract<DashboardEdit, { readonly op: "resize-region" }>
): Option.Option<PlacementLayout> => {
  if (node.kind === "leaf") return Option.none();

  for (const [index, child] of node.children.entries()) {
    if (regionMatches(child.node, edit.widgetIds)) {
      return Option.some({
        ...node,
        children: resizeChildren(node.children, index, edit.size),
      });
    }

    const replacement = resizeRegion(child.node, edit);

    if (Option.isSome(replacement)) {
      return Option.some({
        ...node,
        children: withChildren(node.children, (current, childIndex) =>
          childIndex === index ? { ...current, node: replacement.value } : current
        ),
      });
    }
  }

  return Option.none();
};

const replaceWidget = (layout: PlacementLayout, widget: DashboardWidget): PlacementLayout =>
  map(layout, (leaf) =>
    leaf.widget.widget.id === widget.id
      ? { kind: "leaf", widget: { kind: "pending-widget", widget } }
      : leaf
  );

export const applyDashboardEditToLayout = ({
  layout,
  edit,
}: Readonly<{ layout: PlacementLayout; edit: DashboardEdit }>): PlacementLayout => {
  switch (edit.op) {
    case "swap-widgets":
      return projectSwap(layout, edit);
    case "move-widget":
      return projectMove(layout, edit);
    case "add-widget":
      return insert(
        layout,
        { kind: "leaf", widget: { kind: "pending-widget", widget: edit.widget } },
        edit.at
      );
    case "remove-widget":
      return Option.getOrElse(remove(layout, edit.widgetId), () => layout);
    case "resize-region":
      return Option.getOrElse(resizeRegion(layout, edit), () => layout);
    case "update-widget":
      return replaceWidget(layout, edit.widget);
    case "set-title":
      return layout;
  }
};

export const applyDraftToLayout = ({
  layout,
  edits,
}: Readonly<{
  layout: PlacementLayout;
  edits: ReadonlyArray<DashboardEdit>;
}>): PlacementLayout =>
  edits.reduce((current, edit) => applyDashboardEditToLayout({ layout: current, edit }), layout);

export const applyDraftToTitle = ({
  title,
  edits,
}: Readonly<{ title: string; edits: ReadonlyArray<DashboardEdit> }>): string =>
  edits.reduce((current, edit) => (edit.op === "set-title" ? edit.title : current), title);
