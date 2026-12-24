import { type JSX, useState } from "react";
import { Message, MessageContent } from "@/ui/components/ai-elements/message";
import { Conversation } from "@/ui/components/ai-elements/conversation";
import { ChatComposer, ChatWindow } from "@/ui/components/chat";
import { useTheme } from "@/ui/components/theme";
import { ChatConfirmation, ChatContent, ChatStart, ChatStatus } from "@/ui/components/chat-content";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/components/card";

const DraftExample = (): JSX.Element => {
  const [text, setText] = useState("");
  const [sent, setSent] = useState("");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Inicio y borrador</CardTitle>
      </CardHeader>
      <CardContent>
        <ChatStart onSelect={setText} />
        {sent !== "" && (
          <Message from="user">
            <MessageContent>{sent}</MessageContent>
          </Message>
        )}
      </CardContent>
      <ChatComposer
        text={text}
        disabled={false}
        onTextChange={setText}
        onSubmit={(event) => {
          event.preventDefault();
          setSent(text);
          setText("");
        }}
      />
    </Card>
  );
};

const FloatingExample = (): JSX.Element => {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [discarded, setDiscarded] = useState(false);
  const { mounted } = useTheme();

  return (
    <ChatWindow open={open} onOpenChange={setOpen} prepare={() => undefined}>
      <div ref={mounted} className="contents">
        <Conversation className="min-h-0" aria-label="Ejemplo local de conversación">
          <ChatContent>
            <Message from="assistant">
              <MessageContent>
                ¿Cambio la categoría de La Cocina de Mercado a Restaurantes?
              </MessageContent>
              {!discarded && (
                <ChatConfirmation
                  disabled
                  discardDisabled={false}
                  onConfirm={() => undefined}
                  onDiscard={() => setDiscarded(true)}
                />
              )}
            </Message>
            {discarded && (
              <Message from="assistant">
                <MessageContent>Cambio descartado. No se aplicó ningún cambio.</MessageContent>
              </Message>
            )}
          </ChatContent>
        </Conversation>
        <ChatComposer
          text={text}
          disabled={false}
          onTextChange={setText}
          onSubmit={(event) => {
            event.preventDefault();
            setText("");
          }}
        />
      </div>
    </ChatWindow>
  );
};

export const ChatReference = (): JSX.Element => (
  <section id="chat" aria-labelledby="chat-reference-heading" className="flex flex-col gap-4">
    <h2 id="chat-reference-heading" className="text-2xl font-semibold">
      Chat de Fidy
    </h2>
    <FloatingExample />
    <div className="grid gap-6 lg:grid-cols-2">
      <DraftExample />
      <Card>
        <CardHeader>
          <CardTitle>Respuesta y estados</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Message from="assistant">
            <MessageContent>En octubre gastaste $ 1.250.000,00 en Restaurantes.</MessageContent>
          </Message>
          <ChatStatus kind="waiting" text="Esperando respuesta…" />
          <ChatStatus
            kind="warning"
            text="No se pudo recuperar el turno. Una operación podría haberse ejecutado: consulta tus datos antes de reintentar."
          />
          <ChatStatus
            kind="information"
            text="No pudimos guardar la respuesta. Reintenta la conexión para continuar."
          />
          <ChatConfirmation
            disabled
            discardDisabled
            onConfirm={() => undefined}
            onDiscard={() => undefined}
          />
        </CardContent>
      </Card>
    </div>
  </section>
);
