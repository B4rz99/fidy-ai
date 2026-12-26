import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { DateTime, Effect, type Option } from "effect";
import { Atom } from "effect/reactivity";
import type { JSX } from "react";
import { appLockAtom } from "@/features/app-lock/model";
import { run } from "@/native/app-runtime";
import { sessionAtom } from "@/session/owner";
import type { Detail, DraftChanges } from "./contract";
import { dayAt, phoneTimeZone } from "./day";
import { QuickRecordModel } from "./model";
import { QuickRecordScreen } from "./screen";
import { quickRecordAtom } from "./state";
import { RecordingToasts } from "./toast";

const withModel = (
  use: (model: QuickRecordModel["Service"]) => Effect.Effect<void>
): Effect.Effect<void, never, QuickRecordModel> =>
  QuickRecordModel.pipe(Effect.service, Effect.flatMap(use));

const edit = (changes: DraftChanges): void => run(withModel((model) => model.edit(changes)));

const record = (): void => run(withModel((model) => model.record));

const openDetail = (detail: Option.Option<Detail>): void =>
  run(withModel((model) => model.openDetail(detail)));

const loadCategories = (): void => run(withModel((model) => model.loadCategories));

const retry = (): void => run(withModel((model) => model.retry));

const hideFailure = (retryKey: string): void =>
  run(withModel((model) => model.hideFailure(retryKey)));

const sessionLoadAtom = Atom.make((get): void => {
  get(sessionAtom);
  loadCategories();
});

export const QuickRecordFeature = (): JSX.Element => {
  const session = useAtomValue(sessionAtom);
  const timeZone = "user" in session ? session.user.timeZone : phoneTimeZone();

  useAtomMount(sessionLoadAtom);

  return (
    <QuickRecordScreen
      state={useAtomValue(quickRecordAtom)}
      today={dayAt({ instant: DateTime.nowUnsafe(), timeZone })}
      covered={useAtomValue(appLockAtom).covered}
      onEdit={edit}
      onRecord={record}
      onOpenDetail={openDetail}
    />
  );
};

export const RecordingToastsFeature = (): JSX.Element => (
  <RecordingToasts state={useAtomValue(quickRecordAtom)} onRetry={retry} onHide={hideFailure} />
);
