import { RegistryContext } from "@effect/atom-react";
import { RouterContextProvider } from "@tanstack/react-router";
import { Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { it } from "@effect/vitest";
import { type JSX, StrictMode, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, vi } from "vitest";
import { createWebRouter } from "@/app/routes";
import {
  ProviderGate,
  ProviderPurpose,
  ProviderSignInState,
  useProviderSignIn,
} from "@/features/provider-sign-in/code";
import { SessionContext } from "@/session/session-context";
import { makeFidyClient, makeWebAuthClient } from "@/transport/client";
import { makeHostedTurnClient } from "@/transport/hosted-turn-client";

const reactWork = (work: () => void): Promise<void> => Promise.resolve(act(work));

const click = (element: Option.Option<HTMLElement>): Promise<void> =>
  reactWork(() => {
    if (Option.isSome(element)) element.value.click();
  });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const SignInProbe = (): JSX.Element => {
  const { mounted, ...signIn } = useProviderSignIn({
    purpose: Option.some(ProviderPurpose.Account({ intent: "login" })),
    gate: ProviderGate.Open(),
    onSettled: () => undefined,
  });

  const issue = ProviderSignInState.$is("Ready")(signIn.state)
    ? Option.getOrElse(signIn.state.issue, () => "none")
    : "none";

  return createElement(
    "div",
    { ref: mounted },
    createElement(
      "button",
      {
        type: "button",
        disabled: !signIn.available,
        onClick: () => signIn.choose("google"),
      },
      "Continuar con Google"
    ),
    createElement("output", null, `${signIn.state._tag}:${issue}`)
  );
};

type HookPage = Readonly<{
  container: HTMLDivElement;
  render: () => Promise<void>;
  dispose: () => Promise<void>;
}>;

const hookPage = (): HookPage => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const http = HttpClient.make(() => Effect.never);

  const options = {
    apiOrigin: "https://api.test.fidyapp.com",
    httpClient: Layer.succeed(HttpClient.HttpClient, http),
  };

  const registry = AtomRegistry.make();

  const router = createWebRouter({
    apiClient: makeFidyClient(options),
    webAuthClient: makeWebAuthClient(options),
    hostedTurnClient: makeHostedTurnClient(options),
    sessionBinding: "provider-sign-in-hook-test",
    registry,
    history: Option.none(),
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  return {
    container,
    render: (): Promise<void> =>
      reactWork(() =>
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(
              SessionContext.Provider,
              {
                value: Option.some({
                  authentication: "signed-out" as const,
                  completeLogin: (): void => undefined,
                  completeLogout: (): void => undefined,
                  expireAuthentication: (): void => undefined,
                  replaceAuthenticationLifetime: (): void => undefined,
                }),
              },
              createElement(
                RegistryContext.Provider,
                { value: registry },
                createElement(RouterContextProvider, {
                  router,
                  children: createElement(SignInProbe),
                })
              )
            )
          )
        )
      ),
    dispose: (): Promise<void> =>
      reactWork(() => root.unmount()).then(() => {
        registry.dispose();
        container.remove();
      }),
  };
};

const openPopup = (close: () => void): void => {
  vi.spyOn(window, "open").mockImplementation(() => {
    const frame = document.createElement("iframe");
    document.body.append(frame);

    if (frame.contentWindow === null) throw new Error("Missing popup window");

    return new Proxy(frame.contentWindow, {
      get: (target, property): (() => void) | boolean | Location => {
        if (property === "close") return close;

        if (property === "closed") return target.closed;

        if (property === "location") return target.location;

        throw new Error("Unexpected window property " + String(property));
      },
    });
  });
};

it.effect(
  "activates the mounted owner and observes a blocked popup through the external store",
  () =>
    Effect.gen(function* () {
      vi.spyOn(window, "open").mockReturnValue(null);
      const page = hookPage();

      try {
        yield* Effect.tryPromise(page.render);
        const button = Option.fromNullishOr(page.container.querySelector<HTMLElement>("button"));

        expect(page.container.querySelector("button")?.disabled).toBe(false);

        yield* Effect.tryPromise(() => click(button));

        expect(page.container.querySelector("output")?.textContent).toBe("Ready:popupBlocked");
      } finally {
        yield* Effect.tryPromise(page.dispose);
      }
    })
);

it.effect("closes the popup when the mounted owner unmounts", () =>
  Effect.gen(function* () {
    const close = vi.fn();
    openPopup(close);
    const page = hookPage();

    try {
      yield* Effect.tryPromise(page.render);
      const button = Option.fromNullishOr(page.container.querySelector<HTMLElement>("button"));
      yield* Effect.tryPromise(() => click(button));

      expect(page.container.querySelector("output")?.textContent).toBe("Pending:none");
    } finally {
      yield* Effect.tryPromise(page.dispose);
    }

    expect(close).toHaveBeenCalled();
  })
);
