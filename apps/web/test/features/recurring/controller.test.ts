import { expect, it, vi } from "vitest";
import {
  type Cause,
  Clock,
  DateTime,
  Deferred,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Schema,
} from "effect";
import { RegistryContext } from "@effect/atom-react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import {
  RecurringEdit,
  RecurringPlanId,
  RecurringPlanInput,
  makeFidyClient,
} from "@/transport/client";
import {
  type Edit,
  type Plan,
  currentPlan,
  planStatus,
  planToday,
} from "@/features/recurring/model";
import { recurringWorkspaceQuery, useRecurringPlanning } from "@/features/recurring/controller";
import { reactRendered, scheduledAtomWork, signalChange } from "../../support/transitions";

const planId = RecurringPlanId.make("23200000-0000-4000-8000-000000000001");

const document = {
  revision: 0,
  plans: [
    {
      id: planId,
      pauses: [],
      revisions: [
        {
          from: "2026-10-01",
          plan: {
            name: "Internet QA",
            kind: "expense",
            currency: "COP",
            amountMode: "unknown",
            frequency: "monthly",
            firstDate: "2026-10-01",
            timeZone: "America/Bogota",
          },
        },
      ],
    },
  ],
  exceptions: [],
  fulfillments: [],
  excludedTransactionIds: [],
  suggestions: [],
};

const workspace = {
  document,
  month: "2026-10",
  today: "2026-10-29",
  occurrences: [],
  previous: [],
  summary: [],
  linkedTransactions: [],
  invalidFulfillmentIds: [],
  matches: [],
  matchesComplete: true,
};

const PlanningProbe = ({
  client,
  onSaved,
  month,
  profileStale,
  duplicate,
  edit,
  plan,
}: Readonly<{
  client: ReturnType<typeof makeFidyClient>;
  onSaved: () => void;
  month: string;
  profileStale: boolean;
  duplicate: boolean;
  edit: Option.Option<Edit>;
  plan: Option.Option<Plan>;
}>): ReturnType<typeof createElement> => {
  const planning = useRecurringPlanning({
    apiClient: client,
    query: { month, view: "compact" },
    profileStale,
    profileWaiting: false,
    refreshProfile: () => undefined,
  });

  return createElement(
    "main",
    { ref: planning.mounted },
    createElement(
      "output",
      { ref: planning.admit },
      planning.saveState,
      Option.match(planning.confirmation, {
        onNone: () => "",
        onSome: (receipt) => `${receipt.name}:${receipt.action}`,
      })
    ),
    createElement(
      "button",
      {
        disabled: planning.disabled,
        onClick: () => {
          const submitted = Option.getOrElse(
            edit,
            () => ({ kind: "lifecycle", planId, date: "2026-10-29", action: "pause" }) as const
          );

          planning.save(submitted, onSaved);

          if (duplicate) {
            planning.save(submitted, onSaved);
          }

          if (Option.isNone(edit)) {
            Object.assign(submitted, { action: "stop" });
          }
        },
      },
      "Pause"
    ),
    createElement("button", { onClick: planning.retry }, "Refresh"),
    createElement(
      "output",
      { "data-standing": true },
      Option.match(plan, { onNone: () => "", onSome: planning.statusFor })
    )
  );
};

type Outcome = "confirmed" | "rejected" | "uncertain";

const saveResponse = (outcome: Outcome): Response => {
  if (outcome === "confirmed") {
    return Response.json({ data: { ...document, revision: 1 }, next: [] });
  }

  if (outcome === "rejected") {
    return Response.json(
      {
        error: { code: "validation_failed", message: "Rejected", fields: [] },
        next: [],
      },
      { status: 400 }
    );
  }

  return Response.json({});
};

type SaveProbe = Readonly<{
  container: HTMLElement;
  onSaved: ReturnType<typeof vi.fn>;
}>;

