import { RegistryContext } from "@effect/atom-react";
import { it } from "@effect/vitest";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { type Cause, Deferred, Effect, Layer, Option, Schema } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { HttpClient, HttpClientResponse, UrlParams } from "effect/http";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeAll, expect, vi } from "vitest";
import { BrowserSessionBindingSchema, makeFidyClient, makeWebAuthClient } from "@/transport/client";
import { makeHostedTurnClient } from "@/transport/hosted-turn-client";
import { PrivacyTransactionFeature, TransactionListFeature } from "@/features/transactions/feature";
import { SessionContext } from "@/session/session-context";
import { transactionEntryConsent } from "@/session/transaction-entry";
import { initialApplicationValues } from "@/app/initial-values";
import { makeProviderPoller } from "@/browser/provider-popup";
import { createWebRouter } from "@/app/routes";
import { preloadDashboardView } from "@/features/dashboard/code";
import { rendered } from "../support/transitions";

const observedAt = Date.parse("2026-11-08T12:00:00Z");

const profile = {
  data: {
    id: "10000000-0000-4000-8000-000000000001",
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: "America/Bogota",
    createdAt: "2026-01-01T00:00:00.000Z",
    trialPeriod: { startedAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-01-08T00:00:00.000Z" },
  },
  next: [],
  categories: [],
};

const initial = Schema.decodeUnknownSync(BrowserSessionBindingSchema)({
  binding: "20000000-0000-4000-8000-000000000001",
  initial: {
    status: "Granted",
    withdrawal: null,
    profile,
    providerCredential: "established",
    whatsapp: { status: "connected" },
  },
});

const revoked = {
  status: "Revoked",
  withdrawal: { reference: "30000000-0000-4000-8000-000000000001", occurredAtMs: observedAt },
};

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.tryPromise(() => import("@/app/transactions-page"));
      yield* Effect.tryPromise(() => TransactionListFeature.preload());
      yield* Effect.tryPromise(() => PrivacyTransactionFeature.preload());
      yield* Effect.tryPromise(() => preloadDashboardView());
    })
  )
);

afterEach(() => vi.useRealTimers());

type HistoryEntry = Readonly<{
  id: string;
  categoryId: string;
  counterparty: string;
  money: Readonly<{ amount: string; currency: string }>;
  direction: string;
  occurredAt: string;
  createdAt: string;
  revision: number;
}>;

type EntryControl = {
  consent: "Granted" | "Revoked" | "Unavailable";
  transactions: Option.Option<Deferred.Deferred<void>>;
  history: ReadonlyArray<HistoryEntry>;
};

type EntryFixture = Readonly<{
  router: ReturnType<typeof createWebRouter>;
  registry: AtomRegistry.AtomRegistry;
  webAuthClient: ReturnType<typeof makeWebAuthClient>;
  requests: Array<Readonly<{ method: string; path: string; search: string }>>;
  control: EntryControl;
  transactionsRead: Effect.Effect<void>;
  finishPreparation: () => Effect.Effect<void, Cause.UnknownError>;
}>;

const emptyPeriod = {
  requested: "this-month",
  from: "2026-11-01T05:00:00Z",
  toExclusive: "2026-12-01T05:00:00Z",
  timeZone: "America/Bogota",
};

type DashboardLeaf<Widget, Result> = Readonly<{
  weight: number;
  node: Readonly<{ kind: "leaf"; widget: Readonly<{ widget: Widget; result: Result }> }>;
}>;

const emptyWidget = <Widget, Result>(
  widget: Widget,
  result: Result
): DashboardLeaf<Widget, Result> => ({
  weight: 1,
  node: { kind: "leaf", widget: { widget, result } },
});

