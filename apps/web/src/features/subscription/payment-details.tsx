import { PendingRead } from "@/ui/components/pending-read";
import { SubscriptionIntroduction } from "@/ui/components/subscription-introduction";
import { SubscriptionInputDecoration } from "@/ui/components/subscription-input-decoration";
import { Input } from "@/ui/components/input";
import { Button } from "@/ui/components/button";
import { DateTime, Option, Predicate, Redacted, Schema } from "effect";
import { type PaymentFlowView, type PaymentSubmissionView } from "./interaction";
import { DaviplataEnrollmentForm } from "./daviplata-form";
import { BillingEmailField, EnrollmentConsent } from "./enrollment-controls";
import {
  type EnrollmentDecisions,
  allDecisionsAccepted,
  emptyDecisions,
} from "./enrollment-decisions";
import {
  type ComponentProps,
  type FormEvent,
  type JSX,
  type RefCallback,
  useRef,
  useState,
} from "react";
import { BillingEmail, type EnrollmentMethod } from "@/transport/client";
import { type SubscriptionOfferPresentation, paymentMethodCopy } from "./presentation";
import { type CardFields } from "@/transport/wompi-tokenization";
import {
  type Enrollment,
  type EnrollmentGateway,
  type PaymentFields,
  type PaymentSubmission,
  type PreparedEnrollment,
} from "./enrollment-gateway";
import { isAwaitingPaymentStatus } from "./payment-status";
import Calendar03Icon from "@hugeicons/core-free-icons/Calendar03Icon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import SmartPhone01Icon from "@hugeicons/core-free-icons/SmartPhone01Icon";
import SquareLock02Icon from "@hugeicons/core-free-icons/SquareLock02Icon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { PaymentFeedback } from "./workspace";

const CardField = ({
  id,
  label,
  icon,
  input,
}: Readonly<{
  id: string;
  label: string;
  icon: ComponentProps<typeof SubscriptionInputDecoration>["icon"];
  input: JSX.Element;
}>): JSX.Element => (
  <label className="subscription-field" htmlFor={id}>
    {label}
    <SubscriptionInputDecoration icon={icon}>{input}</SubscriptionInputDecoration>
  </label>
);

const digitsOnly = (value: string): string => value.replace(/\D/gu, "");

const nameCharactersOnly = (value: string): string => value.replace(/[^\p{L} ]/gu, "");

type CardFieldsControlProps = Readonly<{
  disabled: boolean;
  fields: CardFields;
  setFields: (fields: CardFields) => void;
}>;

const CardNumberField = ({ disabled, fields, setFields }: CardFieldsControlProps): JSX.Element => (
  <CardField
    icon={CreditCardIcon}
    id="card-number"
    label="Número de tarjeta"
    input={
      <Input
        id="card-number"
        placeholder="Número de tarjeta"
        autoComplete="cc-number"
        disabled={disabled}
        inputMode="numeric"
        pattern="[0-9]*"
        required
        type="text"
        value={fields.number}
        onChange={(event) =>
          setFields({
            ...fields,
            number: digitsOnly(event.target.value),
          })
        }
      />
    }
  />
);

const expirationDigitCount = 6;

const ExpirationField = ({ disabled, fields, setFields }: CardFieldsControlProps): JSX.Element => {
  const expiration =
    fields.expirationYear.length > 0
      ? `${fields.expirationMonth}/${fields.expirationYear}`
      : fields.expirationMonth;

  const setExpiration = (value: string): void => {
    const digits = digitsOnly(value).slice(0, expirationDigitCount);
    setFields({
      ...fields,
      expirationMonth: digits.slice(0, 2),
      expirationYear: digits.slice(2),
    });
  };

  return (
    <CardField
      icon={Calendar03Icon}
      id="card-expiration"
      label="Vencimiento"
      input={
        <Input
          id="card-expiration"
          autoComplete="cc-exp"
          disabled={disabled}
          inputMode="numeric"
          maxLength={7}
          pattern="[0-9/]*"
          placeholder="MM/YYYY"
          required
          type="text"
          value={expiration}
          onChange={(event) => setExpiration(event.target.value)}
        />
      }
    />
  );
};

const CvcField = ({ disabled, fields, setFields }: CardFieldsControlProps): JSX.Element => (
  <CardField
    icon={SquareLock02Icon}
    id="card-cvc"
    label="CVC"
    input={
      <Input
        id="card-cvc"
        autoComplete="cc-csc"
        disabled={disabled}
        inputMode="numeric"
        maxLength={4}
        pattern="[0-9]*"
        required
        type="password"
        value={fields.cvc}
        onChange={(event) =>
          setFields({
            ...fields,
            cvc: digitsOnly(event.target.value),
          })
        }
      />
    }
  />
);

