import { PendingRead } from "@/ui/components/pending-read";

import { reviewItemQuery } from "./query";
import { workspaceCategoriesQuery } from "@/transport/workspace-query";
import { ReviewDraftFooter, ReviewNotice } from "@/ui/components/review-workspace";
import { useReviewExpired } from "./expiry";
import type { ReviewDecisions, ReviewEditorState, ReviewWorkspaceQuery } from "./decisions";
import type { CanonicalSuccess } from "@/transport/client";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link, useRouter } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { HugeiconsIcon } from "@hugeicons/react";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Image01Icon from "@hugeicons/core-free-icons/Image01Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import Mail01Icon from "@hugeicons/core-free-icons/Mail01Icon";
import PauseCircleIcon from "@hugeicons/core-free-icons/PauseCircleIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { Badge } from "@/ui/components/badge";
import { reviewExpiry, reviewReason, reviewTitle } from "./presentation";
import { type JSX, type ReactNode, useContext, useState } from "react";
import { FixtureDetailContext } from "./fixture-context";
import { canonicalReady, presentCanonicalQuery } from "@/transport/canonical-query";
import { Button } from "@/ui/components/button";
import { ReviewFields } from "./fields";
import { OriginalMaterial, ReviewMaterialPreload } from "./original";
import { ReviewResubmission } from "./resubmission";
import { earlierOriginalDeadline } from "./original-deadline";
import { type Category, type Detail, type Item, deadline, sources } from "./model";

type Props = Readonly<{
  item: Item;
  decisions: ReviewDecisions;
  disabled: boolean;
  workspaceQuery: ReviewWorkspaceQuery;
  originalExpiresAt: Item["expiresAt"];
}>;

export const ReviewEditor = (props: Props): JSX.Element => {
  const item = {
    ...props.item,
    expiresAt: earlierOriginalDeadline({
      first: props.item.expiresAt,
      second: props.originalExpiresAt,
    }),
  };

  const expired = useReviewExpired(item);

  return expired ? (
    <ExpiredReviewItem item={item} />
  ) : (
    <>
      <ReviewMaterialPreload item={props.item} expiresAt={props.originalExpiresAt} />
      <ReviewItemEditor {...props} />
    </>
  );
};

const ExpiredReviewItem = ({
  item,
}: Readonly<{
  item: Item;
}>): JSX.Element => (
  <section data-review="expired">
    <ReviewItemHeading item={item} expired />
    <div data-review="history" data-status={item.status}>
      <HugeiconsIcon
        icon={item.status === "created" ? CheckmarkCircle02Icon : Clock01Icon}
        aria-hidden="true"
      />
      <h2>{item.status === "created" ? "Transacción creada" : "Este elemento venció"}</h2>
      {item.status === "created" ? null : <ReviewResubmission source={item.source} />}
      <CreatedTransactionLink item={item} />
    </div>
  </section>
);

const useItemDetail = ({
  fixtureDetail,
  query,
}: Readonly<{
  fixtureDetail: Option.Option<Detail>;
  query: ReturnType<typeof reviewItemQuery>;
}>): ReturnType<
  typeof presentCanonicalQuery<CanonicalSuccess<"ingestion.getReviewItem">, unknown>
> => {
  const atomDetail = useAtomValue(query).pipe(presentCanonicalQuery);

  return Option.match(fixtureDetail, {
    onNone: () => atomDetail,
    onSome: (data) => canonicalReady({ data, next: [] }),
  });
};

