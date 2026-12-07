import { DateTime, Duration, Option } from "effect";
import { type JSX } from "react";
import {
  AuthenticationProvider,
  type OAuthReview,
  PATLifetimeDays,
  type PATScope,
  patLifetimeDayOptions,
} from "@/transport/client";
import { Button } from "@/ui/components/button";
import { OAuthClient, OAuthNotice } from "@/ui/components/oauth-review";
import { Checkbox } from "@/ui/components/checkbox";
import { AccessAction, AccessConsent, AccessMethodIcon } from "@/ui/components/access";

import { formatExpiration } from "./expiration";

type ReviewProps = Readonly<{
  review: OAuthReview;
  cancel: () => void;
  cancelling: boolean;
  connecting: boolean;
  connect: () => void;
  connectProvider: (provider: AuthenticationProvider) => void;
  acceptConsent: (accepted: boolean) => void;
  consentAccepted: boolean;
  providerIssue: Option.Option<"failed" | "popupBlocked">;
  pendingProvider: Option.Option<AuthenticationProvider>;
  scopes: ReadonlyArray<PATScope>;
  days: PATLifetimeDays;
  toggle: (scope: PATScope, checked: boolean) => void;
  select: (days: PATLifetimeDays) => void;
}>;

const PermissionChoices = (
  input: Readonly<{
    permissions: OAuthReview["permissions"];
    disabled: boolean;
    scopes: ReadonlySet<PATScope>;
    toggle: (scope: PATScope, checked: boolean) => void;
  }>
): JSX.Element => (
  <fieldset className="oauth-permissions" disabled={input.disabled}>
    <legend>Permisos solicitados</legend>
    {input.permissions.map((permission) => (
      <label
        className="oauth-permission"
        htmlFor={`oauth-${permission.scope}`}
        key={permission.scope}
      >
        <Checkbox
          id={`oauth-${permission.scope}`}
          disabled={input.disabled}
          checked={input.scopes.has(permission.scope)}
          onCheckedChange={(checked) => input.toggle(permission.scope, checked)}
        />
        <span>
          <span className="oauth-permission-label">{permission.label}</span>
          <span className="oauth-permission-description">{permission.description}</span>
        </span>
      </label>
    ))}
  </fieldset>
);

const DurationChoices = (
  input: Readonly<{
    days: PATLifetimeDays;
    select: (days: PATLifetimeDays) => void;
    disabled: boolean;
  }>
): JSX.Element => (
  <fieldset className="oauth-duration" disabled={input.disabled}>
    <legend>Duración</legend>
    {patLifetimeDayOptions.map((option) => (
      <Button
        aria-pressed={input.days === option}
        key={option}
        type="button"
        variant={input.days === option ? "default" : "outline"}
        onClick={() => input.select(PATLifetimeDays.make(option))}
      >
        {option} días
      </Button>
    ))}
  </fieldset>
);

const ReviewActions = ({
  review,
  scopes,
  connect,
  connectProvider,
  connecting,
  cancelling,
  cancel,
  consentAccepted,
  pendingProvider,
}: Pick<
  ReviewProps,
  | "review"
  | "scopes"
  | "connect"
  | "connectProvider"
  | "connecting"
  | "cancelling"
  | "cancel"
  | "consentAccepted"
  | "pendingProvider"
>): JSX.Element => {
  const disabled = scopes.length === 0 || cancelling || connecting;

  return (
    <div className="oauth-actions">
      {review.visitor === "unknown" ? (
        AuthenticationProvider.literals.map((provider) => (
          <AccessAction
            disabled={disabled || !consentAccepted}
            key={provider}
            kind="provider"
            type="button"
            onClick={() => connectProvider(provider)}
          >
            <AccessMethodIcon method={provider} />
            {connecting && Option.isSome(pendingProvider) && pendingProvider.value === provider
              ? "Esperando confirmación…"
              : `Continuar con ${provider === "google" ? "Google" : "Microsoft"}`}
          </AccessAction>
        ))
      ) : (
        <Button disabled={disabled} type="button" onClick={connect}>
          {connecting ? "Conectando…" : "Conectar"}
        </Button>
      )}
      <Button disabled={cancelling || connecting} onClick={cancel} type="button" variant="outline">
        {cancelling ? "Cancelando…" : "Cancelar"}
      </Button>
    </div>
  );
};

