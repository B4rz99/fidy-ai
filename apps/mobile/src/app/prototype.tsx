import { useLocalSearchParams } from "expo-router";
import { Schema } from "effect";
import { type JSX, type ReactNode, useState } from "react";
import { ActivityIndicator, Image, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Control } from "../ui/control";
import { Text } from "../ui/text";
import { usePalette } from "../ui/theme";
import { control, rounded, spacing } from "../ui/tokens";

type Provider = "google" | "microsoft";

const disabledOpacity = 0.55;

const providerName: Readonly<Record<Provider, string>> = {
  google: "Google",
  microsoft: "Microsoft",
};

const providerIcon = {
  // oxlint-disable-next-line typescript/no-require-imports, import/extensions -- Metro bundles static images only through require
  google: require("../../assets/prototype/google.png"),
  // oxlint-disable-next-line typescript/no-require-imports, import/extensions -- Metro bundles static images only through require
  microsoft: require("../../assets/prototype/microsoft.png"),
};

// oxlint-disable-next-line typescript/no-require-imports, import/extensions -- Metro bundles static images only through require
const logo = require("../../assets/prototype/fidy-logo.png");

// oxlint-disable-next-line typescript/no-require-imports, import/extensions -- Metro bundles static images only through require
const mascot = require("../../assets/prototype/mascot.png");

const ProviderButton = ({
  provider,
  disabled,
}: Readonly<{ provider: Provider; disabled: boolean }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.md,
        minHeight: control.recordRowHeight,
        paddingHorizontal: spacing.md,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: disabled ? palette.border : palette.borderControl,
        backgroundColor: pressed ? palette.secondaryPressed : palette.surface,
        opacity: disabled ? disabledOpacity : 1,
      })}
    >
      <Image source={providerIcon[provider]} style={{ width: 20, height: 20 }} />
      <Text variant="body" tone="primary">
        Continuar con {providerName[provider]}
      </Text>
    </Control>
  );
};

const buttonFill = (
  palette: ReturnType<typeof usePalette>,
  kind: "primary" | "outline",
  pressed: boolean
): string => {
  if (kind === "primary") return pressed ? palette.primaryPressed : palette.primary;

  return pressed ? palette.secondaryPressed : "transparent";
};

const Button = ({
  label,
  kind,
}: Readonly<{ label: string; kind: "primary" | "outline" }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      accessibilityRole="button"
      style={({ pressed }) => ({
        minHeight: control.minimumHeight + 4,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: spacing.lg,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: kind === "primary" ? palette.primaryBorder : palette.borderControl,
        backgroundColor: buttonFill(palette, kind, pressed),
      })}
    >
      <Text
        variant="label"
        tone="primary"
        style={kind === "primary" ? { color: palette.onPrimary } : null}
      >
        {label}
      </Text>
    </Control>
  );
};

const Link = ({ children }: Readonly<{ children: string }>): JSX.Element => (
  <Text variant="label" tone="primary" style={{ textDecorationLine: "underline" }}>
    {children}
  </Text>
);

const Notice = ({
  tone,
  title,
  children,
}: Readonly<{ tone: "error" | "information"; title: string; children: string }>): JSX.Element => {
  const palette = usePalette();
  const error = tone === "error";

  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: spacing.xs,
        padding: spacing.md,
        borderRadius: rounded.control,
        backgroundColor: error ? palette.errorSubtle : palette.information,
      }}
    >
      <Text
        variant="label"
        tone="primary"
        style={{ color: error ? palette.errorForeground : palette.onPastel }}
      >
        {title}
      </Text>
      <Text
        variant="body"
        tone="primary"
        style={{ color: error ? palette.text : palette.onPastel }}
      >
        {children}
      </Text>
    </View>
  );
};

const Consent = ({ accepted }: Readonly<{ accepted: boolean }>): JSX.Element => {
  const palette = usePalette();
  const [checked, setChecked] = useState(accepted);

  return (
    <Control
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={() => setChecked(!checked)}
      style={() => ({
        flexDirection: "row",
        gap: spacing.md,
        alignItems: "flex-start",
        paddingVertical: spacing.sm,
        minHeight: control.minimumHeight,
      })}
    >
      <View
        style={{
          width: 24,
          height: 24,
          marginTop: 2,
          borderRadius: 6,
          borderWidth: 1.5,
          alignItems: "center",
          justifyContent: "center",
          borderColor: checked ? palette.primaryBorder : palette.borderControl,
          backgroundColor: checked ? palette.primary : palette.surface,
        }}
      >
        {checked ? (
          <Text variant="label" tone="primary" style={{ color: palette.onPrimary, lineHeight: 18 }}>
            ✓
          </Text>
        ) : null}
      </View>
      <Text variant="body" tone="primary" style={{ flex: 1 }}>
        Acepto el tratamiento de datos descrito en la{" "}
        <Text variant="body" tone="primary" style={{ textDecorationLine: "underline" }}>
          Política de privacidad
        </Text>
        .
      </Text>
    </Control>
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
        paddingHorizontal: 20,
      }}
    >
      <Image
        source={logo}
        accessibilityLabel="Fidy"
        style={{ width: 76, height: 48, borderRadius: rounded.control }}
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
    <Image source={mascot} accessible={false} style={{ width: 168, height: 168 }} />
  </View>
);

