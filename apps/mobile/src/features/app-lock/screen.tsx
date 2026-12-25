import { Match, Option } from "effect";
import type { ComponentProps, JSX } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Switch,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { EntryHeading, Footer, Heading, Mascot, Screen, screenPadding } from "@/ui/brand-screen";
import { Button, Link, pressedOpacity } from "@/ui/button";
import { Control } from "@/ui/control";
import { decorative } from "@/ui/decorative";
import { FaceIdIcon, FingerPrintIcon } from "@/ui/icon";
import { NoticeView } from "@/ui/notice";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, largestFontScale, spacing } from "@/ui/tokens";
import { type AppLockState, type BiometryKind, type OverlayKind, overlayOf } from "./contract";

type BiometryLook = Readonly<{
  offer: string;
  enable: string;
  unlock: string;
  setting: string;
  Icon: typeof FaceIdIcon;
}>;

const looks: Readonly<Record<BiometryKind, BiometryLook>> = {
  "face-id": {
    offer: "Protege Fidy con Face ID",
    enable: "Activar Face ID",
    unlock: "Desbloquear con Face ID",
    setting: "Desbloquear con Face ID",
    Icon: FaceIdIcon,
  },
  "touch-id": {
    offer: "Protege Fidy con Touch ID",
    enable: "Activar Touch ID",
    unlock: "Desbloquear con Touch ID",
    setting: "Desbloquear con Touch ID",
    Icon: FingerPrintIcon,
  },
  fingerprint: {
    offer: "Protege Fidy con tu huella",
    enable: "Activar huella",
    unlock: "Desbloquear con tu huella",
    setting: "Desbloquear con huella",
    Icon: FingerPrintIcon,
  },
};

const settingIconSize = 24;

const longestSettingWordWidth = 104;

const switchThumb = "#FFFFFF";

const logoutLabel = ({ loggingOut }: AppLockState): string =>
  loggingOut ? "Cerrando sesión…" : "Cerrar sesión";

type Availability = Pick<ComponentProps<typeof Control>, "disabled" | "accessibilityState">;

const whileLoggingOut = ({ loggingOut }: AppLockState): Availability => ({
  disabled: loggingOut,
  accessibilityState: { busy: loggingOut },
});

const LogoutFailed = (): JSX.Element => (
  <NoticeView
    tone="error"
    title="No pudimos cerrar sesión"
    body="Revisa tu conexión e inténtalo de nuevo."
  />
);

const Notice = ({ state, retry }: Readonly<{ state: AppLockState; retry: string }>): JSX.Element =>
  Option.match(Option.fromUndefinedOr(state.notice), {
    onNone: () => <></>,
    onSome: (notice) =>
      notice === "NotConfirmed" ? (
        <NoticeView tone="error" title="No pudimos confirmar que eres tú" body={retry} />
      ) : (
        <LogoutFailed />
      ),
  });

type OverlayProps = Readonly<{
  shown: Exclude<OverlayKind, "None">;
  state: AppLockState;
  onAnswer: (accepted: boolean) => void;
  onUnlock: () => void;
  onLogout: () => void;
}>;

const Offer = ({ state, onAnswer }: Pick<OverlayProps, "state" | "onAnswer">): JSX.Element => (
  <>
    <EntryHeading title={looks[state.kind].offer} />
    <Notice state={state} retry="Vuelve a intentarlo." />
    <Button kind="primary" label={looks[state.kind].enable} onPress={() => onAnswer(true)} />
    <View style={{ alignItems: "center" }}>
      <Link accessibilityRole="button" onPress={() => onAnswer(false)}>
        Ahora no
      </Link>
    </View>
  </>
);

const Lock = ({
  state,
  onUnlock,
  onLogout,
}: Pick<OverlayProps, "state" | "onUnlock" | "onLogout">): JSX.Element => (
  <>
    <EntryHeading title="Desbloquea Fidy" />
    <Notice state={state} retry="Vuelve a intentarlo o cierra sesión." />
    <Button kind="primary" label={looks[state.kind].unlock} onPress={onUnlock} />
    <Footer>
      <Link accessibilityRole="button" onPress={onLogout} {...whileLoggingOut(state)}>
        {logoutLabel(state)}
      </Link>
    </Footer>
  </>
);

