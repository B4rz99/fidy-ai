import {
  type ColumnDef,
  type ReactTable,
  type SortingState,
  columnVisibilityFeature,
  createSortedRowModel,
  flexRender,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/ui/components/dropdown-menu";
import { Fragment, memo, useCallback, useMemo, useRef, useState } from "react";
import type { JSX, RefCallback } from "react";
import { BigDecimal, Option } from "effect";
import { Checkbox } from "@/ui/components/checkbox";
import { Button } from "@/ui/components/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/components/table";
import { cn } from "@/ui/class-names";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import PencilIcon from "@hugeicons/core-free-icons/PencilIcon";
import { RecordToolbar } from "@/ui/components/workspace-layout";
import { ChoiceDropdown } from "@/ui/components/choice-dropdown";
import { CategoryVisual } from "@/ui/components/category-visual";
import { DirectionIndicator } from "@/ui/components/icon-indicator";
import { TransactionGap } from "@/ui/components/transactions";
import { formatMoneyWithCode } from "@/transport/money";
import type { HistoryState } from "./history";
import { useLedgerWindow } from "./ledger-window";
import type { TransactionListRow } from "./presentation";

const features = tableFeatures({
  columnVisibilityFeature,
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text },
});

type LedgerTable = ReactTable<typeof features, TransactionListRow>;

const columns: Array<ColumnDef<typeof features, TransactionListRow>> = [
  { accessorKey: "counterpartyLabel", header: "Contraparte" },
  { accessorKey: "categoryLabel", header: "Categoría" },
  { accessorKey: "transactionTypeLabel", header: "Tipo" },
  { accessorKey: "moneyText", header: "Monto", enableSorting: false },
];

type LedgerProps = Readonly<{
  locate: Option.Option<string>;
  emptyTitle: string;
  continuation: HistoryState["continuation"];
  readOnly: boolean;
  rows: ReadonlyArray<TransactionListRow>;
  selected: Option.Option<string>;
  onSelect: (id: string) => void;
  renderCategory: (row: TransactionListRow, disabled: boolean) => JSX.Element;
  disabled: boolean;
  locale: string;
  toolbar: JSX.Element;
  onEdit: () => void;
  canEdit: boolean;
  selection: Readonly<{
    summary: JSX.Element;
    active: boolean;
    ids: ReadonlyArray<string>;
    onToggle: (id: string) => void;
    onContinue: () => void;
    allSelected: boolean;
    onSelectAll: () => void;
    onClear: () => void;
  }>;
}>;

type RowSelection = Readonly<{ checked: boolean }> &
  Pick<LedgerProps["selection"], "active" | "onToggle">;

type RowActions = Pick<LedgerProps, "onSelect" | "disabled" | "renderCategory" | "canEdit">;

type CellProps = Readonly<{ row: TransactionListRow; selection: RowSelection }> &
  Pick<LedgerProps, "onSelect" | "disabled">;

const transactionAction = ({ active, checked }: RowSelection): string => {
  if (!active) return "Ver transacción";

  return `${checked ? "Deseleccionar" : "Seleccionar"} transacción`;
};

const TransactionIdentity = ({
  row,
  selected,
  onSelect,
  disabled,
  selection,
}: CellProps & Readonly<{ selected: boolean }>): JSX.Element => (
  <TableCell>
    <div className="flex min-w-0 items-center gap-3">
      {selection.active ? (
        <Checkbox
          aria-label={`Seleccionar ${row.counterpartyLabel}`}
          checked={selection.checked}
          disabled={disabled}
          onCheckedChange={() => selection.onToggle(row.id)}
        />
      ) : null}
      <button
        type="button"
        id={`transaction-${row.id}`}
        disabled={disabled}
        onClick={() => (selection.active ? selection.onToggle(row.id) : onSelect(row.id))}
        aria-pressed={selection.active ? selection.checked : undefined}
        data-transaction-slot="transaction-identity-control"
        aria-expanded={selected}
        className="flex w-full min-w-0 items-center gap-3 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <span className="sr-only">{transactionAction(selection)} </span>
        <span className="transaction-identity-icon">
          <CategoryVisual label={row.categoryLabel} bubble large={false} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words">{row.counterpartyLabel}</span>
          <span className="transaction-category-inline block break-words text-xs text-muted-foreground">
            {row.categoryLabel}
          </span>
        </span>
      </button>
    </div>
  </TableCell>
);

