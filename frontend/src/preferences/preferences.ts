import { createContext, useContext, useMemo } from 'react';

export const themes = ['light', 'dark', 'system'] as const;
export type Theme = typeof themes[number];
type ColorMode = Exclude<Theme, 'system'>;
type Preference = 'theme' | 'timezone';

export function supportsTimeZone(timeZone: string | null): timeZone is string {
  if (!timeZone || /^[+-]/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function browserTimeZone() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return supportsTimeZone(timeZone) ? timeZone : 'UTC';
}

export function availableTimeZones(browserZone: string, selectedZone: string) {
  const supported = Intl.supportedValuesOf?.('timeZone') ?? [];
  return [...new Set(['UTC', browserZone, selectedZone, ...supported])].sort();
}

function preferenceKey(accountId: string, preference: Preference) {
  return `nexora:preferences:${encodeURIComponent(accountId)}:${preference}`;
}

export function readPreferences(accountId: string | undefined) {
  const defaultTimeZone = browserTimeZone();
  const defaults = { theme: 'dark' as Theme, timeZone: defaultTimeZone, defaultTimeZone, canPersist: true };
  if (!accountId) return defaults;
  try {
    const theme = window.localStorage.getItem(preferenceKey(accountId, 'theme'));
    const timeZone = window.localStorage.getItem(preferenceKey(accountId, 'timezone'));
    return {
      ...defaults,
      theme: themes.find(value => value === theme) ?? defaults.theme,
      timeZone: supportsTimeZone(timeZone) ? timeZone : defaultTimeZone,
    };
  } catch {
    return { ...defaults, canPersist: false };
  }
}

export function savePreference(accountId: string | undefined, preference: Preference, value: string | null) {
  if (!accountId) return false;
  try {
    const key = preferenceKey(accountId, preference);
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

type Preferences = ReturnType<typeof readPreferences> & {
  colorMode: ColorMode;
  setTheme: (theme: Theme) => void;
  setTimeZone: (timeZone: string) => void;
  resetTimeZone: () => void;
};

export const PreferencesContext = createContext<Preferences | null>(null);

export function usePreferences() {
  const preferences = useContext(PreferencesContext);
  if (!preferences) throw new Error('PreferencesProvider is required');
  return preferences;
}

export function useColorMode(): ColorMode {
  return useContext(PreferencesContext)?.colorMode ?? 'dark';
}

export function usePreferredDateFormat(options: Intl.DateTimeFormatOptions) {
  const { timeZone } = usePreferences();
  return useMemo(() => new Intl.DateTimeFormat(undefined, { ...options, timeZone }), [options, timeZone]);
}