const CardholderNameField = ({
  disabled,
  fields,
  setFields,
}: CardFieldsControlProps): JSX.Element => (
  <CardField
    icon={UserIcon}
    id="cardholder-name"
    label="Nombre en la tarjeta"
    input={
      <Input
        id="cardholder-name"
        placeholder="Nombre como aparece en la tarjeta"
        autoComplete="cc-name"
        disabled={disabled}
        required
        type="text"
        value={fields.cardholderName}
        onChange={(event) =>
          setFields({
            ...fields,
            cardholderName: nameCharactersOnly(event.target.value),
          })
        }
      />
    }
  />
);

const CardFieldsForm = ({ disabled, fields, setFields }: CardFieldsControlProps): JSX.Element => (
  <fieldset className="subscription-card-fields">
    <legend className="sr-only">Datos de pago</legend>
    <CardNumberField disabled={disabled} fields={fields} setFields={setFields} />
    <ExpirationField disabled={disabled} fields={fields} setFields={setFields} />
    <CvcField disabled={disabled} fields={fields} setFields={setFields} />
    <CardholderNameField disabled={disabled} fields={fields} setFields={setFields} />
  </fieldset>
);

const emptyCardFields: CardFields = {
  number: "",
  cvc: "",
  expirationMonth: "",
  expirationYear: "",
  cardholderName: "",
};

const enrollmentSubmitLabel = (busy: boolean): string => (busy ? "Activando Pro…" : "Activar Pro");

const nequiSubmitLabel = (busy: boolean, awaitingApproval: boolean): string => {
  if (!busy) return "Autorizar con Nequi";

  return awaitingApproval ? "Esperando autorización…" : "Procesando…";
};

type DaviplataFormActions = Readonly<{
  gateway: Option.Option<EnrollmentGateway>;
  onDaviplataSubmitted: (email: string, submission: PaymentSubmission) => void;
  onDaviplataUncertain: () => void;
}>;

type EnrollmentFormProps = DaviplataFormActions &
  Readonly<{
    enrollment: PreparedEnrollment;
    offer: SubscriptionOfferPresentation;
    busy: boolean;
    submit: (billingEmail: string, fields?: PaymentFields) => void;
  }>;

const NequiNumberField = (
  props: Readonly<{
    disabled: boolean;
    required: boolean;
    value: string;
    change: (value: string) => void;
  }>
): JSX.Element => (
  <label className="subscription-field" htmlFor="nequi-number">
    Número de Nequi
    <Input
      id="nequi-number"
      placeholder="Ej. 300 123 4567"
      autoComplete="off"
      inputMode="numeric"
      pattern="3[0-9]{9}"
      maxLength={10}
      required={props.required}
      disabled={props.disabled}
      value={props.value}
      onChange={(event) => props.change(digitsOnly(event.target.value))}
    />
  </label>
);

const noPendingAuthorization: Option.Option<AbortController> = Option.none();

const NequiEnrollmentForm = ({ enrollment, busy, submit }: EnrollmentFormProps): JSX.Element => {
  const [phoneNumber, setPhoneNumber] = useState("");
  const [billingEmail, setBillingEmail] = useState<string>(enrollment.billingEmail);
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  const [decisions, setDecisions] = useState<EnrollmentDecisions>(emptyDecisions);
  const authorization = useRef(noPendingAuthorization);

  const abort = (): void => {
    Option.map(authorization.current, (controller) => controller.abort());
  };

  const [formLifetimeRef] = useState<RefCallback<HTMLFormElement>>(
    () => (): ReturnType<RefCallback<HTMLFormElement>> => abort
  );

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    if (!allDecisionsAccepted(decisions) || busy || !event.currentTarget.checkValidity()) return;
    abort();
    const controller = new AbortController();
    authorization.current = Option.some(controller);
    setPhoneNumber("");
    submit(billingEmail.trim().toLowerCase(), {
      method: "nequi",
      phoneNumber: Redacted.make(phoneNumber),
      signal: controller.signal,
      clearPhone: () => setPhoneNumber(""),
      onAwaiting: () => {
        if (!controller.signal.aborted) setAwaitingApproval(true);
      },
    });
  };

  return (
    <NequiFormContents
      enrollment={enrollment}
      busy={busy}
      phoneNumber={phoneNumber}
      billingEmail={billingEmail}
      decisions={decisions}
      awaitingApproval={awaitingApproval}
      formLifetimeRef={formLifetimeRef}
      onSubmit={onSubmit}
      setBillingEmail={setBillingEmail}
      setDecisions={setDecisions}
      changePhone={(value) => {
        setAwaitingApproval(false);
        setPhoneNumber(value);
      }}
    />
  );
};

