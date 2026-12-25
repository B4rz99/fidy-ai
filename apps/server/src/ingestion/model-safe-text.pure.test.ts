import { expect, it } from "@effect/vitest";
import {
  readModelSafeText,
  redactionMarker,
  toModelSafeText,
  withoutRedactions,
} from "./model.pure";

const modelSafe = (text: string): string => readModelSafeText(toModelSafeText(text));

it("removes a complete card number whatever non-letter characters separate its digits", () => {
  const separators = [
    " ",
    "-",
    "‑",
    "–",
    "—",
    "/",
    " / ",
    " - ",
    "_",
    " ",
    "\n",
    "​",
    "...",
    " · ",
    "­",
  ];

  expect(
    separators.map((separator) =>
      modelSafe(`Tarjeta ${["4111", "1111", "1111", "1111"].join(separator)} aprobada`)
    )
  ).toEqual(separators.map(() => "Tarjeta [número retirado] aprobada"));
});

it("keeps exactly one date, date-time or a dollar amount of at most nine integer digits in a long run", () => {
  expect(
    [
      "Fecha: 2026-01-19 18:45:10.",
      "Fecha 19/01/2026",
      "Fecha 2026/01/19T07:05",
      "Valor: $123,456,789.00",
      "Valor $ 987654321,50",
      "Cuota 4 de 12, valor 25.000",
    ].map(modelSafe)
  ).toEqual([
    "Fecha: 2026-01-19 18:45:10.",
    "Fecha 19/01/2026",
    "Fecha 2026/01/19T07:05",
    "Valor: $123,456,789.00",
    "Valor $ 987654321,50",
    "Cuota 4 de 12, valor 25.000",
  ]);
});

it("removes amounts over nine integer digits, phone numbers, date lists and digits of any script", () => {
  expect(
    [
      "Valor: $1,234,567,890.00",
      "Llama al 300/123/4567",
      "No. 123 - 456789 - 01",
      "Fechas 2026-01-19 2026-01-20",
      "Valor 25.000 2026-01-17",
      "Cuenta ٤١١١٢٢٢٢٣٣٣٣",
      "Ref (0012) 3456-7890",
    ].map(modelSafe)
  ).toEqual([
    "Valor: [número retirado]",
    "Llama al [número retirado]",
    "No. [número retirado]",
    "Fechas [número retirado]",
    "Valor [número retirado]",
    "Cuenta [número retirado]",
    "Ref ([número retirado]",
  ]);
});

it("returns its own output unchanged when applied twice", () => {
  const once = modelSafe("Compra 4111 1111 1111 1111 por $36,900.00 el 2026-01-19 18:45");

  expect(modelSafe(once)).toBe(once);
});

it("trims surrounding whitespace and collapses internal whitespace runs", () => {
  expect(modelSafe("  Compra \t\n  aprobada  ")).toBe("Compra aprobada");
});

it("does not treat an anchored small amount as exempting adjacent long digits", () => {
  expect(modelSafe("4111111111111111 $5")).toBe("[número retirado]");
  expect(modelSafe("$5 4111111111111111")).toBe("[número retirado]");
});

it("removes the redaction marker without leaving it in the model-visible text", () => {
  expect(withoutRedactions(`a${redactionMarker}b`)).toBe("a b");
  expect(withoutRedactions(`a${redactionMarker}${redactionMarker}b`)).toBe("a  b");
  expect(withoutRedactions("texto")).toBe("texto");
});

it("breaks a run of combining marks after 30, including one that removed joiners had split", () => {
  const safe = modelSafe(`x${"\u0301\u200D\u0316\u200D".repeat(45)}`);

  expect(safe.split("\u034F").map((part) => part.length)).toEqual([31, 30, 30]);

  const longestAllowed = `x${"\u0316".repeat(15)}${"\u0301".repeat(15)}`;
  const padding = "\u034F".repeat(90);
  expect([longestAllowed, padding].map(modelSafe)).toEqual([longestAllowed, padding]);
});
