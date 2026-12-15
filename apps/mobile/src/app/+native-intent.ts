import { appProviderReturn } from "@fidy/server/client";

const schemeSeparator = "://";

const providerReturnPath = appProviderReturn.slice(
  appProviderReturn.indexOf(schemeSeparator) + schemeSeparator.length
);

export const redirectSystemPath = ({
  path,
}: Readonly<{ path: string; initial: boolean }>): string =>
  path.includes(providerReturnPath) ? "/" : path;