const NequiAwaiting = (): JSX.Element => (
  <div className="subscription-nequi-waiting">
    <h3>Esperando autorización</h3>
    <HugeiconsIcon icon={SmartPhone01Icon} size={64} strokeWidth={1.5} aria-hidden="true" />
    <output aria-live="polite">
      Aprueba la suscripción en Nequi. Luego verificaremos tu fuente de pago.
    </output>
  </div>
);

const NequiFormContents = ({
  enrollment,
  busy,
  phoneNumber,
  billingEmail,
  decisions,
  awaitingApproval,
  formLifetimeRef,
  onSubmit,
  setBillingEmail,
  setDecisions,
  changePhone,
}: Readonly<{
  enrollment: PreparedEnrollment;
  busy: boolean;
  phoneNumber: string;
  billingEmail: string;
  decisions: EnrollmentDecisions;
  awaitingApproval: boolean;
  formLifetimeRef: RefCallback<HTMLFormElement>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  setBillingEmail: (email: string) => void;
  setDecisions: (decisions: EnrollmentDecisions) => void;
  changePhone: (phone: string) => void;
}>): JSX.Element => (
  <form ref={formLifetimeRef} className="subscription-form" onSubmit={onSubmit}>
    {awaitingApproval && busy ? (
      <NequiAwaiting />
    ) : (
      <>
        <SubscriptionIntroduction method="nequi" />
        <NequiNumberField
          required={!awaitingApproval}
          disabled={busy}
          value={phoneNumber}
          change={changePhone}
        />
        <BillingEmailField
          email={billingEmail}
          invalid={false}
          disabled={busy}
          setEmail={setBillingEmail}
        />
        <EnrollmentConsent
          enrollment={enrollment}
          disabled={busy}
          decisions={decisions}
          setDecisions={setDecisions}
        />
      </>
    )}
    <Button disabled={!allDecisionsAccepted(decisions) || busy} type="submit">
      {nequiSubmitLabel(busy, awaitingApproval)}
    </Button>
  </form>
);

type CardAuthorizationLifetime = Readonly<{
  admit: () => Option.Option<AbortSignal>;
  formLifetimeRef: RefCallback<HTMLFormElement>;
}>;

const useCardAuthorizationLifetime = (clear: () => void): CardAuthorizationLifetime => {
  const authorization = useRef(noPendingAuthorization);
  const mounted = useRef(false);

  const [formLifetimeRef] = useState<RefCallback<HTMLFormElement>>(() => () => {
    mounted.current = true;

    return (): void => {
      mounted.current = false;
      Option.map(authorization.current, (controller) => controller.abort());
      clear();
    };
  });

  return {
    formLifetimeRef,
    admit: (): Option.Option<AbortSignal> => {
      if (!mounted.current || Option.isSome(authorization.current)) {
        return Option.none();
      }

      const controller = new AbortController();
      authorization.current = Option.some(controller);

      return Option.some(controller.signal);
    },
  };
};

type BillingEmailDraft = Readonly<{
  binding: Pick<ComponentProps<typeof BillingEmailField>, "email" | "invalid" | "setEmail">;
  validate: () => Option.Option<string>;
}>;

const useBillingEmailDraft = (initial: string): BillingEmailDraft => {
  const [email, setEmail] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const normalized = email.trim().toLowerCase();
  const valid = Schema.is(BillingEmail)(normalized);

  return {
    binding: {
      email,
      invalid: attempted && !valid,
      setEmail: (value): void => {
        setEmail(value);
        setAttempted(false);
      },
    },
    validate: (): Option.Option<string> => {
      setAttempted(true);

      return valid ? Option.some(normalized) : Option.none();
    },
  };
};

