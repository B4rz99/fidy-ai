import { Option } from "effect";
import { type ComponentProps, type JSX, useRef } from "react";
import {
  type LayoutChangeEvent,
  ScrollView,
  Switch,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { EntryHeading, Heading, Mascot, Screen, screenPadding } from "@/ui/brand-screen";
import { Button, Link, pressedOpacity } from "@/ui/button";
import { Control } from "@/ui/control";
import { decorative } from "@/ui/decorative";
import { FaceIdIcon, FingerPrintIcon } from "@/ui/icon";
import { NoticeView } from "@/ui/notice";
import { takeReaderFocus } from "@/ui/reader-focus";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, largestFontScale, rounded, spacing } from "@/ui/tokens";
import { BlurredInicio } from "./blurred-inicio";
import type { AppLockState, BiometryKind } from "./contract";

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

type EntryProps = Readonly<{
  screen: Exclude<AppLockState["screen"], "App">;
  state: AppLockState;
  onAccept: () => void;
  onDecline: () => void;
  onUnlock: () => void;
  onLogout: () => void;
}>;

const Offer = ({
  state,
  onAccept,
  onDecline,
}: Pick<EntryProps, "state" | "onAccept" | "onDecline">): JSX.Element => (
  <>
    <EntryHeading title={looks[state.kind].offer} />
    <Notice state={state} retry="Vuelve a intentarlo." />
    <Button kind="primary" label={looks[state.kind].enable} onPress={onAccept} />
    <View style={{ alignItems: "center" }}>
      <Link accessibilityRole="button" onPress={onDecline}>
        Ahora no
      </Link>
    </View>
  </>
);

const LockActions = ({
  state,
  onUnlock,
  onLogout,
}: Pick<EntryProps, "state" | "onUnlock" | "onLogout">): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  const hasReaderFocus = useRef(false);

  const focusOnce = (event: LayoutChangeEvent): void => {
    if (!hasReaderFocus.current) takeReaderFocus(event);

    hasReaderFocus.current = true;
  };

  return (
    <ScrollView
      style={{
        flexGrow: 0,
        marginTop: "auto",
        borderTopLeftRadius: rounded.card,
        borderTopRightRadius: rounded.card,
        backgroundColor: palette.surface,
      }}
      contentContainerStyle={{
        gap: spacing.md,
        paddingTop: screenPadding,
        paddingHorizontal: screenPadding,
        paddingBottom: insets.bottom + spacing.md,
      }}
      alwaysBounceVertical={false}
    >
      <Notice state={state} retry="Vuelve a intentarlo o cierra sesión." />
      <Button
        kind="primary"
        label={looks[state.kind].unlock}
        onPress={onUnlock}
        onLayout={focusOnce}
      />
      <View style={{ alignItems: "center" }}>
        <Link accessibilityRole="button" onPress={onLogout} {...whileLoggingOut(state)}>
          {logoutLabel(state)}
        </Link>
      </View>
    </ScrollView>
  );
};

const openingLabel = "Abriendo Fidy";

const Opening = (): JSX.Element => (
  <AnnouncedOnIos
    message={openingLabel}
    accessible
    accessibilityRole="progressbar"
    accessibilityLabel={openingLabel}
    accessibilityLiveRegion="polite"
    style={{ flex: 1 }}
  />
);

export const EntryScreen = ({ screen, ...props }: EntryProps): JSX.Element => {
  const palette = usePalette();

  if (screen === "Offer") {
    return (
      <Screen id="lock-offer">
        <Mascot />
        <Offer {...props} />
      </Screen>
    );
  }

  return (
    <View
      testID={screen === "Lock" ? "locked" : "opening"}
      style={{ flex: 1, overflow: "hidden", backgroundColor: palette.canvas }}
    >
      <BlurredInicio />
      {screen === "Opening" ? <Opening /> : null}
      {screen === "Lock" && !props.state.asking ? <LockActions {...props} /> : null}
    </View>
  );
};

const UnlockSetting = ({
  state,
  onChange,
}: Readonly<{ state: AppLockState; onChange: (enabled: boolean) => void }>): JSX.Element => {
  const palette = usePalette();
  const { fontScale } = useWindowDimensions();
  const { setting, Icon } = looks[state.kind];
  const enabled = state.protection === "On";

  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        alignContent: "center",
        gap: spacing.md,
        minHeight: control.recordRowHeight,
        paddingVertical: spacing.sm,
      }}
    >
      <Icon size={settingIconSize} color={palette.text} />
      <Text
        {...decorative}
        variant="body"
        tone="primary"
        style={{
          flex: 1,
          minWidth: longestSettingWordWidth * Math.min(fontScale, largestFontScale.body),
        }}
      >
        {setting}
      </Text>
      <View style={{ marginLeft: "auto" }}>
        <Switch
          testID="unlock-setting"
          accessibilityLabel={setting}
          value={enabled}
          onValueChange={onChange}
          thumbColor={switchThumb}
          trackColor={{ true: palette.primary, false: palette.borderControl }}
          ios_backgroundColor={palette.disabledFill}
        />
      </View>
    </View>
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
      {state.notice === "LogoutFailed" ? <LogoutFailed /> : null}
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