const ReviewItemEditor = ({
  item,
  decisions,
  disabled,
  workspaceQuery,
  originalExpiresAt,
}: Props): JSX.Element => {
  const apiClient = useRouter().options.context.apiClient;

  const [query] = useState(() =>
    reviewItemQuery({
      client: apiClient,
      workspace: workspaceQuery,
      id: item.id,
    })
  );

  const [categoryQuery] = useState(() => workspaceCategoriesQuery(apiClient).view);
  const fixtureDetail = useContext(FixtureDetailContext)(item);
  const categories = useAtomValue(categoryQuery).pipe(presentCanonicalQuery);
  const refresh = useAtomRefresh(query);
  const refreshCategories = useAtomRefresh(categoryQuery);

  const detail = useItemDetail({ fixtureDetail, query });

  const recover = (): void => {
    if (Predicate.isTagged(detail, "Ready")) decisions.editor(detail.value.data).recover();
    else refresh();
    refreshCategories();
  };

  if (Predicate.isTagged(detail, "Initial") || Predicate.isTagged(categories, "Initial")) {
    return <ReviewItemUnavailable item={item} recover={recover} loading />;
  }

  if (!Predicate.isTagged(detail, "Ready") || !Predicate.isTagged(categories, "Ready")) {
    return <ReviewItemUnavailable item={item} recover={recover} loading={false} />;
  }

  if (decisions.editor(detail.value.data).recovering) {
    return (
      <ReviewItemFrame item={item}>
        <RecoveringReviewItem recover={recover} />
      </ReviewItemFrame>
    );
  }

  return (
    <ReviewItemFrame item={detail.value.data.item}>
      {[detail, categories].some((state) => Option.isSome<unknown>(state.refreshFailure)) ? (
        <ReviewItemFailure recover={recover} />
      ) : null}
      <ReadyEditor
        detail={detail.value.data}
        originalExpiresAt={originalExpiresAt}
        decisions={decisions}
        disabled={[
          disabled,
          ...[detail, categories].map(
            (state) => state.waiting || Option.isSome(state.refreshFailure)
          ),
        ].some(Boolean)}
        categories={categories.value.data}
        recover={recover}
      />
    </ReviewItemFrame>
  );
};

const ReviewItemUnavailable = ({
  item,
  recover,
  loading,
}: Readonly<{
  item: Item;
  recover: () => void;
  loading: boolean;
}>): JSX.Element => (
  <ReviewItemFrame item={item}>
    {loading ? (
      <div>
        <PendingRead label="Cargando elemento" />
      </div>
    ) : (
      <ReviewItemFailure recover={recover} />
    )}
  </ReviewItemFrame>
);

const ReviewItemFrame = ({
  item,
  children,
}: Readonly<{
  item: Item;
  children: ReactNode;
}>): JSX.Element => (
  <section data-review="detail">
    <ReviewItemHeading item={item} expired={false} />
    {children}
  </section>
);

const RecoveringReviewItem = ({
  recover,
}: Readonly<{
  recover: () => void;
}>): JSX.Element => (
  <div className="p-5">
    <PendingRead label="Actualizando la versión guardada" />
    <Button variant="outline" onClick={recover}>
      Reintentar actualización
    </Button>
  </div>
);

const ReviewItemFailure = ({
  recover,
}: Readonly<{
  recover: () => void;
}>): JSX.Element => (
  <ReviewNotice text="No pudimos cargar todos los datos del elemento." error>
    <Button variant="outline" onClick={recover}>
      Reintentar
    </Button>
  </ReviewNotice>
);

const ReadyEditor = ({
  detail,
  originalExpiresAt,
  categories,
  recover,
  decisions,
  disabled,
}: Readonly<{
  detail: Detail;
  originalExpiresAt: Item["expiresAt"];
  decisions: ReviewDecisions;
  disabled: boolean;
  categories: ReadonlyArray<Category>;
  recover: () => void;
}>): JSX.Element => {
  const editor = decisions.editor(detail);
  const act = (kind: "Create" | "Skip"): void => decisions.decide(detail, kind);
  const locked = editor.locked || disabled;

  if (editor.detail.item.status !== "pending") {
    return <HistoryDetail {...{ detail: editor.detail, originalExpiresAt, locked, decisions }} />;
  }

  const failed = ["uncertain", "failed"].includes(editor.feedback);

  return (
    <>
      <div data-review="columns">
        <div className="min-w-0">
          <OriginalMaterial item={detail.item} expiresAt={originalExpiresAt} />
        </div>
        <div data-review="form">
          <h2 className="sr-only">Completa la transacción</h2>
          <ReviewEditorNotice
            feedback={editor.feedback}
            creationRequired={!editor.canCreate}
            reason={reviewReason(detail.item)}
            recover={recover}
          />
          <ReviewFields
            key={detail.item.id}
            draft={editor.draft}
            change={editor.change}
            locked={locked}
            categories={categories}
            timeZone={detail.item.timeZone}
          />
        </div>
      </div>
      <ReviewDraftFooter
        feedback={
          <>
            <HugeiconsIcon icon={failed ? InformationCircleIcon : Tick02Icon} aria-hidden="true" />
            <output>{failed ? "Revisión necesaria" : feedbackCopy[editor.feedback]}</output>
          </>
        }
        actions={<ReviewEditorActions editor={editor} locked={locked} act={act} />}
      />
    </>
  );
};