const confirmLifecycleRecovery = Effect.fnUntraced(function* ({
  container,
  pause,
  reread,
  onSaved,
}: SaveProbe &
  Readonly<{
    pause: HTMLButtonElement;
    reread: { current: Deferred.Deferred<Response> };
  }>): Effect.fn.Return<void, Cause.UnknownError> {
  yield* Effect.tryPromise(() => failReread(reread.current));
  yield* Effect.tryPromise(() => reactAssertion(() => expect(pause.disabled).toBe(true)));
  expect(onSaved).not.toHaveBeenCalled();
  reread.current = Deferred.makeUnsafe<Response>();
  yield* Effect.tryPromise(() => reactWork(() => container.querySelectorAll("button")[1]?.click()));
  yield* Effect.tryPromise(() => settleReread(reread.current));
  yield* Effect.tryPromise(() => reactAssertion(() => expect(onSaved).toHaveBeenCalledOnce()));
});

const confirmRefreshedSave = Effect.fnUntraced(function* ({
  container,
  pause,
  origin,
  onSaved,
}: SaveProbe &
  Readonly<{
    pause: () => HTMLButtonElement;
    origin: { current: Deferred.Deferred<Response> };
  }>): Effect.fn.Return<void, Cause.UnknownError> {
  yield* Effect.tryPromise(() => reactWork(() => container.querySelectorAll("button")[1]?.click()));
  yield* Effect.tryPromise(() => reactAssertion(() => expect(pause().disabled).toBe(false)));
  expect(onSaved).not.toHaveBeenCalled();
  yield* Effect.tryPromise(() => settleReread(origin.current));
  yield* Effect.tryPromise(() => reactAssertion(() => expect(onSaved).toHaveBeenCalledOnce()));
});

const recoverUncertainSave = Effect.fnUntraced(function* ({
  container,
  pause,
  render,
  failCategories,
}: Readonly<{
  container: HTMLElement;
  pause: () => HTMLButtonElement;
  render: (month: string, profileStale?: boolean) => Promise<void>;
  failCategories: (failed: boolean) => void;
}>): Effect.fn.Return<void, Cause.UnknownError> {
  expect(pause().disabled).toBe(true);
  failCategories(true);
  yield* Effect.tryPromise(() => reactWork(() => container.querySelectorAll("button")[1]?.click()));
  yield* Effect.tryPromise(() =>
    reactAssertion(() => expect(container.textContent).toContain("uncertain"))
  );
  expect(pause().disabled).toBe(true);
  failCategories(false);
  yield* Effect.tryPromise(() => render("2026-11", true));
  yield* Effect.tryPromise(() => reactWork(() => container.querySelectorAll("button")[1]?.click()));
  yield* Effect.tryPromise(() =>
    reactAssertion(() => expect(container.textContent).toContain("idle"))
  );
  expect(pause().disabled).toBe(true);
  expect(container.textContent).not.toContain("Internet QA:pause");
  yield* Effect.tryPromise(() => render("2026-11"));
  yield* Effect.tryPromise(() => reactAssertion(() => expect(pause().disabled).toBe(false)));
});