const emptyDashboard = {
  title: "Mi tablero",
  context: {
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: "America/Bogota",
    calculatedAt: "2026-11-08T12:00:00Z",
  },
  layout: {
    kind: "split",
    axis: "row",
    children: [
      emptyWidget(
        {
          id: "24000000-0000-4000-8000-000000000301",
          type: "spending-chart",
          title: "Gastos por categoría",
          groupBy: "category",
          period: "this-month",
        },
        { appliedPeriod: emptyPeriod, buckets: [] }
      ),
      emptyWidget(
        {
          id: "24000000-0000-4000-8000-000000000302",
          type: "budget-bar",
          categoryId: "24000000-0000-4000-8000-000000000242",
          currency: "COP",
        },
        {
          availability: "missing-budget",
          appliedPeriod: emptyPeriod,
          category: { id: "24000000-0000-4000-8000-000000000242", label: "Restaurantes" },
          currency: "COP",
        }
      ),
      emptyWidget(
        {
          id: "24000000-0000-4000-8000-000000000303",
          type: "transaction-list",
          title: "Transacciones recientes",
          limit: 5,
        },
        { transactions: [] }
      ),
      emptyWidget(
        {
          id: "24000000-0000-4000-8000-000000000304",
          type: "custom-metric",
          title: "Ingresos y gastos del mes",
          label: "Ingresos y gastos del mes",
          aggregation: "sum",
          period: "this-month",
        },
        { appliedPeriod: emptyPeriod, moneyGroups: [] }
      ),
    ],
  },
};

const entryResponse = (path: string, history: ReadonlyArray<HistoryEntry>): Response => {
  if (path === "/transactions") return Response.json({ data: history, next: [] });

  if (path === "/dashboard/view") return Response.json({ data: emptyDashboard, next: [] });

  return Response.json(profile);
};

const entryFixture = (age: Option.Option<number>, entry = "/app/transactions"): EntryFixture => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(observedAt + Option.getOrElse(age, () => 0));
  const requests: Array<Readonly<{ method: string; path: string; search: string }>> = [];

  const control: EntryControl = {
    consent: "Granted",
    transactions: Option.none(),
    history: [],
  };

  const transactionsRead = Deferred.makeUnsafe<void>();

  const http = HttpClient.make((request) => {
    const url = new URL(request.url);
    requests.push({
      method: request.method,
      path: url.pathname,
      search: UrlParams.toString(request.urlParams),
    });

    if (url.pathname === "/transactions") Deferred.doneUnsafe(transactionsRead, Effect.void);
    const consent = url.pathname === "/web/consent";

    return Effect.gen(function* () {
      if (url.pathname === "/transactions" && Option.isSome(control.transactions)) {
        yield* Deferred.await(control.transactions.value);
      }

      if (consent) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            control.consent === "Revoked" ? revoked : { status: "Granted", withdrawal: null },
            { status: control.consent === "Unavailable" ? 503 : 200 }
          )
        );
      }

      return HttpClientResponse.fromWeb(request, entryResponse(url.pathname, control.history));
    });
  });

  const options = {
    apiOrigin: "https://api.test.fidyapp.com",
    httpClient: Layer.succeed(HttpClient.HttpClient, http),
  };

  const apiClient = makeFidyClient(options);
  const webAuthClient = makeWebAuthClient(options);

  const registry = AtomRegistry.make({
    initialValues: Option.isNone(age)
      ? []
      : initialApplicationValues({
          apiClient,
          makePoll: makeProviderPoller,
          webAuthClient,
          initial: {
            binding: initial.binding ?? "none",
            initial: initial.initial,
            receivedAt: observedAt,
          },
        }),
  });

  const router = createWebRouter({
    apiClient,
    webAuthClient,
    hostedTurnClient: makeHostedTurnClient(options),
    sessionBinding: initial.binding ?? "none",
    registry,
    history: Option.some(createMemoryHistory({ initialEntries: [entry] })),
  });

  const finishPreparation = (): Effect.Effect<void, Cause.UnknownError> =>
    Effect.gen(function* () {
      yield* Effect.tryPromise(() =>
        Promise.resolve(router.state.matches.at(-1)?.loaderData?.preparation)
      );
      expect(router.state.matches.at(-1)?.status).toBe("success");
    });

  return {
    router,
    registry,
    webAuthClient,
    requests,
    control,
    transactionsRead: Deferred.await(transactionsRead),
    finishPreparation,
  };
};

