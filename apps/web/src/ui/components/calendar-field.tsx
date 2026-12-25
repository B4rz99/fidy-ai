import { useState } from "react";
import type { AriaAttributes, ComponentProps, JSX } from "react";
import { DateTime, Option } from "effect";
import { es } from "react-day-picker/locale";
import { HugeiconsIcon } from "@hugeicons/react";
import Calendar03Icon from "@hugeicons/core-free-icons/Calendar03Icon";
import { Button } from "./button";
import { Calendar } from "./calendar";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./popover";
import { cn } from "@/ui/class-names";
import { makeCompactDateFormatter } from "@/ui/compact-date";

type DateFieldProps = Readonly<{
  id: string;
  label: string;
  value: string;
  timeZone: string;
  disabled: boolean;
  required: boolean;
  onChange: (value: string) => void;
}> &
  Pick<AriaAttributes, "aria-invalid" | "aria-describedby"> &
  (
    | Readonly<{ appearance: "filter"; month: Option.Option<string> }>
    | Readonly<{ appearance: "field" | "review" }>
  );

const localDate = (value: string, timeZone: string): Option.Option<Date> =>
  DateTime.makeZoned(`${value}T00:00:00.000Z`, { timeZone, adjustForTimeZone: true }).pipe(
    Option.map(DateTime.toDateUtc)
  );

const selectedDate = (date: Option.Option<Date>, timeZone: string): string =>
  Option.isNone(date)
    ? ""
    : DateTime.makeUnsafe(date.value).pipe(
        DateTime.setZone(DateTime.zoneMakeNamedUnsafe(timeZone)),
        DateTime.formatIsoDate
      );

const dateLabel = (value: string): string =>
  value === "" ? "Selecciona una fecha" : value.split("-").toReversed().join("-");

const compactDateLabel = makeCompactDateFormatter("es-CO");

const accessibleDateFormat = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const calendarLabel = ({
  appearance,
  value,
}: Pick<DateFieldProps, "appearance" | "value">): string => {
  if (appearance === "filter") return value === "" ? "Fecha" : `Fecha: ${compactDateLabel(value)}`;

  if (appearance === "review" && value !== "") {
    return compactDateLabel(value);
  }

  return dateLabel(value);
};

const calendarAccessibleLabel = (props: DateFieldProps): string => {
  if (props.appearance === "filter" && props.value === "") return props.label;

  if ((props.appearance !== "review" && props.appearance !== "filter") || props.value === "") {
    return `${props.label}: ${calendarLabel(props)}`;
  }

  const date = accessibleDateFormat.format(
    DateTime.toEpochMillis(DateTime.makeUnsafe(`${props.value}T12:00:00Z`))
  );

  return `${props.label}: ${date}`;
};

const filterMonth = (props: DateFieldProps): Option.Option<Date> =>
  props.appearance === "filter"
    ? Option.flatMap(props.month, (value) => localDate(`${value}-01`, props.timeZone))
    : Option.none();

const triggerAttributes = (
  props: DateFieldProps
): Pick<ComponentProps<"button">, "id" | "aria-label" | "aria-invalid" | "aria-describedby"> => ({
  id: props.id,
  "aria-label": calendarAccessibleLabel(props),
  "aria-invalid": props["aria-invalid"],
  "aria-describedby": props["aria-describedby"],
});

export const CalendarField = (props: DateFieldProps): JSX.Element => {
  const [open, setOpen] = useState(false);
  const visibleLabel = calendarLabel(props);
  const selected = Option.getOrUndefined(localDate(props.value, props.timeZone));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...triggerAttributes(props)}
        render={
          <Button
            contentLayout="wrap"
            type="button"
            variant="outline"
            focusAppearance="subtle"
            disabled={props.disabled}
            className={cn(props.appearance !== "filter" && "w-full")}
          />
        }
      >
        <HugeiconsIcon
          icon={Calendar03Icon}
          strokeWidth={1.5}
          data-icon="inline-start"
          aria-hidden="true"
        />
        {visibleLabel}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto max-w-[calc(100vw-8px)] p-0">
        <PopoverTitle className="sr-only">
          {props.appearance === "filter" ? "Filtrar por fecha" : "Seleccionar fecha"}
        </PopoverTitle>
        <Calendar
          mode="single"
          locale={es}
          timeZone={props.timeZone}
          selected={selected}
          defaultMonth={selected ?? Option.getOrUndefined(filterMonth(props))}
          onSelect={(date) => {
            if (date === undefined && props.required) return;
            props.onChange(selectedDate(Option.fromNullishOr(date), props.timeZone));
            setOpen(false);
          }}
        />
        {!props.required ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              props.onChange("");
              setOpen(false);
            }}
          >
            {props.appearance === "filter" ? "Quitar filtro de día" : "Sin cambiar fecha"}
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
};
