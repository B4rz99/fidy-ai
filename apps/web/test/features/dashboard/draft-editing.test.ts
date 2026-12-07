import { type Cause, Effect, Option, Schema } from "effect";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DashboardEdit, WidgetId } from "@/transport/client";
import { DashboardView } from "@fidy/server/client";
import { type DashboardEditor, DashboardViewComponent } from "@/features/dashboard/view";

const flushReact = (work: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(work)));

const decodeEdit = Schema.decodeUnknownSync(DashboardEdit);

const firstId = WidgetId.make("f1d1a000-0000-4000-8000-000000000801");

const view = Schema.decodeSync(DashboardView)({
  title: "Tablero",
  context: {
    serviceMarket: "CO",
    timeZone: "America/Bogota",
    locale: "es-CO",
    calculatedAt: "2026-12-05T22:35:05.771Z",
  },
  layout: {
    kind: "leaf",
    widget: {
      widget: { id: firstId, type: "transaction-list", limit: 10, title: "Movimientos" },
      result: { transactions: [] },
    },
  },
});

const addWidgetEdit = decodeEdit({
  op: "add-widget",
  widget: {
    id: WidgetId.make("f1d1a000-0000-4000-8000-000000000802"),
    type: "transaction-list",
    limit: 10,
    title: "Nuevo widget",
  },
  at: "bottom",
});

type Harness = Readonly<{
  editor: DashboardEditor;
  saved: { count: number };
  discarded: { count: number };
}>;

const makeEditor = (overrides: Partial<DashboardEditor>): Harness => {
  const saved = { count: 0 };
  const discarded = { count: 0 };

  const editor: DashboardEditor = {
    catalog: [],
    error: Option.none(),
    onGesture: (): void => undefined,
    save: (): Promise<boolean> => {
      saved.count += 1;

      return Promise.resolve(true);
    },
    discard: (): void => {
      discarded.count += 1;
    },
    saving: false,
    dirty: true,
    disabled: false,
    draftEdits: [],
    ...overrides,
  };

  return { editor, saved, discarded };
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const render = (
  harness: Harness,
  initialEditing: boolean
): Effect.Effect<HTMLElement, Cause.UnknownError> =>
  Effect.gen(function* () {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    const rootRoute = createRootRoute();

    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () =>
        createElement(DashboardViewComponent, {
          editor: Option.some(harness.editor),
          view,
          initialEditing,
        }),
    });

    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    yield* flushReact(() => root.render(createElement(RouterProvider, { router })));

    return container;
  });

const click = (element: Element): Effect.Effect<void, Cause.UnknownError> =>
  flushReact(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));

const findButton = (container: HTMLElement, label: string): Option.Option<HTMLElement> =>
  Option.fromUndefinedOr(
    [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent.trim() === label
    )
  );

const button = (
  container: HTMLElement,
  label: string
): Effect.Effect<HTMLElement, Cause.UnknownError> =>
  Effect.tryPromise(() =>
    vi.waitFor(() => {
      const found = findButton(container, label);

      if (Option.isNone(found)) throw new Error(`missing button: ${label}`);

      return found.value;
    })
  );

const absent = (container: HTMLElement, label: string): boolean =>
  Option.isNone(findButton(container, label));

it("shows Personalizar outside editing and Guardar/Cancelar inside it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = makeEditor({});
      const container = yield* render(harness, false);

      expect(button(container, "Personalizar")).toBeDefined();
      expect(
        [...container.querySelectorAll("button")].some(
          (control) => control.textContent === "Guardar"
        )
      ).toBe(false);

      const editing = yield* render(harness, true);

      expect(button(editing, "Guardar")).toBeDefined();
      expect(button(editing, "Cancelar")).toBeDefined();
    })
  ));

it("keeps Guardar disabled without draft edits and enables it with a draft", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const clean = yield* render(makeEditor({ dirty: false, draftEdits: [] }), true);
      const cleanSave = yield* button(clean, "Guardar");
      expect(cleanSave.hasAttribute("disabled")).toBe(true);

      const dirty = yield* render(makeEditor({ draftEdits: [addWidgetEdit] }), true);
      const dirtySave = yield* button(dirty, "Guardar");
      expect(dirtySave.hasAttribute("disabled")).toBe(false);
    })
  ));

it("commits the draft through save and exits editing when the batch applies", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = makeEditor({ draftEdits: [addWidgetEdit] });
      const container = yield* render(harness, true);

      const control = yield* button(container, "Guardar");
      yield* click(control);
      yield* Effect.tryPromise(() => vi.waitFor(() => expect(harness.saved.count).toBe(1)));

      yield* button(container, "Personalizar");
    })
  ));

it("stays in editing when the batch is rejected", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = makeEditor({
        draftEdits: [addWidgetEdit],
        save: () => Promise.resolve(false),
      });

      const container = yield* render(harness, true);

      const control = yield* button(container, "Guardar");
      yield* click(control);
      yield* Effect.tryPromise(() =>
        vi.waitFor(() => {
          if (Option.isNone(findButton(container, "Guardar"))) {
            throw new Error("Guardar disappeared");
          }
        })
      );

      expect(absent(container, "Personalizar")).toBe(true);
    })
  ));

it("discards the draft and exits editing through Cancelar", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = makeEditor({ draftEdits: [addWidgetEdit] });
      const container = yield* render(harness, true);

      const control = yield* button(container, "Cancelar");
      yield* click(control);

      expect(harness.discarded.count).toBe(1);
      yield* button(container, "Personalizar");
    })
  ));

it("renders pending draft widgets as placeholders instead of inventing data", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = makeEditor({ draftEdits: [addWidgetEdit] });
      const container = yield* render(harness, true);

      yield* Effect.tryPromise(() =>
        vi.waitFor(() =>
          expect(container.textContent).toContain("Los datos se calculan al guardar.")
        )
      );

      expect(container.textContent).toContain("Nuevo widget");
    })
  ));
