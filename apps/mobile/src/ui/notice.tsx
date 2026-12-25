import type { JSX } from "react";
import { AnnouncedOnIos } from "./announced-on-ios";
import { Text } from "./text";
import { usePalette } from "./theme";
import { rounded, spacing } from "./tokens";

type NoticeTone = "error" | "warning" | "information";

export type NoticeCopy = Readonly<{ tone: NoticeTone; title: string; body: string }>;

const noticeColors = (
  palette: ReturnType<typeof usePalette>,
  tone: NoticeTone
): Readonly<{ background: string; title: string }> =>
  ({
    error: { background: palette.errorSubtle, title: palette.errorForeground },
    warning: { background: palette.warningSubtle, title: palette.warningForeground },
    information: { background: palette.informationSubtle, title: palette.informationForeground },
  })[tone];

export const NoticeView = ({ tone, title, body }: NoticeCopy): JSX.Element => {
  const colors = noticeColors(usePalette(), tone);

  return (
    <AnnouncedOnIos
      message={`${title}. ${body}`}
      testID="notice"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        gap: spacing.xs,
        padding: spacing.md,
        borderRadius: rounded.control,
        backgroundColor: colors.background,
      }}
    >
      <Text variant="label" tone="primary" style={{ color: colors.title }}>
        {title}
      </Text>
      <Text variant="body" tone="primary">
        {body}
      </Text>
    </AnnouncedOnIos>
  );
};
