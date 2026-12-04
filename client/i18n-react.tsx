import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  translate,
  type DocsLanguage,
  type DocsMessageKey,
} from "./i18n";

export type DocsTranslate = (
  key: DocsMessageKey,
  vars?: Record<string, string | number>,
) => string;

interface DocsI18nValue {
  language: DocsLanguage;
  t: DocsTranslate;
}

const DocsI18nContext = createContext<DocsI18nValue>({
  language: "zh",
  t: (key, vars) => translate("zh", key, vars),
});

export function DocsI18nProvider({
  language,
  children,
}: {
  language: DocsLanguage;
  children: ReactNode;
}) {
  const value = useMemo<DocsI18nValue>(
    () => ({
      language,
      t: (key, vars) => translate(language, key, vars),
    }),
    [language],
  );
  return <DocsI18nContext.Provider value={value}>{children}</DocsI18nContext.Provider>;
}

export function useDocsI18n(): DocsI18nValue {
  return useContext(DocsI18nContext);
}
