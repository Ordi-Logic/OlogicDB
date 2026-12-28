import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IMPORT_MAX_ROWS, IMPORT_MAX_SIZE } from '@ologicdb/shared/model';
import { api, ApiError } from '../api';
import { Modal } from './Modal';
import { ErrorMessage, Field } from './ui';

export function ImportDialog({ url, object, documents, onClose, onDone }: {
  url: string; object: object; documents: boolean; onClose: () => void; onDone: () => void;
}) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const send = useMutation({
    mutationFn: async () => {
      // La limite porte sur les caractères : un fichier en UTF-8 n'en a jamais plus que d'octets.
      if (file!.size > IMPORT_MAX_SIZE) throw new ApiError('invalid_import', t('admin.tooLarge'));
      const format = file!.name.toLowerCase().endsWith('.json') ? 'json' : 'csv';
      return api<{ count: number }>(`${url}/import`, 'POST', { ...object, format, content: await file!.text() });
    },
    onSettled: onDone,
  });
  return (
    <Modal title={t('admin.import')} onClose={onClose} onSubmit={() => file && send.mutate()}>
      <Field label={t('admin.file')} help={t(documents ? 'admin.importHelpDocuments' : 'admin.importHelp', { count: IMPORT_MAX_ROWS, size: IMPORT_MAX_SIZE / 1024 / 1024 })}>
        <input
          type="file"
          accept=".csv,.json,text/csv,application/json"
          required
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            send.reset();
          }}
        />
      </Field>
      {send.data && <p className="success" role="status">{t('admin.imported', { count: send.data.count })}</p>}
      <ErrorMessage error={send.error} />
      <div className="actions">
        <button className="primary" disabled={!file || send.isPending || send.isSuccess}>{t('admin.import')}</button>
        <button type="button" onClick={onClose}>{t('common.close')}</button>
      </div>
    </Modal>
  );
}
