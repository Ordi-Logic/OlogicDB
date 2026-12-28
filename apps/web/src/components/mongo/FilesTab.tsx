import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FILE_SORTS, PREVIEW_MAX_BYTES, previewType, type MongoFile } from '@ologicdb/shared/model';
import { api, ApiError } from '../../api';
import { Icon } from '../Icon';
import { Modal } from '../Modal';
import type { ObjectTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';
import { bytes } from './format';

const PAGE = 50;

/** Envoie le contenu tel quel : le serveur le transmet à GridFS en flux. */
async function upload(url: string, file: File) {
  const res = await fetch(`/api${url}`, { method: 'POST', headers: { 'x-ologicdb': '1', 'content-type': 'application/octet-stream' }, body: file }).catch(() => {
    throw new ApiError('network');
  });
  if (res.ok) return;
  const data = (await res.json().catch(() => ({ error: 'internal' }))) as { error?: string; detail?: string };
  throw new ApiError(data.error ?? 'internal', data.detail);
}

function Preview({ href, filename, onClose }: { href: string; filename: string; onClose: () => void }) {
  const { t } = useTranslation();
  const type = previewType(filename)!;
  const text = useQuery({ queryKey: ['preview', href], queryFn: () => fetch(href).then((r) => r.text()), enabled: type === 'text/plain', gcTime: 0 });
  return (
    <Modal title={filename} onClose={onClose} onSubmit={onClose}>
      <div className="preview">
        {type.startsWith('image/') && <img src={href} alt={filename} />}
        {type.startsWith('audio/') && <audio src={href} controls />}
        {type.startsWith('video/') && <video src={href} controls />}
        {type === 'application/pdf' && <iframe src={href} title={filename} />}
        {type === 'text/plain' && <pre>{text.data}</pre>}
      </div>
      <div className="actions"><button type="button" onClick={onClose}>{t('common.close')}</button></div>
    </Modal>
  );
}

function Properties({ file, url, object, onClose, onDone }: { file: MongoFile; url: string; object: object; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [filename, setFilename] = useState(file.filename);
  const [metadata, setMetadata] = useState(file.metadata);
  const save = useMutation({
    mutationFn: () => api(`${url}/gridfs/file`, 'PATCH', {
      ...object, key: file.key,
      ...(filename === file.filename ? {} : { filename }),
      ...(metadata === file.metadata ? {} : { metadata }),
    }),
    onSuccess: onDone,
  });
  return (
    <Modal title={t('mongo.files.properties')} onClose={onClose} onSubmit={() => (filename === file.filename && metadata === file.metadata ? onClose() : save.mutate())}>
      <dl className="facts">
        <dt>_id</dt><dd><code>{file.id}</code></dd>
        <dt>length</dt><dd>{file.length}</dd>
        <dt>chunkSize</dt><dd>{file.chunkSize}</dd>
        <dt>uploadDate</dt><dd>{file.uploadDate}</dd>
      </dl>
      <Field label={t('mongo.files.name')}><input required value={filename} onChange={(e) => setFilename(e.target.value)} /></Field>
      <Field label={t('mongo.files.metadata')}><textarea className="document" rows={8} spellCheck={false} value={metadata} onChange={(e) => setMetadata(e.target.value)} /></Field>
      <ErrorMessage error={save.error} />
      <div className="actions">
        <button className="primary" disabled={save.isPending}>{t('common.save')}</button>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}

export function FilesTab({ target, bucket, canWrite }: { target: ObjectTarget; bucket: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: (typeof FILE_SORTS)[number]; dir: 'asc' | 'desc' }>({ key: 'uploadDate', dir: 'desc' });
  const [offset, setOffset] = useState(0);
  const [over, setOver] = useState(false);
  const [preview, setPreview] = useState<MongoFile | null>(null);
  const [editing, setEditing] = useState<MongoFile | null>(null);
  const url = `/connections/${target.connectionId}/mongo`;
  const object = { db: target.database, name: bucket };
  const scope = ['data', target.connectionId, target.database, undefined, `${bucket}.files`];
  const query = useQuery({
    queryKey: [...scope, 'files', search, sort, offset],
    queryFn: () => api<{ files: MongoFile[]; total: number }>(`${url}/gridfs?${new URLSearchParams({ ...object, search, sort: sort.key, dir: sort.dir, offset: String(offset), limit: String(PAGE) })}`),
    placeholderData: keepPreviousData,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['data', target.connectionId, target.database] });
  const send = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) await upload(`${url}/gridfs/upload?${new URLSearchParams({ ...object, filename: file.name })}`, file);
    },
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: (file: MongoFile) => api(`${url}/gridfs/delete`, 'POST', { ...object, keys: [file.key] }), onSettled: refresh });
  const href = (file: MongoFile, inline: boolean) => `/api${url}/gridfs/download?${new URLSearchParams({ ...object, id: file.key._id, preview: inline ? '1' : '0' })}`;
  const header = (key: (typeof FILE_SORTS)[number]) => (
    <th aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button onClick={() => { setSort({ key, dir: sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc' }); setOffset(0); }}>
        {t(`mongo.files.sort.${key}`)} {sort.key === key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
      </button>
    </th>
  );
  const files = query.data?.files ?? [];

  return (
    <div
      className={over ? 'info dropping' : 'info'}
      onDragOver={(e) => {
        if (!canWrite) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!canWrite) return;
        e.preventDefault();
        setOver(false);
        send.mutate([...e.dataTransfer.files]);
      }}
    >
      <div className="actions">
        <input type="search" aria-label={t('mongo.files.search')} placeholder={t('mongo.files.search')} value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} />
        {canWrite && (
          <label className="upload">
            {t('mongo.files.upload')}
            <input
              type="file"
              multiple
              onChange={(e) => {
                send.mutate([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </label>
        )}
        <span className="spacer" />
        {query.data && <span>{t('data.total', { count: query.data.total })}</span>}
        <button aria-label={t('data.previous')} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>‹</button>
        <button aria-label={t('data.next')} disabled={offset + files.length >= (query.data?.total ?? 0)} onClick={() => setOffset(offset + PAGE)}>›</button>
      </div>
      {send.isPending && <p role="status">{t('mongo.files.uploading')}</p>}
      <ErrorMessage error={query.error ?? send.error ?? remove.error} />
      <div className="scroll">
        <table className="sortable">
          <thead><tr>{header('filename')}{header('length')}{header('uploadDate')}<th /></tr></thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.key._id}>
                <td>{f.filename}</td>
                <td className="number">{bytes(f.length)}</td>
                <td>{f.uploadDate && new Date(f.uploadDate).toLocaleString()}</td>
                <td className="actions">
                  {previewType(f.filename) && f.length <= PREVIEW_MAX_BYTES && <button onClick={() => setPreview(f)}>{`${t('mongo.files.preview')} ${f.filename}`}</button>}
                  <a href={href(f, false)} download={f.filename}>{t('mongo.files.download')}</a>
                  {canWrite && (
                    <>
                      <button className="icon-button" aria-label={`${t('common.edit')} ${f.filename}`} onClick={() => setEditing(f)}><Icon name="edit" /></button>
                      <button
                        className="icon-button danger"
                        aria-label={`${t('common.delete')} ${f.filename}`}
                        onClick={() => window.confirm(t('mongo.files.confirmDelete', { name: f.filename })) && remove.mutate(f)}
                      >
                        <Icon name="trash" />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {query.data && !files.length && <p className="muted">{t('common.empty')}</p>}
      {preview && <Preview href={href(preview, true)} filename={preview.filename} onClose={() => setPreview(null)} />}
      {editing && <Properties file={editing} url={url} object={object} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void refresh(); }} />}
    </div>
  );
}