const SignupConsent = ({
  review,
  accepted,
  setAccepted,
  disabled,
}: Readonly<{
  review: OAuthReview;
  accepted: boolean;
  setAccepted: (accepted: boolean) => void;
  disabled: boolean;
}>): JSX.Element => {
  if (review.visitor !== "unknown") return <></>;

  return (
    <section className="oauth-consent" aria-label="Consentimiento">
      <h2>Crea tu cuenta al conectar</h2>
      <p>{review.consentText}</p>
      <fieldset disabled={disabled}>
        <AccessConsent
          accepted={accepted}
          onAcceptedChange={setAccepted}
          policyUrl={review.consentPolicyUrl}
        />
      </fieldset>
    </section>
  );
};

const ProviderIssue = ({
  issue,
}: Readonly<{ issue: ReviewProps["providerIssue"] }>): JSX.Element => {
  if (Option.isNone(issue)) return <></>;

  return (
    <OAuthNotice kind="error">
      {issue.value === "popupBlocked"
        ? "No pudimos abrir la ventana del proveedor. Permite ventanas emergentes y vuelve a intentar."
        : "No se completó el acceso. La solicitud sigue disponible; puedes volver a intentar."}
    </OAuthNotice>
  );
};

const ReviewPanel = ({
  review,
  cancel,
  cancelling,
  connect,
  connectProvider,
  acceptConsent,
  consentAccepted,
  providerIssue,
  connecting,
  pendingProvider,
  scopes,
  days,
  select,
  expiration,
}: ReviewProps & Readonly<{ expiration: DateTime.Utc }>): JSX.Element => (
  <aside className="settings-panel oauth-panel" aria-label="Duración del acceso">
    <div className="oauth-panel-heading">
      <h2>Duración del acceso</h2>
      <p className="oauth-description">Elige cuándo vencerá esta conexión.</p>
    </div>
    <DurationChoices days={days} select={select} disabled={connecting || cancelling} />
    <p className="oauth-expiration">
      <span className="oauth-description">Vencimiento previsto</span>
      <time dateTime={DateTime.formatIso(expiration)}>{formatExpiration(expiration)}</time>
    </p>
    <p className="oauth-request-expiration">
      Esta solicitud vence:{" "}
      <time dateTime={DateTime.formatIso(review.requestExpiresAt)}>
        {formatExpiration(review.requestExpiresAt)}
      </time>
    </p>
    <p className="oauth-renewal">
      El acceso vence en la fecha indicada. Para renovarlo tendrás que aprobar una nueva conexión.
    </p>
    <SignupConsent
      review={review}
      accepted={consentAccepted}
      setAccepted={acceptConsent}
      disabled={connecting || cancelling}
    />
    <ProviderIssue issue={providerIssue} />
    <ReviewActions
      {...{
        review,
        scopes,
        connect,
        connectProvider,
        connecting,
        cancelling,
        cancel,
        consentAccepted,
        pendingProvider,
      }}
    />
  </aside>
);

export const OAuthReviewView = (input: ReviewProps): JSX.Element => {
  const { review, connecting, cancelling, scopes, toggle } = input;
  const expiration = DateTime.addDuration(review.reviewedAt, Duration.days(input.days));

  return (
    <div className="settings-columns">
      <div className="settings-main">
        <OAuthClient name={review.claimedClientName}>
          <PermissionChoices
            disabled={connecting || cancelling}
            permissions={review.permissions}
            scopes={new Set(scopes)}
            toggle={toggle}
          />
          {scopes.length === 0 ? <p role="alert">Selecciona al menos un permiso.</p> : null}
        </OAuthClient>
      </div>
      <ReviewPanel {...input} expiration={expiration} />
    </div>
  );
};