const TransactionTypeContent = ({
  row,
}: Readonly<{
  row: Pick<TransactionListRow, "direction" | "transactionTypeLabel">;
}>): JSX.Element => (
  <>
    <DirectionIndicator inflow={row.direction === "inflow"} />
    {row.transactionTypeLabel}
  </>
);

const TransactionClassification = ({
  row,
  onSelect,
  disabled,
  selection,
  renderCategory,
  canEdit,
}: CellProps & Pick<LedgerProps, "renderCategory" | "canEdit">): JSX.Element => (
  <>
    <TableCell className="hidden @min-[600px]/ledger:table-cell">
      {renderCategory(row, disabled || selection.active || !canEdit)}
    </TableCell>
    <TableCell className="hidden @min-[481px]/ledger:table-cell">
      <button
        type="button"
        disabled={disabled}
        onClick={() => (selection.active ? selection.onToggle(row.id) : onSelect(row.id))}
        aria-label={`${row.transactionTypeLabel}; ${transactionAction(selection)} ${row.counterpartyLabel}`}
        aria-pressed={selection.active ? selection.checked : undefined}
        className="flex w-full items-center gap-2 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <TransactionTypeContent row={row} />
      </button>
    </TableCell>
  </>
);

const useTransactionReveal = (located: boolean): RefCallback<HTMLTableRowElement> => {
  const revealed = useRef(false);

  return useCallback<RefCallback<HTMLTableRowElement>>(
    (node): void => {
      if (node === null || revealed.current || !located) return;
      node.scrollIntoView({ block: "center", behavior: "instant" });
      revealed.current = true;
    },
    [located]
  );
};

const TransactionAmountContent = ({
  row,
}: Readonly<{ row: Pick<TransactionListRow, "direction" | "moneyText"> }>): JSX.Element => (
  <>
    <span className="transaction-amount-direction inline-flex shrink-0 @min-[481px]/ledger:hidden">
      <DirectionIndicator inflow={row.direction === "inflow"} />
    </span>
    <span className="min-w-0 break-words">{row.moneyText}</span>
    <HugeiconsIcon
      icon={ArrowRight01Icon}
      size={16}
      strokeWidth={1.5}
      aria-hidden="true"
      className="shrink-0 text-muted-foreground"
    />
  </>
);

const TransactionAmount = ({ row, disabled, selection, onSelect }: CellProps): JSX.Element => (
  <TableCell className="text-right font-medium tabular-nums">
    <button
      type="button"
      disabled={disabled}
      onClick={() => (selection.active ? selection.onToggle(row.id) : onSelect(row.id))}
      aria-label={`${row.moneyText}, ${row.transactionTypeLabel}; ${transactionAction(selection)} ${row.counterpartyLabel}`}
      aria-pressed={selection.active ? selection.checked : undefined}
      className="flex w-full items-center justify-end gap-2 rounded-md py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      <TransactionAmountContent row={row} />
    </button>
  </TableCell>
);

const TransactionRow = memo(
  ({
    row,
    rowIndex,
    selected,
    located,
    selecting,
    checked,
    onToggle,
    onSelect,
    disabled,
    renderCategory,
    canEdit,
  }: RowActions &
    Readonly<{
      row: TransactionListRow;
      rowIndex: number;
      selected: boolean;
      located: boolean;
      selecting: boolean;
      checked: boolean;
      onToggle: (id: string) => void;
    }>): JSX.Element => {
    const reveal = useTransactionReveal(located);

    const cell: CellProps = {
      row,
      onSelect,
      disabled,
      selection: { active: selecting, checked, onToggle },
    };

    return (
      <TableRow
        ref={reveal}
        aria-rowindex={rowIndex}
        data-transaction-id={row.id}
        className="[clip-path:inset(0_round_var(--radius-md))]"
        data-state={selected || checked ? "selected" : "idle"}
      >
        <TransactionIdentity {...cell} selected={selected} />
        <TransactionClassification {...cell} renderCategory={renderCategory} canEdit={canEdit} />
        <TransactionAmount {...cell} />
      </TableRow>
    );
  }
);