it.each(["confirmed", "rejected", "uncertain"] as const)(
  "publishes lifecycle feedback only for a confirmed save: %s",
  (outcome) =>
    Effect.runPromise(
      Effect.gen(function* () {
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        const reply = Deferred.makeUnsafe<Response>();
        const reread = { current: Deferred.makeUnsafe<Response>() };
        const onSaved = vi.fn().mockImplementation(signalChange);
        const http = planningHttp(reply, reread);

        const client = makeFidyClient({
          apiOrigin: "https://api.test.fidyapp.com",
          httpClient: Layer.succeed(HttpClient.HttpClient, http),
        });

        const registry = AtomRegistry.make();
        const container = window.document.createElement("div");
        window.document.body.append(container);
        const root = createRoot(container);

        try {
          yield* Effect.tryPromise(() =>
            reactWork(() =>
              root.render(
                createElement(
                  RegistryContext.Provider,
                  { value: registry },
                  createElement(PlanningProbe, {
                    edit: Option.none(),
                    plan: Option.none(),
                    client,
                    onSaved,
                    month: "2026-10",
                    profileStale: false,
                    duplicate: false,
                  })
                )
              )
            )
          );
          const pause = container.querySelector("button");

          if (pause === null) {
            throw new Error("Missing pause action");
          }

          yield* Effect.tryPromise(() => reactAssertion(() => expect(pause.disabled).toBe(false)));
          yield* Effect.tryPromise(() => reactWork(() => pause.click()));
          expect(container.textContent).toContain("saving");
          expect(container.textContent).not.toContain("Internet QA:pause");
          yield* Effect.tryPromise(() => settleSave(reply, outcome));
          const expected = outcome === "confirmed" ? "idleInternet QA:pause" : outcome;
          yield* Effect.tryPromise(() =>
            reactAssertion(() => expect(container.textContent).toContain(expected))
          );
          expect(onSaved).not.toHaveBeenCalled();

          yield* Match.value(outcome).pipe(
            Match.when("confirmed", () =>
              confirmLifecycleRecovery({ container, pause, reread, onSaved })
            ),
            Match.orElse(() =>
              Effect.sync(() => expect(container.textContent).not.toContain("Internet QA:pause"))
            )
          );
          yield* Match.value(outcome).pipe(
            Match.when("uncertain", () => Effect.sync(() => expect(pause.disabled).toBe(true))),
            Match.orElse(() => Effect.void)
          );
        } finally {
          yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
          container.remove();
          registry.dispose();
          vi.unstubAllGlobals();
        }
      })
    )
);

const planningHttp = (
  reply: Deferred.Deferred<Response>,
  reread: { current: Deferred.Deferred<Response> },
  initial: unknown = workspace
): HttpClient.HttpClient => {
  let submitted = false;

  return HttpClient.make((request) => {
    if (request.method === "POST") {
      submitted = true;
    }

    const response = ((): Effect.Effect<Response> => {
      if (request.method === "POST") {
        return Deferred.await(reply);
      }

      if (request.url.endsWith("/categories")) {
        return Effect.succeed(Response.json({ data: [], next: [] }));
      }

      return submitted
        ? Deferred.await(reread.current)
        : Effect.succeed(Response.json({ data: initial, next: [] }));
    })();

    return Effect.map(response, (value) => HttpClientResponse.fromWeb(request, value));
  });
};

type RecordedPlanningHttp = Readonly<{
  http: HttpClient.HttpClient;
  requests: ReadonlyArray<string>;
}>;

const recordedPlanningHttp = (
  reply: Deferred.Deferred<Response>,
  reread: { current: Deferred.Deferred<Response> }
): RecordedPlanningHttp => {
  const requests: string[] = [];
  const base = planningHttp(reply, reread);

  const http = HttpClient.make((request) => {
    if (request.method === "POST" && Predicate.isTagged(request.body, "Uint8Array")) {
      requests.push(new TextDecoder().decode(request.body.body));
      signalChange();
    }

    return base.execute(request);
  });

  return { http, requests };
};

const failReread = (reply: Deferred.Deferred<Response>): Promise<void> =>
  Promise.resolve(
    act(() =>
      reply.pipe(Deferred.succeed(Response.json({})), Effect.runPromise).then(() => undefined)
    )
  );

const settleReread = (reply: Deferred.Deferred<Response>): Promise<void> =>
  Promise.resolve(
    act(() =>
      reply
        .pipe(
          Deferred.succeed(
            Response.json({
              data: { ...workspace, document: { ...document, revision: 1 } },
              next: [],
            })
          ),
          Effect.runPromise
        )
        .then(() => undefined)
    )
  );

const reactWork = (work: () => void): Promise<void> =>
  Promise.resolve(act(() => Promise.resolve(work())));

const reactAssertion = (assertion: () => void): Promise<void> =>
  Effect.runPromise(reactRendered(assertion));

const settleSave = (
  reply: Deferred.Deferred<Response>,
  outcome: Outcome,
  response: Response = saveResponse(outcome)
): Promise<void> =>
  Promise.resolve(
    act(() => reply.pipe(Deferred.succeed(response), Effect.runPromise).then(() => undefined))
  );

