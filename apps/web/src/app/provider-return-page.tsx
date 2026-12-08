import type { JSX, RefCallback } from "react";
import { AccessAction, AccessHeading, AccessLayout } from "@/ui/components/access";

const closeProviderReturn: RefCallback<HTMLElement> = (node) => {
  if (node === null) return;
  window.close();
};

export const ProviderReturnFeature = (): JSX.Element => (
  <AccessLayout>
    <div ref={closeProviderReturn} data-access-principal="">
      <AccessHeading>Vuelve a la ventana de Fidy</AccessHeading>
      <p data-access-intro="">
        Tu verificación terminó. Puedes volver a la ventana de Fidy para continuar.
      </p>
      <AccessAction kind="link" render={<a aria-label="Iniciar sesión" href="/login" />}>
        Iniciar sesión
      </AccessAction>
    </div>
  </AccessLayout>
);
