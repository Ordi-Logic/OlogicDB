import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AI_DEFAULT_MODEL, AI_PROVIDERS, type AiSettings, type AiSettingsView } from '@ologicdb/shared/model';
import { api } from '../api';
import { ProNotice } from './ProNotice';
import { useFeature } from '../license';
import { ErrorMessage, Field } from './ui';

export function AiSettingsPage() {
  const query = useQuery({ queryKey: ['ai-settings'], queryFn: () => api<AiSettingsView>('/ai-settings'), staleTime: Infinity });
  const { t } = useTranslation();
  if (query.isPending) return <p>{t('common.loading')}</p>;
  if (query.error) return <ErrorMessage error={query.error} />;
  return <SettingsForm initial={query.data} />;
}

function SettingsForm({ initial }: { initial: AiSettingsView }) {
  const { t } = useTranslation();
  const licensed = useFeature('ai-assistant');
  const client = useQueryClient();
  const [draft, setDraft] = useState<AiSettingsView & { apiKey?: string }>(initial);

  const save = useMutation({
    mutationFn: () => api<AiSettingsView>('/ai-settings', 'PUT', draft),
    onSuccess: async (data) => {
      client.setQueryData(['ai-settings'], data);
      setDraft(data);
      // L'assistant apparaît ou disparaît dans les éditeurs ouverts.
      await client.invalidateQueries({ queryKey: ['connections'] });
    },
  });
  const test = useMutation({ mutationFn: () => api('/ai-settings/test', 'POST', draft) });

  const patch = (value: Partial<AiSettings & { apiKey: string }>) => {
    setDraft((d) => ({ ...d, ...value }));
    save.reset();
    test.reset();
  };
  const anthropic = draft.provider === 'anthropic';

  return (
    <form
      className="auth-settings"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!licensed && <ProNotice />}
      <p className="muted">{t('ai.help')}</p>
      <label className="check">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
        {t('ai.enable')}
      </label>
      <Field label={t('ai.provider')}>
        <select
          value={draft.provider}
          onChange={(e) => {
            const provider = e.target.value as AiSettings['provider'];
            patch({ provider, model: provider === 'anthropic' ? AI_DEFAULT_MODEL : '', baseUrl: '' });
          }}
        >
          {AI_PROVIDERS.map((p) => <option key={p} value={p}>{t(`ai.${p}`)}</option>)}
        </select>
      </Field>
      <Field label={t('ai.baseUrl')} help={t(anthropic ? 'ai.baseUrlHelp' : 'ai.baseUrlHelpOpenai')}>
        <input value={draft.baseUrl} required={!anthropic && draft.enabled} spellCheck={false} onChange={(e) => patch({ baseUrl: e.target.value })} />
      </Field>
      <Field label={t('ai.model')}>
        <input value={draft.model} required spellCheck={false} onChange={(e) => patch({ model: e.target.value })} />
      </Field>
      <Field label={t('ai.apiKey')} help={draft.hasApiKey ? t('ai.keepKey') : undefined}>
        <input type="password" autoComplete="new-password" value={draft.apiKey ?? ''} onChange={(e) => patch({ apiKey: e.target.value || undefined })} />
      </Field>
      {draft.enabled && (
        <div className="actions">
          <button type="button" disabled={test.isPending} onClick={() => test.mutate()}>{t('ai.test')}</button>
          <small>{t('ai.testHelp')}</small>
        </div>
      )}
      <ErrorMessage error={test.error ?? save.error} />
      {test.isSuccess && <p className="success" role="status">{t('ai.testOk')}</p>}
      {save.isSuccess && <p className="success" role="status">{t('common.saved')}</p>}
      <div><button className="primary" disabled={save.isPending}>{t('common.save')}</button></div>
    </form>
  );
}
