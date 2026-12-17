import type english from "./en";

export type MessageValues = Readonly<Record<string, string | number>>;
export type Message = string | ((values: MessageValues) => string);
export type MessageKey = keyof typeof english;
export type MessageCatalog = Partial<Record<MessageKey, Message>>;
