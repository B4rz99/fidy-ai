import { useAtomValue } from "@effect/atom-react";
import { Effect, Match, Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { TransactionId } from "@fidy/server/client";
import type { JSX, ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated, { Easing, Keyframe, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { Link } from "@/ui/button";
import { TickIcon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { rounded, spacing } from "@/ui/tokens";
import type { QuickRecordState } from "./contract";

const confirmationElapsedAtom = Atom.family((_recorded: TransactionId) =>
  Atom.make(Effect.sleep("1 second")).pipe(Atom.keepAlive)
);

const toastHeight = 64;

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
    <Text variant="label" tone="primary" style={{ color }}>
      {title}
    </Text>
    {Option.match(body, {
      onNone: () => null,
      onSome: (text) => (
        <Text variant="caption" tone="primary">
          {text}
        </Text>
      ),
    })}
  </AnnouncedOnIos>
);

const tickSize = 24;

const RecordedToast = ({ recorded }: Readonly<{ recorded: TransactionId }>): JSX.Element => {
  const palette = usePalette();
  const elapsed = AsyncResult.isSuccess(useAtomValue(confirmationElapsedAtom(recorded)));

  return elapsed ? (
    <></>
  ) : (
    <Toast fill={palette.successSubtle}>
      <TickIcon size={tickSize} color={palette.successForeground} />
      <Message
        title="Movimiento registrado"
        body={Option.none()}
        color={palette.successForeground}
      />
    </Toast>
  );
};

type FailureToastProps = Readonly<{
  progress: QuickRecordState["progress"];
  onDismiss: () => void;
  onCheckInicio: () => void;
}>;

const FailureToast = ({ progress, onDismiss, onCheckInicio }: FailureToastProps): JSX.Element => {
  const palette = usePalette();

  return Match.value(progress).pipe(
    Match.tag("Refused", () => (
      <Pressable accessible={false} onPress={onDismiss}>
        <Toast fill={palette.errorSubtle}>
          <Message
            title="No pudimos registrar el movimiento"
            body={Option.some("Tus datos siguen aquí. Inténtalo de nuevo.")}
            color={palette.errorForeground}
          />
        </Toast>
      </Pressable>
    )),
    Match.tag("Uncertain", () => (
      <Pressable accessible={false} onPress={onDismiss}>
        <Toast fill={palette.warningSubtle}>
          <Message
            title="No sabemos si quedó registrado"
            body={Option.some("Revisa antes de registrarlo otra vez.")}
            color={palette.warningForeground}
          />
          <Link
            accessibilityRole="link"
            accessibilityLabel="Ver movimientos"
            onPress={onCheckInicio}
          >
            Ver
          </Link>
        </Toast>
      </Pressable>
    )),
    Match.orElse(() => <></>)
  );
};

export const RecordingToasts = ({
  recorded,
  ...failure
}: FailureToastProps & Pick<QuickRecordState, "recorded">): JSX.Element => {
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
      {Option.match(recorded, {
        onNone: () => null,
        onSome: (id) => (
          <View key={id} style={{ pointerEvents: "none" }}>
            <RecordedToast recorded={id} />
          </View>
        ),
      })}
      <FailureToast {...failure} />
    </View>
  );
};
