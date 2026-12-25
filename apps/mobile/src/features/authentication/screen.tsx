import { Match, Option, Predicate } from "effect";
import { type JSX, type ReactNode, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  View,
  type ViewProps,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import googleIcon from "../../../assets/login/google.png";
import logo from "../../../assets/login/fidy-logo.png";
import mascot from "../../../assets/login/mascot.png";
import microsoftIcon from "../../../assets/login/microsoft.png";
import { AnnouncedOnIos } from "@/ui/announced-on-ios";
import { Control } from "@/ui/control";
import { TickIcon } from "@/ui/icon";
import { Amount, Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, largestFontScale, rounded, spacing, typography } from "@/ui/tokens";
import {
  type AuthenticationNotice,
  type AuthenticationState,
  type Choosing,
  type ChoosingSignup,
  type CopyStatus,
  type Intent,
  type LoginMethod,
  type Provider,
  type SheetProvider,
  type WaitingForWhatsApp,
  loginChoice,
} from "./contract";

const pressedOpacity = 0.6;

const linkHitSlop = {
  top: spacing.sm + spacing.xs,
  bottom: spacing.sm + spacing.xs,
  left: spacing.sm,
  right: spacing.sm,
} as const;

const decorative = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

const iconSize = 20;

const logoSize = { width: 76, height: 48 } as const;

const mascotSize = 168;

const checkboxSize = 24;

const checkboxRadius = 6;

const checkboxBorder = 1.5;

const screenPadding = 20;

const codeLetterSpacing = 1;

const widestValidityEms = 10.43;

const codeGroupsPerLine = 3;

const confirmationNumberSize = { fontSize: 56, lineHeight: 62 } as const;

const methodName: Readonly<Record<LoginMethod, string>> = {
  apple: "Apple",
  google: "Google",
  microsoft: "Microsoft",
  whatsapp: "WhatsApp",
};

const providerIcon: Readonly<Record<SheetProvider, number>> = {
  google: googleIcon,
  microsoft: microsoftIcon,
};

const offeredProviders: ReadonlyArray<Provider> =
  Platform.OS === "ios" ? ["apple", "google", "microsoft"] : ["google", "microsoft"];

const appleMark =
  "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";

const whatsAppBubble =
  "M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 13.3789 2.27907 14.6926 2.78382 15.8877C3.06278 16.5481 3.20226 16.8784 3.21953 17.128C3.2368 17.3776 3.16334 17.6521 3.01642 18.2012L2 22L5.79877 20.9836C6.34788 20.8367 6.62244 20.7632 6.87202 20.7805C7.12161 20.7977 7.45185 20.9372 8.11235 21.2162C9.30745 21.7209 10.6211 22 12 22Z";

const whatsAppHandset =
  "M8.58815 12.3773L9.45909 11.2956C9.82616 10.8397 10.2799 10.4153 10.3155 9.80826C10.3244 9.65494 10.2166 8.96657 10.0008 7.58986C9.91601 7.04881 9.41086 7 8.97332 7C8.40314 7 8.11805 7 7.83495 7.12931C7.47714 7.29275 7.10979 7.75231 7.02917 8.13733C6.96539 8.44196 7.01279 8.65187 7.10759 9.07169C7.51023 10.8548 8.45481 12.6158 9.91948 14.0805C11.3842 15.5452 13.1452 16.4898 14.9283 16.8924C15.3481 16.9872 15.558 17.0346 15.8627 16.9708C16.2477 16.8902 16.7072 16.5229 16.8707 16.165C17 15.8819 17 15.5969 17 15.0267C17 14.5891 16.9512 14.084 16.4101 13.9992C15.0334 13.7834 14.3451 13.6756 14.1917 13.6845C13.5847 13.7201 13.1603 14.1738 12.7044 14.5409L11.6227 15.4118";

const outlineStroke = 1.5;

const MethodLogo = ({
  method,
  color,
}: Readonly<{ method: LoginMethod; color: string }>): JSX.Element => {
  if (method === "apple") {
    return (
      <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" {...decorative}>
        <Path d={appleMark} fill={color} />
      </Svg>
    );
  }

  if (method === "whatsapp") {
    return (
      <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" {...decorative}>
        <Path
          d={whatsAppBubble}
          stroke={color}
          strokeWidth={outlineStroke}
          strokeLinejoin="round"
        />
        <Path d={whatsAppHandset} stroke={color} strokeWidth={outlineStroke} />
      </Svg>
    );
  }

  return (
    <Image
      source={providerIcon[method]}
      {...decorative}
      style={{ width: iconSize, height: iconSize }}
    />
  );
};

export type AuthenticationActions = Readonly<{
  onIntent: (intent: Intent) => void;
  onConsent: (accepted: boolean) => void;
  onContinue: (provider: Provider) => void;
  onContinueWithWhatsApp: () => void;
  onReopenWhatsApp: () => void;
  onCancel: () => void;
  onRetryDisclosure: () => void;
  onOpenPolicy: () => void;
  onOpenRecovery: () => void;
  onCopyRecoveryCode: () => void;
  onRecoveryCodeSaved: () => void;
}>;

const LogoButton = ({
  method,
  disabled,
  onPress,
}: Readonly<{ method: LoginMethod; disabled: boolean; onPress: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      testID={`continue-${method}`}
      accessibilityRole="button"
      accessibilityLabel={`Continuar con ${methodName[method]}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        minHeight: control.recordRowHeight,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: disabled ? palette.disabledBorder : palette.borderControl,
        backgroundColor: methodFill(palette, disabled, pressed),
      })}
    >
      <MethodLogo method={method} color={disabled ? palette.disabledForeground : palette.text} />
    </Control>
  );
};

type ButtonKind = "primary" | "outline";

const methodFill = (
  palette: ReturnType<typeof usePalette>,
  disabled: boolean,
  pressed: boolean
): string => {
  if (disabled) return palette.disabledFill;

  return pressed ? palette.secondaryPressed : palette.surface;
};

const buttonFill = (
  palette: ReturnType<typeof usePalette>,
  kind: ButtonKind,
  pressed: boolean
): string => {
  if (kind === "primary") return pressed ? palette.primaryPressed : palette.primary;

  return pressed ? palette.secondaryPressed : "transparent";
};

const buttonBorder = (
  palette: ReturnType<typeof usePalette>,
  kind: ButtonKind,
  pressed: boolean
): string => {
  if (kind === "outline") return palette.borderControl;

  return pressed ? palette.primaryPressedBorder : palette.primaryBorder;
};

const Button = ({
  label,
  kind,
  onPress,
}: Readonly<{ label: string; kind: ButtonKind; onPress: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: control.minimumHeight + spacing.xs,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: buttonBorder(palette, kind, pressed),
        backgroundColor: buttonFill(palette, kind, pressed),
      })}
    >
      <Text
        variant="label"
        tone="primary"
        style={[{ textAlign: "center" }, kind === "primary" ? { color: palette.onPrimary } : null]}
      >
        {label}
      </Text>
    </Control>
  );
};

const Link = ({
  children,
  accessibilityRole,
  onPress,
}: Readonly<{
  children: string;
  accessibilityRole: "link" | "button";
  onPress: () => void;
}>): JSX.Element => (
  <Control
    accessibilityRole={accessibilityRole}
    onPress={onPress}
    hitSlop={linkHitSlop}
    style={({ pressed }) => ({ justifyContent: "center", opacity: pressed ? pressedOpacity : 1 })}
  >
    <Text
      variant="label"
      tone="primary"
      style={{ textAlign: "center", textDecorationLine: "underline" }}
    >
      {children}
    </Text>
  </Control>
);

type NoticeTone = "error" | "warning" | "information";

type NoticeCopy = Readonly<{ tone: NoticeTone; title: string; body: string }>;

const noticeColors = (
  palette: ReturnType<typeof usePalette>,
  tone: NoticeTone
): Readonly<{ background: string; title: string }> =>
  ({
    error: { background: palette.errorSubtle, title: palette.errorForeground },
    warning: { background: palette.warningSubtle, title: palette.warningForeground },
    information: { background: palette.informationSubtle, title: palette.informationForeground },
  })[tone];

const failedTitle: Readonly<Record<Intent, string>> = {
  login: "No pudimos iniciar sesión",
  signup: "No pudimos crear tu cuenta",
};

const cancelledBody: Readonly<Record<Intent, string>> = {
  login: "No iniciamos sesión. Puedes volver a intentarlo cuando quieras.",
  signup: "No creamos tu cuenta. Puedes volver a intentarlo cuando quieras.",
};

const refusedBody: Readonly<Record<Intent, string>> = {
  login: "Revisa la cuenta que elegiste o crea una cuenta nueva.",
  signup: "Revisa la cuenta que elegiste o inicia sesión si ya tienes una.",
};

const noticeCopy = (notice: AuthenticationNotice, intent: Intent): NoticeCopy =>
  Match.value(notice).pipe(
    Match.tagsExhaustive({
      Cancelled: (): NoticeCopy => ({
        tone: "information",
        title: "Cancelaste el acceso",
        body: cancelledBody[intent],
      }),
      Uncertain: ({ provider }): NoticeCopy => ({
        tone: "warning",
        title: "No pudimos confirmar el acceso",
        body: `La cuenta podría haberse creado. Inicia sesión con ${methodName[provider]} para comprobarlo. El código de recuperación perdido no se vuelve a mostrar.`,
      }),
      Refused: (): NoticeCopy => ({
        tone: "error",
        title: failedTitle[intent],
        body: refusedBody[intent],
      }),
      Unavailable: (): NoticeCopy => ({
        tone: "error",
        title: failedTitle[intent],
        body: "Revisa tu conexión y vuelve a intentarlo.",
      }),
      CodeExpired: (): NoticeCopy => ({
        tone: "error",
        title: "El código venció",
        body: "Vuelve a continuar con WhatsApp.",
      }),
      CodeRefused: (): NoticeCopy => ({
        tone: "error",
        title: failedTitle[intent],
        body: "Vuelve a continuar con WhatsApp.",
      }),
      SessionEnded: (): NoticeCopy => ({
        tone: "information",
        title: "Tu sesión terminó",
        body: "Vuelve a iniciar sesión para seguir usando Fidy.",
      }),
    })
  );

const NoticeView = ({ tone, title, body }: NoticeCopy): JSX.Element => {
  const colors = noticeColors(usePalette(), tone);

  return (
    <AnnouncedOnIos
      message={`${title}. ${body}`}
      testID="authentication-notice"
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

const checkboxFill = (
  palette: ReturnType<typeof usePalette>,
  accepted: boolean,
  pressed: boolean
): string => {
  if (accepted) return pressed ? palette.primaryPressed : palette.primary;

  return pressed ? palette.secondaryPressed : palette.surface;
};

const Consent = ({
  accepted,
  actions,
}: Readonly<{ accepted: boolean; actions: AuthenticationActions }>): JSX.Element => {
  const palette = usePalette();
  const [policyPressed, setPolicyPressed] = useState(false);

  return (
    <View
      style={{
        flexDirection: "row",
        gap: spacing.md,
        alignItems: "flex-start",
        paddingVertical: spacing.sm,
        minHeight: control.minimumHeight,
      }}
    >
      <Control
        testID="consent"
        accessibilityRole="checkbox"
        accessibilityLabel="Acepto el tratamiento de datos descrito en la Política de privacidad"
        accessibilityState={{ checked: accepted }}
        onPress={() => actions.onConsent(!accepted)}
        hitSlop={spacing.sm + spacing.xs}
        style={({ pressed }) => ({
          width: checkboxSize,
          height: checkboxSize,
          marginTop: spacing.xs / 2,
          borderRadius: checkboxRadius,
          borderWidth: checkboxBorder,
          alignItems: "center",
          justifyContent: "center",
          borderColor: accepted ? palette.primaryBorder : palette.borderControl,
          backgroundColor: checkboxFill(palette, accepted, pressed),
        })}
      >
        {accepted ? <TickIcon size={iconSize} color={palette.onPrimary} /> : null}
      </Control>
      <Text variant="body" tone="primary" style={{ flex: 1 }}>
        Acepto el tratamiento de datos descrito en la{" "}
        <Text
          variant="body"
          tone="primary"
          accessibilityRole="link"
          onPress={actions.onOpenPolicy}
          onPressIn={() => setPolicyPressed(true)}
          onPressOut={() => setPolicyPressed(false)}
          style={[
            { textDecorationLine: "underline" },
            policyPressed ? { color: palette.textSecondary } : null,
          ]}
        >
          Política de privacidad
        </Text>
        .
      </Text>
    </View>
  );
};

const Screen = ({ id, children }: Readonly<{ id: string; children: ReactNode }>): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      testID={id}
      style={{ flex: 1, backgroundColor: palette.canvas }}
      contentContainerStyle={{
        flexGrow: 1,
        gap: spacing.md,
        paddingTop: insets.top + spacing.md,
        paddingBottom: insets.bottom + spacing.lg,
        paddingHorizontal: screenPadding,
      }}
    >
      <Image
        source={logo}
        accessible
        accessibilityRole="image"
        accessibilityLabel="Fidy"
        style={{ ...logoSize, borderRadius: rounded.control }}
      />
      {children}
    </ScrollView>
  );
};

const Heading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text variant="screenTitle" tone="primary" accessibilityRole="header">
    {title}
  </Text>
);

const Mascot = (): JSX.Element => (
  <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
    <Image source={mascot} {...decorative} style={{ width: mascotSize, height: mascotSize }} />
  </View>
);

const WebRecovery = ({ onOpen }: Readonly<{ onOpen: () => void }>): JSX.Element => (
  <View style={{ marginTop: "auto", alignItems: "center", paddingTop: spacing.lg }}>
    <Link accessibilityRole="link" onPress={onOpen}>
      Recupera tu cuenta
    </Link>
  </View>
);

const IntentSwitch = ({
  intent,
  onIntent,
}: Readonly<{ intent: Intent; onIntent: (intent: Intent) => void }>): JSX.Element => (
  <View style={{ alignItems: "center" }}>
    {intent === "signup" ? (
      <Link accessibilityRole="link" onPress={() => onIntent("login")}>
        Inicia sesión
      </Link>
    ) : (
      <Link accessibilityRole="link" onPress={() => onIntent("signup")}>
        Crea tu cuenta
      </Link>
    )}
  </View>
);

const LoginMethods = ({
  intent,
  disabled,
  actions,
}: Readonly<{
  intent: Intent;
  disabled: boolean;
  actions: AuthenticationActions;
}>): JSX.Element => (
  <View style={{ gap: spacing.sm }}>
    <Text variant="body" tone="secondary" style={{ textAlign: "center" }}>
      Continúa con
    </Text>
    <View style={{ flexDirection: "row", gap: spacing.sm + spacing.xs }}>
      {offeredProviders.map((provider) => (
        <LogoButton
          key={provider}
          method={provider}
          disabled={disabled}
          onPress={() => actions.onContinue(provider)}
        />
      ))}
      {intent === "login" ? (
        <LogoButton
          method="whatsapp"
          disabled={disabled}
          onPress={actions.onContinueWithWhatsApp}
        />
      ) : null}
    </View>
  </View>
);

const titles: Readonly<Record<Intent, string>> = {
  login: "Inicia sesión",
  signup: "Crea tu cuenta",
};

const SignupConsent = ({
  state,
  actions,
}: Readonly<{ state: ChoosingSignup; actions: AuthenticationActions }>): JSX.Element => {
  const palette = usePalette();

  return Match.value(state.disclosure).pipe(
    Match.tagsExhaustive({
      Loading: () => (
        <ActivityIndicator color={palette.text} accessibilityLabel="Cargando el Consentimiento" />
      ),
      Failed: () => (
        <>
          <NoticeView
            tone="error"
            title="No pudimos cargar el Consentimiento"
            body="Revisa tu conexión y vuelve a intentarlo."
          />
          <Button kind="outline" label="Volver a intentar" onPress={actions.onRetryDisclosure} />
        </>
      ),
      Ready: ({ accepted }) => <Consent accepted={accepted} actions={actions} />,
    })
  );
};

const ChoosingView = ({
  state,
  actions,
}: Readonly<{ state: Choosing; actions: AuthenticationActions }>): JSX.Element => {
  const signup = state.intent === "signup";

  const accepted =
    state.intent === "signup" &&
    Predicate.isTagged(state.disclosure, "Ready") &&
    state.disclosure.accepted;

  return (
    <Screen id={signup ? "signup" : "login"}>
      <Mascot />
      <Heading title={titles[state.intent]} />
      {state.notice === undefined ? null : (
        <NoticeView {...noticeCopy(state.notice, state.intent)} />
      )}
      {state.intent === "signup" ? <SignupConsent state={state} actions={actions} /> : null}
      <LoginMethods intent={state.intent} disabled={signup && !accepted} actions={actions} />
      <IntentSwitch intent={state.intent} onIntent={actions.onIntent} />
      <WebRecovery onOpen={actions.onOpenRecovery} />
    </Screen>
  );
};

const WaitingRow = ({
  children,
  style,
  ...props
}: Readonly<ViewProps & { children: string }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      {...props}
      accessibilityRole="progressbar"
      style={[{ flexDirection: "row", alignItems: "center", gap: spacing.md }, style]}
    >
      <ActivityIndicator color={palette.text} />
      <Text variant="body" tone="primary" style={{ flexShrink: 1 }}>
        {children}
      </Text>
    </View>
  );
};

const WaitingView = ({
  provider,
  intent,
  onCancel,
}: Readonly<{ provider: Provider; intent: Intent; onCancel: () => void }>): JSX.Element => {
  const name = methodName[provider];

  return (
    <Screen id="waiting">
      <Mascot />
      <Heading title={titles[intent]} />
      <WaitingRow
        accessibilityLabel={`Esperando confirmación de ${name}`}
        style={{ paddingVertical: spacing.md }}
      >
        {`Esperando confirmación de ${name}…`}
      </WaitingRow>
      <Button kind="outline" label="Cancelar" onPress={onCancel} />
    </Screen>
  );
};

const ConfirmationNumber = ({ number }: Readonly<{ number: number }>): JSX.Element => {
  const instruction = "Toca este número en WhatsApp";

  return (
    <AnnouncedOnIos message={`${instruction}: ${number}`} style={{ gap: spacing.sm }}>
      <Text variant="body" tone="secondary">
        {instruction}
      </Text>
      <Amount
        testID="whatsapp-number"
        variant="amount"
        tone="primary"
        style={confirmationNumberSize}
      >
        {number}
      </Amount>
    </AnnouncedOnIos>
  );
};

const Validity = ({ remaining }: Readonly<{ remaining: string }>): JSX.Element => {
  const { fontScale, scale, width } = useWindowDimensions();
  const fontSize = typography.body.fontSize * Math.min(fontScale, largestFontScale.body);
  const drawnFontPixels = Math.ceil(fontSize * scale);
  const widest = Math.ceil(widestValidityEms * drawnFontPixels) / scale;
  const fitsOneLine = widest <= width - 2 * screenPadding;

  return (
    <Amount variant="body" tone="secondary" style={fitsOneLine ? { minWidth: widest } : undefined}>
      {`Válido durante${fitsOneLine ? " " : "\n"}${remaining}`}
    </Amount>
  );
};

type ApprovalCode = Pick<WaitingForWhatsApp, "publicCode" | "confirmationNumber"> &
  Readonly<{ validity: Option.Option<string> }>;

const WhatsAppWaitingView = ({
  code,
  actions,
}: Readonly<{
  code: Option.Option<ApprovalCode>;
  actions: AuthenticationActions;
}>): JSX.Element => (
  <Screen id="whatsapp">
    <Mascot />
    <Heading title="Confirma en WhatsApp" />
    <View accessibilityLiveRegion="polite">
      {Option.isSome(code) ? (
        <ConfirmationNumber number={code.value.confirmationNumber} />
      ) : (
        <WaitingRow style={{ justifyContent: "center" }}>Preparando el código…</WaitingRow>
      )}
    </View>
    {Option.isSome(code) ? (
      <>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            columnGap: spacing.sm,
            rowGap: spacing.xs,
          }}
        >
          <Text
            testID="whatsapp-code"
            variant="sectionTitle"
            tone="primary"
            accessibilityLabel={`Código ${code.value.publicCode}`}
            style={{ letterSpacing: codeLetterSpacing }}
          >
            {code.value.publicCode}
          </Text>
          {Option.isSome(code.value.validity) ? (
            <Validity remaining={code.value.validity.value} />
          ) : null}
        </View>
        <Button kind="outline" label="Volver a WhatsApp" onPress={actions.onReopenWhatsApp} />
      </>
    ) : null}
    <View style={{ alignItems: "center" }}>
      <Link accessibilityRole="button" onPress={actions.onCancel}>
        Cancelar
      </Link>
    </View>
  </Screen>
);

const groupsOf = (code: string): string => {
  const groups = code.split("-");

  return [groups.slice(0, codeGroupsPerLine), groups.slice(codeGroupsPerLine)]
    .flatMap((line) => (line.length > 0 ? [line.join("-")] : []))
    .join("\n");
};

const copyLabel: Readonly<Record<CopyStatus, string>> = {
  Idle: "Copiar código",
  Copied: "Código copiado",
  Failed: "Copiar código",
};

const RecoveryCodeView = ({
  code,
  copy,
  actions,
}: Readonly<{ code: string; copy: CopyStatus; actions: AuthenticationActions }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Screen id="recovery-code">
      <View style={{ gap: spacing.xs }}>
        <Heading title="Guarda tu código de recuperación" />
        <Text variant="body" tone="secondary">
          Se muestra una sola vez. Guárdalo fuera de Fidy; no lo compartas por WhatsApp ni con
          soporte.
        </Text>
      </View>
      <View
        style={{
          padding: spacing.md,
          borderRadius: rounded.control,
          backgroundColor: palette.surface,
          gap: spacing.md,
        }}
      >
        <Text
          variant="body"
          tone="primary"
          selectable
          accessibilityLabel={`Código de recuperación ${code}`}
          style={{
            fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
            letterSpacing: codeLetterSpacing,
          }}
        >
          {groupsOf(code)}
        </Text>
        <View accessibilityLiveRegion="polite">
          <Button kind="outline" label={copyLabel[copy]} onPress={actions.onCopyRecoveryCode} />
        </View>
      </View>
      {copy === "Failed" ? (
        <NoticeView
          tone="error"
          title="No pudimos copiar el código"
          body="Anótalo o selecciónalo para copiarlo antes de continuar."
        />
      ) : null}
      <View style={{ marginTop: "auto", gap: spacing.sm }}>
        <Button kind="primary" label="Lo guardé" onPress={actions.onRecoveryCodeSaved} />
      </View>
    </Screen>
  );
};

export const AuthenticationScreen = ({
  state,
  recoveryCode,
  codeValidity,
  actions,
}: Readonly<{
  state: AuthenticationState;
  codeValidity: Option.Option<string>;
  recoveryCode: Option.Option<string>;
  actions: AuthenticationActions;
}>): JSX.Element =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Choosing: (choosing) => <ChoosingView state={choosing} actions={actions} />,
      Waiting: ({ provider, intent }) => (
        <WaitingView provider={provider} intent={intent} onCancel={actions.onCancel} />
      ),
      StartingWhatsApp: () => <WhatsAppWaitingView code={Option.none()} actions={actions} />,
      WaitingForWhatsApp: ({ publicCode, confirmationNumber }) => (
        <WhatsAppWaitingView
          code={Option.some({ publicCode, confirmationNumber, validity: codeValidity })}
          actions={actions}
        />
      ),
      RecoveryCode: ({ copy }) =>
        Option.match(recoveryCode, {
          onNone: () => <ChoosingView state={loginChoice} actions={actions} />,
          onSome: (code) => <RecoveryCodeView code={code} copy={copy} actions={actions} />,
        }),
    })
  );
