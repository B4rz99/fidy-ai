import { browserSessionBindingPath } from "@fidy/server/browser-transport";

type ResponseOutcome = Promise<PromiseSettledResult<Response>>;

const successfulResponseStatus = 200;

const initialRequestDeadlineMilliseconds = 10000;

export type InitialBrowserRequest = Readonly<{
  apiOrigin: string;
  context: boolean;
  transactions: boolean;
  url: string;
  result: ResponseOutcome;
  cancel: () => void;
  release: () => void;
  isCurrent: () => boolean;
  signal: AbortSignal;
  takeResponse: (url: string, network: () => ResponseOutcome) => ResponseOutcome;
}>;

const requestLifetime = (): Pick<
  InitialBrowserRequest,
  "cancel" | "release" | "isCurrent" | "signal"
> => {
  const controller = new AbortController();
  let current = true;

  return {
    cancel: (): void => {
      current = false;
      controller.abort();
    },
    release: () => undefined,
    isCurrent: () => current,
    signal: controller.signal,
  };
};

export const settleResponse = (
  nativeFetch: typeof globalThis.fetch,
  ...args: Parameters<typeof globalThis.fetch>
): ResponseOutcome =>
  nativeFetch(...args).then<PromiseSettledResult<Response>, PromiseSettledResult<Response>>(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason })
  );

const send = (
  url: string,
  signal: AbortSignal,
  nativeFetch: typeof globalThis.fetch
): ResponseOutcome =>
  settleResponse(nativeFetch, url, {
    credentials: "include",
    priority: "high",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(initialRequestDeadlineMilliseconds)]),
  });

export const beginInitialBrowserRequest = ({
  apiOrigin,
  context,
  transactions,
}: Readonly<{
  apiOrigin: string;
  context: boolean;
  transactions: boolean;
}>): InitialBrowserRequest => {
  const lifetime = requestLifetime();
  const nativeFetch = globalThis.fetch;
  const identity = new URL(browserSessionBindingPath, apiOrigin).href;
  const url = new URL(identity);

  if (context) url.searchParams.set("context", transactions ? "transactions" : "application");
  const result = send(url.href, lifetime.signal, nativeFetch);

  const recheck = context
    ? result.then((outcome): ResponseOutcome =>
        outcome.status === "fulfilled" &&
        outcome.value.status === successfulResponseStatus &&
        lifetime.isCurrent()
          ? send(identity, lifetime.signal, nativeFetch)
          : Promise.resolve({
              status: "rejected",
              reason: new DOMException("No prepared recheck", "AbortError"),
            })
      )
    : undefined;

  const claimed = new Set<string>();
  let recheckUsable = true;

  const takeResponse = (requested: string, network: () => ResponseOutcome): ResponseOutcome => {
    if (claimed.has(requested)) {
      if (requested === url.href) recheckUsable = false;

      return network();
    }

    if (requested === url.href) {
      claimed.add(requested);

      return result;
    }

    if (requested === identity && recheck !== undefined && recheckUsable) {
      claimed.add(requested);

      return recheck;
    }

    return network();
  };

  return { apiOrigin, context, transactions, url: url.href, result, ...lifetime, takeResponse };
};
