import { PendingRead } from "@/ui/components/pending-read";
import { SubscriptionCancellationManagement } from "./cancellation";
import { cancellationManagementAtom, subscriptionStatusQuery } from "./cancellation-command";
import { Button } from "@/ui/components/button";
import { Alert, AlertDescription, AlertTitle } from "@/ui/components/alert";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { lazyRouteComponent, useRouter } from "@tanstack/react-router";
import { Data, Array as EffectArray, Match, Option, Predicate } from "effect";
import { Atom } from "effect/reactivity";
import { type EnrollmentInteraction, createEnrollmentInteraction } from "./interaction";
import { SubscriptionConsentBoundary } from "./consent-boundary";
import { DaviplataAuthorizationLock } from "./daviplata-activity";
import { type JSX, type RefCallback, Suspense, useContext, useState } from "react";
import { useSession } from "@/session/session-context";
import { useSubscriptionEnrollmentClient } from "@/session/subscription-enrollment-context";
import { presentCanonicalQuery } from "@/transport/canonical-query";
import { type FidyClient } from "@/transport/client";
import { CanonicalQueryRetry } from "@/ui/canonical-query-feedback";
import {
  type SubscriptionOfferPresentation,
  type SubscriptionOffers,
  paymentMethodCopy,
  presentSubscriptionOffer,
} from "./presentation";
import { type EnrollmentGateway, createEnrollmentGateway } from "./enrollment-gateway";
import { OffersPreviewContext } from "./fixture-context";
import { ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  OfferSelection,
  PaymentMethodSelection,
  SubscriptionStandingView,
  SubscriptionSummary,
  SubscriptionTerms,
  SubscriptionWorkspace,
} from "./workspace";
import { StandingViewState } from "./view-state";

type SubscriptionOffersPageState = Data.TaggedEnum<{
  Initial: {};
  Loading: {};
  Ready: Readonly<{ offers: SubscriptionOffers }>;
  Refreshing: Readonly<{ offers: SubscriptionOffers }>;
  RefreshFailure: Readonly<{
    offers: SubscriptionOffers;
    onRetry: () => void;
    waiting: boolean;
  }>;
  AuthenticationRequired: {};
  LoadFailure: Readonly<{
    boundaryFailure: boolean;
    onRetry: () => void;
    waiting: boolean;
  }>;
}>;

const SubscriptionOffersPageState = Data.taggedEnum<SubscriptionOffersPageState>();

const PaymentDetails = lazyRouteComponent(() => import("./payment-details"), "PaymentDetails");

type SubscriptionStandingPresentation = Readonly<{
  state: StandingViewState;
  refresh: () => void;
  management: JSX.Element;
}>;

const hasNonTrialPro = (state: StandingViewState): boolean =>
  Predicate.isTagged(state, "Ready") &&
  state.standing.accessTier === "pro" &&
  (state.standing.hasProGrant || Option.isSome(state.standing.paidSubscription));

const showBillingManagement = (state: StandingViewState): boolean =>
  !Predicate.isTagged(state, "Ready") ||
  !state.standing.hasProGrant ||
  Option.isSome(state.standing.paidSubscription);

type ReadyOffersProps = Readonly<{
  standing: SubscriptionStandingPresentation;
  offers: SubscriptionOffers;
  gateway: Option.Option<EnrollmentGateway>;
}>;

type SubscriptionSelection = EnrollmentInteraction &
  Readonly<{
    presented: ReadonlyArray<SubscriptionOfferPresentation>;
    selectedOffer: Option.Option<SubscriptionOfferPresentation>;
  }>;

const useSubscriptionSelection = ({ offers, gateway }: ReadyOffersProps): SubscriptionSelection => {
  const authorizationLock = DaviplataAuthorizationLock.use();

  const [atom] = useState(() =>
    createEnrollmentInteraction({
      offers,
      gateway,
      authorizationLock,
    })
  );

  const interaction = useAtomValue(atom);
  const presented = offers.map(presentSubscriptionOffer);

  const selectedOffer = interaction.checkoutPrice.pipe(
    Option.map(presentSubscriptionOffer),
    Option.orElse(() =>
      Option.flatMap(interaction.selectedId, (id) =>
        EffectArray.findFirst(presented, (offer) => offer.id === id)
      )
    )
  );

  const currentSelection = offers.some((offer) =>
    Option.contains(interaction.selectedId, offer.id)
  );

  const act = (action: () => void): void => {
    interaction.updateOffers(offers);
    action();
  };

  return {
    ...interaction,
    canContinue:
      !interaction.disabled &&
      currentSelection &&
      interaction.enabledMethods.includes(interaction.method),
    selectPrice: (id) => act(() => interaction.selectPrice(id)),
    selectMethod: (method) => act(() => interaction.selectMethod(method)),
    continueToPayment: () => act(interaction.continueToPayment),
    prepare: (replacing) => act(() => interaction.prepare(replacing)),
    presented,
    selectedOffer,
    changeSelection: (): boolean => {
      const changed = interaction.changeSelection();

      if (changed) {
        requestAnimationFrame(() => document.getElementById("subscription-period-title")?.focus());
      }

      return changed;
    },
  };
};

