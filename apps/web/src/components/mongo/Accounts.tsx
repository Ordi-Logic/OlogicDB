import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoAccount, MongoAccountOp, MongoRole, MongoRoleRef } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { ErrorMessage, Field } from '../ui';

type Editing = { kind: 'user'; account?: MongoAccount } | { kind: 'role'; role?: MongoRole };

const label = (r: MongoRoleRef) => `${r.role}@${r.db}`;

/** Rôles attribués : un par ligne, le nom et la base sur laquelle il porte. */
function Roles({ value, choices, database, onChange }: { value: MongoRoleRef[]; choices: MongoRole[]; database: string; onChange: (v: MongoRoleRef[]) => void }) {
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<MongoRoleRef>) => onChange(value.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset>
      <legend>{t('mongo.server.roles')}</legend>
      <datalist id="role-names">{choices.map((r) => <option key={label(r)} value={r.role} />)}</datalist>
      {value.map((r, i) => (
        <div className="actions" key={i}>
          <input required list="role-names" aria-label={`${t('mongo.server.role')} ${i + 1}`} value={r.role} onChange={(e) => set(i, { role: e.target.value })} />
          <input required aria-label={`${t('mongo.server.database')} ${i + 1}`} value={r.db} onChange={(e) => set(i, { db: e.target.value })} />
          <button type="button" aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <div><button type="button" onClick={() => onChange([...value, { role: 'read', db: database }])}>{t('mongo.server.addRole')}</button></div>
    </fieldset>
  );
}

function AccountDialog({ url, editing, onClose, onDone }: { url: string; editing: Editing; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const account = editing.kind === 'user' ? editing.account : undefined;
  const role = editing.kind === 'role' ? editing.role : undefined;
  const existing = account ?? role;
  const [db, setDb] = useState(existing?.db ?? 'admin');
  const [name, setName] = useState(account?.user ?? role?.role ?? '');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState<MongoRoleRef[]>(existing?.roles ?? []);
  const [privileges, setPrivileges] = useState(role?.privileges ?? '[]');
  const choices = useQuery({ queryKey: ['mongo-server', url, 'roles', db], queryFn: () => api<MongoRole[]>(`${url}/roles?db=${encodeURIComponent(db)}`), enabled: !!db });
  const save = useMutation({
    mutationFn: () => {
      const op: MongoAccountOp = editing.kind === 'role'
        ? { kind: role ? 'updateRole' : 'createRole', db, role: name, roles, privileges }
        : account
          ? { kind: 'updateUser', db, user: name, roles, ...(password ? { password } : {}) }
          : { kind: 'createUser', db, user: name, password, roles };
      return api(`${url}/accounts`, 'POST', op);
    },
    onSuccess: onDone,
  });
  const title = editing.kind === 'user'
    ? (account ? `${t('mongo.server.editUser')} ${account.user}` : t('admin.newUser'))
    : (role ? `${t('mongo.server.editRole')} ${role.role}` : t('mongo.server.newRole'));

  return (
    <Modal title={title} onClose={onClose} onSubmit={() => save.mutate()}>
      <Field label={t('mongo.server.authDatabase')}><input required disabled={!!existing} value={db} onChange={(e) => setDb(e.target.value)} /></Field>
      <Field label={t(editing.kind === 'user' ? 'users.username' : 'mongo.server.role')}><input required autoComplete="off" disabled={!!existing} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {editing.kind === 'user' && (
        <Field label={t('users.password')} help={account ? t('mongo.server.keepPassword') : t('admin.passwordHelp')}>
          <input type="password" autoComplete="new-password" required={!account} minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      )}
      <Roles value={roles} choices={choices.data ?? []} database={db} onChange={setRoles} />
      {editing.kind === 'role' && (
        <Field label={t('mongo.server.privileges')} help={t('mongo.server.privilegesHelp')}>
          <textarea className="document" rows={8} spellCheck={false} value={privileges} onChange={(e) => setPrivileges(e.target.value)} />
        </Field>
      )}
      <ErrorMessage error={save.error} />
      <div className="actions">
        <button className="primary" disabled={save.isPending}>{t('common.save')}</button>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}

export function Accounts({ url }: { url: string }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [database, setDatabase] = useState('admin');
  const users = useQuery({ queryKey: ['mongo-server', url, 'accounts'], queryFn: () => api<MongoAccount[]>(`${url}/accounts`) });
  const roles = useQuery({ queryKey: ['mongo-server', url, 'roles', database], queryFn: () => api<MongoRole[]>(`${url}/roles?db=${encodeURIComponent(database)}`), enabled: !!database });
  const refresh = () => {
    setEditing(null);
    void users.refetch();
    void roles.refetch();
  };
  const drop = useMutation({ mutationFn: (op: MongoAccountOp) => api(`${url}/accounts`, 'POST', op), onSettled: refresh });
  const remove = (name: string, op: MongoAccountOp) => window.confirm(t('mongo.files.confirmDelete', { name })) && drop.mutate(op);

  return (
    <>
      <ErrorMessage error={users.error ?? roles.error ?? drop.error} />
      <div className="actions"><h3>{t('mongo.server.users')}</h3><span className="spacer" /><button onClick={() => setEditing({ kind: 'user' })}>{t('admin.newUser')}</button></div>
      <table>
        <thead><tr><th>{t('users.username')}</th><th>{t('mongo.server.authDatabase')}</th><th>{t('mongo.server.roles')}</th><th /></tr></thead>
        <tbody>
          {users.data?.map((u) => (
            <tr key={`${u.db}.${u.user}`}>
              <td>{u.user}</td><td>{u.db}</td><td>{u.roles.map(label).join(', ')}</td>
              <td className="actions">
                <button aria-label={`${t('common.edit')} ${u.user}`} onClick={() => setEditing({ kind: 'user', account: u })}>{t('common.edit')}</button>
                <button className="danger" aria-label={`${t('common.delete')} ${u.user}`} onClick={() => remove(u.user, { kind: 'dropUser', db: u.db, user: u.user })}>{t('common.delete')}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="actions">
        <h3>{t('mongo.server.roles')}</h3>
        <input aria-label={t('mongo.server.rolesOf')} value={database} onChange={(e) => setDatabase(e.target.value)} />
        <span className="spacer" />
        <button onClick={() => setEditing({ kind: 'role' })}>{t('mongo.server.newRole')}</button>
      </div>
      <table>
        <thead><tr><th>{t('mongo.server.role')}</th><th>{t('mongo.server.inherited')}</th><th>{t('mongo.server.privileges')}</th><th /></tr></thead>
        <tbody>
          {roles.data?.map((r) => (
            <tr key={r.role}>
              <td>{r.role}{r.builtin && <small className="badge">{t('mongo.server.builtin')}</small>}</td>
              <td>{r.roles.map(label).join(', ')}</td>
              <td><details><summary>{t('mongo.server.privileges')}</summary><pre>{r.privileges}</pre></details></td>
              <td className="actions">
                {!r.builtin && (
                  <>
                    <button aria-label={`${t('common.edit')} ${r.role}`} onClick={() => setEditing({ kind: 'role', role: r })}>{t('common.edit')}</button>
                    <button className="danger" aria-label={`${t('common.delete')} ${r.role}`} onClick={() => remove(r.role, { kind: 'dropRole', db: r.db, role: r.role })}>{t('common.delete')}</button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <AccountDialog url={url} editing={editing} onClose={() => setEditing(null)} onDone={refresh} />}
    </>
  );
}
