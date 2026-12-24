import { Option, Schema } from "effect";
import { type FormEvent, type JSX, useRef, useState } from "react";
import { formatMoneyInput, moneyInputError } from "@/transport/money-input";
import { Button } from "@/ui/components/button";
import { Disclosure } from "@/ui/components/disclosure";
import { DefaultChoiceField, RecurringDateField } from "./fields";
import { FulfillmentHistory } from "./fulfillment-history";
import { PaymentCapture } from "./payment-capture";
import { manualMarks, replacementOptions, settlementOptions } from "./payment-association";
import { hasOccurrenceTracking, preservesOccurrence } from "./edit-scope";
import { EditScope } from "./edit-guidance";
import { PlanForm } from "./plan-form";
import { Field } from "./form-fields";
import { AmountDraftInput } from "./amount-field";
import { paymentCommand } from "./fulfillment-command";
import { PlanFeedbackContext, type PlanProblem, usePlanProblems } from "./plan-validation";
import {
  type Category,
  type Occurrence,
  type Save,
  type Workspace,
  expectedAmount,
  money,
  noDateNote,
  statuses,
} from "./model";

type Props = Readonly<{
  item: Occurrence;
  month: Workspace["month"];
  document: Workspace["document"];
  transactions: Workspace["linkedTransactions"];
  invalidMarks: Occurrence["fulfillments"];
  categories: ReadonlyArray<Category>;
  save: Save;
  disabled: boolean;
  today: string;
  link: () => void;
  stopTracking: () => void;
}>;

const PaymentForm = ({ item, save, disabled, today }: Props): JSX.Element => {
  const [invalid, setInvalid] = useState(false);
  const { problems, setProblems, edited, onFormChange } = usePlanProblems();
  const currency = item.plan.currency;

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountError = moneyInputError({ text: formAmount(form), currency });

    const command = paymentCommand({
      form,
      occurrence: { planId: item.planId, date: item.date, currency },
    });

    setProblems(actualAmountProblems(amountError));
    setInvalid(Option.isNone(amountError) && Option.isNone(command));

    if (Option.isSome(amountError)) {
      event.currentTarget.querySelector<HTMLElement>("#recurring-actualAmount")?.focus();
    }

    if (Option.isSome(command)) save(command.value.edit);
  };

  return (
    <form onSubmit={submit} onChange={onFormChange} className="grid gap-4 border-t pt-4">
      <PlanFeedbackContext value={{ problems, edited }}>
        <fieldset disabled={disabled} className="grid min-w-0 gap-4">
          <h3 className="font-medium">Marcar solo en recurrentes</h3>
          <Field label="Importe real" name="actualAmount">
            <AmountDraftInput
              field="actualAmount"
              initial={item.remaining === undefined ? "" : formatMoneyInput(item.remaining)}
            />
          </Field>
          <Field label="Fecha real" name="actualDate">
            <RecurringDateField
              name="actualDate"
              label="Fecha real"
              initial={today}
              timeZone={item.plan.timeZone}
              required
              note={noDateNote}
            />
          </Field>
          <AssociationFields item={item} />
          {invalid ? <p role="alert">Revisa el importe y la fecha.</p> : null}
          <Button contentLayout="wrap" focusAppearance="subtle" type="submit">
            Marcar solo en recurrentes
          </Button>
        </fieldset>
      </PlanFeedbackContext>
    </form>
  );
};

const TrackingActions = ({ item, document, save, disabled, stopTracking }: Props): JSX.Element => {
  const stopped = document.plans.find((entry) => entry.id === item.planId)?.stoppedOn !== undefined;

  return (
    <div className="grid gap-3 border-t pt-4">
      <Button
        contentLayout="wrap"
        focusAppearance="subtle"
        variant={item.status === "skipped" ? "outline" : "destructive"}
        disabled={disabled || item.fulfillments.length > 0}
        onClick={() =>
          save({
            kind: "skip",
            planId: item.planId,
            date: item.date,
            skipped: item.status !== "skipped",
          })
        }
      >
        {item.status === "skipped" ? "Volver a incluir" : "Omitir esta vez"}
      </Button>
      {stopped ? null : (
        <Disclosure title="Dejar de seguir">
          <p className="my-3 text-sm text-muted-foreground">
            Deja de generar fechas desde hoy y conserva el historial; no cancela el servicio ni
            detiene un pago bancario.
          </p>
          <Button
            contentLayout="wrap"
            focusAppearance="subtle"
            variant="destructive"
            disabled={disabled}
            onClick={stopTracking}
          >
            Confirmar dejar de seguir
          </Button>
        </Disclosure>
      )}
    </div>
  );
};