const LedgerHeader = ({
  table,
}: Readonly<{
  table: LedgerTable;
}>): JSX.Element => (
  <TableHeader className="sr-only">
    {table.getHeaderGroups().map((group) => (
      <TableRow key={group.id}>
        {group.headers.map((header) => (
          <TableHead
            key={header.id}
            className={cn(
              header.column.id === "categoryLabel" && "hidden @min-[600px]/ledger:table-cell",
              header.column.id === "transactionTypeLabel" &&
                "hidden @min-[481px]/ledger:table-cell",
              header.column.id === "moneyText" && "text-right"
            )}
          >
            {flexRender(header.column.columnDef.header, header.getContext())}
          </TableHead>
        ))}
      </TableRow>
    ))}
  </TableHeader>
);

const dailyTotals = (
  rows: ReadonlyArray<TransactionListRow>,
  locale: string
): ReadonlyArray<string> =>
  Array.from(new Set(rows.map((row) => row.money.currency))).map((currency) =>
    formatMoneyWithCode({
      locale,
      money: {
        currency,
        amount: BigDecimal.sumAll(
          rows.flatMap((row) => {
            if (row.money.currency !== currency) return [];

            return [
              row.direction === "inflow" ? row.money.amount : BigDecimal.negate(row.money.amount),
            ];
          })
        ),
      },
    })
  );

const sortValue = (sorting: SortingState): string =>
  Option.fromNullishOr(sorting[0]).pipe(
    Option.map((sort) => `${sort.id}:${sort.desc ? "desc" : "asc"}`),
    Option.getOrElse(() => "default")
  );

const ColumnControls = ({
  table,
  disabled,
}: Readonly<{ table: LedgerTable; disabled: boolean }>): JSX.Element => (
  <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="outline" disabled={disabled} />}>
      Columnas
      <HugeiconsIcon
        icon={ArrowDown01Icon}
        strokeWidth={1.5}
        data-icon="inline-end"
        aria-hidden="true"
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {table.getAllLeafColumns().flatMap((column) => {
        if (column.id !== "categoryLabel" && column.id !== "transactionTypeLabel") return [];

        return [
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={column.getIsVisible()}
            disabled={disabled}
            closeOnClick={false}
            onCheckedChange={(checked) => column.toggleVisibility(checked)}
          >
            {column.id === "categoryLabel" ? "Categoría" : "Tipo"}
          </DropdownMenuCheckboxItem>,
        ];
      })}
    </DropdownMenuContent>
  </DropdownMenu>
);

const sortOptions = [
  { value: "default", label: "Más recientes" },
  { value: "counterpartyLabel:asc", label: "Contraparte A–Z en cada día" },
  { value: "counterpartyLabel:desc", label: "Contraparte Z–A en cada día" },
  { value: "categoryLabel:asc", label: "Categoría A–Z en cada día" },
];

const SortControl = ({
  sorting,
  onSorting,
  disabled,
}: Readonly<{
  sorting: SortingState;
  onSorting: (sorting: SortingState) => void;
  disabled: boolean;
}>): JSX.Element => (
  <ChoiceDropdown
    triggerLabel={Option.none()}
    id="transaction-sort"
    label="Ordenar transacciones"
    width="auto"
    leading={null}
    disabled={disabled}
    value={sortValue(sorting)}
    options={sortOptions}
    onChange={(value) => {
      const [id, order] = value.split(":");
      onSorting(id !== undefined && id !== "default" ? [{ id, desc: order === "desc" }] : []);
    }}
  />
);

const LedgerControls = ({
  table,
  sorting,
  onSorting,
  disabled,
  toolbar,
  onEdit,
  empty,
  selecting,
  readOnly,
}: Readonly<{
  readOnly: boolean;
  table: LedgerTable;
  sorting: SortingState;
  onSorting: (sorting: SortingState) => void;
  disabled: boolean;
  toolbar: JSX.Element;
  onEdit: () => void;
  empty: boolean;
  selecting: boolean;
}>): JSX.Element => (
  <div data-transaction-slot="transaction-ledger-topbar">
    <RecordToolbar>
      {toolbar}
      <div className="ledger-actions contents">
        <SortControl sorting={sorting} onSorting={onSorting} disabled={disabled} />
        <ColumnControls table={table} disabled={disabled} />
        {readOnly ? null : (
          <Button
            variant="outline"
            disabled={disabled || (empty && !selecting)}
            onClick={onEdit}
            aria-label={selecting ? "Cancelar selección" : "Editar varias"}
          >
            <HugeiconsIcon icon={PencilIcon} size={16} strokeWidth={1.5} aria-hidden="true" />
            {selecting ? (
              "Cancelar selección"
            ) : (
              <span className="max-[600px]:hidden">Editar varias</span>
            )}
          </Button>
        )}
      </div>
    </RecordToolbar>
  </div>
);

