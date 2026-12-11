import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { browserTimeZone, PreferencesContext, readPreferences, savePreference, supportsTimeZone, type Theme } from './preferences';

const systemDark = '(prefers-color-scheme: dark)';

export function PreferencesProvider({ accountId, children }: { accountId?: string; children: ReactNode }) {
  return <AccountPreferences key={accountId ? `account:${accountId}` : 'guest'} accountId={accountId}>{children}</AccountPreferences>;
}

function AccountPreferences({ accountId, children }: { accountId?: string; children: ReactNode }) {
  const [preferences, setPreferences] = useState(() => readPreferences(accountId));
  const [systemIsDark, setSystemIsDark] = useState(() => window.matchMedia?.(systemDark).matches ?? true);
  const { theme } = preferences;
  const colorMode = theme === 'system' ? (systemIsDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    const query = window.matchMedia?.(systemDark);
    if (!query) return;
    const update = () => setSystemIsDark(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = colorMode;
    return () => { delete document.documentElement.dataset.theme; };
  }, [colorMode]);

  function setTheme(theme: Theme) {
    const canPersist = savePreference(accountId, 'theme', theme);
    setPreferences(current => ({ ...current, theme, canPersist }));
  }

  function setTimeZone(timeZone: string) {
    if (!supportsTimeZone(timeZone)) return;
    const canPersist = savePreference(accountId, 'timezone', timeZone);
    setPreferences(current => ({ ...current, timeZone, canPersist }));
  }

  function resetTimeZone() {
    const canPersist = savePreference(accountId, 'timezone', null);
    const timeZone = browserTimeZone();
    setPreferences(current => ({ ...current, timeZone, defaultTimeZone: timeZone, canPersist }));
  }

  return (
    <PreferencesContext.Provider value={{ ...preferences, colorMode, setTheme, setTimeZone, resetTimeZone }}>
      {children}
    </PreferencesContext.Provider>
  );
}
