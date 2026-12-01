import { Option, Schema, Struct } from "effect";
import { Currency, RecurringPlanInput } from "@/transport/client";
import { encodeMoney, parseMoneyInput } from "@/transport/money-input";
import type { PlanInput } from "./model";
import { type PlanDraft, parseMonthDay } from "./plan-validation";

const formValue = (form: FormData, key: string): string => {
  const entry = form.get(key);

  return Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(entry), () => "").trim();
};

export const planDraft = (form: FormData): PlanDraft => ({
  kind: formValue(form, "kind"),
  cardPayment: formValue(form, "cardPayment") === "yes",
  currency: formValue(form, "currency").toUpperCase(),
  amountMode: formValue(form, "amountMode"),
  amount: formValue(form, "amount"),
  frequency: formValue(form, "frequency"),
  firstDate: formValue(form, "firstDate"),
  endDate: formValue(form, "endDate"),
  day1: formValue(form, "day1"),
  day2: formValue(form, "day2"),
});

type FormPlan = Readonly<{ form: FormData; timeZone: PlanInput["timeZone"] }>;

export const planFields = ({ form, timeZone }: FormPlan): Schema.JsonObject => {
  const currency = formValue(form, "currency").toUpperCase();
  const amountMode = formValue(form, "amountMode");
  const frequency = formValue(form, "frequency");

  const optional = Object.fromEntries(
    ["endDate", "counterparty", "categoryId"].flatMap((key) =>
      formValue(form, key) === "" ? [] : [[key, formValue(form, key)]]
    )
  );

  return {
    name: formValue(form, "name"),
    kind: formValue(form, "kind"),
    currency,
    amountMode,
    frequency,
    timeZone,
    firstDate: formValue(form, "firstDate"),
    cardPayment: formValue(form, "cardPayment") === "yes",
    ...optional,
    ...Option.match(
      Option.flatMap(
        Option.liftPredicate(amountMode, (mode) => mode !== "unknown"),
        () => plannedMoney({ text: formValue(form, "amount"), currency })
      ),
      {
        onNone: () => ({}),
        onSome: (money) => ({ money: encodeMoney(money) }),
      }
    ),
    ...Option.match(
      Option.flatMap(
        Option.liftPredicate(frequency, (cadence) => cadence === "twice-monthly"),
        () =>
          Option.all([
            parseMonthDay(formValue(form, "day1")),
            parseMonthDay(formValue(form, "day2")),
          ])
      ),
      {
        onNone: () => ({}),
        onSome: (monthDays) => ({ monthDays }),
      }
    ),
  };
};

const plannedMoney = ({
  text,
  currency,
}: Readonly<{ text: string; currency: string }>): ReturnType<typeof parseMoneyInput> =>
  Option.flatMap(Schema.decodeUnknownOption(Currency)(currency), (code) =>
    parseMoneyInput({ text, currency: code })
  );

const decodeField = Schema.decodeUnknownOption(
  Schema.toCodecJson(RecurringPlanInput.mapFields(Struct.map(Schema.optionalKey)))
);

export const restoredPlan = ({
  form,
  timeZone,
}: FormPlan): Partial<PlanInput> & Pick<PlanInput, "timeZone"> => ({
  ...Object.entries(planFields({ form, timeZone })).reduce<Partial<PlanInput>>(
    (plan, [key, field]) =>
      Option.match(decodeField({ [key]: field }), {
        onNone: () => plan,
        onSome: (decoded) => ({ ...plan, ...decoded }),
      }),
    {}
  ),
  timeZone,
});