type LedgerRows = ReturnType<LedgerTable["getRowModel"]>["rows"];

type LedgerDay = Readonly<{
  date: string;
  label: string;
  totals: ReadonlyArray<string>;
  items: LedgerRows;
  firstRow: number;
}>;

const ledgerDays = (
  rows: ReadonlyArray<TransactionListRow>,
  sortedRows: LedgerRows,
  locale: string
): ReadonlyArray<LedgerDay> => {
  const sorted = Map.groupBy(sortedRows, (item) => item.original.occurredOnText);
  let firstRow = 0;

  return Array.from(
    Map.groupBy(rows, (row) => row.occurredOnText),
    ([date, day]) => {
      const items = sorted.get(date) ?? [];

      const group = {
        date,
        label: day[0]?.dateLabel ?? "",
        totals: dailyTotals(day, locale),
        items,
        firstRow,
      };

      firstRow += items.length;

      return group;
    }
  );
};

const DayHeading = memo(
  ({
    label,
    totals,
    rowIndex,
  }: Pick<LedgerDay, "label" | "totals"> & Readonly<{ rowIndex: number }>): JSX.Element => (
    <TableRow data-date-group="true" aria-rowindex={rowIndex}>
      <TableCell colSpan={4}>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          <span>{label}</span>
          <ul
            aria-label="Totales del día por moneda"
            className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums"
          >
            {totals.map((total) => (
              <li key={total} className="whitespace-nowrap">
                {total}
              </li>
            ))}
          </ul>
        </div>
      </TableCell>
    </TableRow>
  )
);

const LedgerColumnWidths = memo(({ rows }: Pick<LedgerProps, "rows">): JSX.Element => {
  const directions = Array.from(Map.groupBy(rows, (row) => row.direction).values());

  return (
    <TableRow aria-hidden="true" data-column-widths="true">
      <TableCell />
      <TableCell className="hidden @min-[600px]/ledger:table-cell" />
      <TableCell className="hidden @min-[481px]/ledger:table-cell">
        {directions.flatMap(([row]) =>
          row === undefined
            ? []
            : [
                <div key={row.direction} className="flex items-center gap-2">
                  <TransactionTypeContent row={row} />
                </div>,
              ]
        )}
      </TableCell>
      <TableCell className="text-right font-medium tabular-nums">
        <div className="flex items-center justify-end gap-2 whitespace-pre">
          <TransactionAmountContent
            row={{
              direction: "outflow",
              moneyText: rows.map((row) => row.moneyText).join("\n"),
            }}
          />
        </div>
      </TableCell>
    </TableRow>
  );
});

const useKeptRows = (
  selected: Option.Option<string>,
  locate: Option.Option<string>
): ReadonlySet<string> => {
  const [opened, setOpened] = useState(selected);

  if (Option.isSome(selected) && !Option.contains(opened, selected.value)) setOpened(selected);

  return new Set([
    ...Option.toArray(opened),
    ...Option.toArray(selected),
    ...Option.toArray(locate),
  ]);
};

const LedgerBody = ({
  rows,
  days,
  selected,
  locate,
  selection,
  onSelect,
  disabled,
  renderCategory,
  canEdit,
}: RowActions &
  Pick<LedgerProps, "rows" | "selected" | "locate" | "selection"> &
  Readonly<{ days: ReadonlyArray<LedgerDay> }>): JSX.Element => {
  const { attach, rowsOf } = useLedgerWindow({ days, kept: useKeptRows(selected, locate) });
  const chosen = useMemo(() => new Set(selection.ids), [selection.ids]);
  const shownDays = days.map((day) => ({ day, shown: rowsOf(day) }));

  return (
    <TableBody ref={attach}>
      {shownDays.map(({ day, shown }, order) => {
        const headingIndex = day.firstRow + order + 2;

        return (
          <Fragment key={day.date}>
            <DayHeading label={day.label} totals={day.totals} rowIndex={headingIndex} />
            {shown.rows.map(({ item: { id, original }, position, gapBefore }) => (
              <Fragment key={id}>
                <TransactionGap height={gapBefore} />
                <TransactionRow
                  row={original}
                  rowIndex={headingIndex + 1 + position}
                  selected={Option.contains(selected, id)}
                  located={Option.contains(locate, id)}
                  selecting={selection.active}
                  checked={chosen.has(id)}
                  onToggle={selection.onToggle}
                  onSelect={onSelect}
                  disabled={disabled}
                  renderCategory={renderCategory}
                  canEdit={canEdit}
                />
              </Fragment>
            ))}
            <TransactionGap height={shown.gapAfter} />
          </Fragment>
        );
      })}
      {shownDays.some(({ day, shown }) => shown.rows.length < day.items.length) ? (
        <LedgerColumnWidths rows={rows} />
      ) : null}
    </TableBody>
  );
};