const PreparedCardEnrollmentForm = ({
  enrollment,
  offer,
  busy,
  submit,
}: EnrollmentFormProps): JSX.Element => {
  const billingEmail = useBillingEmailDraft(enrollment.billingEmail);
  const [fields, setFields] = useState<CardFields>(emptyCardFields);
  const [decisions, setDecisions] = useState<EnrollmentDecisions>(emptyDecisions);
  const { admit, formLifetimeRef } = useCardAuthorizationLifetime(() => setFields(emptyCardFields));
  const allAccepted = allDecisionsAccepted(decisions);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const email = billingEmail.validate();

    if (
      Option.isNone(email) ||
      !allAccepted ||
      busy ||
      !event.currentTarget.checkValidity() ||
      DateTime.nowUnsafe().epochMilliseconds >= enrollment.expiresAt.epochMilliseconds
    ) {
      return;
    }

    const signal = admit();

    if (Option.isNone(signal)) {
      return;
    }

    setFields(emptyCardFields);
    submit(
      email.value,
      enrollment.paymentSourceMode === "create" ? { ...fields, signal } : undefined
    );
  };

  return (
    <form ref={formLifetimeRef} className="subscription-form" onSubmit={onSubmit}>
      {enrollment.paymentSourceMode === "create" ? (
        <CardFieldsForm disabled={busy} fields={fields} setFields={setFields} />
      ) : (
        <p>Usaremos tu fuente de pago guardada.</p>
      )}
      <BillingEmailField {...billingEmail.binding} disabled={busy} />
      <EnrollmentConsent
        decisions={decisions}
        disabled={busy}
        enrollment={enrollment}
        setDecisions={setDecisions}
      />
      <p className="subscription-charge-summary">
        Se cobrará {offer.moneyText} y se renovará cada {offer.billingUnit}.
      </p>
      <Button disabled={!allAccepted || busy} type="submit">
        {enrollmentSubmitLabel(busy)}
      </Button>
    </form>
  );
};

const PreparedEnrollmentForm = (props: EnrollmentFormProps): JSX.Element => {
  if (props.enrollment.method === "daviplata" && props.enrollment.paymentSourceMode === "create") {
    return Option.match(props.gateway, {
      onNone: () => <p>DaviPlata no está disponible.</p>,
      onSome: (gateway) => (
        <DaviplataEnrollmentForm
          key={props.enrollment.enrollmentId}
          enrollment={props.enrollment}
          start={gateway.startDaviplata}
          onSubmitted={props.onDaviplataSubmitted}
          onUncertain={props.onDaviplataUncertain}
        />
      ),
    });
  }

  return props.enrollment.method === "nequi" && props.enrollment.paymentSourceMode === "create" ? (
    <NequiEnrollmentForm key={props.enrollment.enrollmentId} {...props} />
  ) : (
    <PreparedCardEnrollmentForm key={props.enrollment.enrollmentId} {...props} />
  );
};

const EnrollmentStatusAction = ({
  current,
  busy,
  prepare,
  refresh,
}: Readonly<{
  current: Exclude<Enrollment, PreparedEnrollment>;
  busy: boolean;
  prepare: (replaceFailedSource?: boolean) => void;
  refresh: () => void;
}>): JSX.Element => {
  if (current.status === "available") {
    return (
      <PaymentFeedback tone="source" title="Fuente de pago disponible">
        <output>Tu fuente de pago quedó disponible para cobros recurrentes.</output>
        <p>Esto todavía no confirma que el pago esté aprobado.</p>
        <Button disabled={busy} onClick={refresh} type="button" variant="outline">
          Consultar estado
        </Button>
      </PaymentFeedback>
    );
  }

  if (current.status === "refused" || current.status === "expired") {
    return (
      <PaymentFeedback
        tone="refused"
        title={current.status === "refused" ? "Autorización rechazada" : "Autorización vencida"}
      >
        <p role="alert">
          {current.status === "refused"
            ? "No pudimos inscribir la fuente de pago."
            : "La inscripción venció."}
        </p>
        <Button disabled={busy} onClick={() => prepare()} type="button">
          Preparar una inscripción nueva
        </Button>
      </PaymentFeedback>
    );
  }

  return (
    <PaymentFeedback tone="pending" title="Verificando fuente de pago">
      <output aria-live="polite">
        {current.status === "verifying"
          ? "Estamos verificando el resultado. No vuelvas a enviar los datos."
          : "Creando tu fuente de pago…"}
      </output>
      <Button disabled={busy} onClick={() => refresh()} type="button" variant="outline">
        Consultar estado
      </Button>
    </PaymentFeedback>
  );
};