const Recovery = (): JSX.Element => (
  <View
    style={{ marginTop: "auto", alignItems: "center", gap: spacing.xs, paddingTop: spacing.lg }}
  >
    <Text variant="body" tone="secondary">
      ¿Perdiste el acceso a tu cuenta?
    </Text>
    <Link>Recupérala en app.fidyapp.com</Link>
  </View>
);

const Join = ({ signup }: Readonly<{ signup: boolean }>): JSX.Element => (
  <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4 }}>
    <Text variant="body" tone="secondary">
      {signup ? "¿Ya tienes cuenta?" : "¿Es tu primera vez?"}
    </Text>
    <Link>{signup ? "Inicia sesión" : "Crea tu cuenta"}</Link>
  </View>
);

const Providers = ({ disabled }: Readonly<{ disabled: boolean }>): JSX.Element => (
  <View style={{ gap: spacing.sm + 4 }}>
    <ProviderButton provider="google" disabled={disabled} />
    <ProviderButton provider="microsoft" disabled={disabled} />
  </View>
);

const Login = ({ notice }: Readonly<{ notice: ReactNode }>): JSX.Element => (
  <>
    <Mascot />
    <Heading title="Entra a tu Fidy" intro="Elige cómo iniciar sesión." />
    {notice}
    <Providers disabled={false} />
    <Join signup={false} />
    <Recovery />
  </>
);

const Signup = ({ accepted }: Readonly<{ accepted: boolean }>): JSX.Element => (
  <>
    <Mascot />
    <Heading title="Crea tu cuenta" intro="Elige cómo crear tu cuenta." />
    <Consent accepted={accepted} />
    <Providers disabled={!accepted} />
    <Join signup />
    <Recovery />
  </>
);

const Waiting = (): JSX.Element => {
  const palette = usePalette();

  return (
    <>
      <Mascot />
      <Heading title="Entra a tu Fidy" intro="Completa el acceso en la ventana de Google." />
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Esperando confirmación de Google"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.md,
          paddingVertical: spacing.md,
        }}
      >
        <ActivityIndicator color={palette.text} />
        <Text variant="body" tone="primary">
          Esperando confirmación de Google…
        </Text>
      </View>
      <Button kind="outline" label="Cancelar" />
    </>
  );
};

const RecoveryCode = (): JSX.Element => {
  const palette = usePalette();

  return (
    <>
      <Heading
        title="Guarda tu código de recuperación"
        intro="Se muestra una sola vez. Guárdalo fuera de Fidy; no lo compartas por WhatsApp ni con soporte."
      />
      <View
        accessibilityLabel="Código de recuperación"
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
          style={{
            fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
            fontSize: 18,
            lineHeight: 28,
            letterSpacing: 1,
          }}
        >
          {"K7QF-2M9X-HD4P\nW8ZC-T3NB-6RJV"}
        </Text>
        <Button kind="outline" label="Copiar código" />
      </View>
      <View style={{ marginTop: "auto", gap: spacing.sm }}>
        <Button kind="primary" label="Lo guardé" />
      </View>
    </>
  );
};

const PrototypeState = Schema.Literals([
  "login",
  "signup",
  "signup-accepted",
  "waiting",
  "cancelled",
  "uncertain",
  "expired",
  "recovery-code",
  "consent-failed",
]);

const isState = Schema.is(PrototypeState);

const states = {
  login: (): JSX.Element => <Login notice={null} />,
  signup: (): JSX.Element => <Signup accepted={false} />,
  "signup-accepted": (): JSX.Element => <Signup accepted />,
  waiting: (): JSX.Element => <Waiting />,
  cancelled: (): JSX.Element => (
    <Login
      notice={
        <Notice tone="error" title="Cancelaste el acceso">
          No iniciamos sesión. Puedes volver a intentarlo cuando quieras.
        </Notice>
      }
    />
  ),
  uncertain: (): JSX.Element => (
    <Login
      notice={
        <Notice tone="error" title="No pudimos confirmar el acceso">
          La cuenta podría haberse creado. Inicia sesión con Google para comprobarlo. El código de
          recuperación perdido no se vuelve a mostrar.
        </Notice>
      }
    />
  ),
  expired: (): JSX.Element => (
    <Login
      notice={
        <Notice tone="information" title="Tu sesión terminó">
          Vuelve a iniciar sesión para seguir usando Fidy.
        </Notice>
      }
    />
  ),
  "recovery-code": (): JSX.Element => <RecoveryCode />,
  "consent-failed": (): JSX.Element => (
    <>
      <Mascot />
      <Heading title="Crea tu cuenta" intro="Elige cómo crear tu cuenta." />
      <Notice tone="error" title="No pudimos cargar el Consentimiento">
        Revisa tu conexión y vuelve a intentarlo.
      </Notice>
      <Button kind="outline" label="Volver a intentar" />
      <Providers disabled />
      <Join signup />
      <Recovery />
    </>
  ),
} satisfies Readonly<Record<typeof PrototypeState.Type, () => JSX.Element>>;

export default function LoginPrototype(): JSX.Element {
  const { state } = useLocalSearchParams();
  const key: typeof PrototypeState.Type = isState(state) ? state : "login";

  return (
    <Screen key={key} id={`prototype-${key}`}>
      {states[key]()}
    </Screen>
  );
}
