import type { JSX } from "react";

const google = new URL("../assets/access/google.svg", import.meta.url).href;

const microsoft = new URL("../assets/access/microsoft.svg", import.meta.url).href;

export const ProviderIcon = ({
  provider,
}: Readonly<{ provider: "google" | "microsoft" }>): JSX.Element => (
  <img
    src={provider === "google" ? google : microsoft}
    alt=""
    aria-hidden="true"
    className="size-5"
  />
);
