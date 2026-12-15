const providerReturnPath = "auth/return";

export const redirectSystemPath = ({
  path,
}: Readonly<{ path: string; initial: boolean }>): string =>
  path.includes(providerReturnPath) ? "/" : path;
