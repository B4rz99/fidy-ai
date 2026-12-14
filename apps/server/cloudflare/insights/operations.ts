import {
  acknowledgePauseNotice,
  bindPauseNotice,
  includePauseNotice,
} from "./internal/native-pause-notice";

import { Effect, Option } from "effect";
import { InsightUnavailable, type PauseNoticeService } from "./contract";

export { weeklyReportDeliveryQuery } from "./internal/weekly-generation";

export {
  prepareTransition as prepareLocalInsight,
  prepareSchedule as prepareLocalReminder,
  readSchedule as readLocalReminder,
  pendingInsights as readLocalPendingInsights,
} from "./internal/local-insights";

export {
  claimPurpose as claimLocalReminderPurpose,
  reconcileReceipt as reconcileLocalReminder,
} from "./internal/reminder-claim";

export {
  claimDisclosure as claimLocalDisclosure,
  retainedDisclosure as isRetainedDisclosure,
} from "./internal/local-disclosure";

export { findUnansweredDisclosure } from "./internal/proactivity-offer";

export { readLocalReport as readLocalDigestReport } from "./internal/recurring-report";

export { nativePendingWork as localProactivityObservations } from "./internal/native-work-observation";

export const nativePauseNotice: PauseNoticeService = {
  bind: (...args: Parameters<typeof bindPauseNotice>) =>
    bindPauseNotice(...args).pipe(
      Effect.mapError((cause) => new InsightUnavailable({ cause: Option.some(cause) }))
    ),
  include: (...args: Parameters<typeof includePauseNotice>) =>
    includePauseNotice(...args).pipe(
      Effect.mapError((cause) => new InsightUnavailable({ cause: Option.some(cause) }))
    ),
  acknowledge: (...args: Parameters<typeof acknowledgePauseNotice>) =>
    acknowledgePauseNotice(...args).pipe(
      Effect.mapError((cause) => new InsightUnavailable({ cause: Option.some(cause) }))
    ),
};
