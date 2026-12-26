import { Match, Option, Predicate } from "effect";
import type { JSX } from "react";
import { AccessibilityInfo, Platform, ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { Heading, screenPadding } from "@/ui/brand-screen";
import { Button, Link } from "@/ui/button";
import { Control } from "@/ui/control";
import { BackspaceIcon, TickIcon } from "@/ui/icon";
import { NoticeView } from "@/ui/notice";
import { Amount, Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, fontFamily, rounded, spacing } from "@/ui/tokens";
import { type AmountKey, amountKeys, pressKey } from "./amount";
import type { Day, Detail, Draft, DraftChanges, Progress, QuickRecordState } from "./contract";
import { dayLabel } from "./day";
import { DetailPopup } from "./details";
import { categoryText, detailLabels } from "./presentation";

export type QuickRecordScreenProps = Readonly<{
  state: QuickRecordState;
  today: Day;
  covered: boolean;
  onEdit: (changes: DraftChanges) => void;
  onRecord: () => void;
  onOpenHistory: () => void;
  onCheckInicio: () => void;
  onOpenDetail: (detail: Option.Option<Detail>) => void;
}>;

const directions = [
  { direction: "outflow", label: "Gasto" },
  { direction: "inflow", label: "Ingreso" },
] as const;

const DirectionToggle = ({
  chosen,
  disabled,
  onChoose,
}: Readonly<{
  chosen: Draft["direction"];
  disabled: boolean;
  onChoose: (direction: Draft["direction"]) => void;
}>): JSX.Element => {
  const palette = usePalette();

  const restingFill = (pressed: boolean): string =>
    pressed ? palette.secondaryPressed : "transparent";

  return (
    <View
      style={{
        flexDirection: "row",
        gap: spacing.xs,
        padding: spacing.xs,
        borderRadius: rounded.control + spacing.xs,
        backgroundColor: palette.surface,
      }}
    >
      {directions.map(({ direction, label }) => (
        <Control
          key={direction}
          accessibilityRole="button"
          accessibilityState={{ selected: chosen === direction }}
          disabled={disabled}
          onPress={() => onChoose(direction)}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: control.minimumHeight,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: rounded.control,
            backgroundColor: chosen === direction ? palette.selected : restingFill(pressed),
          })}
        >
          <Text variant="label" tone="primary">
            {label}
          </Text>
        </Control>
      ))}
    </View>
  );
};

const roomySizes = {
  top: spacing.md,
  gap: spacing.sm + spacing.xs,
  amount: { fontSize: 48, lineHeight: 60 },
  keyHeight: 48,
} as const;

const compactSizes = {
  top: spacing.sm,
  gap: spacing.sm,
  amount: { fontSize: 40, lineHeight: 48 },
  keyHeight: control.minimumHeight,
} as const;

const shortestRoomyHeight = 740;

const useSizes = (): typeof roomySizes | typeof compactSizes =>
  useWindowDimensions().height < shortestRoomyHeight ? compactSizes : roomySizes;

const largestAmountScale = 1.2;

const amountShown = (amount: string): string => `COP ${amount === "" ? "0" : amount}`;

const DraftAmount = ({ amount }: Readonly<{ amount: string }>): JSX.Element => {
  const shown = amountShown(amount);

  return (
    <Amount
      testID="amount"
      variant="amount"
      tone={amount === "" ? "secondary" : "primary"}
      numberOfLines={1}
      adjustsFontSizeToFit
      maxFontSizeMultiplier={largestAmountScale}
      accessibilityLabel={`Monto ${shown}`}
      accessibilityLiveRegion="polite"
      style={[{ textAlign: "center" }, useSizes().amount]}
    >
      {shown}
    </Amount>
  );
};

const tickSize = 24;

const RecordedNotice = ({
  amount,
  onOpenHistory,
}: Readonly<{ amount: string; onOpenHistory: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: rounded.control,
        backgroundColor: palette.successSubtle,
      }}
    >
      <View
        style={{
          flexGrow: 1,
          maxWidth: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.sm,
        }}
      >
        <TickIcon size={tickSize} color={palette.successForeground} />
        <AnnouncedOnIos
          message={`Registrado. ${amount}`}
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{ flexShrink: 1 }}
        >
          <Text variant="label" tone="primary" style={{ color: palette.successForeground }}>
            Registrado
          </Text>
          <Amount variant="body" tone="primary">
            {amount}
          </Amount>
        </AnnouncedOnIos>
      </View>
      <Link accessibilityRole="link" onPress={onOpenHistory}>
        Ver movimiento
      </Link>
    </View>
  );
};

