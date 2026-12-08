import type { JSX, RefCallback } from "react";

const closeProviderReturn: RefCallback<HTMLElement> = (node) => {
  if (node === null) return;
  window.close();
};

export const ProviderReturnFeature = (): JSX.Element => (
  <main ref={closeProviderReturn}>
    <p>Puedes volver a la ventana de Fidy para continuar.</p>
    <a href="/login">Iniciar sesión</a>
  </main>
);
