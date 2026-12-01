import { DateTime, Option, Predicate, type Types } from "effect";
import type { IanaTimeZone } from "~/core/_shared/context";
import type { UserId } from "~/core/identity/contract";
import { decideInsightDelivery } from "~/core/insights/operations";
import {
  CallerContent,
  type CallerContext,
  type CallerFacts,
  type CallerMessage,
  CallerState,
  CallerStep,
  ConnectCodeLookup,
  ExchangePurpose,
  type NextDayFacts,
  NextDayStep,
  type SentInvitation,
  type TrialPeriodWindow,
} from "./contract";

type Invited = Types.ExtractTag<CallerState, "Invited">;

const invite = (purpose: ExchangePurpose): CallerStep =>
  CallerStep.Invite({ purpose, reuse: Option.none() });

const connect = (lookup: ConnectCodeLookup): CallerStep =>
  ConnectCodeLookup.$match(lookup, {
    Live: ({ user, code }) => invite(ExchangePurpose.Connect({ user, code })),
    Unusable: () => CallerStep.Refuse({ reply: "code_refused" }),
  });

const stranger = (message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Decline: () => CallerStep.Decline({ close: Option.none() }),
    Connect: ({ lookup }) => connect(lookup),
    Accept: () => invite(ExchangePurpose.Signup()),
    Text: () => invite(ExchangePurpose.Signup()),
    Other: () => invite(ExchangePurpose.Signup()),
  });

const member = (user: UserId, message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Connect: () => CallerStep.Refuse({ reply: "already_connected" }),
    Accept: () => CallerStep.Ignore(),
    Text: () => CallerStep.Route({ user }),
    Decline: () => CallerStep.Route({ user }),
    Other: () => CallerStep.Route({ user }),
  });

const resend = (invited: Invited): CallerStep =>
  CallerStep.Invite({ purpose: invited.purpose, reuse: Option.some(invited.exchange) });

const repliesTo = (invited: Invited, message: CallerMessage): Option.Option<SentInvitation> =>
  Option.filter(
    invited.invitation,
    (invitation) => Option.getOrNull(message.replyTo) === invitation.outbound
  );

const accepted = (invited: Invited, message: CallerMessage): CallerStep =>
  Option.match(repliesTo(invited, message), {
    onNone: () => resend(invited),
    onSome: (invitation) =>
      message.endpoint === invited.endpoint && message.occurredAt > invitation.sentAt
        ? CallerStep.Accept({ exchange: invited.exchange, purpose: invited.purpose })
        : CallerStep.Conflict(),
  });

const invitedCaller = (invited: Invited, message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Accept: () => accepted(invited, message),
    Decline: () => CallerStep.Decline({ close: Option.some(invited.exchange) }),
    Connect: () => stranger(message),
    Text: () => resend(invited),
    Other: () => resend(invited),
  });

const isLive = (invited: Invited, context: CallerContext): boolean =>
  invited.expiresAt > context.now && invited.revision === context.revision;

export const decideCaller = ({ state, message, ...context }: CallerFacts): CallerStep =>
  CallerState.$match(state, {
    Stranger: () => stranger(message),
    Fenced: () => CallerStep.Ignore(),
    Invited: (invited) =>
      isLive(invited, context) ? invitedCaller(invited, message) : stranger(message),
    Confirming: ({ expiresAt }) =>
      expiresAt > context.now ? CallerStep.AwaitConfirmation() : stranger(message),
    Reserved: ({ user, purpose }) => CallerStep.Resume({ user, purpose }),
    Member: ({ user }) => member(user, message),
  });

const dayMs = 86_400_000;

const trialDays = 7;

export const startTrialPeriod = (now: number): TrialPeriodWindow => ({
  startsAt: now,
  endsAt: now + trialDays * dayMs,
});

const deliveryWindowAt = (at: number, timeZone: IanaTimeZone): number => {
  const decision = decideInsightDelivery({
    now: DateTime.makeUnsafe(at),
    scheduledAt: DateTime.makeUnsafe(at),
    expiresAt: DateTime.makeUnsafe(at + dayMs),
    timeZone,
  });

  return Predicate.isTagged(decision, "Deferred") ? decision.nextEligibleAt.epochMilliseconds : at;
};

export const nextDeliveryWindow = (facts: Pick<NextDayFacts, "now" | "timeZone">): number =>
  deliveryWindowAt(facts.now + dayMs, facts.timeZone);

export const decideNextDay = (facts: NextDayFacts): NextDayStep => {
  const earliest = Math.max(
    facts.due,
    facts.now,
    Option.match(facts.unansweredSince, { onNone: () => 0, onSome: (since) => since + dayMs })
  );

  const window = deliveryWindowAt(earliest, facts.timeZone);

  return window > facts.now
    ? NextDayStep.Sleep({ until: window })
    : NextDayStep.Offer({
        kind: facts.automaticForwarding ? "weekly-summary" : "manual-entry-reminder",
      });
};
