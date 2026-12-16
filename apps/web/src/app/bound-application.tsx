import { type HostedTurnClient, makeHostedTurnClient } from "@/transport/hosted-turn-client";
import type { BrowserSessionLifetime } from "@/transport/session-binding";
import type { BrowserSessionObservation } from "@/transport/session-entry";
import { makeProviderPoller } from "@/browser/provider-popup";
import { initialApplicationValues } from "./initial-values";
import { RegistryContext, RegistryProvider } from "@effect/atom-react";
import { RouterProvider } from "@tanstack/react-router";
import { Option } from "effect";
import { useCallback, useContext, useState } from "react";
import type { JSX } from "react";
import { useSession } from "@/session/session-context";
import { SubscriptionEnrollmentLifetime } from "@/session/subscription-enrollment-lifetime";
import {
  type FidyClient,
  type WebAuthClient,
  makeFidyClient,
  makeSubscriptionEnrollmentClient,
  makeWebAuthClient,
} from "@/transport/client";
import { createWebRouter } from "./routes";

type Clients = Readonly<{
  apiClient: FidyClient;
  webAuthClient: WebAuthClient;
  hostedTurnClient: HostedTurnClient;
}>;

const makeClients = ({
  apiOrigin,
  session,
  expired,
}: Readonly<{
  apiOrigin: string;
  session: BrowserSessionLifetime;
  expired: () => void;
}>): Clients => ({
  apiClient: makeFidyClient({ apiOrigin, session, observer: { onAuthenticationExpired: expired } }),
  webAuthClient: makeWebAuthClient({ apiOrigin, session }),
  hostedTurnClient: makeHostedTurnClient({ apiOrigin, session }),
});

const AuthenticationRouter = ({
  clients,
  session,
}: Readonly<{ clients: Clients; session: BrowserSessionLifetime }>): JSX.Element => {
  const registry = useContext(RegistryContext);

  const [router] = useState(() =>
    createWebRouter({
      ...clients,
      registry,
      sessionBinding: session.binding,
      history: Option.none(),
    })
  );

  return <RouterProvider router={router} />;
};

export const BoundApplication = ({
  apiOrigin,
  session,
  initial,
}: Readonly<{
  apiOrigin: string;
  session: BrowserSessionLifetime;
  initial: BrowserSessionObservation;
}>): JSX.Element => {
  const { expireAuthentication } = useSession();

  const [clients] = useState(() =>
    makeClients({ apiOrigin, session, expired: expireAuthentication })
  );

  const [initialValues] = useState(() =>
    initialApplicationValues({ ...clients, initial, makePoll: makeProviderPoller })
  );

  const makeEnrollmentClient = useCallback(
    () => makeSubscriptionEnrollmentClient({ apiOrigin, session }),
    [apiOrigin, session]
  );

  return (
    <RegistryProvider initialValues={initialValues}>
      <SubscriptionEnrollmentLifetime makeClient={makeEnrollmentClient}>
        <AuthenticationRouter clients={clients} session={session} />
      </SubscriptionEnrollmentLifetime>
    </RegistryProvider>
  );
};
