import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { it } from "@effect/vitest";
import { afterEach, expect, vi } from "vitest";
import {
  HostedTurnProposal,
  HostedTurnRequest,
  makeHostedTurnClient,
} from "@/transport/hosted-turn-client";
import {
  type Conversation,
  type HostedConversation,
  type SetConversation,
  conversationCommands,
  initialConversation,
  presentHostedConversation,
} from "@/features/agent/conversation-state";

type Proposal = typeof HostedTurnProposal.Type;

const proposalText = {
  text: "Voy a detener el seguimiento del plan recurrente «Netflix» ($45.900 COP al mes).",
  turnId: "24000000-0000-4000-8000-000000001350",
  receipt: "a".repeat(64),
};

const proposal = (confirmed: boolean): Proposal =>
  Schema.decodeSync(HostedTurnProposal)(
    confirmed
      ? { ...proposalText, confirmation: { command: `CONFIRMAR ${"b".repeat(64)}` } }
      : proposalText
  );

type Calls = { propose: number; progress: number; acknowledge: number };

type Mounted = Readonly<{
  view: () => HostedConversation;
  current: () => Conversation;
  calls: Calls;
}>;

const mounted = (initial: Conversation): Mounted => {
  let conversation = initial;
  const calls: Calls = { propose: 0, progress: 0, acknowledge: 0 };

  const setConversation: SetConversation = (update) => {
    conversation = Predicate.isFunction(update) ? update(conversation) : update;
  };

  const view = (): HostedConversation =>
    presentHostedConversation({
      conversation,
      setConversation,
      propose: () => {
        calls.propose += 1;
      },
      progress: () => {
        calls.progress += 1;
      },
      acknowledge: () => {
        calls.acknowledge += 1;
      },
      current: () => conversation,
      active: () => true,
    });

  return { view, current: () => conversation, calls };
};

const discard = (view: HostedConversation): void => {
  const reply = Option.getOrThrow(view.display.reply);
  Option.getOrThrow(reply.decision).discard();
};

type Reply = Readonly<{ status: number; body: unknown; heldMs: number }>;

const processing: Reply = {
  status: 202,
  body: { status: "processing", turnId: proposalText.turnId },
  heldMs: 0,
};

const heldRead: Reply = { ...processing, heldMs: 25_000 };

const interrupted: Reply = { status: 503, body: { status: "interrupted" }, heldMs: 0 };

const unavailable: Reply = { status: 503, body: { status: "unavailable" }, heldMs: 0 };

const cleanup: Array<() => void> = [];

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.useRealTimers();
});

type Submitted = Readonly<{
  current: () => Conversation;
  reads: () => number;
  retire: () => void;
}>;

const advance = (milliseconds: number): Effect.Effect<void> =>
  Effect.tryPromise(() => vi.advanceTimersByTimeAsync(milliseconds)).pipe(
    Effect.asVoid,
    Effect.orDie
  );

const submitted = (progress: (read: number) => Reply): Submitted => {
  vi.useFakeTimers();
  let conversation: Conversation = initialConversation;
  let active = true;
  let reads = 0;

  const client = makeHostedTurnClient({
    apiOrigin: "https://api.test.fidyapp.com",
    httpClient: Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const reading = new URL(request.url).pathname.endsWith("/progress");
        const reply = reading ? progress(reads) : processing;
        reads += reading ? 1 : 0;

        return Effect.sleep(reply.heldMs).pipe(
          Effect.as(
            HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(reply.body), {
                status: reply.status,
                headers: { "content-type": "application/json" },
              })
            )
          )
        );
      })
    ),
  });

  const commands = conversationCommands({
    client,
    capture: () => ({
      active: (): boolean => active,
      clearDraft: (): void => undefined,
      setConversation: (update): void => {
        conversation = Predicate.isFunction(update) ? update(conversation) : update;
      },
    }),
  });

  const registry = AtomRegistry.make();
  cleanup.push(() => registry.dispose(), registry.mount(commands.propose));
  registry.set(commands.propose, {
    payload: Schema.decodeSync(HostedTurnRequest)({ text: "¿Cuánto gasté este mes?" }),
    entryId: "entry-1",
  });

  return {
    current: () => conversation,
    reads: () => reads,
    retire: (): void => {
      active = false;
    },
  };
};

