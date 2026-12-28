import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IMPORT_MAX_ROWS, IMPORT_MAX_SIZE, type MongoImportPreview, type MongoImportReport } from '@ologicdb/shared/model';
import { api, ApiError } from '../../api';
import { Modal } from '../Modal';
import { ErrorMessage, Field } from '../ui';

/** Import JSON, NDJSON ou CSV : aperçu de ce qui a été compris, puis écriture et rapport. */
export function ImportDocuments({ url, object, onClose, onDone }: { url: string; object: object; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [content, setContent] = useState<string | null>(null);
  const [stopOnError, setStopOnError] = useState(true);
  const preview = useMutation({ mutationFn: (text: string) => api<MongoImportPreview>(`${url}/import`, 'POST', { ...object, content: text, preview: true }) });
  const send = useMutation({
    mutationFn: () => api<MongoImportReport>(`${url}/import`, 'POST', { ...object, content, format: preview.data!.format, stopOnError }),
    onSettled: onDone,
  });
  const choose = async (file: File | undefined) => {
    send.reset();
    preview.reset();
    setContent(null);
    if (!file) return;
    // La limite porte sur les caractères : un fichier en UTF-8 n'en a jamais plus que d'octets.
    if (file.size > IMPORT_MAX_SIZE) return window.alert(t('admin.tooLarge'));
    const text = await file.text();
    setContent(text);
    preview.mutate(text);
  };

  return (
    <Modal title={t('admin.import')} onClose={onClose} onSubmit={() => preview.data && !send.data && send.mutate()}>
      <Field label={t('admin.file')} help={t('mongo.importHelp', { count: IMPORT_MAX_ROWS, size: IMPORT_MAX_SIZE / 1024 / 1024 })}>
        <input type="file" accept=".json,.ndjson,.jsonl,.csv" required onChange={(e) => void choose(e.target.files?.[0])} />
      </Field>
      {preview.data && !send.data && (
        <>
          <p role="status">{t('mongo.detected', { count: preview.data.count, format: preview.data.format.toUpperCase() })}</p>
          <p className="muted">{preview.data.fields.map((f) => `${f.path} (${f.types.join(' | ')})`).join(', ')}</p>
          <pre>{preview.data.samples.join('\n')}</pre>
          <label className="check"><input type="checkbox" checked={stopOnError} onChange={(e) => setStopOnError(e.target.checked)} /> {t('mongo.stopOnError')}</label>
        </>
      )}
      {send.data && (
        <div role="status">
          <p className={send.data.failed ? 'error' : 'success'}>{t('mongo.report', { inserted: send.data.inserted, failed: send.data.failed })}</p>
          {send.data.errors.length > 0 && (
            <ul>{send.data.errors.map((e) => <li key={e.line}>{t('mongo.reportLine', { line: e.line })} : {e.message}</li>)}</ul>
          )}
        </div>
      )}
      <ErrorMessage error={preview.error ?? (send.error instanceof ApiError ? send.error : null)} />
      <div className="actions">
        <button className="primary" disabled={!preview.data?.count || send.isPending || send.isSuccess}>{t('admin.import')}</button>
        <button type="button" onClick={onClose}>{t('common.close')}</button>
      </div>
    </Modal>
  );
}
