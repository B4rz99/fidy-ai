import type { JSX } from "react";
import { fidyWhatsAppUrl } from "@/transport/client";
import { Button } from "@/ui/components/button";
import type { Item } from "./model";

const instructions = {
  statement: "Vuelve a enviar el extracto al chat de Fidy desde el WhatsApp que tienes vinculado.",
  media: "Vuelve a enviar la imagen al chat de Fidy desde el WhatsApp que tienes vinculado.",
  email:
    "Reenvía otra vez el correo original de tu banco a tu dirección de reenvío. Si no la tienes, pídela en el chat de Fidy en WhatsApp.",
};

export const ReviewResubmission = ({
  source,
}: Readonly<{ source: Item["source"] }>): JSX.Element => (
  <div data-review="resubmission">
    <p>El original ya no está disponible. {instructions[source]}</p>
    <p className="mt-3">
      {source === "email"
        ? "Si el correo se puede leer, queda registrado o pasa a una nueva revisión. Este elemento seguirá vencido."
        : "Al reenviarlo, inicias una nueva revisión. Este elemento seguirá vencido."}
    </p>
    <div>
      <Button
        nativeButton={false}
        contentLayout="wrap"
        render={
          <a
            aria-label="Abrir WhatsApp"
            href={fidyWhatsAppUrl}
            target="_blank"
            rel="noopener noreferrer"
          />
        }
      >
        Abrir WhatsApp
      </Button>
    </div>
    <p className="mt-3">
      {source === "email" ? (
        <>
          Si no tienes tu dirección de reenvío, pídela en el chat de Fidy en WhatsApp.{" "}
          <a
            className="underline underline-offset-4"
            href="https://docs.fidyapp.com/correo/gmail"
            rel="noreferrer"
            target="_blank"
          >
            Guía para configurar el reenvío automático en Gmail
          </a>
        </>
      ) : (
        `Abre el chat; tú adjuntas y envías ${source === "statement" ? "el extracto" : "la imagen"}.`
      )}
    </p>
  </div>
);
