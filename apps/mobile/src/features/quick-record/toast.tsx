import { useAtomValue } from "@effect/atom-react";
import { Array as Arr, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { JSX, ReactNode } from "react";
import { View, type ViewProps } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  Keyframe,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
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

const Card = ({ fill, children }: Readonly<{ fill: string; children: ReactNode }>): JSX.Element => (
  <View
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
  </View>
);

const Toast = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => (
  <Animated.View entering={slideIn} exiting={slideOut}>
    {children}
  </Animated.View>
);

const swipeStart = 8;

const hidingDistance = 24;

const hidingVelocity = 500;

const SwipedUp = ({
  onHide,
  children,
}: Readonly<{ onHide: () => void; children: ReactNode }>): JSX.Element => {
  const offset = useSharedValue(0);

  const swipe = usePanGesture({
    activeOffsetY: -swipeStart,
    onUpdate: ({ translationY }) => {
      offset.set(Math.min(0, translationY));
    },
    onDeactivate: ({ canceled, translationY, velocityY }) => {
      if (!canceled && (translationY < -hidingDistance || velocityY < -hidingVelocity)) {
        scheduleOnRN(onHide);
      } else {
        offset.set(withTiming(0, { duration: enterDuration }));
      }
    },
  });

  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: offset.get() }] }));

  return (
    <GestureDetector gesture={swipe}>
      <Animated.View style={moved}>{children}</Animated.View>
    </GestureDetector>
  );
};

const Message = ({
  title,
  body,
  color,
  ...actions
}: Readonly<{ title: string; body: Option.Option<string>; color: string }> &
  Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">): JSX.Element => (
  <AnnouncedOnIos
    {...actions}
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

type RecordingToastsProps = Readonly<{
  state: QuickRecordState;
  onRetry: () => void;
  onHide: (retryKey: string) => void;
}>;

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
  onHide,
}: Pick<PendingRecording, "draft"> &
  Pick<QuickRecordState, "categories"> &
  Readonly<{ onRetry: () => void; onHide: () => void }>): JSX.Element => (
  <>
    <Message
      title={`No se registró ${amountShown(draft.amount.replace(/,$/u, ""))}`}
      body={failedDetail(draft, categories)}
      color={usePalette().errorForeground}
      accessibilityActions={[{ name: "hide", label: "Ocultar" }]}
      onAccessibilityAction={onHide}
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

const CurrentToast = ({ state, onRetry, onHide }: RecordingToastsProps): JSX.Element => {
  const palette = usePalette();
  const { confirmations, categories, hiddenFailures } = state;
  const elapsed = AsyncResult.isSuccess(useAtomValue(confirmationElapsedAtom(confirmations)));
  const confirming = confirmations > 0 && !elapsed;
  const failed = latestFailed(state);

  if (!confirming && Option.isNone(failed)) return <></>;

  return (
    <Toast key={hiddenFailures.length}>
      {confirming || Option.isNone(failed) ? (
        <Card fill={palette.successSubtle}>
          <Recorded />
        </Card>
      ) : (
        <SwipedUp key={failed.value.retryKey} onHide={() => onHide(failed.value.retryKey)}>
          <Card fill={palette.errorSubtle}>
            <Failed
              draft={failed.value.draft}
              categories={categories}
              onRetry={onRetry}
              onHide={() => onHide(failed.value.retryKey)}
            />
          </Card>
        </SwipedUp>
      )}
    </Toast>
  );
};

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