it("retains equivalent mounted Recurring queries through collection and rerender while separating months", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let reads = 0;

      const http = HttpClient.make((request) => {
        reads += 1;

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              data: {
                document: {
                  revision: 0,
                  plans: [],
                  exceptions: [],
                  fulfillments: [],
                  excludedTransactionIds: [],
                  suggestions: [],
                },
                month: "2026-10",
                today: "2026-10-29",
                occurrences: [],
                previous: [],
                summary: [],
                linkedTransactions: [],
                invalidFulfillmentIds: [],
                matches: [],
                matchesComplete: true,
              },
              next: [],
            })
          )
        );
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, http),
      });

      const registry = AtomRegistry.make();

      const { source, view } = recurringWorkspaceQuery({
        apiClient: client,
        query: { month: "2026-10", view: "compact" },
      });

      const mounts = [registry.mount(view)];

      try {
        yield* AtomRegistry.getResult(registry, view);
        expect(reads).toBe(1);

        yield* Effect.yieldNow.pipe(
          Effect.andThen(Effect.sync(() => Bun.gc(true))),
          Effect.repeat({ times: 4 })
        );

        const now = yield* Clock.currentTimeMillis;
        vi.spyOn(Date, "now").mockReturnValue(now + 6000);

        const rerendered = recurringWorkspaceQuery({
          apiClient: client,
          query: { month: "2026-10", view: "compact" },
        });

        expect(rerendered.source).toBe(source);
        expect(rerendered.view).toBe(view);
        expect(
          recurringWorkspaceQuery({
            apiClient: client,
            query: { month: "2026-11", view: "compact" },
          }).view
        ).not.toBe(view);
        mounts.push(registry.mount(rerendered.view));
        yield* scheduledAtomWork(registry);
        expect(reads).toBe(1);
      } finally {
        vi.restoreAllMocks();

        for (const unmount of mounts) {
          unmount();
        }

        registry.dispose();
      }
    })
  ));

it("snapshots one exact edit before dispatch and contains a throwing visible callback", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const reply = Deferred.makeUnsafe<Response>();
      const reread = { current: Deferred.makeUnsafe<Response>() };
      const { http, requests } = recordedPlanningHttp(reply, reread);

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, http),
      });

      const registry = AtomRegistry.make();
      const container = window.document.createElement("div");
      window.document.body.append(container);
      const root = createRoot(container);

      const onSaved = vi.fn(() => {
        signalChange();
        throw new Error("Broken presentation callback");
      });

      try {
        yield* Effect.tryPromise(() =>
          reactWork(() =>
            root.render(
              createElement(
                RegistryContext.Provider,
                { value: registry },
                createElement(PlanningProbe, {
                  edit: Option.none(),
                  plan: Option.none(),
                  client,
                  onSaved,
                  month: "2026-10",
                  profileStale: false,
                  duplicate: true,
                })
              )
            )
          )
        );
        const pause = container.querySelector("button");

        if (pause === null) {
          throw new Error("Missing pause action");
        }

        yield* Effect.tryPromise(() => reactAssertion(() => expect(pause.disabled).toBe(false)));
        yield* Effect.tryPromise(() => reactWork(() => pause.click()));
        yield* Effect.tryPromise(() => reactAssertion(() => expect(requests).toHaveLength(1)));
        expect(
          yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(requests[0] ?? "")
        ).toMatchObject({
          expectedRevision: 0,
          edit: { action: "pause" },
        });
        yield* Effect.tryPromise(() => settleSave(reply, "confirmed"));
        yield* Effect.tryPromise(() => settleReread(reread.current));
        yield* Effect.tryPromise(() =>
          reactAssertion(() => expect(onSaved).toHaveBeenCalledOnce())
        );
        expect(container.textContent).toContain("idleInternet QA:pause");
      } finally {
        yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
        container.remove();
        registry.dispose();
        vi.unstubAllGlobals();
      }
    })
  ));

