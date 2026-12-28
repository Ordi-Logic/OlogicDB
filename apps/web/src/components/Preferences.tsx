import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LANGUAGES, THEMES, type Language, type Theme } from '@ologicdb/shared/model';
import { applyTheme, storedTheme } from '../theme';

export function Preferences({ onChange }: { onChange?: (p: { language?: Language; theme?: Theme }) => void }) {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState(storedTheme);
  return (
    <div className="preferences">
      <select
        aria-label={t('header.language')}
        value={i18n.language}
        onChange={(e) => {
          const language = e.target.value as Language;
          void i18n.changeLanguage(language);
          onChange?.({ language });
        }}
      >
        {LANGUAGES.map((l) => (
          <option key={l} value={l}>{l.toUpperCase()}</option>
        ))}
      </select>
      <select
        aria-label={t('header.theme')}
        value={theme}
        onChange={(e) => {
          const next = e.target.value as Theme;
          setTheme(next);
          applyTheme(next);
          onChange?.({ theme: next });
        }}
      >
        {THEMES.map((v) => (
          <option key={v} value={v}>{t(`header.${v}`)}</option>
        ))}
      </select>
    </div>
  );
}
