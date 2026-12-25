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
import { Fragment, memo, useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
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
import { formatMoneyWithCode } from "@/transport/money";
import type { HistoryState } from "./history";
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
        <DirectionIndicator inflow={row.direction === "inflow"} />
        {row.transactionTypeLabel}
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
    </button>
  </TableCell>
);

const TransactionRow = memo(
  ({
    row,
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

const fallbackInitialRows = 32;

const estimatedRowHeightPixels = 72;

type LedgerRows = ReturnType<LedgerTable["getRowModel"]>["rows"];

type InitialViewportRows = Readonly<{
  visible: LedgerRows;
  measure: RefCallback<HTMLTableSectionElement>;
}>;

const useInitialViewportRows = (sortedRows: LedgerRows): InitialViewportRows => {
  const [initial] = useState(() => ({
    all: sortedRows,
    visible: sortedRows.slice(
      0,
      typeof window === "undefined"
        ? fallbackInitialRows
        : Math.ceil(window.innerHeight / estimatedRowHeightPixels)
    ),
  }));

  const [count, setCount] = useState(initial.visible.length);
  const deferred = useDeferredValue(sortedRows, initial.visible);
  const preparing = sortedRows === initial.all && deferred === initial.visible;

  const measure = useCallback<RefCallback<HTMLTableSectionElement>>(
    (node): void => {
      if (
        node === null ||
        !preparing ||
        count >= sortedRows.length ||
        node.getClientRects().length === 0
      ) {
        return;
      }

      const shortfall = window.innerHeight - node.getBoundingClientRect().bottom;

      if (shortfall <= 0) return;

      const heights = [...node.querySelectorAll<HTMLElement>("tr[data-state]")].flatMap((row) => {
        const height = row.getBoundingClientRect().height;

        return height > 0 ? [height] : [];
      });

      if (heights.length === 0) return;
      setCount(Math.min(sortedRows.length, count + Math.ceil(shortfall / Math.min(...heights))));
    },
    [preparing, count, sortedRows.length]
  );

  return { visible: preparing ? sortedRows.slice(0, count) : sortedRows, measure };
};

type DayGroup = Readonly<{
  date: string;
  label: string;
  totals: ReadonlyArray<string>;
  items: LedgerRows;
}>;

const dayGroups = (
  rows: ReadonlyArray<TransactionListRow>,
  visible: LedgerRows,
  locale: string
): ReadonlyArray<DayGroup> => {
  const shown = Map.groupBy(visible, (item) => item.original.occurredOnText);

  return Array.from(Map.groupBy(rows, (row) => row.occurredOnText)).flatMap(([date, day]) => {
    const items = shown.get(date) ?? [];
    const [first] = items;

    return first === undefined
      ? []
      : [{ date, label: first.original.dateLabel, totals: dailyTotals(day, locale), items }];
  });
};

const DayHeading = ({ label, totals }: Pick<DayGroup, "label" | "totals">): JSX.Element => (
  <TableRow data-date-group="true">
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
);

const LedgerBody = ({
  rows,
  sortedRows,
  locale,
  selected,
  locate,
  selection,
  onSelect,
  disabled,
  renderCategory,
  canEdit,
}: RowActions &
  Pick<LedgerProps, "rows" | "locale" | "selected" | "locate" | "selection"> &
  Readonly<{ sortedRows: LedgerRows }>): JSX.Element => {
  const { visible, measure } = useInitialViewportRows(sortedRows);
  const groups = useMemo(() => dayGroups(rows, visible, locale), [rows, visible, locale]);
  const chosen = useMemo(() => new Set(selection.ids), [selection.ids]);

  return (
    <TableBody ref={measure}>
      {groups.map((group) => (
        <Fragment key={group.date}>
          <DayHeading label={group.label} totals={group.totals} />
          {group.items.map(({ id, original }) => (
            <TransactionRow
              key={id}
              row={original}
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
          ))}
        </Fragment>
      ))}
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

  return (
    <>
      {rows.length === 0 ? (
        <>
          <EmptyLedger title={props.emptyTitle} partial={props.continuation !== "complete"} />
        </>
      ) : (
        <Table aria-label="Tabla de transacciones">
          <LedgerHeader table={table} />
          <LedgerBody {...props} rows={rows} sortedRows={sortedRows} />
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
