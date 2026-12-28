import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { LANGUAGES, type Language } from '@ologicdb/shared/model';
import en from './locales/en.json';
import fr from './locales/fr.json';

function initialLanguage(): Language {
  const stored = localStorage.getItem('language') ?? navigator.language.slice(0, 2);
  return (LANGUAGES as readonly string[]).includes(stored) ? (stored as Language) : 'en';
}

i18n.on('languageChanged', (lng) => {
  localStorage.setItem('language', lng);
  document.documentElement.lang = lng;
});

void i18n.use(initReactI18next).init({
  resources: { fr: { translation: fr }, en: { translation: en } },
  lng: initialLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export default i18n;
