import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option } from "effect";
import {
  type ColorScheme,
  type Palette,
  control,
  palettes,
  rounded,
  typography,
} from "../src/ui/tokens";

const tokenDeclaration = /--fidy-([\w-]+):\s*([^;]+);/gu;

const themedValue = /^light-dark\(([^,]+),\s*(.+)\)$/u;

const reference = /^var\(--fidy-([\w-]+)\)$/u;

type Tokens = ReadonlyMap<string, string>;

const resolve = (tokens: Tokens, name: string, scheme: ColorScheme): string => {
  const value = Option.getOrThrow(Option.fromUndefinedOr(tokens.get(name)));
  const themed = Option.fromNullishOr(themedValue.exec(value));

  const chosen = Option.match(themed, {
    onNone: () => value,
    onSome: ([, light = "", dark = ""]) => (scheme === "light" ? light : dark).trim(),
  });

  return Option.match(Option.fromNullishOr(reference.exec(chosen)), {
    onNone: () => chosen.toUpperCase(),
    onSome: ([, referenced = ""]) => resolve(tokens, referenced, scheme),
  });
};

const pixels = (tokens: Tokens, name: string): number =>
  Number.parseFloat(Option.getOrThrow(Option.fromUndefinedOr(tokens.get(name))));

const paletteTokens: ReadonlyArray<readonly [keyof Omit<Palette, "chart">, string]> = [
  ["primary", "button-primary-default-background"],
  ["onPrimary", "button-primary-default-foreground"],
  ["primaryPressed", "button-primary-pressed-background"],
  ["canvas", "background-canvas"],
  ["surface", "background-surface"],
  ["raised", "background-raised"],
  ["text", "text-primary"],
  ["textSecondary", "text-muted"],
  ["border", "border-decorative-divider"],
  ["borderControl", "border-control"],
  ["focus", "focus-ring-color"],
];

const typeTokens: ReadonlyArray<readonly [keyof typeof typography, string]> = [
  ["amount", "amount"],
  ["screenTitle", "screen-title"],
  ["sectionTitle", "section-title"],
  ["body", "body"],
  ["label", "label"],
  ["caption", "caption"],
];

const semiboldWeight = 600;

const designTokens = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const css = yield* fs.readFileString(
    new URL("../../../design/tokens.css", import.meta.url).pathname
  );

  return new Map(
    Array.from(css.matchAll(tokenDeclaration), ([, name = "", value = ""]) => [name, value.trim()])
  );
});

it.layer(BunServices.layer)("design tokens", (it) => {
  it.effect("app colors match the design tokens in both themes", () =>
    Effect.gen(function* () {
      const tokens = yield* designTokens;

      for (const scheme of ["light", "dark"] as const) {
        for (const [key, token] of paletteTokens) {
          expect([scheme, key, palettes[scheme][key]]).toEqual([
            scheme,
            key,
            resolve(tokens, token, scheme),
          ]);
        }
      }
    })
  );

  it.effect("app type, radii and touch targets match the design tokens", () =>
    Effect.gen(function* () {
      const tokens = yield* designTokens;

      for (const [variant, token] of typeTokens) {
        expect([variant, typography[variant]]).toEqual([
          variant,
          {
            fontFamily:
              pixels(tokens, `type-${token}-weight`) === semiboldWeight
                ? "Poppins_600SemiBold"
                : "Poppins_400Regular",
            fontSize: pixels(tokens, `type-${token}-font-size`),
            lineHeight: pixels(tokens, `type-${token}-line-height`),
          },
        ]);
      }

      expect(rounded).toMatchObject({
        label: pixels(tokens, "radius-label"),
        control: pixels(tokens, "radius-control"),
        card: pixels(tokens, "radius-card"),
      });
      expect(control.minimumHeight).toBe(pixels(tokens, "touch-target"));
    })
  );
});
