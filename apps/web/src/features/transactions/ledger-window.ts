import { useAtomValue } from "@effect/atom-react";
import { Array, Equal, Option } from "effect";
import { Atom } from "effect/reactivity";
import { type RefCallback, startTransition, useRef, useState } from "react";
import { flushSync } from "react-dom";

const overscanPixels = 1000;

const minimumRowPixels = 72;

const rowStep = 10;

type WindowDay = Readonly<{ firstRow: number; items: ReadonlyArray<Readonly<{ id: string }>> }>;

type RowHeights = Readonly<{ typical: number; rows: Map<string, number> }>;

const measuredRowHeights = Atom.make(() => new Map<number, RowHeights>()).pipe(Atom.keepAlive);

type LedgerView = Readonly<{
  first: number;
  last: number;
  focused: ReadonlyArray<string>;
  width: number;
  typicalRow: number;
}>;

type ReadingPosition = Readonly<{
  days: ReadonlyArray<WindowDay>;
  row: HTMLElement;
  offset: number;
}>;

const noReadingPosition = Option.none<ReadingPosition>();

const rowSelector = "tr[data-transaction-id]";

const documentOffset = (element: Element): number =>
  element.getBoundingClientRect().top + window.scrollY;

const onScreen = (element: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect();

  return bottom > 0 && top < window.innerHeight;
};

const measureRows = (
  body: HTMLElement,
  heights: Map<number, RowHeights>
): Pick<LedgerView, "width" | "typicalRow"> & Readonly<{ rows: Map<string, number> }> => {
  const width = window.innerWidth;

  const measured = Array.fromIterable(body.querySelectorAll<HTMLElement>(rowSelector)).map(
    (row) => [row.dataset.transactionId ?? "", row.getBoundingClientRect().height] as const
  );

  const { typical, rows } = heights.get(width) ?? {
    typical: measured.reduce((sum, [, height]) => sum + height, 0) / Math.max(1, measured.length),
    rows: new Map<string, number>(),
  };

  for (const [id, height] of measured) rows.set(id, height);
  heights.set(width, { typical, rows });

  return { width, typicalRow: typical, rows };
};

const nearRows = (
  body: HTMLElement,
  days: ReadonlyArray<WindowDay>,
  heightOf: (id: string) => number
): Pick<LedgerView, "first" | "last"> => {
  const headings = body.querySelectorAll("[data-date-group]");
  const start = -overscanPixels;
  const end = window.innerHeight + overscanPixels;
  let first = Infinity;
  let last = -1;

  days.forEach(({ items, firstRow }, day) => {
    let top = headings[day]?.nextElementSibling?.getBoundingClientRect().top ?? Infinity;

    for (const [position, { id }] of items.entries()) {
      if (top > end) break;
      const bottom = top + heightOf(id);

      if (bottom >= start) {
        first = Math.min(first, firstRow + position);
        last = firstRow + position;
      }

      top = bottom;
    }
  });

  return {
    first: Math.floor(first / rowStep) * rowStep,
    last: Math.ceil((last + 1) / rowStep) * rowStep - 1,
  };
};

const focusedRows = (body: HTMLElement, days: ReadonlyArray<WindowDay>): ReadonlyArray<string> => {
  const focused = Option.fromNullishOr(document.activeElement).pipe(
    Option.filter((element) => body.contains(element)),
    Option.flatMapNullishOr((element) => element.closest<HTMLElement>(rowSelector)),
    Option.flatMapNullishOr((row) => row.dataset.transactionId)
  );

  if (Option.isNone(focused)) return [];
  const ids = days.flatMap(({ items }) => items.map(({ id }) => id));
  const position = ids.indexOf(focused.value);

  return ids.slice(Math.max(0, position - 1), position + 2);
};

type LedgerFrame = Readonly<{
  body: HTMLElement;
  days: ReadonlyArray<WindowDay>;
  view: LedgerView;
  heights: Map<number, RowHeights>;
}>;

const viewAround = ({ body, days, heights }: LedgerFrame): LedgerView => {
  const { rows, width, typicalRow } = measureRows(body, heights);

  return {
    ...nearRows(body, days, (id) => rows.get(id) ?? typicalRow),
    focused: focusedRows(body, days),
    width,
    typicalRow,
  };
};

const browserKeepsPosition = (): boolean => CSS.supports("overflow-anchor", "none");

const readingPosition = ({ body, days }: LedgerFrame): Option.Option<ReadingPosition> =>
  browserKeepsPosition()
    ? Option.none()
    : Option.map(
        Array.findFirst(
          body.querySelectorAll<HTMLElement>(`${rowSelector}, [data-date-group]`),
          onScreen
        ),
        (row) => ({ days, row, offset: documentOffset(row) })
      );

