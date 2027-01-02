import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { buildUri, DEFAULT_PORTS, emptyUriForm, ENGINES, parseUri, type Engine, type UriForm, type User } from '@ologicdb/shared/model';
import type { Connection, ConnectionInput } from '@ologicdb/shared';
import { api } from '../api';
import { GuidedUri } from './mongo/GuidedUri';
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
    const { id: _, hasPassword: __, hasReadPassword: ___, uriMasked: ____, disabled: _____, ...data } = connection;
    return data;
  });
  /** Formulaire guidé : présent quand ce mode est choisi. L'URI n'est écrite que s'il est modifié. */
  const [guided, setGuided] = useState<UriForm | null>(null);
  const [tooRich, setTooRich] = useState(false);
  /** Mot de passe enregistré, que le navigateur ne connaît pas. */
  const [stored, setStored] = useState(false);
  const toGuided = () => {
    const current = form.uri || (form.useUri ? (connection?.uriMasked ?? '') : '');
    const parsed = current ? parseUri(current) : { ...emptyUriForm(), options: { ...emptyUriForm().options, directConnection: 'true' } };
    setTooRich(!parsed);
    if (!parsed) return;
    const masked = !form.uri && parsed.password === '***';
    setStored(masked);
    if (masked) parsed.password = '';
    setGuided(parsed);
    set({ useUri: true, uri: current && !form.uri ? '' : buildUri(parsed) });
  };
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
  const oracle = form.engine === 'oracle';
  const byUri = mongo && !!form.useUri && !guided;
  const mode = guided && mongo ? 'guided' : byUri ? 'uri' : 'fields';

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
            setGuided(null);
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
              <select
                value={mode}
                onChange={(e) => {
                  if (e.target.value === 'guided') return toGuided();
                  setGuided(null);
                  setTooRich(false);
                  // De guidé à brut, l'URI composée est gardée.
                  set({ useUri: e.target.value === 'uri', uri: e.target.value === 'uri' ? form.uri : '' });
                }}
              >
                <option value="fields">{t('connections.byFields')}</option>
                <option value="guided">{t('connections.byGuide')}</option>
                <option value="uri">{t('connections.byUri')}</option>
              </select>
            </Field>
          )}
          {tooRich && <p className="error" role="alert">{t('connections.guided.tooRich')}</p>}
          {guided && mongo ? (
            <GuidedUri
              value={guided}
              keep={stored}
              onChange={(next) => {
                setGuided(next);
                // Sans le mot de passe, l'URI réécrite le perdrait : on l'exige.
                set({ uri: stored && next.username && !next.password ? 'password-required' : buildUri(next) });
              }}
            />
          ) : byUri ? (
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
            <Field label={t(mongo ? 'connections.authSource' : oracle ? 'connections.service' : 'connections.database')}>
              <input {...text('database')} placeholder={mongo ? 'admin' : oracle ? 'FREEPDB1' : ''} required={oracle} />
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
      {form.uri === 'password-required' && <p className="error" role="alert">{t('connections.guided.retype')}</p>}
      {test.data && <p className="success">{t('connections.testOk', { version: test.data.version })}</p>}
      <ErrorMessage error={test.error ?? save.error} />
      <div className="actions">
        <button className="primary" disabled={save.isPending || form.uri === 'password-required'}>{t('common.save')}</button>
        <button type="button" onClick={() => test.mutate()} disabled={test.isPending || form.uri === 'password-required'}>{t('connections.test')}</button>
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

  const toggle = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) => api(`/connections/${id}`, 'PATCH', { disabled }),
    onSuccess: async (_, { id }) => {
      for (const key of ['tree', 'data']) client.removeQueries({ queryKey: [key, id] });
      await client.invalidateQueries({ queryKey: ['connections'] });
    },
  });

  if (editing) return <ConnectionForm connection={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />;

  return (
    <>
      <div className="actions">
        <button className="primary" onClick={() => setEditing('new')}>{t('connections.new')}</button>
      </div>
      <ErrorMessage error={list.error ?? toggle.error ?? remove.error} />
      <div className="scroll">
        <table>
          <thead>
            <tr><th>{t('connections.name')}</th><th>{t('connections.engine')}</th><th>{t('connections.host')}</th><th /></tr>
          </thead>
          <tbody>
            {list.data?.map((c) => (
              <tr key={c.id} className={c.disabled ? 'disabled' : undefined}>
                <td>{c.name}{c.disabled && <span className="badge">{t('connections.disabled')}</span>}</td>
                <td>{c.engine}</td>
                <td>{c.engine === 'sqlite' ? c.file : c.useUri ? c.uriMasked : `${c.host}${c.port ? `:${c.port}` : ''}`}</td>
                <td className="actions">
                  <button onClick={() => setEditing(c)}>{t('common.edit')}</button>
                  <button disabled={toggle.isPending} onClick={() => toggle.mutate({ id: c.id, disabled: !c.disabled })}>
                    {t(c.disabled ? 'connections.enable' : 'connections.disable')}
                  </button>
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