const PaymentSubmissionStatus = ({
  submission,
}: Readonly<{
  submission: PaymentSubmission;
}>): JSX.Element => {
  if (submission.status === "source-verifying") {
    return (
      <PaymentFeedback tone="pending" title="Verificando fuente de pago">
        <output aria-live="polite">Estamos verificando tu fuente de pago.</output>
        <p>Esto todavía no confirma que el pago esté aprobado.</p>
      </PaymentFeedback>
    );
  }

  if (submission.status === "refused") {
    return (
      <PaymentFeedback tone="refused" title="Pago no iniciado">
        <p role="alert">No pudimos iniciar el pago. Puedes intentarlo de nuevo.</p>
      </PaymentFeedback>
    );
  }

  if (submission.billingAttempt.status === "succeeded") {
    return (
      <PaymentFeedback tone="success" title="Pago aprobado">
        <output aria-live="polite">Tu pago fue realizado y tu suscripción está activa.</output>
        <p>
          Tu acceso: <strong>Pro</strong>
        </p>
      </PaymentFeedback>
    );
  }

  if (submission.billingAttempt.status === "failed") {
    return (
      <PaymentFeedback tone="refused" title="Pago rechazado">
        <p role="alert">Wompi rechazó el pago. Puedes intentarlo de nuevo.</p>
      </PaymentFeedback>
    );
  }

  return (
    <PaymentFeedback tone="pending" title="Pago pendiente">
      <output aria-live="polite">
        Estamos esperando la confirmación del pago. No vuelvas a enviarlo.
      </output>
    </PaymentFeedback>
  );
};

const TerminalPaymentFeedback = ({
  current,
  busy,
  prepare,
}: Readonly<{
  current: PaymentSubmissionView;
  busy: boolean;
  prepare: (replaceFailedSource?: boolean) => void;
}>): JSX.Element => {
  if (current.value.status === "refused" && current.value.reason === "terms-changed") {
    return (
      <PaymentFeedback tone="refused" title="Cambiaron las condiciones del pago">
        <p role="alert">Revisa el precio y las condiciones vigentes antes de autorizar el pago.</p>
        <Button render={<a href="/upgrade" aria-label="Revisar las condiciones actuales" />}>
          Revisar las condiciones actuales
        </Button>
      </PaymentFeedback>
    );
  }

  const canRetry =
    current.value.status === "refused" ||
    (current.value.status === "payment-pending" &&
      current.value.billingAttempt.status === "failed");

  return (
    <div className="flex flex-col gap-3">
      <PaymentSubmissionStatus submission={current.value} />
      {canRetry && (
        <Button disabled={busy} onClick={() => prepare()} type="button">
          Volver a intentar
        </Button>
      )}
      {canRetry && current.canReplaceCard && (
        <Button disabled={busy} onClick={() => prepare(true)} type="button" variant="outline">
          Usar otra tarjeta
        </Button>
      )}
    </div>
  );
};

const renderPaymentEnrollment = (
  input: DaviplataFormActions & {
    current: PaymentFlowView;
    offer: SubscriptionOfferPresentation;
    busy: boolean;
    prepare: (replaceFailedSource?: boolean) => void;
    submit: (email: string, fields?: PaymentFields) => void;
    refresh: () => void;
  }
): JSX.Element => {
  const { current, busy, prepare, submit, refresh } = input;

  if (Predicate.isTagged(current, "PaymentSubmission")) {
    if (!isAwaitingPaymentStatus(current.value)) {
      return <TerminalPaymentFeedback current={current} busy={busy} prepare={prepare} />;
    }

    return (
      <div className="subscription-payment-status">
        <PaymentSubmissionStatus submission={current.value} />
        <Button disabled={busy} onClick={() => refresh()} type="button" variant="outline">
          Consultar estado
        </Button>
      </div>
    );
  }

  const enrollment = current.value;

  if (enrollment.status === "prepared") {
    return (
      <div className="flex flex-col gap-5">
        <PreparedEnrollmentForm
          offer={input.offer}
          gateway={input.gateway}
          onDaviplataSubmitted={input.onDaviplataSubmitted}
          onDaviplataUncertain={input.onDaviplataUncertain}
          busy={busy}
          enrollment={enrollment}
          submit={submit}
        />
        {enrollment.method === "card" && enrollment.paymentSourceMode === "reuse" && (
          <Button disabled={busy} onClick={() => prepare(true)} type="button" variant="outline">
            Usar otra tarjeta
          </Button>
        )}
      </div>
    );
  }

  return (
    <EnrollmentStatusAction busy={busy} current={enrollment} prepare={prepare} refresh={refresh} />
  );
};