const keepReadingPosition = (
  { days }: LedgerFrame,
  { days: read, row, offset }: ReadingPosition
): void => {
  const moved = row.isConnected && read === days ? documentOffset(row) - offset : 0;

  if (moved !== 0) window.scrollBy({ top: moved, behavior: "instant" });
};

const followLedger = (
  frame: LedgerFrame,
  show: (view: LedgerView, position: Option.Option<ReadingPosition>) => void
): (() => void) => {
  const { body, view } = frame;
  const laidOut = body.getClientRects().length > 0;
  const next = laidOut && view.last !== Infinity ? viewAround(frame) : view;

  if (!Equal.equals(view, next)) {
    const unfinished = Array.fromIterable(
      body.querySelectorAll('[data-transaction-slot="transaction-gap"]')
    ).some(onScreen);

    const extend = (): void => show(next, readingPosition(frame));

    if (unfinished) extend();
    else startTransition(extend);
  }

  const follow = (): void => {
    if (body.getClientRects().length === 0) return;
    const moved = viewAround(frame);

    if (!Equal.equals(view, moved)) flushSync(() => show(moved, readingPosition(frame)));
  };

  const showEverything = (): void =>
    flushSync(() => show({ ...view, first: 0, last: Infinity }, Option.none()));

  window.addEventListener("scroll", follow, { passive: true });
  window.addEventListener("resize", follow);
  window.addEventListener("beforeprint", showEverything);
  window.addEventListener("afterprint", follow);

  return (): void => {
    window.removeEventListener("scroll", follow);
    window.removeEventListener("resize", follow);
    window.removeEventListener("beforeprint", showEverything);
    window.removeEventListener("afterprint", follow);
  };
};

type WindowedRows<Row> = Readonly<{
  rows: ReadonlyArray<Readonly<{ item: Row; position: number; gapBefore: number }>>;
  gapAfter: number;
}>;

const windowedRows = <Row extends Readonly<{ id: string }>>(
  items: ReadonlyArray<Row>,
  mounted: (id: string, position: number) => boolean,
  heightOf: (id: string) => number
): WindowedRows<Row> => {
  let gap = 0;

  const rows = items.flatMap((item, position) => {
    if (!mounted(item.id, position)) {
      gap += heightOf(item.id);

      return [];
    }

    const gapBefore = gap;
    gap = 0;

    return [{ item, position, gapBefore }];
  });

  return { rows, gapAfter: gap };
};

type LedgerWindow = Readonly<{
  attach: RefCallback<HTMLTableSectionElement>;
  rowsOf: <Row extends Readonly<{ id: string }>>(
    day: Readonly<{ firstRow: number; items: ReadonlyArray<Row> }>
  ) => WindowedRows<Row>;
}>;

export const useLedgerWindow = ({
  days,
  kept,
}: Readonly<{ days: ReadonlyArray<WindowDay>; kept: ReadonlySet<string> }>): LedgerWindow => {
  const heights = useAtomValue(measuredRowHeights);
  const reading = useRef(noReadingPosition);
  const lastRow = days.reduce((count, { items }) => count + items.length, 0) - 1;

  const [view, setView] = useState<LedgerView>(() => ({
    first: 0,
    last: Math.ceil(window.innerHeight / minimumRowPixels) - 1,
    focused: [],
    width: window.innerWidth,
    typicalRow: heights.get(window.innerWidth)?.typical ?? minimumRowPixels,
  }));

  const measured = heights.get(view.width)?.rows;

  const mounted = (id: string, row: number): boolean =>
    row === 0 ||
    row === lastRow ||
    (row >= view.first && row <= view.last) ||
    kept.has(id) ||
    view.focused.includes(id);

  return {
    attach: (body): ReturnType<LedgerWindow["attach"]> => {
      if (body === null) return;
      const frame = { body, days, view, heights };
      Option.map(reading.current, (position) => keepReadingPosition(frame, position));
      reading.current = noReadingPosition;

      return followLedger(frame, (next, position) => {
        reading.current = position;
        setView(next);
      });
    },
    rowsOf: <Row extends Readonly<{ id: string }>>({
      firstRow,
      items,
    }: Readonly<{ firstRow: number; items: ReadonlyArray<Row> }>): WindowedRows<Row> =>
      windowedRows(
        items,
        (id, position) => mounted(id, firstRow + position),
        (id) => measured?.get(id) ?? view.typicalRow
      ),
  };
};
