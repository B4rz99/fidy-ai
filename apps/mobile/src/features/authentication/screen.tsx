import { Match, Option, Predicate } from "effect";
import { type JSX, type ReactNode } from "react";
import { ActivityIndicator, Image, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import googleIcon from "../../../assets/login/google.png";
import logo from "../../../assets/login/fidy-logo.png";
import mascot from "../../../assets/login/mascot.png";
import microsoftIcon from "../../../assets/login/microsoft.png";
import { Control } from "@/ui/control";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, rounded, spacing } from "@/ui/tokens";
import {
  type AuthenticationNotice,
  type AuthenticationState,
  type Choosing,
  type ChoosingSignup,
  type CopyStatus,
  type Intent,
  type Provider,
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

const checkmarkLineHeight = 18;

const screenPadding = 20;

const codeType = { fontSize: 18, lineHeight: 28, letterSpacing: 1 } as const;

const codeGroupsPerLine = 3;

const providerName: Readonly<Record<Provider, string>> = {
  google: "Google",
  microsoft: "Microsoft",
};

const providerIcon: Readonly<Record<Provider, number>> = {
  google: googleIcon,
  microsoft: microsoftIcon,
};

export type AuthenticationActions = Readonly<{
  onIntent: (intent: Intent) => void;
  onConsent: (accepted: boolean) => void;
  onContinue: (provider: Provider) => void;
  onCancel: () => void;
  onRetryDisclosure: () => void;
  onOpenPolicy: () => void;
  onOpenRecovery: () => void;
  onCopyRecoveryCode: () => void;
  onRecoveryCodeSaved: () => void;
}>;

const ProviderButton = ({
  provider,
  disabled,
  onPress,
}: Readonly<{ provider: Provider; disabled: boolean; onPress: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      testID={`continue-${provider}`}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.md,
        minHeight: control.recordRowHeight,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: disabled ? palette.disabledBorder : palette.borderControl,
        backgroundColor: providerFill(palette, disabled, pressed),
      })}
    >
      <Image
        source={providerIcon[provider]}
        {...decorative}
        style={{ width: iconSize, height: iconSize }}
      />
      <Text
        variant="body"
        tone="primary"
        style={[{ flexShrink: 1 }, disabled ? { color: palette.disabledForeground } : null]}
      >
        Continuar con {providerName[provider]}
      </Text>
    </Control>
  );
};

type ButtonKind = "primary" | "outline";

