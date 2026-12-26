const offsetName = /^GMT[+-]\d{1,2}(?::\d{2}){0,2}$/u;

export const joinOffset = (
  parts: ReadonlyArray<Intl.DateTimeFormatPart>
): Array<Intl.DateTimeFormatPart> => {
  const zone = parts.findIndex(({ type }) => type === "timeZoneName");

  const name = parts
    .slice(zone)
    .map(({ value }) => value)
    .join("");

  return zone !== -1 && offsetName.test(name)
    ? [...parts.slice(0, zone), { type: "timeZoneName", value: name }]
    : [...parts];
};
