import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Logout02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import { AsyncResult } from "effect/reactivity";
import { type JSX, useState } from "react";
import { completeLogoutNavigation, createLogoutOperation } from "@/session/logout";
import { useSession } from "@/session/session-context";
import { Alert, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { cn } from "@/ui/class-names";

const SteadyLabel = ({
  waiting,
  idle,
  pending,
}: Readonly<{ waiting: boolean; idle: string; pending: string }>): JSX.Element => (
  <span className="grid">
    <span className={cn("col-start-1 row-start-1", waiting && "invisible")}>{idle}</span>
    <span className={cn("col-start-1 row-start-1", !waiting && "invisible")}>{pending}</span>
  </span>
);

const LogoutEverywhereFailed = (): JSX.Element => (
  <Alert variant="destructive" role="alert">
    <AlertTitle>No pudimos confirmar el cierre de tus sesiones</AlertTitle>
    <AlertDescription>Revisa tu conexión e intenta de nuevo.</AlertDescription>
  </Alert>
);

export const LogoutEverywhereFeature = (): JSX.Element => {
  const router = useRouter();
  const { completeLogout } = useSession();
  const { webAuthClient } = router.options.context;

  const [logout] = useState(() =>
    webAuthClient.runtime.fn<{ onLoggedOut: () => void }>()(
      webAuthClient.pipe(
        Effect.flatMap((client) => client.browserLogin.logoutEverywhere()),
        createLogoutOperation
      )
    )
  );

  const status = useAtomValue(logout);
  const failed = AsyncResult.isFailure(status) && !Cause.hasInterruptsOnly(status.cause);
  const runLogout = useAtomSet(logout);

  const onLogout = (): void => {
    if (status.waiting) return;
    completeLogoutNavigation({
      completeLogout,
      navigate: () => router.navigate({ to: "/login", reloadDocument: true }),
      runLogout,
    });
  };

  return (
    <section aria-label="Sesiones" className="settings-section">
      <div className="settings-section-icon" aria-hidden="true">
        <HugeiconsIcon icon={Logout02Icon} size={30} strokeWidth={1.5} />
      </div>
      <div className="settings-section-body">
        <h2 className="settings-section-title">Sesiones</h2>
        <p className="settings-section-description">
          Cierra tu sesión en este navegador, en otros navegadores y en la app de Fidy de todos tus
          dispositivos. Tendrás que iniciar sesión de nuevo en cada uno.
        </p>
        <div className="settings-section-actions">
          {failed ? <LogoutEverywhereFailed /> : null}
          <div>
            <Button
              contentLayout="wrap"
              disabled={status.waiting}
              onClick={onLogout}
              type="button"
              variant="outline"
            >
              <SteadyLabel
                waiting={status.waiting}
                idle="Cerrar sesión en todos los dispositivos"
                pending="Cerrando sesiones…"
              />
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
};