const ReviewEditorActions = ({
  editor,
  locked,
  act,
}: Readonly<{
  editor: ReviewEditorState;
  locked: boolean;
  act: (kind: "Create" | "Skip") => void;
}>): JSX.Element => (
  <>
    <Button variant="ghost" onClick={() => act("Skip")} disabled={locked}>
      Omitir
    </Button>
    <Button onClick={() => act("Create")} disabled={locked || !editor.canCreate}>
      Confirmar
    </Button>
  </>
);

const feedbackCopy = {
  saved: "Borrador guardado",
  saving: "Guardando borrador…",
  unsaved: "Cambios pendientes de guardar…",
  failed: "El elemento cambió. Actualiza para revisar la versión guardada.",
  uncertain: "No pudimos confirmar el guardado. Actualiza antes de continuar.",
} as const;

const historyTitles = {
  pending: "Por revisar",
  skipped: "Elemento omitido",
  created: "Transacción creada",
  expired: "Este elemento venció",
};

const HistoryDetail = ({
  detail,
  originalExpiresAt,
  locked,
  decisions,
}: Readonly<{
  detail: Detail;
  originalExpiresAt: Item["expiresAt"];
  locked: boolean;
  decisions: ReviewDecisions;
}>): JSX.Element => (
  <div data-review="columns">
    <OriginalMaterial item={detail.item} expiresAt={originalExpiresAt} />
    <div data-review="history" data-status={detail.item.status}>
      <HugeiconsIcon
        icon={detail.item.status === "created" ? CheckmarkCircle02Icon : PauseCircleIcon}
        aria-hidden="true"
      />
      <h2 className="text-xl font-medium">{historyTitles[detail.item.status]}</h2>
      {detail.item.status === "expired" ? <ReviewResubmission source={detail.item.source} /> : null}
      <CreatedTransactionLink item={detail.item} />
      {detail.item.status === "skipped" ? (
        <Button
          className="mt-5"
          onClick={() => decisions.bulk(true, [detail.item])}
          disabled={locked}
        >
          Restaurar a Pendientes
        </Button>
      ) : null}
    </div>
  </div>
);

const CreatedTransactionLink = ({ item }: Readonly<{ item: Item }>): JSX.Element =>
  item.status === "created" ? (
    <Button
      className="mt-5"
      render={<Link to="/app/transactions" search={{ transaction: item.transactionId }} />}
    >
      Ver transacción
    </Button>
  ) : (
    <></>
  );

const sourceIcons = { statement: File01Icon, media: Image01Icon, email: Mail01Icon };

const ReviewItemHeading = ({
  item,
  expired,
}: Readonly<{
  item: Item;
  expired: boolean;
}>): JSX.Element => (
  <header data-review="detail-heading">
    <div data-review="item-heading">
      <span data-review="source-icon" data-source={item.source}>
        <HugeiconsIcon icon={sourceIcons[item.source]} size={22} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <h2>{reviewTitle(item)}</h2>
        <p>{sources[item.source]}</p>
      </div>
    </div>
    {expired ? null : (
      <Badge variant="secondary" data-review="deadline" title={deadline(item)}>
        {reviewExpiry(item)}
      </Badge>
    )}
  </header>
);

const ReviewEditorNotice = ({
  feedback,
  creationRequired,
  reason,
  recover,
}: Readonly<{
  feedback: keyof typeof feedbackCopy;
  creationRequired: boolean;
  reason: string;
  recover: () => void;
}>): JSX.Element => {
  if (feedback === "failed" || feedback === "uncertain") {
    return (
      <ReviewNotice text={feedbackCopy[feedback]} error>
        <Button variant="outline" onClick={recover}>
          Actualizar revisión
        </Button>
      </ReviewNotice>
    );
  }

  if (creationRequired) {
    return (
      <ReviewNotice text={reason} error={false}>
        {null}
      </ReviewNotice>
    );
  }

  return <></>;
};