const openingLabel = "Abriendo Fidy";

const Opening = (): JSX.Element => (
  <AnnouncedOnIos
    message={openingLabel}
    accessible
    accessibilityRole="progressbar"
    accessibilityLabel={openingLabel}
    accessibilityLiveRegion="polite"
  >
    <ActivityIndicator color={usePalette().text} />
  </AnnouncedOnIos>
);

const overlayIds = { Offer: "lock-offer", Lock: "locked", Cover: "cover" } as const;

export const Overlay = ({
  shown,
  state,
  onAnswer,
  onUnlock,
  onLogout,
}: OverlayProps): JSX.Element => (
  <Screen id={overlayIds[shown]}>
    <Mascot />
    {Match.value(shown).pipe(
      Match.when("Offer", () => <Offer state={state} onAnswer={onAnswer} />),
      Match.when("Lock", () => <Lock state={state} onUnlock={onUnlock} onLogout={onLogout} />),
      Match.when("Cover", () => (state.cover === "Opening" ? <Opening /> : null)),
      Match.exhaustive
    )}
  </Screen>
);

const isAndroid = Platform.OS === "android";

const UnlockSetting = ({
  state,
  onChange,
}: Readonly<{ state: AppLockState; onChange: (enabled: boolean) => void }>): JSX.Element => {
  const palette = usePalette();
  const { fontScale } = useWindowDimensions();
  const { setting, Icon } = looks[state.kind];
  const enabled = state.protection === "On";

  return (
    <Control
      testID="unlock-setting"
      accessibilityRole="switch"
      accessibilityLabel={setting}
      accessibilityState={{ checked: enabled }}
      onPress={() => onChange(!enabled)}
      style={({ pressed }) => ({
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        alignContent: "center",
        gap: spacing.md,
        minHeight: control.recordRowHeight,
        paddingVertical: spacing.sm,
        opacity: pressed ? pressedOpacity : 1,
      })}
    >
      <Icon size={settingIconSize} color={palette.text} />
      <Text
        variant="body"
        tone="primary"
        style={{
          flex: 1,
          minWidth: longestSettingWordWidth * Math.min(fontScale, largestFontScale.body),
        }}
      >
        {setting}
      </Text>
      <View pointerEvents={isAndroid ? "none" : "auto"} style={{ marginLeft: "auto" }}>
        <Switch
          {...decorative}
          disabled={isAndroid}
          value={enabled}
          onValueChange={onChange}
          thumbColor={switchThumb}
          trackColor={{ true: palette.primary, false: palette.borderControl }}
          ios_backgroundColor={palette.disabledFill}
        />
      </View>
    </Control>
  );
};

export const SettingsScreen = ({
  state,
  onChangeProtection,
  onLogout,
}: Readonly<{
  state: AppLockState;
  onChangeProtection: (enabled: boolean) => void;
  onLogout: () => void;
}>): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      testID="settings"
      style={{ flex: 1, backgroundColor: palette.canvas }}
      contentContainerStyle={{
        gap: spacing.md,
        paddingHorizontal: screenPadding,
        paddingBottom: insets.bottom + spacing.lg,
      }}
    >
      <Heading title="Ajustes" />
      {state.notice === "LogoutFailed" && overlayOf(state) === "None" ? <LogoutFailed /> : null}
      <View>
        {state.protection === "Unavailable" ? null : (
          <>
            <UnlockSetting state={state} onChange={onChangeProtection} />
            <View style={{ height: 1, backgroundColor: palette.border }} />
          </>
        )}
        <Control
          testID="logout"
          accessibilityRole="button"
          onPress={onLogout}
          {...whileLoggingOut(state)}
          style={({ pressed }) => ({
            minHeight: control.recordRowHeight,
            justifyContent: "center",
            opacity: pressed ? pressedOpacity : 1,
          })}
        >
          <Text variant="body" tone="primary">
            {logoutLabel(state)}
          </Text>
        </Control>
      </View>
    </ScrollView>
  );
};
