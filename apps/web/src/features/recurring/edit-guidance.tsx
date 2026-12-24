import { Button } from "@/ui/components/button";
import type { JSX } from "react";
import {
  hasOccurrenceTracking,
  preservedDates,
  preservesOccurrence,
  restoredDates,
} from "./edit-scope";
import { type Occurrence, type Workspace, money } from "./model";

export const EditScope = ({
  item,
  document,
  scope,
  reviewTracking,
}: Readonly<{
  item: Occurrence;
  document: Workspace["document"];
  scope: "once" | "forward";
  reviewTracking: () => void;
}>): JSX.Element => {
  const dates = preservedDates({ document, planId: item.planId, from: item.date });
  const restored = restoredDates({ document, planId: item.planId, from: item.date });

  return (
    <section aria-label="Alcance del cambio" className="my-4 grid gap-2 text-sm" aria-live="polite">
      {scope === "once" ? (
        <OnceScope
          tracked={hasOccurrenceTracking({ document, item })}
          reviewTracking={reviewTracking}
        />
      ) : (
        <>
          <SelectedScope item={item} document={document} />
          {item.fulfillments.length === 0 && hasOccurrenceTracking({ document, item }) ? (
            <p>Hay un vínculo que necesita revisión. Revísalo en Solo esta vez.</p>
          ) : null}
          {restored.length > 0 ? (
            <p>Las fechas que volviste a incluir seguirán el nuevo plan: {restored.join(", ")}.</p>
          ) : null}
          {dates.length > 0 ? (
            <p>Se conservan los ajustes, el seguimiento y las omisiones de: {dates.join(", ")}.</p>
          ) : null}
        </>
      )}
    </section>
  );
};

const SelectedScope = ({
  item,
  document,
}: Readonly<{ item: Occurrence; document: Workspace["document"] }>): JSX.Element => {
  if (item.status === "skipped") {
    return <p>Esta fecha seguirá omitida.</p>;
  }

  if (!preservesOccurrence({ document, item })) {
    return <UnprotectedScope item={item} document={document} />;
  }

  const adjusted = document.exceptions.some(
    (entry) =>
      entry.planId === item.planId && entry.date === item.date && entry.replacement !== undefined
  );

  const tracked = hasOccurrenceTracking({ document, item });

  const expectation =
    item.plan.money === undefined ? "un importe por confirmar" : money(item.plan.money);

  return (
    <p>
      Esta fecha conserva {expectation}
      {adjusted ? " por su ajuste individual" : " por su seguimiento registrado"}.
      {adjusted && tracked ? " Tiene seguimiento registrado." : ""}
    </p>
  );
};

const UnprotectedScope = ({
  item,
  document,
}: Readonly<{ item: Occurrence; document: Workspace["document"] }>): JSX.Element =>
  hasOccurrenceTracking({ document, item }) ? (
    <p>
      Esta fecha se volvió a incluir sin ajuste individual y seguirá el nuevo plan. Los importes
      reales registrados no cambian.
    </p>
  ) : (
    <p>Si cambias el calendario, esta fecha puede dejar de generarse.</p>
  );

const OnceScope = ({
  tracked,
  reviewTracking,
}: Readonly<{ tracked: boolean; reviewTracking: () => void }>): JSX.Element => (
  <>
    {tracked ? (
      <>
        <p>
          Esta fecha tiene seguimiento registrado. Para editarla solo esta vez, primero desvincula
          sus transacciones y revierte sus marcas manuales.
        </p>
        <Button variant="outline" onClick={reviewTracking}>
          Revisar seguimiento
        </Button>
      </>
    ) : null}
  </>
);
