import { Schema } from "effect";

const ProxyListening = Schema.TaggedStruct("Listening", { port: Schema.Int });

const ProxyEscape = Schema.TaggedStruct("Escape", { destination: Schema.String });

const ProxyFlushed = Schema.TaggedStruct("Flushed", {});

export const ProxyReport = Schema.Union([ProxyListening, ProxyEscape, ProxyFlushed]);