it.effect("follows a slow turn past one minute and through a failed read to its reply", () =>
  Effect.gen(function* () {
    const replies: ReadonlyArray<Reply> = [
      heldRead,
      heldRead,
      heldRead,
      unavailable,
      { status: 502, body: "bad gateway", heldMs: 0 },
    ];

    const turn = submitted(
      (read) => replies[read] ?? { status: 202, body: proposalText, heldMs: 0 }
    );

    yield* advance(75_000);
    expect(turn.current().turn.tag).toBe("polling");

    yield* advance(10_000);
    expect(turn.current().turn).toEqual({ tag: "proposal", value: proposal(false) });
    expect(turn.reads()).toBe(6);
  })
);

it.effect("stops at the first settled refusal and keeps the turn recoverable", () =>
  Effect.gen(function* () {
    const turn = submitted(() => interrupted);

    yield* advance(60_000);

    expect(turn.current().turn.tag).toBe("uncertain");
    expect(turn.reads()).toBe(1);
  })
);

it.effect(
  "returns the turn to the User when the server cannot be read during its whole lifetime",
  () =>
    Effect.gen(function* () {
      const turn = submitted(() => unavailable);

      yield* advance(130_000);
      expect(turn.current().turn.tag).toBe("polling");

      yield* advance(10_000);
      expect(turn.current().turn.tag).toBe("uncertain");
      const settledReads = turn.reads();

      yield* advance(60_000);
      expect(turn.reads()).toBe(settledReads);
    })
);

it.effect("stops reading once the conversation is retired", () =>
  Effect.gen(function* () {
    const turn = submitted(() => processing);
    yield* advance(6_000);
    const reads = turn.reads();
    turn.retire();

    yield* advance(60_000);

    expect(turn.reads()).toBe(reads);
  })
);

it("archives a discarded proposal with its outcome and unblocks a new submission", () => {
  const mountedConversation = mounted({
    turn: { tag: "completed", value: proposal(true) },
    history: [{ id: "entry-1", from: "user", text: "Deja de seguir Netflix" }],
  });

  const view = mountedConversation.view();
  expect(view.display.canDiscard).toBe(true);

  discard(view);

  const state = mountedConversation.current();
  expect(state.turn).toEqual({ tag: "idle" });
  expect(state.history.map((entry) => entry.text)).toEqual([
    "Deja de seguir Netflix",
    "Voy a detener el seguimiento del plan recurrente «Netflix» ($45.900 COP al mes).",
    "Cambio descartado. No se aplicó ningún cambio.",
  ]);
  expect(mountedConversation.view().display.canSubmit).toBe(true);
});

it("keeps a pending confirmation unreachable while its delivery acknowledgement is in flight", () => {
  const held = proposal(true);

  const mountedConversation = mounted({
    turn: { tag: "confirming", value: held },
    history: [],
  });

  const view = mountedConversation.view();
  expect(view.display.canDiscard).toBe(false);

  discard(view);

  expect(mountedConversation.current()).toEqual({
    turn: { tag: "confirming", value: held },
    history: [],
  });
});

it("withholds discard while the delivery receipt is unconfirmed so the turn can settle", () => {
  const held = proposal(true);

  const mountedConversation = mounted({
    turn: { tag: "unconfirmed", value: held },
    history: [],
  });

  const view = mountedConversation.view();
  expect(view.display.canDiscard).toBe(false);
  expect(view.display.canRetryDelivery).toBe(true);

  discard(view);

  expect(mountedConversation.current()).toEqual({
    turn: { tag: "unconfirmed", value: held },
    history: [],
  });
});

it("neutralizes stale actions after discard so the challenge stays unreachable", () => {
  const mountedConversation = mounted({
    turn: { tag: "completed", value: proposal(true) },
    history: [],
  });

  const stale = mountedConversation.view();

  discard(stale);

  const reply = Option.getOrThrow(stale.display.reply);
  const decision = Option.getOrThrow(reply.decision);
  decision.confirm();
  decision.discard();
  reply.onVisible();
  stale.checkProgress();
  stale.retryDelivery();

  expect(mountedConversation.current().turn).toEqual({ tag: "idle" });
  expect(mountedConversation.calls).toEqual({ propose: 0, progress: 0, acknowledge: 0 });
});

it("offers no discard when the reply carries no pending confirmation", () => {
  const mountedConversation = mounted({
    turn: { tag: "completed", value: proposal(false) },
    history: [],
  });

  const reply = Option.getOrThrow(mountedConversation.view().display.reply);

  expect(Option.isNone(reply.decision)).toBe(true);
  expect(mountedConversation.view().display.canDiscard).toBe(false);
});