const providerFill = (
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

type LinkAlignment = "center" | "start";

const noHitSlop = { top: 0, bottom: 0, left: 0, right: 0 } as const;

const linkLayout: Readonly<
  Record<
    LinkAlignment,
    Readonly<{
      hitSlop: Readonly<Record<keyof typeof noHitSlop, number>>;
      minHeight: number;
      textAlign: "center" | "left";
    }>
  >
> = {
  center: { hitSlop: linkHitSlop, minHeight: 0, textAlign: "center" },
  start: { hitSlop: noHitSlop, minHeight: control.minimumHeight, textAlign: "left" },
};

const Link = ({
  children,
  onPress,
  align,
}: Readonly<{ children: string; onPress: () => void; align: LinkAlignment }>): JSX.Element => (
  <Control
    accessibilityRole="link"
    onPress={onPress}
    hitSlop={linkLayout[align].hitSlop}
    style={({ pressed }) => ({
      minHeight: linkLayout[align].minHeight,
      justifyContent: "center",
      opacity: pressed ? pressedOpacity : 1,
    })}
  >
    <Text
      variant="label"
      tone="primary"
      style={{ textAlign: linkLayout[align].textAlign, textDecorationLine: "underline" }}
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
        tone: "error",
        title: "Cancelaste el acceso",
        body: cancelledBody[intent],
      }),
      Uncertain: ({ provider }): NoticeCopy => ({
        tone: "warning",
        title: "No pudimos confirmar el acceso",
        body: `La cuenta podría haberse creado. Inicia sesión con ${providerName[provider]} para comprobarlo. El código de recuperación perdido no se vuelve a mostrar.`,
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
    <View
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
    </View>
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
        {accepted ? (
          <Text
            variant="label"
            tone="primary"
            maxFontSizeMultiplier={1}
            style={{ color: palette.onPrimary, lineHeight: checkmarkLineHeight }}
          >
            ✓
          </Text>
        ) : null}
      </Control>
      <View style={{ flex: 1, alignItems: "flex-start" }}>
        <Text variant="body" tone="primary">
          Acepto el tratamiento de datos descrito en la
        </Text>
        <Link align="start" onPress={actions.onOpenPolicy}>
          Política de privacidad
        </Link>
      </View>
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

const Heading = ({ title, intro }: Readonly<{ title: string; intro: string }>): JSX.Element => (
  <View style={{ gap: spacing.xs }}>
    <Text variant="screenTitle" tone="primary" accessibilityRole="header">
      {title}
    </Text>
    <Text variant="body" tone="secondary">
      {intro}
    </Text>
  </View>
);

const Mascot = (): JSX.Element => (
  <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
    <Image source={mascot} {...decorative} style={{ width: mascotSize, height: mascotSize }} />
  </View>
);

const WebRecovery = ({ onOpen }: Readonly<{ onOpen: () => void }>): JSX.Element => (
  <View
    style={{ marginTop: "auto", alignItems: "center", gap: spacing.xs, paddingTop: spacing.lg }}
  >
    <Text variant="body" tone="secondary" style={{ textAlign: "center" }}>
      ¿Perdiste el acceso a tu cuenta?
    </Text>
    <Link align="center" onPress={onOpen}>
      Recupérala en app.fidyapp.com
    </Link>
  </View>
);

const IntentSwitch = ({
  intent,
  onIntent,
}: Readonly<{ intent: Intent; onIntent: (intent: Intent) => void }>): JSX.Element => (
  <View
    style={{
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      alignItems: "center",
      gap: spacing.xs,
    }}
  >
    <Text variant="body" tone="secondary">
      {intent === "signup" ? "¿Ya tienes cuenta?" : "¿Es tu primera vez?"}
    </Text>
    {intent === "signup" ? (
      <Link align="center" onPress={() => onIntent("login")}>
        Inicia sesión
      </Link>
    ) : (
      <Link align="center" onPress={() => onIntent("signup")}>
        Crea tu cuenta
      </Link>
    )}
  </View>
);

const Providers = ({
  disabled,
  onContinue,
}: Readonly<{ disabled: boolean; onContinue: (provider: Provider) => void }>): JSX.Element => (
  <View style={{ gap: spacing.sm + spacing.xs }}>
    <ProviderButton provider="google" disabled={disabled} onPress={() => onContinue("google")} />
    <ProviderButton
      provider="microsoft"
      disabled={disabled}
      onPress={() => onContinue("microsoft")}
    />
  </View>
);

const headings: Readonly<Record<Intent, Readonly<{ title: string; intro: string }>>> = {
  login: { title: "Inicia sesión", intro: "Elige cómo iniciar sesión." },
  signup: { title: "Crea tu cuenta", intro: "Elige cómo crear tu cuenta." },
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
      <Heading {...headings[state.intent]} />
      {state.notice === undefined ? null : (
        <NoticeView {...noticeCopy(state.notice, state.intent)} />
      )}
      {state.intent === "signup" ? <SignupConsent state={state} actions={actions} /> : null}
      <Providers disabled={signup && !accepted} onContinue={actions.onContinue} />
      <IntentSwitch intent={state.intent} onIntent={actions.onIntent} />
      <WebRecovery onOpen={actions.onOpenRecovery} />
    </Screen>
  );
};

const WaitingView = ({
  provider,
  intent,
  onCancel,
}: Readonly<{ provider: Provider; intent: Intent; onCancel: () => void }>): JSX.Element => {
  const palette = usePalette();
  const name = providerName[provider];

  return (
    <Screen id="waiting">
      <Mascot />
      <Heading
        title={headings[intent].title}
        intro={`Completa el acceso en la ventana de ${name}.`}
      />
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`Esperando confirmación de ${name}`}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.md,
          paddingVertical: spacing.md,
        }}
      >
        <ActivityIndicator color={palette.text} />
        <Text variant="body" tone="primary" style={{ flexShrink: 1 }}>
          Esperando confirmación de {name}…
        </Text>
      </View>
      <Button kind="outline" label="Cancelar" onPress={onCancel} />
    </Screen>
  );
};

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
      <Heading
        title="Guarda tu código de recuperación"
        intro="Se muestra una sola vez. Guárdalo fuera de Fidy; no lo compartas por WhatsApp ni con soporte."
      />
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
          style={{ fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", ...codeType }}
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
  actions,
}: Readonly<{
  state: AuthenticationState;
  recoveryCode: Option.Option<string>;
  actions: AuthenticationActions;
}>): JSX.Element =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Choosing: (choosing) => <ChoosingView state={choosing} actions={actions} />,
      Waiting: ({ provider, intent }) => (
        <WaitingView provider={provider} intent={intent} onCancel={actions.onCancel} />
      ),
      RecoveryCode: ({ copy }) =>
        Option.match(recoveryCode, {
          onNone: () => <ChoosingView state={loginChoice} actions={actions} />,
          onSome: (code) => <RecoveryCodeView code={code} copy={copy} actions={actions} />,
        }),
    })
  );
