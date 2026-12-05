import { DateTime, Option, Predicate, type Types } from "effect";
import { dayMs } from "~/core/_shared/time";
import type { IanaTimeZone } from "~/core/_shared/context";
import { followsDisclosure } from "~/core/consent/operations";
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
  type ConnectionRef,
  ExchangePurpose,
  type NextDayFacts,
  NextDayStep,
  type SentInvitation,
} from "./contract";

type Invited = Types.ExtractTag<CallerState, "Invited">;

const invite = (purpose: ExchangePurpose): CallerStep =>
  CallerStep.Invite({ purpose, reuse: Option.none() });

const connect = (lookup: ConnectCodeLookup): CallerStep =>
  ConnectCodeLookup.$match(lookup, {
    Live: (live) => invite(ExchangePurpose.Connect(live)),
    Unusable: () =>
      CallerStep.Refuse({ reply: "code_refused", connection: Option.none(), close: Option.none() }),
    Unverified: ({ user, code }) =>
      CallerStep.Refuse({
        reply: "phone_missing",
        connection: Option.some({ user, code }),
        close: Option.none(),
      }),
  });

const stranger = (message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Decline: () => invite(ExchangePurpose.Signup()),
    Connect: ({ lookup }) => connect(lookup),
    Accept: () => invite(ExchangePurpose.Signup()),
    Text: () => invite(ExchangePurpose.Signup()),
    Other: () => invite(ExchangePurpose.Signup()),
  });

const connectionOf = (lookup: ConnectCodeLookup): Option.Option<ConnectionRef> =>
  ConnectCodeLookup.$match(lookup, {
    Live: ({ user, code }) => Option.some({ user, code }),
    Unverified: ({ user, code }) => Option.some({ user, code }),
    Unusable: () => Option.none(),
  });

const member = (user: UserId, message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Connect: ({ lookup }) =>
      CallerStep.Refuse({
        reply: "already_connected",
        connection: connectionOf(lookup),
        close: Option.none(),
      }),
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
      followsDisclosure({
        disclosure: { endpoint: invited.endpoint, at: invitation.sentAt },
        decision: { endpoint: message.endpoint, at: message.occurredAt },
      })
        ? CallerStep.Accept({ exchange: invited.exchange, purpose: invited.purpose })
        : CallerStep.Conflict(),
  });

const invitedCaller = (invited: Invited, message: CallerMessage): CallerStep =>
  CallerContent.$match(message.content, {
    Accept: () => accepted(invited, message),
    Decline: () => CallerStep.Decline({ close: invited.exchange, purpose: invited.purpose }),
    Connect: () => stranger(message),
    Text: () => resend(invited),
    Other: () => resend(invited),
  });

const isLive = (invited: Invited, context: CallerContext): boolean =>
  invited.expiresAt > context.now &&
  ExchangePurpose.$match(invited.purpose, {
    Signup: () => invited.revision === context.revisions.signup,
    Connect: ({ expiresAt }) =>
      invited.revision === context.revisions.connect && expiresAt > context.now,
  });

const expiredConnection = (
  close: Option.Option<PendingConsentExchangeId>,
  message: CallerMessage
): CallerStep =>
  CallerContent.$match(message.content, {
    Connect: ({ lookup }) => connect(lookup),
    Accept: () =>
      CallerStep.Refuse({ reply: "connection_expired", connection: Option.none(), close }),
    Decline: () =>
      CallerStep.Refuse({ reply: "connection_expired", connection: Option.none(), close }),
    Text: () =>
      CallerStep.Refuse({ reply: "connection_expired", connection: Option.none(), close }),
    Other: () =>
      CallerStep.Refuse({ reply: "connection_expired", connection: Option.none(), close }),
  });

const staleCaller = (invited: Invited, message: CallerMessage): CallerStep =>
  ExchangePurpose.$match(invited.purpose, {
    Signup: () =>
      CallerContent.$is("Decline")(message.content)
        ? CallerStep.Decline({ close: invited.exchange, purpose: invited.purpose })
        : stranger(message),
    Connect: () => expiredConnection(Option.some(invited.exchange), message),
  });

export const decideCaller = ({ state, message, ...context }: CallerFacts): CallerStep =>
  CallerState.$match(state, {
    Stranger: () => stranger(message),
    Fenced: () => CallerStep.Ignore(),
    Invited: (invited) =>
      isLive(invited, context) ? invitedCaller(invited, message) : staleCaller(invited, message),
    Confirming: ({ exchange, expiresAt }) =>
      expiresAt > context.now
        ? CallerStep.AwaitConfirmation()
        : expiredConnection(Option.some(exchange), message),
    Reserved: ({ user, purpose }) => CallerStep.Resume({ user, purpose }),
    Member: ({ user }) => member(user, message),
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

export const nextDayDue = (activatedAt: number): number => activatedAt + dayMs;

export const scheduleRetry = (facts: Pick<NextDayFacts, "now" | "timeZone">): number =>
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
