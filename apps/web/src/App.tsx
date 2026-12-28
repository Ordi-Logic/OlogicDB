import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { User } from '@ologicdb/shared';
import { api } from './api';
import { LoginPage, SetupPage } from './components/AuthPages';
import { Shell } from './components/Shell';
import { ErrorMessage } from './components/ui';
import { signOut } from './session';
import { applyTheme } from './theme';

export function App() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['status'], queryFn: () => api<{ installed: boolean; user: User | null }>('/status') });
  const user = status.data?.user;

  // Les préférences enregistrées suivent l'utilisateur d'un poste à l'autre.
  useEffect(() => {
    if (!user) return;
    void i18n.changeLanguage(user.language);
    applyTheme(user.theme);
  }, [user?.id]);

  useEffect(() => {
    const signedOut = () => signOut(client);
    window.addEventListener('ologicdb:signed-out', signedOut);
    return () => window.removeEventListener('ologicdb:signed-out', signedOut);
  }, [client]);

  if (status.isPending) return <p className="page">{t('common.loading')}</p>;
  if (status.error) return <ErrorMessage error={status.error} />;
  if (!status.data.installed) return <SetupPage />;
  return user ? <Shell key={user.id} user={user} /> : <LoginPage />;
}