const methodAvailabilityMessage = (
  selection: Pick<SubscriptionSelection, "methodsWaiting" | "methodsFailed">
): string => {
  if (selection.methodsFailed) return "No pudimos consultar los métodos de pago. Intenta de nuevo.";

  return "No hay métodos de pago disponibles en este momento.";
};

const OfferOverview = ({
  selection,
  terms,
}: Readonly<{
  selection: SubscriptionSelection;
  terms: SubscriptionOfferPresentation;
}>): JSX.Element => (
  <>
    <OfferSelection
      disabled={selection.disabled}
      presented={selection.presented}
      selectedId={selection.selectedId}
      select={selection.selectPrice}
    />
    <SubscriptionTerms offer={terms} />
    <PaymentMethodSelection
      enabledMethods={selection.enabledMethods}
      selected={selection.method}
      disabled={selection.disabled}
      select={selection.selectMethod}
    />
    {selection.enabledMethods.length === 0 && (
      <div>
        {selection.methodsWaiting ? (
          <PendingRead label="Consultando métodos de pago" />
        ) : (
          <p aria-live="polite" className="subscription-muted">
            {methodAvailabilityMessage(selection)}
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={selection.methodsWaiting}
          onClick={selection.refreshMethods}
        >
          Actualizar métodos
        </Button>
      </div>
    )}
    <div className="subscription-continue">
      <Button type="button" disabled={!selection.canContinue} onClick={selection.continueToPayment}>
        {paymentMethodCopy[selection.method].continueLabel}
      </Button>
    </div>
  </>
);

const Checkout = ({
  selection,
  gateway,
}: Readonly<{
  selection: SubscriptionSelection;
  gateway: Option.Option<EnrollmentGateway>;
}>): JSX.Element => (
  <>
    <div className="subscription-back">
      <Button
        variant="ghost"
        type="button"
        disabled={selection.disabled}
        onClick={selection.changeSelection}
      >
        <HugeiconsIcon icon={ArrowLeft01Icon} size={22} aria-hidden="true" />
        Cambiar selección
      </Button>
    </div>
    {Option.match(selection.selectedOffer, {
      onNone: () => null,
      onSome: (offer) => (
        <Suspense fallback={<PendingRead label="Cargando formulario" />}>
          <PaymentDetails
            key={`${selection.method}:${offer.id}`}
            gateway={gateway}
            offer={offer}
            method={selection.method}
            enrollment={selection.enrollment}
            busy={selection.busy}
            failed={selection.failed}
            needsRecovery={selection.needsRecovery}
            awaitingObservation={selection.awaitingObservation}
            prepare={selection.prepare}
            submit={selection.submit}
            refresh={selection.refresh}
            onDaviplataSubmitted={selection.submittedDaviplata}
            onDaviplataUncertain={selection.uncertainDaviplata}
          />
        </Suspense>
      ),
    })}
  </>
);

const useEnrollmentLifetime = (interaction: EnrollmentInteraction): RefCallback<HTMLDivElement> => {
  const [lifetimeRef] = useState<RefCallback<HTMLDivElement>>(
    () => (): ReturnType<RefCallback<HTMLDivElement>> => interaction.mount()
  );

  return lifetimeRef;
};

const showCheckout = (selection: EnrollmentInteraction, standing: StandingViewState): boolean =>
  selection.checkout &&
  (selection.disabled || !Predicate.isTagged(standing, "Ready") || !standing.standing.hasProGrant);

const ReadyOffersContent = (props: ReadyOffersProps): JSX.Element => {
  const selection = useSubscriptionSelection(props);
  const lifetimeRef = useEnrollmentLifetime(selection);
  const { standing } = props;
  const paid = hasNonTrialPro(standing.state);
  const resolved = Predicate.isTagged(standing.state, "Ready");
  const checkout = showCheckout(selection, standing.state);

  return (
    <div
      ref={lifetimeRef}
      className="subscription-columns"
      data-checkout={checkout}
      data-method={selection.method}
      data-paid={paid}
    >
      <div className="subscription-main">
        {checkout ? (
          <Checkout selection={selection} gateway={props.gateway} />
        ) : (
          <>
            <SubscriptionStandingView state={standing.state} onRetry={standing.refresh} />
            {showBillingManagement(standing.state) && standing.management}
            {resolved && !paid && (
              <OfferOverview
                selection={selection}
                terms={presentSubscriptionOffer(props.offers[0])}
              />
            )}
          </>
        )}
      </div>
      {resolved && (
        <SubscriptionSummary
          offer={selection.selectedOffer}
          checkout={checkout}
          paid={paid}
          granted={standing.state.standing.hasProGrant}
        />
      )}
    </div>
  );
};

const ReadyOffers = ({ offers, gateway, standing }: ReadyOffersProps): JSX.Element => (
  <DaviplataAuthorizationLock.Provider>
    <ReadyOffersContent gateway={gateway} offers={offers} standing={standing} />
  </DaviplataAuthorizationLock.Provider>
);

const AuthenticationRequired = (): JSX.Element => (
  <Alert>
    <AlertTitle>Inicia sesión para activar Pro</AlertTitle>
    <AlertDescription className="flex flex-col items-start gap-3">
      <p>Vincula este navegador con tu cuenta de Fidy para continuar.</p>
      <Button render={<a aria-label="Iniciar sesión" href="/login" />} size="sm">
        Iniciar sesión
      </Button>
    </AlertDescription>
  </Alert>
);

const LoadFailure = ({
  boundaryFailure,
  onRetry,
  waiting,
}: Readonly<{
  boundaryFailure: boolean;
  onRetry: () => void;
  waiting: boolean;
}>): JSX.Element => (
  <CanonicalQueryRetry
    description="Intenta de nuevo en unos momentos."
    onRetry={onRetry}
    retryLabel="Reintentar carga"
    retryingLabel="Reintentando…"
    title={boundaryFailure ? "No pudimos comunicarnos con Fidy" : "No pudimos cargar las ofertas"}
    waiting={waiting}
  />
);

const OffersRefreshFeedback = ({
  state,
}: Readonly<{ state: SubscriptionOffersPageState }>): JSX.Element => (
  <>
    {Predicate.isTagged(state, "Refreshing") ? (
      <p aria-live="polite" className="sr-only">
        Actualizando ofertas…
      </p>
    ) : null}
    {Predicate.isTagged(state, "RefreshFailure") ? (
      <CanonicalQueryRetry
        description="Mostramos las últimas ofertas disponibles."
        onRetry={state.onRetry}
        retryLabel="Reintentar actualización"
        retryingLabel="Reintentando…"
        title="No pudimos actualizar las ofertas"
        waiting={state.waiting}
      />
    ) : null}
  </>
);

const SubscriptionOffersContent = ({
  state,
  gateway,
  standing,
}: Readonly<{
  standing: SubscriptionStandingPresentation;
  state: SubscriptionOffersPageState;
  gateway: Option.Option<EnrollmentGateway>;
}>): JSX.Element => {
  const ready = ({
    offers,
  }: Data.TaggedEnum.Value<
    SubscriptionOffersPageState,
    "Ready" | "Refreshing" | "RefreshFailure"
  >): JSX.Element => (
    <>
      <OffersRefreshFeedback state={state} />
      <ReadyOffers gateway={gateway} offers={offers} standing={standing} />
    </>
  );

  return SubscriptionOffersPageState.$match(state, {
    Initial: () => <PendingRead label="Cargando ofertas" />,
    Loading: () => <PendingRead label="Cargando ofertas" />,
    Ready: ready,
    Refreshing: ready,
    RefreshFailure: ready,
    AuthenticationRequired: () => <AuthenticationRequired />,
    LoadFailure: ({ boundaryFailure, onRetry, waiting }) => (
      <LoadFailure boundaryFailure={boundaryFailure} onRetry={onRetry} waiting={waiting} />
    ),
  });
};

const StandingWithoutOffers = ({
  standing,
  children,
}: Readonly<{
  standing: SubscriptionStandingPresentation;
  children: JSX.Element;
}>): JSX.Element => (
  <div className="subscription-columns" data-paid={hasNonTrialPro(standing.state)}>
    <div className="subscription-main">
      <SubscriptionStandingView state={standing.state} onRetry={standing.refresh} />
      {showBillingManagement(standing.state) && standing.management}
      <div className="subscription-offers-feedback">{children}</div>
    </div>
    {Predicate.isTagged(standing.state, "Ready") && (
      <SubscriptionSummary
        paid={hasNonTrialPro(standing.state)}
        granted={standing.state.standing.hasProGrant}
        offer={Option.none()}
        checkout={false}
      />
    )}
  </div>
);

export const SubscriptionOffersView = ({
  state,
  gateway,
  standing,
}: Readonly<{
  state: SubscriptionOffersPageState;
  gateway: Option.Option<EnrollmentGateway>;
  standing: SubscriptionStandingPresentation;
}>): JSX.Element => {
  const content = <SubscriptionOffersContent gateway={gateway} state={state} standing={standing} />;

  const hasOfferContent =
    Predicate.isTagged(state, "Ready") ||
    Predicate.isTagged(state, "Refreshing") ||
    Predicate.isTagged(state, "RefreshFailure") ||
    Predicate.isTagged(state, "AuthenticationRequired");

  return (
    <SubscriptionWorkspace>
      {hasOfferContent ? (
        content
      ) : (
        <StandingWithoutOffers standing={standing}>{content}</StandingWithoutOffers>
      )}
    </SubscriptionWorkspace>
  );
};

const subscriptionOffersQuery = Atom.family((client: FidyClient) =>
  client.query("subscription", "listSubscriptionOffers", {})
);

const useSubscriptionStanding = (): SubscriptionStandingPresentation => {
  const router = useRouter();
  const client = router.options.context.apiClient;
  const [cancellation] = useState(() => client.pipe(cancellationManagementAtom));
  const query = subscriptionStatusQuery(client);
  const status = useAtomValue(query);
  const refresh = useAtomRefresh(query);
  const view = presentCanonicalQuery(status);

  return {
    state: Match.valueTags(view, {
      Initial: () => StandingViewState.Initial(),
      Failure: () => StandingViewState.Failure(),
      Ready: ({ value }) => StandingViewState.Ready({ standing: value.data }),
    }),
    refresh,
    management: <SubscriptionCancellationManagement command={cancellation} />,
  };
};

const readyOffersState = ({
  offers,
  refreshFailure,
  refreshing,
  onRetry,
}: Readonly<{
  offers: SubscriptionOffers;
  refreshFailure: boolean;
  refreshing: boolean;
  onRetry: () => void;
}>): SubscriptionOffersPageState => {
  if (refreshFailure) {
    return SubscriptionOffersPageState.RefreshFailure({ offers, onRetry, waiting: refreshing });
  }

  if (refreshing) {
    return SubscriptionOffersPageState.Refreshing({ offers });
  }

  return SubscriptionOffersPageState.Ready({ offers });
};

const AuthorizedSubscriptionOffers = (): JSX.Element => {
  const router = useRouter();
  const { authentication } = useSession();
  const standing = useSubscriptionStanding();
  const enrollmentClient = useSubscriptionEnrollmentClient();
  const [gateway] = useState(() => createEnrollmentGateway(enrollmentClient));
  const previewOffers = useContext(OffersPreviewContext);
  const offers = subscriptionOffersQuery(router.options.context.apiClient);
  const result = useAtomValue(offers);
  const refresh = useAtomRefresh(offers);

  if (authentication === "expired") {
    return (
      <SubscriptionOffersView
        standing={standing}
        gateway={Option.none()}
        state={SubscriptionOffersPageState.AuthenticationRequired()}
      />
    );
  }

  const queryState = presentCanonicalQuery(result);

  return Match.valueTags(queryState, {
    Initial: ({ waiting }) => (
      <SubscriptionOffersView
        standing={standing}
        gateway={Option.none()}
        state={
          waiting ? SubscriptionOffersPageState.Loading() : SubscriptionOffersPageState.Initial()
        }
      />
    ),
    Failure: ({ failure, waiting }) => (
      <SubscriptionOffersView
        standing={standing}
        gateway={Option.none()}
        state={SubscriptionOffersPageState.LoadFailure({
          boundaryFailure: !Predicate.isTagged(failure, "DeclaredFailure"),
          onRetry: refresh,
          waiting,
        })}
      />
    ),
    Ready: ({ value, refreshFailure, waiting }) => (
      <SubscriptionOffersView
        standing={standing}
        gateway={Option.some(gateway)}
        state={readyOffersState({
          offers: previewOffers(value.data),
          refreshFailure: Option.isSome(refreshFailure),
          refreshing: waiting,
          onRetry: refresh,
        })}
      />
    ),
  });
};

export const SubscriptionOffersFeature = (): JSX.Element => (
  <SubscriptionConsentBoundary>
    <AuthorizedSubscriptionOffers />
  </SubscriptionConsentBoundary>
);

SubscriptionOffersFeature.preloadInteractions = (): Promise<void> =>
  Promise.resolve(PaymentDetails.preload?.()).then(() => undefined);
