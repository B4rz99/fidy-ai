import { DateTime, Duration } from "effect";
import { type JSX, type ReactNode } from "react";
import {
  OAuthConnectionLifetimeDays,
  type OAuthReview,
  type PATScope,
  oauthConnectionLifetimeDayOptions,
} from "@/transport/client";
import { Button } from "@/ui/components/button";
import { OAuthClient } from "@/ui/components/oauth-review";
import { Checkbox } from "@/ui/components/checkbox";

import { formatExpiration } from "./expiration";

type ReviewProps = Readonly<{
  review: OAuthReview;
  cancel: () => void;
  cancelling: boolean;
  connecting: boolean;
  connect: () => void;
  locked: boolean;
  approval: ReactNode;
  scopes: ReadonlyArray<PATScope>;
  days: OAuthConnectionLifetimeDays;
  toggle: (scope: PATScope, checked: boolean) => void;
  select: (days: OAuthConnectionLifetimeDays) => void;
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
    days: OAuthConnectionLifetimeDays;
    select: (days: OAuthConnectionLifetimeDays) => void;
    disabled: boolean;
  }>
): JSX.Element => (
  <fieldset className="oauth-duration" disabled={input.disabled}>
    <legend>Duración</legend>
    {oauthConnectionLifetimeDayOptions.map((option) => (
      <Button
        aria-pressed={input.days === option}
        key={option}
        type="button"
        variant={input.days === option ? "default" : "outline"}
        onClick={() => input.select(OAuthConnectionLifetimeDays.make(option))}
      >
        {option} días
      </Button>
    ))}
  </fieldset>
);

const SignedInActions = ({
  connect,
  connecting,
  cancelling,
  cancel,
  disabled,
}: Readonly<{
  connect: () => void;
  connecting: boolean;
  cancelling: boolean;
  cancel: () => void;
  disabled: boolean;
}>): JSX.Element => (
  <div className="oauth-actions">
    <Button disabled={disabled} type="button" onClick={connect}>
      {connecting ? "Conectando…" : "Conectar"}
    </Button>
    <Button disabled={cancelling || connecting} onClick={cancel} type="button" variant="outline">
      {cancelling ? "Cancelando…" : "Cancelar"}
    </Button>
  </div>
);

export const OAuthReviewView = (input: ReviewProps): JSX.Element => {
  const { review, connecting, cancelling, locked, scopes, toggle } = input;
  const expiration = DateTime.addDuration(review.reviewedAt, Duration.days(input.days));
  const frozen = connecting || cancelling || locked;

  return (
    <div className="settings-columns">
      <div className="settings-main">
        <OAuthClient name={review.claimedClientName}>
          <PermissionChoices
            disabled={frozen}
            permissions={review.permissions}
            scopes={new Set(scopes)}
            toggle={toggle}
          />
          {scopes.length === 0 ? <p role="alert">Selecciona al menos un permiso.</p> : null}
        </OAuthClient>
        {input.approval}
      </div>
      <aside className="settings-panel oauth-panel" aria-label="Duración del acceso">
        <div className="oauth-panel-heading">
          <h2>Duración del acceso</h2>
          <p className="oauth-description">Elige cuándo vencerá esta conexión.</p>
        </div>
        <DurationChoices days={input.days} select={input.select} disabled={frozen} />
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
          El acceso vence en la fecha indicada. Para renovarlo tendrás que aprobar una nueva
          conexión.
        </p>
        {review.visitor !== "unknown" && (
          <SignedInActions
            connect={input.connect}
            connecting={connecting}
            cancelling={cancelling}
            cancel={input.cancel}
            disabled={scopes.length === 0 || cancelling || connecting}
          />
        )}
      </aside>
    </div>
  );
};