it.each(["confirmed", "uncertain"] as const)(
  "keeps the originating receipt separate from navigation and explicit recovery: %s",
  (outcome) =>
    Effect.runPromise(
      Effect.gen(function* () {
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        const reply = Deferred.makeUnsafe<Response>();
        const origin = { current: Deferred.makeUnsafe<Response>() };
        let submitted = false;
        let writes = 0;
        let categoryFailure = false;

        const http = HttpClient.make((request) => {
          if (request.method === "POST") {
            submitted = true;
            writes += 1;
            signalChange();
          }

          const response = ((): Effect.Effect<Response> => {
            if (request.method === "POST") {
              return Deferred.await(reply);
            }

            if (request.url.endsWith("/categories")) {
              return Effect.succeed(Response.json(categoryFailure ? {} : { data: [], next: [] }));
            }

            if (submitted && new Map(request.urlParams).get("month") === "2026-10") {
              return Deferred.await(origin.current);
            }

            return Effect.succeed(
              Response.json({
                data: {
                  ...workspace,
                  document: { ...document, revision: submitted && outcome === "confirmed" ? 9 : 0 },
                },
                next: [],
              })
            );
          })();

          return Effect.map(response, (value) => HttpClientResponse.fromWeb(request, value));
        });

        const client = makeFidyClient({
          apiOrigin: "https://api.test.fidyapp.com",
          httpClient: Layer.succeed(HttpClient.HttpClient, http),
        });

        const registry = AtomRegistry.make();
        const container = window.document.createElement("div");
        window.document.body.append(container);
        const root = createRoot(container);
        const onSaved = vi.fn().mockImplementation(signalChange);

        const render = (month: string, profileStale = false): Promise<void> =>
          reactWork(() =>
            root.render(
              createElement(
                RegistryContext.Provider,
                { value: registry },
                createElement(PlanningProbe, {
                  edit: Option.none(),
                  plan: Option.none(),
                  client,
                  onSaved,
                  month,
                  profileStale,
                  duplicate: false,
                })
              )
            )
          );

        const pause = (): HTMLButtonElement => {
          const button = container.querySelector("button");

          if (button === null) {
            throw new Error("Missing pause action");
          }

          return button;
        };

        try {
          yield* Effect.tryPromise(() => render("2026-10"));
          yield* Effect.tryPromise(() =>
            reactAssertion(() => expect(pause().disabled).toBe(false))
          );
          yield* Effect.tryPromise(() => reactWork(() => pause().click()));
          yield* Effect.tryPromise(() => render("2026-11"));
          yield* Effect.tryPromise(() => settleSave(reply, outcome));
          yield* Effect.tryPromise(() =>
            reactAssertion(() =>
              expect(container.textContent).toContain(
                outcome === "confirmed" ? "Internet QA:pause" : "uncertain"
              )
            )
          );
          expect(onSaved).not.toHaveBeenCalled();
          expect(writes).toBe(1);

          yield* Match.value(outcome).pipe(
            Match.when("confirmed", () =>
              confirmRefreshedSave({ container, pause, origin, onSaved })
            ),
            Match.orElse(() =>
              recoverUncertainSave({
                container,
                pause,
                render,
                failCategories: (failed) => {
                  categoryFailure = failed;
                },
              })
            )
          );

          expect(writes).toBe(1);
        } finally {
          yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
          container.remove();
          registry.dispose();
          vi.unstubAllGlobals();
        }
      })
    )
);

const ActionsProbe = ({
  client,
  month,
  stale,
  retain,
}: Readonly<{
  client: ReturnType<typeof makeFidyClient>;
  month: string;
  stale: boolean;
  retain: (planning: ReturnType<typeof useRecurringPlanning>) => void;
}>): ReturnType<typeof createElement> => {
  const planning = useRecurringPlanning({
    apiClient: client,
    query: { month, view: "compact" },
    profileStale: stale,
    profileWaiting: false,
    refreshProfile: () => undefined,
  });

  return createElement(
    "div",
    { ref: planning.mounted },
    createElement("output", { ref: planning.admit }, planning.saveState),
    createElement("span", {
      ref: () => {
        retain(planning);
      },
    })
  );
};

