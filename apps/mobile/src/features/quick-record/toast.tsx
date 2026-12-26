import { useAtomValue } from "@effect/atom-react";
import { Array as Arr, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { JSX, ReactNode } from "react";
import { View } from "react-native";
import Animated, { Easing, Keyframe, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { Link } from "@/ui/button";
import { TickIcon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { fontFamily, rounded, spacing } from "@/ui/tokens";
import type { PendingRecording, QuickRecordState } from "./contract";
import { amountShown, latestFailed } from "./presentation";
import { confirmationElapsedAtom } from "./state";

const toastHeight = 64;

const largestToastScale = 1.5;

const enterDuration = 200;

const exitDuration = 150;

const travel = -16;

const hidden = { opacity: 0, transform: [{ translateY: travel }] };

const shown = { opacity: 1, transform: [{ translateY: 0 }] };

const slideIn = new Keyframe({ 0: hidden, 100: { ...shown, easing: Easing.out(Easing.cubic) } })
  .duration(enterDuration)
  .reduceMotion(ReduceMotion.System);

const slideOut = new Keyframe({ 0: shown, 100: { ...hidden, easing: Easing.in(Easing.cubic) } })
  .duration(exitDuration)
  .reduceMotion(ReduceMotion.System);

const Toast = ({
  fill,
  children,
}: Readonly<{ fill: string; children: ReactNode }>): JSX.Element => (
  <Animated.View
    entering={slideIn}
    exiting={slideOut}
    style={{
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      minHeight: toastHeight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: rounded.card,
      backgroundColor: fill,
      boxShadow: "0 6px 20px rgba(0, 0, 0, 0.16)",
    }}
  >
    {children}
  </Animated.View>
);

const Message = ({
  title,
  body,
  color,
}: Readonly<{ title: string; body: Option.Option<string>; color: string }>): JSX.Element => (
  <AnnouncedOnIos
    message={[title, ...Option.toArray(body)].join(". ")}
    testID="notice"
    accessible
    accessibilityRole="alert"
    accessibilityLiveRegion="polite"
    style={{ flex: 1 }}
  >
    <Text
      variant="label"
      tone="primary"
      maxFontSizeMultiplier={largestToastScale}
      style={{ color }}
    >
      {title}
    </Text>
    {Option.match(body, {
      onNone: () => null,
      onSome: (text) => (
        <Text
          variant="label"
          tone="primary"
          numberOfLines={1}
          maxFontSizeMultiplier={largestToastScale}
          style={{ fontFamily: fontFamily.regular }}
        >
          {text}
        </Text>
      ),
    })}
  </AnnouncedOnIos>
);

const tickSize = 24;

const Recorded = (): JSX.Element => {
  const color = usePalette().successForeground;

  return (
    <>
      <TickIcon size={tickSize} color={color} />
      <Message title="Movimiento registrado" body={Option.none()} color={color} />
    </>
  );
};

const failedDetail = (
  { counterparty, category }: PendingRecording["draft"],
  categories: QuickRecordState["categories"]
): Option.Option<string> => {
  if (counterparty.trim() !== "") return Option.some(counterparty.trim());

  return Option.match(category, {
    onNone: () => Option.some("Automática"),
    onSome: (id) =>
      Option.map(
        Arr.findFirst(categories, (each) => each.id === id),
        ({ label }) => label
      ),
  });
};

const Failed = ({
  draft,
  categories,
  onRetry,
}: Pick<PendingRecording, "draft"> &
  Pick<QuickRecordState, "categories"> &
  Readonly<{ onRetry: () => void }>): JSX.Element => (
  <>
    <Message
      title={`No se registró ${amountShown(draft.amount.replace(/,$/u, ""))}`}
      body={failedDetail(draft, categories)}
      color={usePalette().errorForeground}
    />
    <Link
      testID="retry-recording"
      accessibilityRole="button"
      maxFontSizeMultiplier={largestToastScale}
      onPress={onRetry}
    >
      Reintentar
    </Link>
  </>
);

const CurrentToast = ({ state, onRetry }: RecordingToastsProps): JSX.Element => {
  const palette = usePalette();
  const { confirmations, categories } = state;
  const elapsed = AsyncResult.isSuccess(useAtomValue(confirmationElapsedAtom(confirmations)));
  const confirming = confirmations > 0 && !elapsed;
  const failed = latestFailed(state);

  if (!confirming && Option.isNone(failed)) return <></>;

  return (
    <Toast fill={confirming ? palette.successSubtle : palette.errorSubtle}>
      {confirming || Option.isNone(failed) ? (
        <Recorded />
      ) : (
        <Failed
          key={failed.value.retryKey}
          draft={failed.value.draft}
          categories={categories}
          onRetry={onRetry}
        />
      )}
    </Toast>
  );
};

type RecordingToastsProps = Readonly<{ state: QuickRecordState; onRetry: () => void }>;

export const RecordingToasts = (props: RecordingToastsProps): JSX.Element => {
  const insets = useSafeAreaInsets();

  return (
    <View
      style={{
        position: "absolute",
        top: insets.top + spacing.xs,
        left: spacing.sm + spacing.xs,
        right: spacing.sm + spacing.xs,
        pointerEvents: "box-none",
      }}
    >
      <CurrentToast {...props} />
    </View>
  );
};
