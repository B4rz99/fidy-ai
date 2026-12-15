import { Data } from "effect";
import type { ConsentSubject as Subject } from "~/consent/declarations";

export const ConsentSubject = Data.taggedEnum<Subject>();
