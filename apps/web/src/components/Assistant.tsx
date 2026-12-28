import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiPrompt, AiSuggestion } from '@ologicdb/shared/model';
import { api } from '../api';
import { ErrorMessage } from './ui';

/** Propose une requête et la place dans l'éditeur ; ne l'exécute jamais. */
export function Assistant({ url, database, onQuery }: { url: string; database: string; onQuery: (query: string) => void }) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState('');
  const abort = useRef<AbortController | null>(null);
  const body = () => ({ db: database, question });

  const ask = useMutation({
    mutationFn: () => {
      abort.current = new AbortController();
      return api<AiSuggestion>(`${url}/assistant`, 'POST', body(), abort.current.signal);
    },
    onSuccess: ({ query }) => query && onQuery(query),
  });
  const preview = useMutation({ mutationFn: () => api<AiPrompt>(`${url}/assistant/preview`, 'POST', body()) });
  const empty = !question.trim();

  return (
    <form
      className="assistant"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !ask.isPending) ask.mutate();
      }}
    >
      <textarea
        aria-label={t('assistant.question')}
        placeholder={t('assistant.placeholder')}
        rows={2}
        maxLength={4000}
        value={question}
        onChange={(e) => {
          setQuestion(e.target.value);
          preview.reset();
        }}
      />
      <div className="actions">
        <button disabled={empty || ask.isPending}>{t('assistant.ask')}</button>
        {ask.isPending && <button type="button" onClick={() => abort.current?.abort()}>{t('query.cancel')}</button>}
        <button type="button" disabled={empty || preview.isPending} onClick={() => preview.mutate()}>{t('assistant.preview')}</button>
      </div>
      {ask.isPending && <p className="muted">{t('assistant.asking')}</p>}
      {ask.error?.name !== 'AbortError' && <ErrorMessage error={ask.error} />}
      <ErrorMessage error={preview.error} />
      {ask.data && (
        <div role="status">
          {ask.data.explanation && <p>{ask.data.explanation}</p>}
          {ask.data.query && <p className="muted">{t('assistant.review')}</p>}
          {ask.data.partial && <p className="muted">{t('assistant.partial')}</p>}
        </div>
      )}
      {preview.data && <pre data-testid="assistant-preview">{`${preview.data.system}\n\n${preview.data.message}`}</pre>}
    </form>
  );
}
