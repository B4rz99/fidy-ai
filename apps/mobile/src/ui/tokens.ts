import type { ChartTone } from "./category-tone";

export type ColorScheme = "light" | "dark";

export type Palette = Readonly<{
  primary: string;
  onPrimary: string;
  primaryPressed: string;
  primaryBorder: string;
  primaryPressedBorder: string;
  secondaryPressed: string;
  selected: string;
  canvas: string;
  surface: string;
  raised: string;
  text: string;
  textSecondary: string;
  border: string;
  borderControl: string;
  focus: string;
  success: string;
  warning: string;
  error: string;
  successForeground: string;
  successSubtle: string;
  errorForeground: string;
  errorSubtle: string;
  warningForeground: string;
  warningSubtle: string;
  informationForeground: string;
  informationSubtle: string;
  disabledFill: string;
  disabledForeground: string;
  disabledBorder: string;
  information: string;
  pending: string;
  onPastel: string;
  chart: Readonly<Record<ChartTone, string>>;
}>;

const brandGreen = "#88CC20";

const chart: Palette["chart"] = {
  sage: "#C5DFA5",
  sky: "#B8D4EF",
  peach: "#FAE3D9",
  lavender: "#D2C4EC",
  butter: "#F5DFA0",
  rose: "#E8BED5",
};

const pastels = {
  success: chart.sage,
  warning: chart.butter,
  error: "#F0B4AE",
  information: chart.sky,
  pending: chart.lavender,
  onPastel: "#171916",
};

export const palettes: Readonly<Record<ColorScheme, Palette>> = {
  light: {
    primary: brandGreen,
    onPrimary: "#141414",
    primaryPressed: "#6BA414",
    primaryBorder: "#141414",
    primaryPressedBorder: "#141414",
    secondaryPressed: "#E8DED5",
    selected: "#FAE3D9",
    canvas: "#FFFAF6",
    surface: "#FFFFFF",
    raised: "#FFFFFF",
    text: "#141414",
    textSecondary: "#514D48",
    border: "#DED6CE",
    borderControl: "#76716B",
    focus: "#141414",
    ...pastels,
    successForeground: "#36531D",
    successSubtle: "#EDF6E1",
    errorForeground: "#9F2723",
    errorSubtle: "#FDEAE7",
    warningForeground: "#6B4200",
    warningSubtle: "#FFF0D1",
    informationForeground: "#245B84",
    informationSubtle: "#E6F1FA",
    disabledFill: "#E7E2DD",
    disabledForeground: "#514D48",
    disabledBorder: "#76716B",
    chart,
  },
  dark: {
    primary: brandGreen,
    onPrimary: "#141414",
    primaryPressed: "#6BA414",
    primaryBorder: brandGreen,
    primaryPressedBorder: "#6BA414",
    secondaryPressed: "#383838",
    selected: "#403029",
    canvas: "#141414",
    surface: "#202020",
    raised: "#2E2E2E",
    text: "#FFF6EF",
    textSecondary: "#C7C7C7",
    border: "#606060",
    borderControl: "#858585",
    focus: "#FFF6EF",
    ...pastels,
    successForeground: "#B8E384",
    successSubtle: "#213119",
    errorForeground: "#FFB0A8",
    errorSubtle: "#3B2323",
    warningForeground: "#F5CF80",
    warningSubtle: "#352A17",
    informationForeground: "#A8D5F5",
    informationSubtle: "#1B2E3D",
    disabledFill: "#363636",
    disabledForeground: "#A2A2A2",
    disabledBorder: "#858585",
    chart,
  },
};

export const fontFamily = {
  regular: "Poppins_400Regular",
  semibold: "Poppins_600SemiBold",
} as const;

export type TypeStyle = Readonly<{
  fontFamily: (typeof fontFamily)[keyof typeof fontFamily];
  fontSize: number;
  lineHeight: number;
}>;

export const typography = {
  amount: { fontFamily: fontFamily.semibold, fontSize: 32, lineHeight: 40 },
  screenTitle: { fontFamily: fontFamily.semibold, fontSize: 28, lineHeight: 36 },
  sectionTitle: { fontFamily: fontFamily.semibold, fontSize: 20, lineHeight: 28 },
  body: { fontFamily: fontFamily.regular, fontSize: 16, lineHeight: 24 },
  label: { fontFamily: fontFamily.semibold, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fontFamily.regular, fontSize: 12, lineHeight: 18 },
} as const satisfies Record<string, TypeStyle>;

export const largestFontScale: Readonly<Record<keyof typeof typography, number>> = {
  amount: 1.5,
  screenTitle: 1.5,
  sectionTitle: 1.6,
  body: 2,
  label: 2,
  caption: 2,
};

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;

export const rounded = { label: 8, control: 12, card: 20, full: 9999 } as const;

export const control = { minimumHeight: 44, recordRowHeight: 56 } as const;
