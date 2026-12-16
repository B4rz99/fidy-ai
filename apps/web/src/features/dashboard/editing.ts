import { useAtomSet } from "@effect/atom-react";
import { Cause, Effect, Exit, Option, Predicate, Result } from "effect";
import { type RefCallback, useState } from "react";
import type { CanonicalQueryState } from "@/transport/canonical-query";
import type { DashboardEdit, FidyClient } from "@/transport/client";
import { type DashboardGesture, compileDashboardGesture } from "./editor-model";
import type { DashboardRead, DashboardReadAttempt } from "./query";

export type DashboardEditorError = Readonly<{
  message: string;
  title: string;
  onRefresh: Option.Option<() => void>;
}>;

type DashboardState = CanonicalQueryState<DashboardRead, unknown>;

type Recovery = Readonly<{ attempt: Option.Option<DashboardReadAttempt> }>;

const rejectedEditError: DashboardEditorError = {
  title: "No pudimos guardar el cambio",
  message: "El cambio fue rechazado. Revisa los valores e intenta de nuevo.",
  onRefresh: Option.none(),
};

const uncertainEditError: DashboardEditorError = {
  title: "No pudimos confirmar el cambio",
  message:
    "El cambio podría haberse guardado. Actualiza el tablero y revísalo antes de intentar otro cambio.",
  onRefresh: Option.none(),
};

type CanonicalDashboardEdit = DashboardEdit;

const canonicalEditEffect = Effect.fn("dashboard.applyCanonicalEdit")(function* (
  apiClient: FidyClient,
  edit: CanonicalDashboardEdit
) {
  const client = yield* apiClient;

  switch (edit.op) {
    case "set-title":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "add-widget":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "remove-widget":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "move-widget":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "swap-widgets":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "resize-region":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
    case "update-widget":
      return yield* client.dashboard.applyDashboardEdit({ payload: edit });
  }
});

const editOutcomeError = (
  outcome: Exit.Exit<unknown, unknown>,
  onRefresh: () => void
): Option.Option<DashboardEditorError> => {
  if (Exit.isSuccess(outcome)) return Option.none();

  const missing =
    !Cause.hasDies(outcome.cause) &&
    !Cause.hasInterrupts(outcome.cause) &&
    outcome.cause.pipe(
      Cause.findErrorOption,
      Option.exists((failure) => Predicate.isTagged(failure, "NotFound"))
    );

  if (missing) {
    return Option.some({
      title: "Actualiza el tablero",
      message:
        "Este Widget ya no está disponible en tu tablero actual. Actualiza antes de intentar otro cambio.",
      onRefresh: Option.some(onRefresh),
    });
  }

  const refused =
    !Cause.hasDies(outcome.cause) &&
    !Cause.hasInterrupts(outcome.cause) &&
    outcome.cause.pipe(
      Cause.findErrorOption,
      Option.exists(
        (failure) =>
          Predicate.isTagged(failure, "NotFound") || Predicate.isTagged(failure, "ValidationFailed")
      )
    );

  return Option.some(
    refused ? rejectedEditError : { ...uncertainEditError, onRefresh: Option.some(onRefresh) }
  );
};

type EditQueue = Readonly<{
  owner: { active: boolean; generation: number; halted: boolean; tail: Promise<void> };
  lifecycleRef: RefCallback<HTMLDivElement>;
}>;

const makeEditQueue = (): EditQueue => {
  const owner = { active: false, generation: 0, halted: false, tail: Promise.resolve() };

  return {
    owner,
    lifecycleRef: (node): ReturnType<RefCallback<HTMLDivElement>> => {
      if (node === null) return;
      owner.active = true;

      return (): void => {
        owner.active = false;
        owner.generation += 1;
      };
    },
  };
};

type DraftSave = Readonly<{
  owner: { active: boolean; generation: number; halted: boolean; tail: Promise<void> };
  edits: ReadonlyArray<DashboardEdit>;
  applyEdit: (edit: DashboardEdit) => Promise<Exit.Exit<unknown, unknown>>;
  refresh: () => void;
  setDraftEdits: (
    update: (draft: ReadonlyArray<DashboardEdit>) => ReadonlyArray<DashboardEdit>
  ) => void;
  setEditError: (error: Option.Option<DashboardEditorError>) => void;
  setRecovery: (recovery: Option.Option<Recovery>) => void;
}>;

const dropDraftEdit = (setDraftEdits: DraftSave["setDraftEdits"], edit: DashboardEdit): void => {
  setDraftEdits((draft) => draft.filter((candidate) => candidate !== edit));
};

const settleEdit = ({
  save,
  generation,
  edit,
  outcome,
}: Readonly<{
  save: DraftSave;
  generation: number;
  edit: DashboardEdit;
  outcome: Exit.Exit<unknown, unknown>;
}>): boolean => {
  const { owner } = save;
  const current = owner.active && owner.generation === generation;

  if (!current) return false;

  dropDraftEdit(save.setDraftEdits, edit);

  if (Exit.isSuccess(outcome)) return true;

  const error = editOutcomeError(outcome, save.refresh);

  if (Option.isSome(error)) save.setEditError(error);

  if (Option.isSome(error) && Option.isSome(error.value.onRefresh)) {
    owner.halted = true;
    owner.generation += 1;
    save.setRecovery(Option.some({ attempt: Option.none() }));
  }

  return false;
};