const missingAmount = "Ingresa un monto mayor que cero.";

const MissingAmountError = (): JSX.Element => (
  <AnnouncedOnIos
    message={missingAmount}
    accessible
    accessibilityRole="alert"
    accessibilityLiveRegion="polite"
  >
    <Text
      variant="body"
      tone="primary"
      style={{ textAlign: "center", color: usePalette().errorForeground }}
    >
      {missingAmount}
    </Text>
  </AnnouncedOnIos>
);

const Feedback = ({
  progress,
  onCheckInicio,
}: Readonly<{ progress: Progress; onCheckInicio: () => void }>): JSX.Element =>
  Match.value(progress).pipe(
    Match.tag("MissingAmount", () => <MissingAmountError />),
    Match.tag("Refused", () => (
      <NoticeView
        tone="error"
        title="No pudimos registrar el movimiento"
        body="Tus datos siguen aquí. Inténtalo de nuevo."
      />
    )),
    Match.tag("Uncertain", () => (
      <View style={{ gap: spacing.sm }}>
        <NoticeView
          tone="warning"
          title="No sabemos si quedó registrado"
          body="Revisa tus movimientos antes de registrarlo otra vez."
        />
        <Link accessibilityRole="link" onPress={onCheckInicio}>
          Ver movimientos
        </Link>
      </View>
    )),
    Match.orElse(() => <></>)
  );

const DetailRow = ({
  label,
  value,
  disabled,
  onPress,
}: Readonly<{
  label: string;
  value: string;
  disabled: boolean;
  onPress: () => void;
}>): JSX.Element => {
  const palette = usePalette();
  const { fontScale } = useWindowDimensions();
  const singleLine = fontScale > 1 ? null : { numberOfLines: 1 };

  return (
    <Control
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: control.minimumHeight,
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.md,
        borderTopWidth: 1,
        borderColor: palette.border,
        backgroundColor: pressed ? palette.secondaryPressed : "transparent",
      })}
    >
      <Text variant="label" tone="primary">
        {label}
      </Text>
      <Text variant="body" tone="primary" {...singleLine} style={{ flex: 1, textAlign: "right" }}>
        {value}
      </Text>
    </Control>
  );
};

const optional = (text: string): string =>
  text.trim() === "" ? "Opcional" : text.replaceAll(/\s+/gu, " ");

const backspaceSize = 28;

const keyNames = new Map<AmountKey, string>([
  [",", "Coma"],
  ["backspace", "Borrar"],
]);

const Keypad = ({
  disabled,
  onPress,
}: Readonly<{ disabled: boolean; onPress: (key: AmountKey) => void }>): JSX.Element => {
  const palette = usePalette();
  const { keyHeight } = useSizes();

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {amountKeys.map((key) => (
        <Control
          key={key}
          testID={`key-${key}`}
          accessibilityRole="button"
          accessibilityLabel={keyNames.get(key) ?? key}
          disabled={disabled}
          onPress={() => onPress(key)}
          style={({ pressed }) => ({
            width: "33.33%",
            height: keyHeight,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: rounded.control,
            backgroundColor: pressed ? palette.secondaryPressed : "transparent",
          })}
        >
          {key === "backspace" ? (
            <BackspaceIcon size={backspaceSize} color={palette.text} />
          ) : (
            <Text
              variant="screenTitle"
              tone="primary"
              maxFontSizeMultiplier={largestAmountScale}
              style={{ fontFamily: fontFamily.regular }}
            >
              {key}
            </Text>
          )}
        </Control>
      ))}
    </View>
  );
};

const isRecording = (progress: Progress): boolean => Predicate.isTagged(progress, "Recording");

const recordLabel = (progress: Progress): string =>
  Match.value(progress).pipe(
    Match.tag("Recording", () => "Registrando…"),
    Match.tag("Uncertain", () => "Registrar otra vez"),
    Match.orElse(() => "Registrar")
  );

