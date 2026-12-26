import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Schema } from "effect";
import {
  type ColorScheme,
  type Palette,
  control,
  palettes,
  rounded,
  spacing,
  typography,
} from "@/ui/tokens";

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
  ["primaryBorder", "button-primary-default-border"],
  ["primaryPressedBorder", "button-primary-pressed-border"],
  ["secondaryPressed", "button-secondary-pressed-background"],
  ["selected", "choice-selected-background"],
  ["successForeground", "semantic-success-foreground"],
  ["successSubtle", "semantic-success-subtle-background"],
  ["errorForeground", "semantic-error-foreground"],
  ["errorSubtle", "semantic-error-subtle-background"],
  ["warningForeground", "semantic-warning-foreground"],
  ["warningSubtle", "semantic-warning-subtle-background"],
  ["informationForeground", "semantic-info-foreground"],
  ["informationSubtle", "semantic-info-subtle-background"],
  ["disabledFill", "button-disabled-background"],
  ["disabledForeground", "button-disabled-foreground"],
  ["disabledBorder", "button-disabled-border"],
];

const frontMatterColors: ReadonlyArray<readonly [keyof Omit<Palette, "chart">, string, string]> = [
  ["primary", "primary", "primary"],
  ["onPrimary", "on-primary", "on-primary"],
  ["primaryPressed", "primary-pressed", "primary-pressed"],
  ["canvas", "neutral", "dark-canvas"],
  ["surface", "surface", "dark-surface"],
  ["text", "on-surface", "dark-text"],
  ["textSecondary", "text-secondary", "dark-text-secondary"],
  ["border", "border", "dark-border"],
  ["borderControl", "border-control", "dark-border-control"],
  ["focus", "focus", "dark-focus"],
  ["success", "success", "success"],
  ["warning", "warning", "warning"],
  ["error", "error", "error"],
  ["information", "information", "information"],
  ["pending", "pending", "pending"],
  ["onPastel", "on-pastel", "on-pastel"],
];

const DesignFrontMatter = Schema.Struct({
  colors: Schema.Record(Schema.String, Schema.String),
  spacing: Schema.Record(Schema.String, Schema.String),
  rounded: Schema.Record(Schema.String, Schema.String),
});

const colorReference = /^\{colors\.([\w-]+)\}$/u;

const frontMatterColor = (colors: Readonly<Record<string, string>>, name: string): string => {
  const value = Option.getOrThrow(Option.fromUndefinedOr(colors[name]));

  return Option.match(Option.fromNullishOr(colorReference.exec(value)), {
    onNone: () => value.toUpperCase(),
    onSome: ([, referenced = ""]) => frontMatterColor(colors, referenced),
  });
};

const designFrontMatter = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const document = yield* fs.readFileString(
    new URL("../../../DESIGN.md", import.meta.url).pathname
  );

  const [, yaml = ""] = document.split(/^---$/mu);

  return yield* Schema.decodeUnknownEffect(DesignFrontMatter)(Bun.YAML.parse(yaml));
});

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
  it("every app color is checked against a design token", () => {
    const checked = new Set<string>([...paletteTokens, ...frontMatterColors].map(([key]) => key));

    expect(
      Object.keys(palettes.light).filter((key) => key !== "chart" && !checked.has(key))
    ).toEqual([]);
  });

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

  it.effect("app colors, chart tones and spacing match the DESIGN.md front matter", () =>
    Effect.gen(function* () {
      const { colors, spacing: designSpacing, rounded: designRounded } = yield* designFrontMatter;

      for (const scheme of ["light", "dark"] as const) {
        for (const [key, light, dark] of frontMatterColors) {
          expect([scheme, key, palettes[scheme][key]]).toEqual([
            scheme,
            key,
            frontMatterColor(colors, scheme === "light" ? light : dark),
          ]);
        }

        for (const [tone, value] of Object.entries(palettes[scheme].chart)) {
          expect([scheme, tone, value]).toEqual([
            scheme,
            tone,
            frontMatterColor(colors, `chart-${tone}`),
          ]);
        }
      }

      expect(
        Object.fromEntries(Object.entries(spacing).map(([size, value]) => [size, `${value}px`]))
      ).toEqual(
        Object.fromEntries(Object.keys(spacing).map((size) => [size, designSpacing[size]]))
      );
      expect(`${rounded.full}px`).toBe(designRounded["full"]);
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