const saveDraft = (save: DraftSave): Promise<boolean> => {
  const { owner } = save;
  const generation = owner.generation;
  const current = (): boolean => owner.active && owner.generation === generation;

  const applyOne = (edit: DashboardEdit): Promise<boolean> =>
    save.applyEdit(edit).then(
      (outcome) => settleEdit({ save, generation, edit, outcome }),
      () =>
        settleEdit({
          save,
          generation,
          edit,
          outcome: Exit.die("Dashboard edit acknowledgment unavailable"),
        })
    );

  const applied = save.edits.reduce(
    (chain, edit) => chain.then((ok) => (ok && current() ? applyOne(edit) : false)),
    owner.tail.then(() => true)
  );

  owner.tail = applied.then(
    () => undefined,
    () => undefined
  );

  return applied;
};

type DashboardEditing = Readonly<{
  lifecycleRef: RefCallback<HTMLDivElement>;
  refresh: () => void;
  editError: Option.Option<DashboardEditorError>;
  onGesture: (gesture: DashboardGesture) => void;
  save: () => Promise<boolean>;
  discard: () => void;
  saving: boolean;
  dirty: boolean;
  disabled: boolean;
  draftEdits: ReadonlyArray<DashboardEdit>;
}>;

const hasRecovered = (recovery: Option.Option<Recovery>): boolean =>
  Option.exists(recovery, ({ attempt }) =>
    Option.exists(attempt, (requested) => requested.completed())
  );

const compileGestureEdit = (
  gesture: DashboardGesture,
  setEditError: (error: Option.Option<DashboardEditorError>) => void
): Option.Option<DashboardEdit> => {
  const compiled = compileDashboardGesture(gesture);

  if (Result.isFailure(compiled)) {
    setEditError(Option.some(rejectedEditError));

    return Option.none();
  }

  return Option.some(compiled.success);
};

type EditingRun = Readonly<{
  owner: EditQueue["owner"];
  blocked: boolean;
  saving: boolean;
  recovered: boolean;
  dashboard: DashboardState;
  draftEdits: ReadonlyArray<DashboardEdit>;
  applyEdit: DraftSave["applyEdit"];
  refresh: () => void;
  setDraftEdits: DraftSave["setDraftEdits"];
  setEditError: (error: Option.Option<DashboardEditorError>) => void;
  setRecovery: (recovery: Option.Option<Recovery>) => void;
  setSaving: (active: boolean) => void;
}>;

const runGesture = (run: EditingRun, gesture: DashboardGesture): void => {
  const { owner } = run;

  if (!owner.active || run.blocked || run.saving || !Predicate.isTagged(run.dashboard, "Ready")) {
    return;
  }

  if (run.recovered) {
    owner.halted = false;
    run.setRecovery(Option.none());
  }

  const edit = compileGestureEdit(gesture, run.setEditError);

  if (Option.isNone(edit)) return;

  run.setEditError(Option.none());
  run.setDraftEdits((draft) => [...draft, edit.value]);
};

const runSave = (run: EditingRun): Promise<boolean> => {
  const edits = run.draftEdits;

  if (edits.length === 0) return Promise.resolve(true);

  if (
    !run.owner.active ||
    run.blocked ||
    run.saving ||
    !Predicate.isTagged(run.dashboard, "Ready")
  ) {
    return Promise.resolve(false);
  }

  run.setSaving(true);
  run.setEditError(Option.none());

  return saveDraft({
    owner: run.owner,
    edits,
    applyEdit: run.applyEdit,
    refresh: run.refresh,
    setDraftEdits: run.setDraftEdits,
    setEditError: run.setEditError,
    setRecovery: run.setRecovery,
  }).then(
    (applied) => {
      run.setSaving(false);

      return applied;
    },
    () => {
      run.setSaving(false);

      return false;
    }
  );
};

const presentedError = (
  editError: Option.Option<DashboardEditorError>,
  recovered: boolean,
  refresh: () => void
): Option.Option<DashboardEditorError> => {
  if (recovered) return Option.none();

  return Option.map(editError, (error) => ({
    ...error,
    onRefresh: Option.map(error.onRefresh, () => refresh),
  }));
};

export const useDashboardEditing = ({
  apiClient,
  onRefresh,
  dashboard,
}: Readonly<{
  apiClient: FidyClient;
  onRefresh: () => DashboardReadAttempt;
  dashboard: DashboardState;
}>): DashboardEditing => {
  const [editAtom] = useState(() =>
    apiClient.runtime.fn<CanonicalDashboardEdit>()((edit) => canonicalEditEffect(apiClient, edit), {
      concurrent: false,
      reactivityKeys: ["dashboard"],
    })
  );

  const applyEdit = useAtomSet(editAtom, { mode: "promiseExit" });
  const [draftEdits, setDraftEdits] = useState<ReadonlyArray<DashboardEdit>>([]);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState(() => Option.none<DashboardEditorError>());
  const [recovery, setRecovery] = useState(() => Option.none<Recovery>());
  const [queue] = useState(makeEditQueue);
  const recovered = hasRecovered(recovery);
  const blocked = Option.isSome(recovery) && !recovered;

  const refresh = (): void => {
    const attempt = onRefresh();
    setRecovery(Option.some({ attempt: Option.some(attempt) }));
  };

  const run: EditingRun = {
    owner: queue.owner,
    blocked,
    saving,
    recovered,
    dashboard,
    draftEdits,
    applyEdit,
    refresh,
    setDraftEdits,
    setEditError,
    setRecovery,
    setSaving,
  };

  const discard = (): void => {
    if (saving) return;

    setDraftEdits([]);
  };

  return {
    lifecycleRef: queue.lifecycleRef,
    refresh,
    editError: presentedError(editError, recovered, refresh),
    onGesture: (gesture) => runGesture(run, gesture),
    save: () => runSave(run),
    discard,
    saving,
    dirty: draftEdits.length > 0,
    disabled: saving || blocked,
    draftEdits,
  };
};