it("rejects obsolete save actions and fences acknowledged completion after disposal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const reply = Deferred.makeUnsafe<Response>();
      const reread = { current: Deferred.makeUnsafe<Response>() };
      let writes = 0;
      const base = planningHttp(reply, reread);

      const http = HttpClient.make((request) => {
        if (request.method === "POST") {
          writes += 1;
          signalChange();
        }

        return base.execute(request);
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, http),
      });

      const registry = AtomRegistry.make();
      const root = createRoot(window.document.createElement("div"));
      let planning: Option.Option<ReturnType<typeof useRecurringPlanning>> = Option.none();

      const retain = (current: ReturnType<typeof useRecurringPlanning>): void => {
        planning = Option.some(current);
        signalChange();
      };

      const render = (month: string, stale: boolean): Promise<void> =>
        reactWork(() =>
          root.render(
            createElement(
              RegistryContext.Provider,
              { value: registry },
              createElement(ActionsProbe, { client, month, stale, retain })
            )
          )
        );

      const current = (): ReturnType<typeof useRecurringPlanning> => Option.getOrThrow(planning);
      const edit = { kind: "lifecycle", planId, date: "2026-10-29", action: "pause" } as const;
      const onSaved = vi.fn().mockImplementation(signalChange);

      try {
        yield* Effect.tryPromise(() => render("2026-10", false));
        yield* Effect.tryPromise(() =>
          reactAssertion(() => expect(current().disabled).toBe(false))
        );
        const obsolete = current().save;
        yield* Effect.tryPromise(() => render("2026-11", false));
        yield* Effect.tryPromise(() =>
          reactAssertion(() => expect(current().disabled).toBe(false))
        );
        yield* Effect.tryPromise(() => reactWork(() => obsolete(edit, onSaved)));
        expect(writes).toBe(0);
        const formerlyFresh = current().save;
        yield* Effect.tryPromise(() => render("2026-11", true));
        yield* Effect.tryPromise(() => reactWork(() => formerlyFresh(edit, onSaved)));
        expect(writes).toBe(0);
        yield* Effect.tryPromise(() => render("2026-11", false));
        yield* Effect.tryPromise(() =>
          reactWork(() => {
            current().save(edit, onSaved);
            current().save(edit, onSaved);
          })
        );
        yield* Effect.tryPromise(() => reactAssertion(() => expect(writes).toBe(1)));
        yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
        yield* Effect.tryPromise(() => settleSave(reply, "confirmed"));
        yield* Effect.tryPromise(() => settleReread(reread.current));
        expect(onSaved).not.toHaveBeenCalled();
        yield* Effect.tryPromise(() => reactWork(() => current().save(edit, onSaved)));
        expect(writes).toBe(1);
      } finally {
        yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
        registry.dispose();
        vi.unstubAllGlobals();
      }
    })
  ));

