import type { JSX, ReactNode } from "react";
import { Text as NativeText, type TextProps } from "react-native";
import { usePalette } from "./theme";
import { largestFontScale, typography } from "./tokens";

export type TextVariant = keyof typeof typography;

export type TextTone = "primary" | "secondary";

export const Text = ({
  variant,
  tone,
  children,
  style,
  ...props
}: Readonly<
  TextProps & {
    variant: TextVariant;
    tone: TextTone;
    children: ReactNode;
  }
>): JSX.Element => {
  const palette = usePalette();

  return (
    <NativeText
      maxFontSizeMultiplier={largestFontScale[variant]}
      {...props}
      style={[
        typography[variant],
        { color: tone === "primary" ? palette.text : palette.textSecondary },
        style,
      ]}
    >
      {children}
    </NativeText>
  );
};

const tabular = { fontVariant: ["tabular-nums"] } as const;

export const Amount = ({ style, ...props }: Parameters<typeof Text>[0]): JSX.Element => (
  <Text {...props} style={[tabular, style]} />
);
