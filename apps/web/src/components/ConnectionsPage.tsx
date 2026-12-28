import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_PORTS, ENGINES, type Engine, type User } from '@ologicdb/shared/model';
import type { Connection, ConnectionInput } from '@ologicdb/shared';
import { api } from '../api';
import { ErrorMessage, Field } from './ui';

const empty: ConnectionInput = {
  name: '', engine: 'postgres', host: 'localhost', port: 5432, username: '', readUsername: '', database: '', file: '',
  tls: false, tlsVerify: true, srv: false, useUri: false, userIds: [], ai: false,
};

function ConnectionForm({ connection, onDone }: { connection: Connection | null; onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [form, setForm] = useState<ConnectionInput>(() => {
    if (!connection) return empty;
    const { id: _, hasPassword: __, hasReadPassword: ___, uriMasked: ____, ...data } = connection;
    return data;
  });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  // Champ vide : à la mise à jour, le serveur conserve le mot de passe enregistré.
  const body = { ...form, password: form.password || undefined, uri: form.uri || undefined, readPassword: form.readPassword || undefined, port: form.port || undefined };

  const test = useMutation({
    mutationFn: () => api<{ version: string }>('/connections/test', 'POST', { ...body, id: connection?.id }),
  });
  const save = useMutation({
    mutationFn: () => api(connection ? `/connections/${connection.id}` : '/connections', connection ? 'PUT' : 'POST', body),
    onSuccess: async () => {
      client.removeQueries({ queryKey: ['tree'] });
      client.removeQueries({ queryKey: ['data'] });
      await client.invalidateQueries({ queryKey: ['connections'] });
      onDone();
    },
  });

  const set = (patch: Partial<ConnectionInput>) => {
    setForm({ ...form, ...patch });
    test.reset();
  };
  const text = (key: 'name' | 'host' | 'username' | 'password' | 'uri' | 'readUsername' | 'readPassword' | 'database' | 'file') => ({
    value: form[key] ?? '',
    onChange: (e: ChangeEvent<HTMLInputElement>) => set({ [key]: e.target.value }),
  });
  const check = (key: 'tls' | 'tlsVerify' | 'srv') => (
    <label className="check">
      <input type="checkbox" checked={form[key]} onChange={(e) => set({ [key]: e.target.checked })} /> {t(`connections.${key}`)}
    </label>
  );
  const sqlite = form.engine === 'sqlite';
  const mongo = form.engine === 'mongodb';
  const byUri = mongo && !!form.useUri;

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label={t('connections.name')}><input {...text('name')} required autoFocus /></Field>
      <Field label={t('connections.engine')}>
        <select
          value={form.engine}
          onChange={(e) => {
            const engine = e.target.value as Engine;
            set({ engine, port: DEFAULT_PORTS[engine], useUri: false, uri: '' });
          }}
        >
          {ENGINES.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </Field>
      {sqlite ? (
        <Field label={t('connections.file')} help={t('connections.fileHelp')}><input {...text('file')} required /></Field>
      ) : (
        <>
          {mongo && (
            <Field label={t('connections.inputMode')}>
              <select value={byUri ? 'uri' : 'fields'} onChange={(e) => set({ useUri: e.target.value === 'uri', uri: '' })}>
                <option value="fields">{t('connections.byFields')}</option>
                <option value="uri">{t('connections.byUri')}</option>
              </select>
            </Field>
          )}
          {byUri ? (
            <Field label={t('connections.uri')} help={connection?.uriMasked ? t('connections.uriSaved', { uri: connection.uriMasked }) : t('connections.uriHelp')}>
              {/* Masquée à la saisie : elle contient en général le mot de passe. */}
              <input {...text('uri')} type="password" autoComplete="new-password" required={!connection?.uriMasked} />
            </Field>
          ) : (
            <>
            <Field label={t('connections.host')}><input {...text('host')} required /></Field>
            {!form.srv && (
              <Field label={t('connections.port')}>
                <input type="number" min={1} max={65535} value={form.port ?? ''} onChange={(e) => set({ port: Number(e.target.value) || undefined })} />
              </Field>
            )}
            <Field label={t('connections.username')}><input {...text('username')} autoComplete="off" /></Field>
            <Field label={t('connections.password')} help={connection?.hasPassword ? t('connections.keepPassword') : undefined}>
              <input {...text('password')} type="password" autoComplete="new-password" />
            </Field>
            <Field label={t(mongo ? 'connections.authSource' : 'connections.database')}>
              <input {...text('database')} placeholder={mongo ? 'admin' : ''} />
            </Field>
            {check('tls')}
            {form.tls && check('tlsVerify')}
            {mongo && check('srv')}
            </>
          )}
          <fieldset>
            <legend>{t('connections.readAccount')}</legend>
            <small>{t('connections.readAccountHelp')}</small>
            <Field label={t('connections.readUsername')}><input {...text('readUsername')} autoComplete="off" /></Field>
            <Field label={t('connections.readPassword')} help={connection?.hasReadPassword ? t('connections.keepPassword') : undefined}>
              <input {...text('readPassword')} type="password" autoComplete="new-password" />
            </Field>
          </fieldset>
        </>
      )}
      <fieldset>
        <legend>{t('connections.access')}</legend>
        <small>{t('connections.accessHelp')}</small>
        {users.data?.filter((u) => u.role !== 'admin').map((u) => (
          <label key={u.id} className="check">
            <input
              type="checkbox"
              checked={form.userIds?.includes(u.id)}
              onChange={(e) =>
                set({ userIds: e.target.checked ? [...(form.userIds ?? []), u.id] : form.userIds?.filter((id) => id !== u.id) })
              }
            />{' '}
            {u.username} ({t(`roles.${u.role}`)})
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t('nav.assistant')}</legend>
        <label className="check">
          <input type="checkbox" checked={!!form.ai} onChange={(e) => set({ ai: e.target.checked })} /> {t('connections.ai')}
        </label>
        <small>{t(mongo ? 'connections.aiHelpDocuments' : 'connections.aiHelp')}</small>
      </fieldset>
      {test.data && <p className="success">{t('connections.testOk', { version: test.data.version })}</p>}
      <ErrorMessage error={test.error ?? save.error} />
      <div className="actions">
        <button className="primary" disabled={save.isPending}>{t('common.save')}</button>
        <button type="button" onClick={() => test.mutate()} disabled={test.isPending}>{t('connections.test')}</button>
        <button type="button" onClick={onDone}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}

export function ConnectionsPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [editing, setEditing] = useState<Connection | 'new' | null>(null);
  const list = useQuery({ queryKey: ['connections'], queryFn: () => api<Connection[]>('/connections') });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/connections/${id}`, 'DELETE'),
    onSuccess: () => client.invalidateQueries({ queryKey: ['connections'] }),
  });

  if (editing) return <ConnectionForm connection={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />;

  return (
    <>
      <div className="actions">
        <button className="primary" onClick={() => setEditing('new')}>{t('connections.new')}</button>
      </div>
      <ErrorMessage error={list.error ?? remove.error} />
      <div className="scroll">
        <table>
          <thead>
            <tr><th>{t('connections.name')}</th><th>{t('connections.engine')}</th><th>{t('connections.host')}</th><th /></tr>
          </thead>
          <tbody>
            {list.data?.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>{c.engine}</td>
                <td>{c.engine === 'sqlite' ? c.file : c.useUri ? c.uriMasked : `${c.host}${c.port ? `:${c.port}` : ''}`}</td>
                <td className="actions">
                  <button onClick={() => setEditing(c)}>{t('common.edit')}</button>
                  <button
                    className="danger"
                    onClick={() => window.confirm(t('connections.confirmDelete', { name: c.name })) && remove.mutate(c.id)}
                  >
                    {t('common.delete')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