it.live.each([0, 399])(
  "the initial Transactions entry uses its %i ms bootstrap once and keeps its observation time",
  (age) =>
    Effect.gen(function* () {
      const fixture = entryFixture(Option.some(age));
      const { router, registry, webAuthClient, control, requests, finishPreparation } = fixture;

      try {
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        const consent = registry.get(transactionEntryConsent(webAuthClient));
        expect(AsyncResult.isSuccess(consent) && consent.timestamp).toBe(observedAt);
        expect(requests.filter((request) => request.path === "/web/consent")).toEqual([]);
        yield* Effect.tryPromise(() => router.navigate({ to: "/settings/privacy" }));
        control.consent = "Revoked";
        requests.length = 0;
        yield* Effect.tryPromise(() => router.navigate({ to: "/app/transactions" }));
        yield* finishPreparation();
        expect(requests.map((request) => request.path)).toEqual(["/web/consent"]);
      } finally {
        registry.dispose();
      }
    })
);

it.live.each([400, -1])(
  "a %i ms bootstrap cannot admit ordinary queries before a fresh Consent check",
  (age) =>
    Effect.gen(function* () {
      const { router, registry, control, requests, finishPreparation } = entryFixture(
        Option.some(age)
      );

      control.consent = "Revoked";

      try {
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        expect(requests.map((request) => request.path)).toEqual(["/web/consent"]);
      } finally {
        registry.dispose();
      }
    })
);

it.live(
  "month navigation keeps the entry Consent and prepares the new Colombian calendar period",
  () =>
    Effect.gen(function* () {
      const { router, registry, requests, finishPreparation } = entryFixture(Option.some(0));

      try {
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        requests.length = 0;
        yield* Effect.tryPromise(() =>
          router.navigate({ to: "/app/transactions", search: { month: "2026-10" } })
        );
        yield* finishPreparation();
        expect(requests.map((request) => request.path)).toEqual(["/transactions"]);
        expect(requests[0]?.search).toContain("2026-10-01T05%3A00%3A00.000Z");
        expect(requests[0]?.search).toContain("2026-11-01T05%3A00%3A00.000Z");
      } finally {
        registry.dispose();
      }
    })
);

it.live(
  "a failed re-entry refresh retains Granted only as stale data and admits no ordinary query",
  () =>
    Effect.gen(function* () {
      const { router, registry, webAuthClient, control, requests, finishPreparation } =
        entryFixture(Option.none());

      try {
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        yield* Effect.tryPromise(() => router.navigate({ to: "/settings/privacy" }));
        control.consent = "Unavailable";
        requests.length = 0;
        yield* Effect.tryPromise(() => router.navigate({ to: "/app/transactions" }));
        yield* finishPreparation();
        const consent = registry.get(transactionEntryConsent(webAuthClient));
        expect(AsyncResult.isFailure(consent)).toBe(true);
        expect(consent.pipe(AsyncResult.value, Option.getOrThrow).status).toBe("Granted");
        expect(requests.map((request) => request.path)).toEqual(["/web/consent"]);
      } finally {
        registry.dispose();
      }
    })
);

it.live(
  "a cancelled entry cannot spend the initial handoff or donate ordinary preparation to the next entry",
  () =>
    Effect.gen(function* () {
      const { router, registry, requests, finishPreparation } = entryFixture(Option.some(0));

      const { TransactionsPage } = yield* Effect.tryPromise(
        () => import("@/app/transactions-page")
      );

      const cancelled = AbortSignal.abort();

      try {
        const retired = yield* Effect.tryPromise(() =>
          TransactionsPage.prepareEntry({
            context: router.options.context,
            search: {},
            cause: "enter",
            preload: false,
            signal: cancelled,
          })
        );

        yield* Effect.tryPromise(() => Promise.resolve(retired?.preparation));
        expect(retired).toBeUndefined();
        expect(requests).toEqual([]);
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        expect(requests.filter((request) => request.path === "/web/consent")).toEqual([]);
      } finally {
        registry.dispose();
      }
    })
);

it.live(
  "entry authority resolves before ordinary data and departure retires the returned preparation",
  () =>
    Effect.gen(function* () {
      const { router, registry, control, requests, transactionsRead } = entryFixture(
        Option.some(0)
      );

      const release = Deferred.makeUnsafe<void>();
      control.transactions = Option.some(release);

      try {
        yield* Effect.tryPromise(() => router.load());
        expect(router.state.matches.at(-1)?.status).toBe("success");
        const preparation = router.state.matches.at(-1)?.loaderData?.preparation;
        expect(preparation).toBeDefined();

        const expectOrdinaryRequest = (): void => {
          expect(requests.map((request) => request.path)).toEqual(["/transactions"]);
        };

        yield* transactionsRead;
        expectOrdinaryRequest();
        yield* Effect.tryPromise(() => router.navigate({ to: "/settings/privacy" }));
        yield* Effect.tryPromise(() => Promise.resolve(preparation));
        expect(router.state.location.pathname).toBe("/settings/privacy");
        expect(requests.every((request) => request.method === "GET")).toBe(true);
      } finally {
        yield* Deferred.succeed(release, undefined);
        registry.dispose();
      }
    })
);