const EmptyLedger = ({
  partial,
  title,
}: Readonly<{ partial: boolean; title: string }>): JSX.Element => (
  <div className="p-8">
    <h2 className="font-medium">
      {partial ? "No hay coincidencias entre las transacciones cargadas" : title}
    </h2>
    {partial ? (
      <p className="mt-2 text-sm text-muted-foreground">
        Carga más transacciones para buscar en el resto del periodo.
      </p>
    ) : null}
  </div>
);

const SelectionBar = ({
  selection,
  disabled,
}: Pick<LedgerProps, "selection" | "disabled">): JSX.Element => (
  <>
    {selection.active ? (
      <div data-transaction-slot="transaction-selection-bar">
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-2 @min-[600px]/ledger:flex-1 @min-[600px]/ledger:basis-auto">
          {selection.summary}
          <Button
            variant="outline"
            disabled={disabled || selection.allSelected}
            onClick={selection.onSelectAll}
          >
            Seleccionar todas
          </Button>
          <Button
            variant="ghost"
            disabled={disabled || selection.ids.length === 0}
            onClick={selection.onClear}
          >
            Limpiar selección
          </Button>
        </div>
        <Button
          variant="outline"
          aria-label="Editar selección de transacciones"
          disabled={disabled || selection.ids.length === 0}
          onClick={selection.onContinue}
        >
          Editar selección
        </Button>
      </div>
    ) : null}
  </>
);

const LedgerContents = ({
  rows,
  table,
  ...props
}: LedgerProps & Readonly<{ table: LedgerTable }>): JSX.Element => {
  const sortedRows = table.getRowModel().rows;
  const { locale } = props;
  const days = useMemo(() => ledgerDays(rows, sortedRows, locale), [rows, sortedRows, locale]);

  return (
    <>
      {rows.length === 0 ? (
        <>
          <EmptyLedger title={props.emptyTitle} partial={props.continuation !== "complete"} />
        </>
      ) : (
        <Table
          aria-label="Tabla de transacciones"
          aria-rowcount={props.continuation === "complete" ? 1 + days.length + rows.length : -1}
        >
          <LedgerHeader table={table} />
          <LedgerBody {...props} rows={rows} days={days} />
        </Table>
      )}
      {props.continuation === "loading" ? (
        <output className="sr-only" aria-label="Cargando transacciones" aria-busy="true">
          Cargando transacciones
        </output>
      ) : null}
    </>
  );
};

export const TransactionLedger = ({ rows, ...props }: LedgerProps): JSX.Element => {
  const [visibility, setVisibility] = useState({});
  const [sorting, onSortingChange] = useState<SortingState>([]);
  const data = useMemo(() => Array.from(rows), [rows]);

  const table = useTable({
    features,
    data,
    columns,
    state: { sorting, columnVisibility: visibility },
    onColumnVisibilityChange: setVisibility,
    onSortingChange,
    getRowId: (row) => row.id,
  });

  return (
    <>
      <LedgerControls
        table={table}
        sorting={sorting}
        onSorting={onSortingChange}
        disabled={props.disabled}
        toolbar={props.toolbar}
        onEdit={props.onEdit}
        empty={rows.length === 0 || !props.canEdit}
        selecting={props.selection.active}
        readOnly={props.readOnly}
      />
      <section
        aria-label={props.readOnly ? "Transacciones guardadas" : "Transacciones del mes"}
        className="transaction-ledger min-w-0"
        data-category-visible={table.getColumn("categoryLabel")?.getIsVisible()}
        data-type-visible={table.getColumn("transactionTypeLabel")?.getIsVisible()}
      >
        <SelectionBar selection={props.selection} disabled={props.disabled} />
        <LedgerContents {...props} rows={rows} table={table} />
      </section>
    </>
  );
};
