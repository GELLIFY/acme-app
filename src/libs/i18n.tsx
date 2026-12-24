import { createContext, use, useEffect, useState } from "react";
import type en from "@/shared/locales/en";
import { storage } from "./storage";

/**
 * Translations, with keys and parameters checked against `src/shared/locales/en.ts`.
 *
 * - Keys can be nested or dotted: `todo: { title }` is the same as `"todo.title"`.
 * - `{name}` in a text becomes a required parameter.
 * - `items#one`, `items#other`… are plural forms of `items`, picked by `count`.
 */
const loaders = {
  en: () => import("@/shared/locales/en"),
  it: () => import("@/shared/locales/it"),
};

export type Locale = keyof typeof loaders;
type Messages = Record<string, string>;

export const LOCALES = Object.keys(loaders) as Locale[];
const DEFAULT_LOCALE: Locale = "it";
const STORAGE_KEY = "locale";

// Types: every text as a [path, text] pair
type Entries<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string
    ? [`${Prefix}${K}`, T[K]]
    : Entries<T[K], `${Prefix}${K}.`>;
}[keyof T & string];
type AllEntries = Entries<typeof en>;

type WithoutPlural<K> = K extends `${infer Base}#${string}` ? Base : K;
type Key = WithoutPlural<AllEntries[0]>;
type Scope = Key extends infer K ? ParentsOf<K> : never;
type ParentsOf<K> = K extends `${infer Head}.${infer Rest}`
  ? Head | `${Head}.${ParentsOf<Rest>}`
  : never;
type KeyIn<S extends string> = Key extends infer K
  ? K extends `${S}.${infer Rest}`
    ? Rest
    : never
  : never;

type TextOf<K extends string> = Extract<
  AllEntries,
  [K | `${K}#${string}`, string]
>[1];
type ParamsIn<Text> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name | ParamsIn<Rest>
  : never;
type Params<K extends string> = [ParamsIn<TextOf<K>>] extends [never]
  ? []
  : [params: Record<ParamsIn<TextOf<K>>, string | number>];

function flatten(value: object, prefix = ""): Messages {
  const result: Messages = {};
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string") result[prefix + key] = child;
    else Object.assign(result, flatten(child, `${prefix}${key}.`));
  }
  return result;
}

export async function loadMessages(locale: Locale): Promise<Messages> {
  return flatten((await loaders[locale]()).default);
}

export function translate(
  locale: Locale,
  messages: Messages,
  key: string,
  params: Record<string, string | number> = {},
): string {
  let text = messages[key];
  if (params.count !== undefined) {
    const count = Number(params.count);
    const plural = new Intl.PluralRules(locale).select(count);
    text =
      (count === 0 ? messages[`${key}#zero`] : undefined) ??
      messages[`${key}#${plural}`] ??
      messages[`${key}#other`] ??
      text;
  }
  return (text ?? key).replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    String(params[name] ?? placeholder),
  );
}

function isLocale(value: string | null | undefined): value is Locale {
  return LOCALES.some((locale) => locale === value);
}

/**
 * The locale to start with: a `/en/…` or `/it/…` link, then the user's last choice,
 * then the browser's language. The prefix is removed from the address.
 */
export function detectLocale(): Locale {
  const { pathname, search, hash } = window.location;
  const [, first = "", ...rest] = pathname.split("/");
  if (isLocale(first)) {
    storage.set(STORAGE_KEY, first);
    // One leading slash only: "//host" would be another site
    const path = `/${rest.filter(Boolean).join("/")}`;
    window.history.replaceState(null, "", path + search + hash);
    return first;
  }

  const stored = storage.get(STORAGE_KEY);
  if (isLocale(stored)) return stored;

  for (const language of navigator.languages) {
    const [base] = language.split("-");
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}

type I18n = { locale: Locale; messages: Messages };

const I18nContext = createContext<
  (I18n & { changeLocale: (locale: Locale) => Promise<void> }) | null
>(null);

export function I18nProvider({
  initial,
  children,
}: {
  initial: I18n;
  children: React.ReactNode;
}) {
  const [current, setCurrent] = useState(initial);

  useEffect(() => {
    document.documentElement.lang = current.locale;
  }, [current.locale]);

  const changeLocale = async (locale: Locale) => {
    const messages = await loadMessages(locale);
    storage.set(STORAGE_KEY, locale);
    setCurrent({ locale, messages });
  };

  return (
    <I18nContext value={{ ...current, changeLocale }}>{children}</I18nContext>
  );
}

function useI18nContext() {
  const context = use(I18nContext);
  if (!context) throw new Error("Translations need an I18nProvider above them");
  return context;
}

export function useScopedI18n<S extends Scope>(scope: S) {
  const { locale, messages } = useI18nContext();
  return <K extends KeyIn<S>>(key: K, ...[params]: Params<`${S}.${K}`>) =>
    translate(locale, messages, `${scope}.${key}`, params);
}

export function useCurrentLocale() {
  return useI18nContext().locale;
}

export function useChangeLocale() {
  return useI18nContext().changeLocale;
}