const historyEntry = (counterparty: string, occurredAt: string, amount: string): HistoryEntry => ({
  id: `24000000-0000-4000-8000-${occurredAt.slice(8, 13).replace("T", "0")}0000000`,
  categoryId: "24000000-0000-4000-8000-000000000242",
  counterparty,
  money: { amount, currency: "COP" },
  direction: "outflow",
  occurredAt,
  createdAt: occurredAt,
  revision: 0,
});

type RenderedApplication = Readonly<{
  container: HTMLDivElement;
  work: (task: () => void) => Effect.Effect<void, Cause.UnknownError>;
  render: () => Effect.Effect<void, Cause.UnknownError>;
  dispose: () => Effect.Effect<void, Cause.UnknownError>;
}>;

const signedIn = Option.some({
  authentication: "signed-in" as const,
  completeLogin: (): void => undefined,
  completeLogout: (): void => undefined,
  expireAuthentication: (): void => undefined,
  replaceAuthenticationLifetime: (): void => undefined,
});

const renderApplication = (
  router: EntryFixture["router"],
  registry: EntryFixture["registry"]
): RenderedApplication => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 901px)",
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  }));

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const work = (task: () => void): Effect.Effect<void, Cause.UnknownError> =>
    Effect.tryPromise(() => Promise.resolve(act(task)));

  return {
    container,
    work,
    render: () =>
      work(() =>
        root.render(
          createElement(
            SessionContext.Provider,
            { value: signedIn },
            createElement(
              RegistryContext.Provider,
              { value: registry },
              createElement(RouterProvider, { router })
            )
          )
        )
      ),
    dispose: () =>
      work(() => root.unmount()).pipe(
        Effect.andThen(
          Effect.sync(() => {
            registry.dispose();
            container.remove();
            vi.unstubAllGlobals();
          })
        )
      ),
  };
};

const ledgerOrder = (container: HTMLElement): ReadonlyArray<string> =>
  Array.from(container.querySelectorAll("tbody tr"), (item) =>
    item.getAttribute("data-date-group") === "true"
      ? (item.querySelector("span")?.textContent ?? "")
      : (["Mercado Zeta", "Café Alba", "Uber", "Banco Bogotá"].find((name) =>
          item.textContent.includes(name)
        ) ?? "")
  );

const sortChoices = (): ReadonlyArray<HTMLElement> =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));

it.live(
  "states that a counterparty sort applies inside each day while days stay newest first",
  () =>
    Effect.gen(function* () {
      const { router, registry, control, finishPreparation } = entryFixture(Option.some(0));

      control.history = [
        historyEntry("Mercado Zeta", "2026-11-02T20:00:00Z", "84000"),
        historyEntry("Café Alba", "2026-11-02T15:00:00Z", "12500"),
        historyEntry("Banco Bogotá", "2026-11-01T20:00:00Z", "9000"),
        historyEntry("Uber", "2026-11-01T15:00:00Z", "23900"),
      ];

      const { container, work, render, dispose } = renderApplication(router, registry);

      try {
        yield* Effect.tryPromise(() => router.load());
        yield* finishPreparation();
        yield* render();

        const trigger = yield* rendered(() => {
          const sort = container.querySelector<HTMLElement>("#transaction-sort");
          expect(ledgerOrder(container)).toHaveLength(6);

          return sort;
        });

        expect(trigger?.textContent).toBe("Más recientes");
        yield* work(() => trigger?.click());
        expect(sortChoices().map((item) => item.textContent.trim())).toEqual([
          "Más recientes",
          "Contraparte A–Z en cada día",
          "Contraparte Z–A en cada día",
          "Categoría A–Z en cada día",
        ]);

        yield* work(() => sortChoices()[2]?.click());
        expect(trigger?.textContent).toBe("Contraparte Z–A en cada día");
        expect(ledgerOrder(container)).toEqual([
          "2 de noviembre de 2026",
          "Mercado Zeta",
          "Café Alba",
          "1 de noviembre de 2026",
          "Uber",
          "Banco Bogotá",
        ]);
        expect(
          Array.from(
            container.querySelectorAll('[aria-label="Totales del día por moneda"]'),
            (totals) => totals.textContent
          )
        ).toEqual(["COP -96.500,00", "COP -32.900,00"]);
      } finally {
        yield* dispose();
      }
    })
);