export const OccurrenceDetails = (props: Props): JSX.Element => {
  const { item, save, disabled } = props;
  const trackingHeading = useRef<HTMLHeadingElement>(null);

  return (
    <div data-recurring-slot="occurrence-detail" className="grid gap-5">
      <p>
        {item.expectedDate} · {statuses[item.status]}
      </p>
      <p className="text-lg font-medium">{expectedAmount(item)}</p>
      <p>
        Completado en recurrentes: {money(item.completed)}
        {item.remaining === undefined ? "" : ` · Restante: ${money(item.remaining)}`}
      </p>
      <FulfillmentHistory {...props} heading={trackingHeading} />
      {manualMarks(item).length > 1 ? (
        <p className="text-sm text-muted-foreground">
          Hay varias marcas manuales. Reviértelas antes de crear o vincular transacciones.
        </p>
      ) : null}
      <Button contentLayout="wrap" variant="outline" disabled={disabled} onClick={props.link}>
        Vincular transacción existente
      </Button>
      <PaymentCapture {...props} />
      <PaymentForm {...props} />
      <OccurrenceEditor {...props} reviewTracking={() => trackingHeading.current?.focus()} />
      {item.status === "completed" ? (
        <Button
          contentLayout="wrap"
          focusAppearance="subtle"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            save({
              kind: "edit",
              planId: item.planId,
              date: item.date,
              scope: "forward",
              plan: {
                ...item.plan,
                firstDate: item.expectedDate,
                money: item.completed,
                amountMode: "estimated",
              },
            })
          }
        >
          Usar este valor para los próximos
        </Button>
      ) : null}
      <TrackingActions {...props} />
    </div>
  );
};

const AssociationFields = ({ item }: Pick<Props, "item">): JSX.Element => (
  <>
    <Field label="Reemplazar registro manual" name="replaces">
      <DefaultChoiceField
        name="replaces"
        label="Reemplazar registro manual"
        initial=""
        options={replacementOptions(item)}
      />
    </Field>
    <Field label="Estado del importe real" name="settlement">
      <DefaultChoiceField
        name="settlement"
        label="Estado del importe real"
        initial="partial"
        options={settlementOptions}
      />
    </Field>
  </>
);

const OccurrenceEditor = ({
  item,
  document,
  save,
  categories,
  disabled,
  reviewTracking,
}: Props & Readonly<{ reviewTracking: () => void }>): JSX.Element => {
  const [scope, setScope] = useState<"once" | "forward">("once");
  const hasTracking = hasOccurrenceTracking({ document, item });
  const preserved = preservesOccurrence({ document, item });

  return (
    <>
      <Disclosure title="Editar recurrente">
        <div className="mt-4 flex gap-2">
          <Button
            contentLayout="wrap"
            focusAppearance="subtle"
            variant={scope === "once" ? "default" : "outline"}
            aria-pressed={scope === "once"}
            onClick={() => setScope("once")}
          >
            Solo esta vez
          </Button>
          <Button
            contentLayout="wrap"
            focusAppearance="subtle"
            variant={scope === "forward" ? "default" : "outline"}
            aria-pressed={scope === "forward"}
            onClick={() => setScope("forward")}
          >
            {preserved ? "Actualizar plan" : "Esta y próximas"}
          </Button>
        </div>
        <EditScope item={item} document={document} scope={scope} reviewTracking={reviewTracking} />
        <PlanForm
          initial={{ ...item.plan, firstDate: item.expectedDate }}
          categories={categories}
          disabled={disabled || (scope === "once" && hasTracking)}
          onSubmit={(plan) =>
            save({ kind: "edit", planId: item.planId, date: item.date, scope, plan })
          }
        />
      </Disclosure>
    </>
  );
};

const formAmount = (form: FormData): string =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(form.get("amount")), () => "");

const actualAmountProblems = (error: Option.Option<string>): ReadonlyArray<PlanProblem> =>
  Option.match(error, {
    onNone: () => [],
    onSome: (message) => [{ field: "actualAmount", message, clearedBy: ["amount"] }],
  });
