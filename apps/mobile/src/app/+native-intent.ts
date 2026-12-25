export const redirectSystemPath = ({ initial }: Readonly<{ initial: boolean }>): string =>
  initial ? "/" : "";