it("saves a Money-bearing edit with its exact reviewed facts and confirms its visible revision", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const reply = Deferred.makeUnsafe<Response>();
      const reread = { current: Deferred.makeUnsafe<Response>() };
      const { http, requests } = recordedPlanningHttp(reply, reread);

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, http),
      });

      const registry = AtomRegistry.make();
      const root = createRoot(window.document.createElement("div"));
      let planning: Option.Option<ReturnType<typeof useRecurringPlanning>> = Option.none();

      const retain = (current: ReturnType<typeof useRecurringPlanning>): void => {
        planning = Option.some(current);
        signalChange();
      };

      const current = (): ReturnType<typeof useRecurringPlanning> => Option.getOrThrow(planning);

      const edit = yield* Schema.decodeEffect(Schema.toCodecJson(RecurringEdit))({
        kind: "edit",
        planId,
        date: "2026-10-29",
        scope: "forward",
        plan: {
          ...document.plans[0]?.revisions[0]?.plan,
          amountMode: "fixed",
          money: { amount: "12345.67", currency: "COP" },
        },
      });

      const onSaved = vi.fn().mockImplementation(signalChange);

      try {
        yield* Effect.tryPromise(() =>
          reactWork(() =>
            root.render(
              createElement(
                RegistryContext.Provider,
                { value: registry },
                createElement(ActionsProbe, { client, month: "2026-10", stale: false, retain })
              )
            )
          )
        );
        yield* Effect.tryPromise(() =>
          reactAssertion(() => expect(current().disabled).toBe(false))
        );
        yield* Effect.tryPromise(() => reactWork(() => current().save(edit, onSaved)));

        if (edit.kind === "edit") {
          Object.assign(edit.plan, { name: "Changed after save" });
        }

        yield* Effect.tryPromise(() => reactAssertion(() => expect(requests).toHaveLength(1)));
        expect(
          yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(requests[0] ?? "")
        ).toMatchObject({
          expectedRevision: 0,
          edit: {
            kind: "edit",
            plan: { name: "Internet QA", money: { amount: "12345.67", currency: "COP" } },
          },
        });
        yield* Effect.tryPromise(() => settleSave(reply, "confirmed"));
        expect(onSaved).not.toHaveBeenCalled();
        yield* Effect.tryPromise(() => settleReread(reread.current));
        yield* Effect.tryPromise(() =>
          reactAssertion(() => expect(onSaved).toHaveBeenCalledOnce())
        );
        expect(current().saveState).toBe("idle");
      } finally {
        yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
        registry.dispose();
        vi.unstubAllGlobals();
      }
    })
  ));