const DetailRows = ({
  state: { draft, progress, categories },
  today,
  onOpenDetail,
}: Pick<QuickRecordScreenProps, "state" | "today" | "onOpenDetail">): JSX.Element => {
  const rows: ReadonlyArray<readonly [Detail, string]> = [
    ["day", dayLabel({ chosen: draft.day, today })],
    ["category", categoryText({ chosen: draft.category, categories })],
    ["counterparty", optional(draft.counterparty)],
    ["notes", optional(draft.notes)],
  ];

  return (
    <View style={{ borderBottomWidth: 1, borderColor: usePalette().border }}>
      {rows.map(([detail, value]) => (
        <DetailRow
          key={detail}
          label={detailLabels[detail]}
          value={value}
          disabled={isRecording(progress)}
          onPress={() => onOpenDetail(Option.some(detail))}
        />
      ))}
    </View>
  );
};

const headerFixedWidth = 2 * screenPadding + 2 * spacing.md;

const headerTextWidth = 240;

const useStackedHeader = (): boolean => {
  const { width, fontScale } = useWindowDimensions();

  return width < headerFixedWidth + headerTextWidth * fontScale;
};

const Header = ({
  direction,
  disabled,
  onChoose,
}: Readonly<{
  direction: Draft["direction"];
  disabled: boolean;
  onChoose: (direction: Draft["direction"]) => void;
}>): JSX.Element => {
  const stacked = useStackedHeader();

  return (
    <View
      style={{
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "stretch" : "center",
        gap: spacing.md,
      }}
    >
      <Heading title="Registrar" />
      <View style={stacked ? null : { flex: 1 }}>
        <DirectionToggle chosen={direction} disabled={disabled} onChoose={onChoose} />
      </View>
    </View>
  );
};

const AmountArea = ({
  state: { draft, progress },
  onOpenHistory,
  onCheckInicio,
}: Pick<QuickRecordScreenProps, "state" | "onOpenHistory" | "onCheckInicio">): JSX.Element => (
  <View style={{ flexGrow: 1, justifyContent: "center", gap: spacing.sm }}>
    {Predicate.isTagged(progress, "Recorded") ? (
      <RecordedNotice amount={progress.amount} onOpenHistory={onOpenHistory} />
    ) : (
      <DraftAmount amount={draft.amount} />
    )}
    <Feedback progress={progress} onCheckInicio={onCheckInicio} />
  </View>
);

const RecordBar = ({
  progress,
  onRecord,
}: Readonly<{ progress: Progress; onRecord: () => void }>): JSX.Element => {
  const insets = useSafeAreaInsets();
  const bottom = Platform.OS === "ios" ? insets.bottom : 0;

  return (
    <View
      style={{
        paddingHorizontal: screenPadding,
        paddingTop: spacing.sm,
        paddingBottom: bottom + spacing.md,
      }}
    >
      <Button
        testID="record"
        kind="primary"
        label={recordLabel(progress)}
        disabled={isRecording(progress)}
        accessibilityState={{ busy: isRecording(progress) }}
        onPress={onRecord}
      />
    </View>
  );
};

export const QuickRecordScreen = (props: QuickRecordScreenProps): JSX.Element => {
  const { state, today, covered, onEdit } = props;
  const { draft, opened, progress, categories, categoriesFailed } = state;
  const insets = useSafeAreaInsets();
  const { top, gap } = useSizes();
  const recording = isRecording(progress);

  const press = (key: AmountKey): void => {
    const amount = pressKey({ amount: draft.amount, key });

    onEdit({ amount });

    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(amountShown(amount));
  };

  return (
    <View style={{ flex: 1, backgroundColor: usePalette().canvas }}>
      <ScrollView
        testID="quick-record"
        contentInsetAdjustmentBehavior="never"
        alwaysBounceVertical={false}
        contentContainerStyle={{
          flexGrow: 1,
          gap,
          paddingTop: insets.top + top,
          paddingHorizontal: screenPadding,
        }}
      >
        <Header
          direction={draft.direction}
          disabled={recording}
          onChoose={(direction) => onEdit({ direction })}
        />
        <AmountArea {...props} />
        <DetailRows state={state} today={today} onOpenDetail={props.onOpenDetail} />
      </ScrollView>
      <View style={{ paddingTop: gap, paddingHorizontal: screenPadding }}>
        <Keypad disabled={recording} onPress={press} />
      </View>
      <RecordBar progress={progress} onRecord={props.onRecord} />
      {Option.match(opened, {
        onNone: () => null,
        onSome: (detail) => (
          <DetailPopup
            {...{ detail, draft, categories, categoriesFailed, today, covered, onEdit }}
            onClose={() => props.onOpenDetail(Option.none())}
          />
        ),
      })}
    </View>
  );
};