const EnrollmentContent = ({
  offer,
  gateway,
  onDaviplataSubmitted,
  onDaviplataUncertain,
  enrollment,
  busy,
  prepare,
  submit,
  refresh,
}: Readonly<{
  enrollment: Option.Option<PaymentFlowView>;
  offer: SubscriptionOfferPresentation;
  method: EnrollmentMethod;
  busy: boolean;
  prepare: (replaceFailedSource?: boolean) => void;
  submit: (email: string, fields?: PaymentFields) => void;
  refresh: () => void;
}> &
  DaviplataFormActions): JSX.Element =>
  Option.match(enrollment, {
    onNone: () => (busy ? <PendingRead label="Cargando formulario" /> : <></>),
    onSome: (current) =>
      renderPaymentEnrollment({
        current,
        offer,
        busy,
        prepare,
        submit,
        refresh,
        gateway,
        onDaviplataSubmitted,
        onDaviplataUncertain,
      }),
  });

const focusPaymentHeading: RefCallback<HTMLHeadingElement> = (node) => {
  node?.focus();
};

const enrollmentFailureCopy = (
  needsRecovery: boolean,
  enrollment: Option.Option<PaymentFlowView>
): string => {
  if (needsRecovery) {
    return "No pudimos confirmar el resultado. Consulta el estado antes de volver a intentarlo.";
  }

  if (Option.isNone(enrollment)) {
    return "No pudimos preparar el formulario. Intenta de nuevo.";
  }

  return "Revisa los datos para continuar.";
};

const EnrollmentFeedback = ({
  failed,
  enrollment,
  busy,
  prepare,
  awaitingObservation,
  needsRecovery,
  refresh,
}: Pick<
  Parameters<typeof PaymentDetails>[0],
  "failed" | "enrollment" | "busy" | "prepare" | "awaitingObservation" | "needsRecovery" | "refresh"
>): JSX.Element => (
  <>
    {failed && Option.isNone(enrollment) ? (
      <Button type="button" disabled={busy} variant="outline" onClick={() => prepare()}>
        Reintentar preparación
      </Button>
    ) : null}
    {failed ? <p role="alert">{enrollmentFailureCopy(needsRecovery, enrollment)}</p> : null}
    {awaitingObservation ? (
      <output>
        La verificación automática terminó sin confirmar el pago. Consulta el estado para verificar
        el mismo intento; no vuelvas a pagar.
      </output>
    ) : null}
    {needsRecovery ? (
      <Button type="button" disabled={busy} variant="outline" onClick={refresh}>
        Consultar estado
      </Button>
    ) : null}
  </>
);

export const PaymentDetails = ({
  offer,
  gateway,
  onDaviplataSubmitted,
  onDaviplataUncertain,
  method,
  enrollment,
  busy,
  failed,
  needsRecovery,
  awaitingObservation,
  prepare,
  submit,
  refresh,
}: Readonly<{
  enrollment: Option.Option<PaymentFlowView>;
  offer: SubscriptionOfferPresentation;
  busy: boolean;
  failed: boolean;
  needsRecovery: boolean;
  awaitingObservation: boolean;
  prepare: (replaceFailedSource?: boolean) => void;
  submit: (email: string, fields?: PaymentFields) => void;
  refresh: () => void;
  method: EnrollmentMethod;
}> &
  DaviplataFormActions): JSX.Element => (
  <section className="subscription-payment" aria-label={paymentMethodCopy[method].title}>
    <h2 ref={focusPaymentHeading} tabIndex={-1} className="subscription-payment-title">
      {paymentMethodCopy[method].title}
    </h2>
    <div className="subscription-mobile-summary">
      <p>Pro {offer.selectionLabel}</p>
      <strong>{offer.moneyText}</strong> / {offer.billingUnit}
    </div>
    <EnrollmentFeedback
      failed={failed}
      enrollment={enrollment}
      busy={busy}
      prepare={prepare}
      awaitingObservation={awaitingObservation}
      needsRecovery={needsRecovery}
      refresh={refresh}
    />
    <EnrollmentContent
      method={method}
      offer={offer}
      gateway={gateway}
      onDaviplataSubmitted={onDaviplataSubmitted}
      onDaviplataUncertain={onDaviplataUncertain}
      busy={busy || needsRecovery}
      enrollment={enrollment}
      prepare={prepare}
      refresh={refresh}
      submit={submit}
    />
  </section>
);