const rowControls = (container: HTMLElement): ReadonlyArray<HTMLElement> =>
  Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-transaction-slot="transaction-identity-control"]'
    )
  );

const chosenRows = (container: HTMLElement): ReadonlyArray<boolean> =>
  rowControls(container).map((control) => control.getAttribute("aria-pressed") === "true");

it.live("keeps earlier choices while Transactions are selected one after another", () =>
  Effect.gen(function* () {
    const { router, registry, control, finishPreparation } = entryFixture(Option.some(0));

    control.history = [
      historyEntry("Mercado Zeta", "2026-11-02T20:00:00Z", "84000"),
      historyEntry("Café Alba", "2026-11-02T15:00:00Z", "12500"),
      historyEntry("Uber", "2026-11-01T15:00:00Z", "23900"),
    ];

    const { container, work, render, dispose } = renderApplication(router, registry);

    try {
      yield* Effect.tryPromise(() => router.load());
      yield* finishPreparation();
      yield* render();

      const edit = yield* rendered(() => {
        const button = container.querySelector<HTMLElement>('[aria-label="Editar varias"]');
        expect(button?.hasAttribute("disabled")).toBe(false);

        return button;
      });

      yield* work(() => edit?.click());
      yield* work(() => rowControls(container)[0]?.click());
      yield* work(() => rowControls(container)[2]?.click());
      expect(chosenRows(container)).toEqual([true, false, true]);
      expect(container.textContent).toContain("2 seleccionadas");

      yield* work(() => rowControls(container)[0]?.click());
      expect(chosenRows(container)).toEqual([false, false, true]);
      expect(container.textContent).toContain("1 seleccionadas");
    } finally {
      yield* dispose();
    }
  })
);

const rowPixels = 72;

const laidOutHeight = (element: Element): number =>
  element.matches('[data-transaction-slot="transaction-gap"]')
    ? Number.parseFloat(element.getAttribute("style")?.replace("height:", "") ?? "0")
    : rowPixels;

const layOutLedger = (): ((top: number) => void) => {
  let scrolled = 0;

  const boxOf = (element: Element): DOMRect => {
    if (!element.matches("tbody > tr")) return new DOMRect(0, -scrolled, 0, rowPixels);
    const rows = Array.from(element.parentElement?.children ?? []);
    const above = rows.slice(0, rows.indexOf(element)).map(laidOutHeight);
    const top = above.reduce((sum, height) => sum + height, 0) - scrolled;

    return new DOMRect(0, top, 0, laidOutHeight(element));
  };

  vi.stubGlobal("CSS", { supports: (): boolean => true });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    return boxOf(this);
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
    this: HTMLElement
  ) {
    return Object.assign([boxOf(this)], { item: () => null });
  });

  return (top) => {
    scrolled = top;
    window.dispatchEvent(new Event("scroll"));
  };
};

const shownAmounts = (container: HTMLElement): ReadonlyArray<string> =>
  Array.from(
    container.querySelectorAll("tr[data-state] td:last-child"),
    (cell) => cell.textContent
  );

