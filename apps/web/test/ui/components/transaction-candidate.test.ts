import { type Cause, Effect, Option } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TransactionCandidate } from "@/ui/components/transaction-candidate";

const reactWork = (work: () => void): Promise<void> => Promise.resolve(act(work));

const render = (
  context: Option.Option<string>,
  container: HTMLElement
): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() =>
    reactWork(() =>
      createRoot(container).render(
        createElement(TransactionCandidate, {
          name: "Internet QA",
          date: "5 nov 2026",
          notes: "Pago mensual",
          amount: "COP 45.000",
          inflow: false,
          selected: false,
          disabled: false,
          onSelect: () => undefined,
          context,
        })
      )
    )
  );

const mounted = (): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);

  return container;
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders the distinction context inside the row button so its accessible name includes it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

      const container = mounted();

      yield* render(Option.some("Ocurrió 14:32 · Registrada el 5 nov 2026, 15:02"), container);

      const row = container.querySelector("button");

      expect(row?.textContent).toContain("Ocurrió 14:32");
      expect(row?.textContent).toContain("Registrada el 5 nov 2026, 15:02");
      expect(row?.querySelector('[data-transaction-candidate="context"]')).not.toBeNull();
    })
  ));

it("renders no context line for visually unique rows", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

      const container = mounted();

      yield* render(Option.none(), container);

      expect(container.querySelector('[data-transaction-candidate="context"]')).toBeNull();
      expect(container.querySelector("button")?.textContent).toContain("Internet QA");
    })
  ));