it("keeps future lifecycle boundaries and revisions out of today's plan standing in the effective zone", () => {
  vi.useFakeTimers();
  vi.setSystemTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-30T02:00:00Z")));

  try {
    const settings = Schema.decodeUnknownSync(RecurringPlanInput)(
      document.plans[0]?.revisions[0]?.plan
    );

    const plan: Plan = {
      id: planId,
      revisions: [
        {
          from: "2026-10-01",
          plan: {
            ...settings,
            kind: "expense",
            currency: "COP",
            amountMode: "unknown",
            frequency: "monthly",
            timeZone: settings.timeZone,
          },
        },
        {
          from: "2026-11-01",
          plan: {
            ...settings,
            name: "Future settings",
            kind: "expense",
            currency: "COP",
            amountMode: "unknown",
            frequency: "monthly",
            timeZone: Schema.decodeSync(RecurringPlanInput.fields.timeZone)("Asia/Tokyo"),
          },
        },
      ],
      pauses: [{ from: "2026-10-30" }],
      stoppedOn: "2026-11-02",
    };

    expect(planToday(plan)).toBe("2026-10-29");
    expect(planStatus(plan)).toBe("active");
    expect(currentPlan(plan).name).toBe("Internet QA");
    vi.setSystemTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-30T12:00:00Z")));
    expect(planStatus(plan)).toBe("paused");
    vi.setSystemTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-02T12:00:00Z")));
    expect(planStatus(plan)).toBe("stopped");
    expect(currentPlan(plan).name).toBe("Future settings");
    expect(
      planStatus({
        ...plan,
        stoppedOn: undefined,
        pauses: [{ from: "2026-10-30", through: "2026-10-30" }],
      })
    ).toBe("active");
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  {
    now: "2026-11-01T01:00:00Z",
    currentFrom: "2026-10-01",
    futureFrom: "2026-11-01",
    expectedDate: "2026-11-01",
  },
  {
    now: "2026-11-01T16:00:00Z",
    currentFrom: "2026-11-01",
    futureFrom: "2026-11-02",
    expectedDate: "2026-11-02",
  },
])(
  "keeps settings and standing on the same revision across zone boundaries at $now",
  ({ now, currentFrom, futureFrom, expectedDate }) => {
    vi.useFakeTimers();
    vi.setSystemTime(DateTime.toEpochMillis(DateTime.makeUnsafe(now)));

    try {
      const settings = Schema.decodeUnknownSync(RecurringPlanInput)(
        document.plans[0]?.revisions[0]?.plan
      );

      const plan: Plan = {
        id: planId,
        pauses: [],
        revisions: [
          {
            from: currentFrom,
            plan: {
              ...settings,
              name: "Current Tokyo",
              firstDate: currentFrom,
              timeZone: Schema.decodeSync(RecurringPlanInput.fields.timeZone)("Asia/Tokyo"),
            },
          },
          { from: futureFrom, plan: { ...settings, name: "Future Bogota", firstDate: futureFrom } },
        ],
      };

      expect(planToday(plan)).toBe(expectedDate);
      expect(currentPlan(plan).name).toBe("Current Tokyo");
      expect(planStatus(plan)).toBe("active");
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each(["scheduled", "paused"] as const)(
  "observes acknowledged %s standing after resume when the query refresh fails",
  (expected) =>
    Effect.runPromise(
      Effect.gen(function* () {
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        vi.spyOn(Date, "now").mockReturnValue(
          DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-11T12:00:00Z"))
        );

        const settings = yield* Schema.decodeEffect(RecurringPlanInput)({
          name: "Reviewed plan",
          kind: "expense",
          currency: "COP",
          amountMode: "unknown",
          frequency: "monthly",
          firstDate: expected === "scheduled" ? "2026-12-01" : "2026-10-01",
          timeZone: "America/Bogota",
        });

        const closed = expected === "paused" ? [{ from: "2026-11-01", through: "2026-11-20" }] : [];

        const retained: Plan = {
          id: planId,
          pauses: [...closed, { from: "2026-11-11" }],
          revisions: [
            { from: settings.firstDate, plan: settings },
            {
              from: "2027-01-01",
              plan: { ...settings, name: "Unreviewed future name", firstDate: "2027-01-01" },
            },
          ],
        };

        const reply = Deferred.makeUnsafe<Response>();
        const reread = { current: Deferred.makeUnsafe<Response>() };

        const client = makeFidyClient({
          apiOrigin: "https://api.test.fidyapp.com",
          httpClient: Layer.succeed(
            HttpClient.HttpClient,
            planningHttp(reply, reread, {
              ...workspace,
              document: { ...document, revision: 1, plans: [retained] },
            })
          ),
        });

        const registry = AtomRegistry.make();
        const container = window.document.createElement("div");
        window.document.body.append(container);
        const root = createRoot(container);
        const onSaved = vi.fn().mockImplementation(signalChange);

        try {
          yield* Effect.tryPromise(() =>
            reactWork(() =>
              root.render(
                createElement(
                  RegistryContext.Provider,
                  { value: registry },
                  createElement(PlanningProbe, {
                    month: "2026-10",
                    profileStale: false,
                    duplicate: false,
                    client,
                    onSaved,
                    plan: Option.some(retained),
                    edit: Option.some<Edit>({
                      kind: "lifecycle",
                      planId,
                      date: "2026-11-11",
                      action: "resume",
                    }),
                  })
                )
              )
            )
          );
          const button = container.querySelector("button");

          if (button === null) {
            throw new Error("Missing lifecycle action");
          }

          yield* Effect.tryPromise(() => reactAssertion(() => expect(button.disabled).toBe(false)));
          yield* Effect.tryPromise(() => reactWork(() => button.click()));
          yield* Effect.tryPromise(() =>
            settleSave(
              reply,
              "confirmed",
              Response.json({
                data: {
                  ...document,
                  revision: 2,
                  plans: [
                    {
                      ...retained,
                      pauses: [...closed, { from: "2026-11-11", through: "2026-11-11" }],
                    },
                  ],
                },
                next: [],
              })
            )
          );
          yield* Effect.tryPromise(() => failReread(reread.current));
          yield* Effect.tryPromise(() => reactAssertion(() => expect(button.disabled).toBe(true)));
          expect(container.querySelector("[data-standing]")?.textContent).toBe(expected);
          expect(container.textContent).toContain("Reviewed plan:resume");
          expect(container.textContent).not.toContain("Unreviewed future name");
          expect(onSaved).not.toHaveBeenCalled();
        } finally {
          yield* Effect.tryPromise(() => reactWork(() => root.unmount()));
          container.remove();
          registry.dispose();
          vi.restoreAllMocks();
          vi.unstubAllGlobals();
        }
      })
    )
);
