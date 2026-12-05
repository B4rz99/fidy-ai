import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { DashboardEdit, SplitWeight, WidgetId } from "@/transport/client";
import {
  type PendingWidget,
  type PlacementLayout,
  applyDraftToLayout,
  applyDraftToTitle,
} from "@/features/dashboard/placement-preview";
import type { DashboardWidget, DashboardWidgetView } from "@/features/dashboard/presentation";

const decodeEdit = Schema.decodeUnknownSync(DashboardEdit);

const widgetId = (suffix: string): WidgetId => WidgetId.make(`f1d1a000-0000-4000-8000-${suffix}`);

const firstId = widgetId("000000000801");

const secondId = widgetId("000000000802");

const thirdId = widgetId("000000000803");

type TransactionListWidget = Extract<DashboardWidget, { readonly type: "transaction-list" }>;

const isTransactionList = (widget: DashboardWidget): widget is TransactionListWidget =>
  widget.type === "transaction-list";

const transactionList = (id: WidgetId, title?: string): TransactionListWidget => {
  const base = { id, type: "transaction-list", limit: 10 };
  const input = title === undefined ? base : { ...base, title };
  const edit = decodeEdit({ op: "add-widget", widget: input, at: "bottom" });

  if (edit.op !== "add-widget" || !isTransactionList(edit.widget)) {
    throw new Error("expected a transaction-list add-widget edit");
  }

  return edit.widget;
};

const viewOf = (widget: TransactionListWidget): DashboardWidgetView => ({
  widget,
  result: { transactions: [] },
});

const leaf = (widget: TransactionListWidget): PlacementLayout => ({
  kind: "leaf",
  widget: viewOf(widget),
});

const pendingLeaf = (widget: TransactionListWidget): PlacementLayout => ({
  kind: "leaf",
  widget: { kind: "pending-widget", widget } satisfies PendingWidget,
});

const row = (first: PlacementLayout, second: PlacementLayout): PlacementLayout => ({
  kind: "split",
  axis: "row",
  children: [
    { weight: SplitWeight.make(1), node: first },
    { weight: SplitWeight.make(1), node: second },
  ],
});

const weightedRow = ({
  first,
  second,
  firstWeight,
  secondWeight,
}: Readonly<{
  first: PlacementLayout;
  second: PlacementLayout;
  firstWeight: number;
  secondWeight: number;
}>): PlacementLayout => ({
  kind: "split",
  axis: "row",
  children: [
    { weight: SplitWeight.make(firstWeight), node: first },
    { weight: SplitWeight.make(secondWeight), node: second },
  ],
});

const column = (first: PlacementLayout, second: PlacementLayout): PlacementLayout => ({
  kind: "split",
  axis: "column",
  children: [
    { weight: SplitWeight.make(1), node: first },
    { weight: SplitWeight.make(1), node: second },
  ],
});

const apply = (layout: PlacementLayout, edits: ReadonlyArray<unknown>): PlacementLayout =>
  applyDraftToLayout({ layout, edits: edits.map((edit) => decodeEdit(edit)) });

const leafIds = (node: PlacementLayout): ReadonlyArray<string> =>
  node.kind === "leaf"
    ? [node.widget.widget.id]
    : node.children.flatMap(({ node: child }) => leafIds(child));

const weightsOf = (node: PlacementLayout): ReadonlyArray<number> =>
  node.kind === "split" ? node.children.map(({ weight }) => weight) : [];

