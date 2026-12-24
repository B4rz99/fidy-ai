import type { JSX } from "react";

const headings = {
  nequi: "Datos de suscripción",
  daviplata: "Datos de autorización",
};

export const SubscriptionIntroduction = ({
  method,
}: Readonly<{ method: keyof typeof headings }>): JSX.Element => (
  <h3 className="subscription-form-heading">{headings[method]}</h3>
);
