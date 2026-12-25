import {
  type PageContexts,
  type SourceContext,
  sourceExcerpt,
  sourceReference,
} from "./source-context";
import { useId } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Image01Icon from "@hugeicons/core-free-icons/Image01Icon";
import Mail01Icon from "@hugeicons/core-free-icons/Mail01Icon";
import { Badge } from "@/ui/components/badge";
import { reviewHasExpired, useReviewExpired } from "./expiry";
import { Option } from "effect";
import type { JSX } from "react";
import { Button } from "@/ui/components/button";
import { Checkbox } from "@/ui/components/checkbox";
import { type Item, type Workspace, deadline, sources, statuses } from "./model";
import type { Filter } from "./view-navigation";
import { reviewAmount, reviewExpiry, reviewTitle } from "./presentation";

const pageSize = 50;

export type InboxProps = Readonly<{
  contexts: PageContexts;
  contextLoading: boolean;
  unfilteredItems: ReadonlyArray<Item>;
  view: Workspace;
  filter: Filter;
  selected: Option.Option<Item["id"]>;
  checked: ReadonlyArray<Item["id"]>;
  choose: (item: Item, button: HTMLButtonElement) => void;
  toggle: (item: Item) => void;
  page: number;
  pageLength: number;
  move: (offset: number) => void;
}>;

export const Inbox = (props: InboxProps): JSX.Element => (
  <aside data-review="inbox" aria-label="Bandeja de revisión">
    <div data-review="inbox-head">
      <h2>
        {props.filter === "pending"
          ? "Vencen primero"
          : "Por fecha límite, las más antiguas primero"}
      </h2>
      <span>
        {props.view.items.length} de {props.view.total}{" "}
        {props.view.total === 1 ? "elemento" : "elementos"}
      </span>
    </div>
    <div data-review="inbox-rows">
      {props.view.items.map((item) => (
        <ReviewRow key={item.id} item={item} props={props} />
      ))}
    </div>
    <ReviewPagination
      page={props.page}
      pageLength={props.pageLength}
      total={props.view.total}
      move={props.move}
    />
  </aside>
);

export const ReviewPagination = (
  props: Readonly<{
    page: number;
    pageLength: number;
    total: number;
    move: (offset: number) => void;
  }>
): JSX.Element => (
  <div data-review="pager">
    <Button
      variant="outline"
      size="sm"
      disabled={props.page === 0}
      onClick={() => props.move(Math.max(0, props.page - pageSize))}
    >
      Anterior
    </Button>
    <Button
      variant="outline"
      size="sm"
      disabled={props.page + props.pageLength >= props.total}
      onClick={() => props.move(props.page + pageSize)}
    >
      Siguiente
    </Button>
  </div>
);

const ReviewRow = ({ item, props }: Readonly<{ item: Item; props: InboxProps }>): JSX.Element => {
  const expired = useReviewExpired(item);
  const description = useId();
  const context = Option.fromUndefinedOr(props.contexts.get(item.id));

  const position =
    props.page + props.unfilteredItems.findIndex((entry) => entry.id === item.id) + 1;

  const reference = sourceReference({ item, context, position });
  const excerpt = sourceExcerpt({ item, context });

  const evidenceLabel = contextState({
    itemExpired: expired,
    originalExpired: originalContextExpired(item, context),
    loading: props.contextLoading,
  });

  const actionable = ["pending", "skipped"].includes(item.status);

  return (
    <div data-review="inbox-row" data-active={Option.contains(props.selected, item.id)}>
      <div data-review="row-check">
        <Checkbox
          aria-label={`Seleccionar ${sources[item.source]} ${reference}`}
          aria-describedby={description}
          checked={props.checked.includes(item.id)}
          disabled={expired || !actionable}
          onCheckedChange={() => props.toggle(item)}
        />
      </div>
      <button
        type="button"
        aria-label={`Abrir ${sources[item.source]} ${reference}`}
        aria-describedby={description}
        data-review="row-content"
        onClick={(event) => props.choose(item, event.currentTarget)}
        aria-current={Option.contains(props.selected, item.id) ? "true" : undefined}
      >
        <span className="grid min-w-0 gap-2">
          <span data-review="row-source">
            <HugeiconsIcon
              icon={{ statement: File01Icon, media: Image01Icon, email: Mail01Icon }[item.source]}
              aria-hidden="true"
            />
            {sources[item.source]} · {reference}
            {item.status === "pending" ? "" : ` · ${statuses[item.status]}`}
          </span>
          <span data-review="row-title">{reviewTitle(item)}</span>
          {expired ? null : <span data-review="row-amount">{reviewAmount(item)}</span>}
          <RowContext
            description={description}
            position={position}
            item={item}
            excerpt={excerpt}
            evidenceLabel={evidenceLabel}
          />
          <Badge variant="secondary" data-review="deadline" title={deadline(item)}>
            {reviewExpiry(item)}
          </Badge>
        </span>
      </button>
    </div>
  );
};

const originalContextExpired = (item: Item, context: Option.Option<SourceContext>): boolean =>
  reviewHasExpired(item) ||
  Option.exists(context, (entry) => reviewHasExpired({ ...item, expiresAt: entry.expiresAt }));

const contextState = ({
  itemExpired,
  originalExpired,
  loading,
}: Readonly<{
  itemExpired: boolean;
  originalExpired: boolean;
  loading: boolean;
}>): Option.Option<string> => {
  if (itemExpired) return Option.none();

  if (originalExpired) return Option.some("Original vencido");

  return loading ? Option.some("Cargando contexto…") : Option.none();
};

const RowContext = ({
  description,
  position,
  item,
  excerpt,
  evidenceLabel,
}: Readonly<{
  description: string;
  position: number;
  item: Item;
  excerpt: Option.Option<string>;
  evidenceLabel: Option.Option<string>;
}>): JSX.Element => (
  <span id={description} data-review="row-context">
    <span className="sr-only">
      Elemento {position}. {reviewTitle(item)}.{" "}
    </span>
    {Option.match(excerpt, {
      onNone: () =>
        Option.match(evidenceLabel, {
          onNone: () => null,
          onSome: (label) => <span data-review="context-state">{label}</span>,
        }),
      onSome: (text) => (
        <>
          <span data-review="context-state">Original sin confirmar: </span>
          <span data-review="context-excerpt">{text}</span>
        </>
      ),
    })}
  </span>
);