describe("Dashboard draft application", () => {
  it("appends added widgets at the bottom inside an existing column split", () => {
    const layout = column(leaf(transactionList(firstId)), leaf(transactionList(secondId)));

    const added = apply(layout, [
      {
        op: "add-widget",
        widget: { id: thirdId, type: "transaction-list", limit: 10 },
        at: "bottom",
      },
    ]);

    expect(leafIds(added)).toEqual([firstId, secondId, thirdId]);
    expect(added.kind).toBe("split");
  });

  it("wraps a lone leaf in a column split when adding at the top", () => {
    const layout = leaf(transactionList(firstId));

    const added = apply(layout, [
      {
        op: "add-widget",
        widget: { id: secondId, type: "transaction-list", limit: 10 },
        at: "top",
      },
    ]);

    expect(leafIds(added)).toEqual([secondId, firstId]);
    expect(added).toMatchObject({ kind: "split", axis: "column" });
  });

  it("marks added widgets as pending placeholders instead of inventing results", () => {
    const layout = leaf(transactionList(firstId));

    const added = apply(layout, [
      {
        op: "add-widget",
        widget: { id: secondId, type: "transaction-list", limit: 10 },
        at: "top",
      },
    ]);

    const pending = added.kind === "split" ? added.children[0]?.node : undefined;

    expect(pending).toMatchObject({
      kind: "leaf",
      widget: { kind: "pending-widget", widget: { id: secondId } },
    });
  });

  it("collapses the parent split when a removal leaves one child", () => {
    const layout = row(leaf(transactionList(firstId)), leaf(transactionList(secondId)));

    const removed = apply(layout, [{ op: "remove-widget", widgetId: secondId }]);

    expect(removed).toMatchObject({ kind: "leaf", widget: { widget: { id: firstId } } });
  });

  it("moves a widget beside another with remove-then-insert semantics", () => {
    const layout = column(
      leaf(transactionList(firstId)),
      row(leaf(transactionList(secondId)), leaf(transactionList(thirdId)))
    );

    const moved = apply(layout, [
      {
        op: "move-widget",
        widgetId: firstId,
        at: { besideWidget: thirdId, axis: "row", side: "after" },
      },
    ]);

    expect(leafIds(moved)).toEqual([secondId, thirdId, firstId]);
    expect(moved.kind === "split" && moved.axis).toBe("row");
  });

  it("swaps two widget positions without disturbing weights", () => {
    const layout = weightedRow({
      first: leaf(transactionList(firstId)),
      second: leaf(transactionList(secondId)),
      firstWeight: 2,
      secondWeight: 3,
    });

    const swapped = apply(layout, [
      { op: "swap-widgets", widgetId: firstId, withWidgetId: secondId },
    ]);

    expect(leafIds(swapped)).toEqual([secondId, firstId]);
    expect(weightsOf(swapped)).toEqual([2, 3]);
  });

  it("resizes a region by weight, preserving the sibling pair total", () => {
    const layout = row(leaf(transactionList(firstId)), leaf(transactionList(secondId)));

    const resized = apply(layout, [
      {
        op: "resize-region",
        widgetIds: [firstId],
        size: { kind: "weight", weight: 1.5 },
      },
    ]);

    expect(weightsOf(resized)).toEqual([1.5, 0.5]);
  });

  it("clamps a resize so the adjacent sibling keeps its minimum weight", () => {
    const layout = row(leaf(transactionList(firstId)), leaf(transactionList(secondId)));

    const resized = apply(layout, [
      {
        op: "resize-region",
        widgetIds: [firstId],
        size: { kind: "weight", weight: 3 },
      },
    ]);

    expect(weightsOf(resized)).toEqual([1.999, 0.001]);
  });

  it("resizes a region by ratio across all siblings", () => {
    const layout: PlacementLayout = {
      kind: "split",
      axis: "row",
      children: [
        { weight: SplitWeight.make(1), node: leaf(transactionList(firstId)) },
        { weight: SplitWeight.make(1), node: leaf(transactionList(secondId)) },
        { weight: SplitWeight.make(1), node: leaf(transactionList(thirdId)) },
      ],
    };

    const resized = apply(layout, [
      {
        op: "resize-region",
        widgetIds: [firstId],
        size: { kind: "ratio", ratio: "one-half" },
      },
    ]);

    expect(weightsOf(resized)).toEqual([2, 1, 1]);
  });

  it("turns updated widgets into pending placeholders carrying the new configuration", () => {
    const original = transactionList(firstId, "Original");
    const layout = leaf(original);
    const replacement = { ...original, title: "Configurado" };

    const updated = apply(layout, [{ op: "update-widget", widget: replacement }]);

    expect(updated).toMatchObject({
      kind: "leaf",
      widget: { kind: "pending-widget", widget: { title: "Configurado" } },
    });
  });

  it("keeps title edits out of the layout while applying them to the draft title", () => {
    const layout = leaf(transactionList(firstId));

    const retitled = apply(layout, [{ op: "set-title", title: "Mi tablero" }]);

    expect(retitled).toEqual(layout);
    expect(
      applyDraftToTitle({
        title: "Tablero",
        edits: [decodeEdit({ op: "set-title", title: "Mi tablero" })],
      })
    ).toBe("Mi tablero");
  });

  it("applies edits in order so later edits see earlier draft state", () => {
    const layout = column(leaf(transactionList(firstId)), leaf(transactionList(secondId)));

    const sequenced = apply(layout, [
      { op: "remove-widget", widgetId: secondId },
      {
        op: "add-widget",
        widget: { id: thirdId, type: "transaction-list", limit: 10 },
        at: { besideWidget: firstId, axis: "row", side: "after" },
      },
    ]);

    expect(leafIds(sequenced)).toEqual([firstId, thirdId]);
    expect(sequenced).toMatchObject({ kind: "split", axis: "row" });
  });

  it("moves pending widgets as freely as computed ones", () => {
    const layout: PlacementLayout = column(
      pendingLeaf(transactionList(firstId)),
      leaf(transactionList(secondId))
    );

    const moved = apply(layout, [
      {
        op: "move-widget",
        widgetId: firstId,
        at: { besideWidget: secondId, axis: "row", side: "before" },
      },
    ]);

    expect(leafIds(moved)).toEqual([firstId, secondId]);
  });

  it("ignores edits that reference widgets missing from the draft", () => {
    const layout = leaf(transactionList(firstId));

    const untouched = apply(layout, [{ op: "remove-widget", widgetId: secondId }]);

    expect(untouched).toEqual(layout);
  });
});