it.live("a long ledger shows the Transactions being read and keeps the focused one", () =>
  Effect.gen(function* () {
    const { router, registry, control, finishPreparation } = entryFixture(Option.some(0));

    control.history = Array.from({ length: 400 }, (_, index) => ({
      ...historyEntry("Mercado Zeta", "2026-11-02T20:00:00Z", String(1000 + index)),
      id: `24000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    }));

    const { container, work, render, dispose } = renderApplication(router, registry);
    const scrollTo = layOutLedger();

    try {
      yield* Effect.tryPromise(() => router.load());
      yield* finishPreparation();
      yield* render();
      yield* rendered(() => expect(shownAmounts(container)).toContain("COP -1.000,00"));
      expect(shownAmounts(container)).not.toContain("COP -1.300,00");

      const focused = rowControls(container)[4];
      yield* work(() => focused?.focus());
      yield* work(() => scrollTo(300 * rowPixels));
      expect(shownAmounts(container)).toContain("COP -1.300,00");
      expect(shownAmounts(container)).not.toContain("COP -1.100,00");
      expect(document.activeElement).toBe(focused);
      expect(focused?.isConnected).toBe(true);

      yield* work(() => scrollTo(0));
      expect(shownAmounts(container).slice(0, 3)).toEqual([
        "COP -1.000,00",
        "COP -1.001,00",
        "COP -1.002,00",
      ]);
    } finally {
      yield* dispose();
      vi.restoreAllMocks();
    }
  })
);

const panelHeadings = (container: HTMLElement): ReadonlyArray<string> =>
  Array.from(container.querySelectorAll("h2"), (heading) => heading.textContent);

const emptyCardActions = (container: HTMLElement): ReadonlyArray<HTMLAnchorElement> =>
  Array.from(container.querySelectorAll<HTMLAnchorElement>("main a")).filter((action) =>
    action.textContent.includes("Registrar una transacción")
  );

it.live("each empty dashboard card offers to register a transaction in its own words", () =>
  Effect.gen(function* () {
    const { router, registry } = entryFixture(Option.some(0), "/app/dashboard");
    const { container, work, render, dispose } = renderApplication(router, registry);

    try {
      yield* Effect.tryPromise(() => router.load());
      yield* render();

      const actions = yield* rendered(() => {
        const found = emptyCardActions(container);
        expect(found).toHaveLength(3);

        return found;
      });

      expect(actions.map((action) => action.getAttribute("aria-label"))).toEqual([
        "Registrar una transacción para Gastos por categoría",
        "Registrar una transacción para Transacciones recientes",
        "Registrar una transacción para Ingresos y gastos del mes",
      ]);
      expect(container.textContent).not.toContain("El gráfico aparecerá");
      expect(container.textContent).not.toContain("Restaurantes · COP");
      expect(container.textContent).not.toContain("Ir a Presupuestos");
      expect(container.textContent).toContain("No hay presupuesto para este mes");

      yield* work(() => actions[1]?.click());
      yield* rendered(() => {
        expect(router.state.location.pathname).toBe("/app/transactions");
        expect(panelHeadings(container)).toContain("Registrar transacción");
      });
    } finally {
      yield* dispose();
    }
  })
);

it.live("a saved confirmation shows once across leaving Transactions and coming back", () =>
  Effect.gen(function* () {
    const { router, registry, finishPreparation } = entryFixture(Option.some(0));
    const { container, work, render, dispose } = renderApplication(router, registry);
    const confirmation = "Transacción registrada";
    const laterConfirmation = "Cambios guardados";

    const confirmations = (): ReadonlyArray<Element> =>
      Array.from(container.querySelectorAll("[data-sonner-toast]")).filter((element) =>
        element.textContent.includes(confirmation)
      );

    const visit = (
      to: "/app/dashboard" | "/app/transactions"
    ): Effect.Effect<void, Cause.UnknownError> =>
      work(() => {
        router.navigate({ to }).catch(() => undefined);
      });

    try {
      yield* Effect.tryPromise(() => router.load());
      yield* finishPreparation();
      yield* render();
      yield* work(() => toast.success(confirmation, { duration: Infinity }));

      const shown = yield* rendered(() => {
        const found = confirmations();
        expect(found).toHaveLength(1);

        return found;
      });

      yield* visit("/app/dashboard");
      yield* rendered(() => expect(emptyCardActions(container)).toHaveLength(3));

      yield* visit("/app/transactions");
      yield* rendered(() => expect(container.querySelector("#transaction-sort")).not.toBeNull());
      yield* work(() => toast.success(laterConfirmation, { duration: Infinity }));
      yield* rendered(() => expect(container.textContent).toContain(laterConfirmation));
      expect(confirmations()).toHaveLength(1);
      expect(confirmations()[0]).toBe(shown[0]);
    } finally {
      yield* work(() => toast.dismiss());
      yield* dispose();
    }
  })
);
