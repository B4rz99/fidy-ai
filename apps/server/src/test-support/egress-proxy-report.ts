import { Schema } from "effect";

export const ProxyListening = Schema.TaggedStruct("Listening", { port: Schema.Number });

export const ProxyEscape = Schema.TaggedStruct("Escape", { destination: Schema.String });

export const ProxyFlushed = Schema.TaggedStruct("Flushed", {});

export const ProxyReport = Schema.Union([ProxyListening, ProxyEscape, ProxyFlushed]);
