import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { reportBrowserDefect } from "@/transport/browser-defects";
import { useSession } from "./session-context";

type LogoutTrigger = (input: Readonly<{ onLoggedOut: () => void }>) => void;

const createLogoutOperation =
  <A, E, R>(
    logout: Effect.Effect<A, E, R>
  ): ((input: Readonly<{ onLoggedOut: () => void }>) => Effect.Effect<void, never, R>) =>
  ({ onLoggedOut }) =>
    logout.pipe(Effect.andThen(Effect.sync(onLoggedOut)), Effect.orDie);

const completeLogoutNavigation = ({
  completeLogout,
  navigate,
  runLogout,
}: Readonly<{
  completeLogout: () => void;
  navigate: () => Promise<void>;
  runLogout: LogoutTrigger;
}>): void => {
  runLogout({
    onLoggedOut: () => {
      completeLogout();
      navigate().catch(() => reportBrowserDefect("navigation_failed"));
    },
  });
};

export type LogoutAction = Readonly<{ waiting: boolean; failed: boolean; onLogout: () => void }>;

export const useLogoutAction = (request: "logout" | "logoutEverywhere"): LogoutAction => {
  const router = useRouter();
  const { completeLogout } = useSession();
  const { webAuthClient } = router.options.context;

  const [logout] = useState(() =>
    webAuthClient.runtime.fn<{ onLoggedOut: () => void }>()(
      webAuthClient.pipe(
        Effect.flatMap((client) => client.browserLogin[request]()),
        createLogoutOperation
      )
    )
  );

  const status = useAtomValue(logout);
  const runLogout = useAtomSet(logout);

  return {
    waiting: status.waiting,
    failed: AsyncResult.isFailure(status) && !Cause.hasInterruptsOnly(status.cause),
    onLogout: () => {
      if (status.waiting) return;
      completeLogoutNavigation({
        completeLogout,
        navigate: () => router.navigate({ to: "/login", reloadDocument: true }),
        runLogout,
      });
    },
  };
};
