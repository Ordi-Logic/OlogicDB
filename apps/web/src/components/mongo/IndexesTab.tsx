import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminOp, MongoField, MongoIndex } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog } from '../AdminDialog';
import { Modal } from '../Modal';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

type Key = { name: string; dir: 'asc' | 'desc' };

function IndexForm({ target, fields, onClose, onDone }: { target: ObjectTarget; fields: MongoField[]; onClose: () => void; onDone: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const [keys, setKeys] = useState<Key[]>([{ name: '', dir: 'asc' }]);
  const [name, setName] = useState('');
  const [unique, setUnique] = useState(false);
  const [sparse, setSparse] = useState(false);
  const [ttl, setTtl] = useState('');
  const [options, setOptions] = useState('');
  // Le nom proposé est celui que donnerait le serveur.
  const suggested = keys.filter((k) => k.name).map((k) => `${k.name}_${k.dir === 'asc' ? 1 : -1}`).join('_');
  const create = useMutation({
    mutationFn: async () => {
      const op: AdminOp = {
        kind: 'createIndex', name: target.name, index: name || suggested, columns: keys, unique, sparse,
        ttl: ttl === '' ? undefined : Number(ttl), options: options || undefined,
      };
      await api(`/connections/${target.connectionId}/admin`, 'POST', { db: target.database, op });
      return op;
    },
    onSuccess: onDone,
  });
  const setKey = (i: number, patch: Partial<Key>) => setKeys(keys.map((k, j) => (j === i ? { ...k, ...patch } : k)));

  return (
    <Modal title={t('admin.ops.createIndex')} onClose={onClose} onSubmit={() => create.mutate()}>
      <datalist id="index-fields">{fields.map((f) => <option key={f.path} value={f.path} />)}</datalist>
      {keys.map((k, i) => (
        <div key={i} className="actions">
          <input required list="index-fields" aria-label={t('mongo.field')} placeholder={t('mongo.field')} value={k.name} onChange={(e) => setKey(i, { name: e.target.value })} />
          <select aria-label={t('builder.direction')} value={k.dir} onChange={(e) => setKey(i, { dir: e.target.value as Key['dir'] })}>
            <option value="asc">{t('builder.asc')}</option>
            <option value="desc">{t('builder.desc')}</option>
          </select>
          <button type="button" aria-label={t('admin.removeColumn')} disabled={keys.length === 1} onClick={() => setKeys(keys.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <div><button type="button" onClick={() => setKeys([...keys, { name: '', dir: 'asc' }])}>{t('mongo.addKey')}</button></div>
      <Field label={t('admin.indexName')}><input value={name} placeholder={suggested} onChange={(e) => setName(e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} /> {t('structure.unique')}</label>
      <label className="check"><input type="checkbox" checked={sparse} onChange={(e) => setSparse(e.target.checked)} /> {t('mongo.sparse')}</label>
      <Field label={t('mongo.ttl')} help={t('mongo.ttlHelp')}><input type="number" min={0} value={ttl} onChange={(e) => setTtl(e.target.value)} /></Field>
      <Field label={t('mongo.indexOptions')} help={t('mongo.indexOptionsHelp')}>
        <textarea className="document" rows={3} spellCheck={false} value={options} onChange={(e) => setOptions(e.target.value)} />
      </Field>
      <ErrorMessage error={create.error} />
      <div className="actions">
        <button className="primary" disabled={create.isPending}>{t('common.save')}</button>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}

export function IndexesTab({ target, canWrite, onChanged }: { target: ObjectTarget; canWrite: boolean; onChanged: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [dropping, setDropping] = useState<string | null>(null);
  const url = `/connections/${target.connectionId}/mongo`;
  const object = params({ db: target.database, name: target.name });
  // Sous la clé « describe » : relu avec l'arbre après un changement de structure.
  const scope = ['tree', target.connectionId, 'describe', target.database, undefined, target.name];
  const query = useQuery({ queryKey: [...scope, 'indexes'], queryFn: () => api<MongoIndex[]>(`${url}/indexes?${object}`) });
  const fields = useQuery({ queryKey: [...scope, 'fields'], queryFn: () => api<MongoField[]>(`${url}/fields?${object}`), enabled: creating });
  const done = (op: AdminOp) => {
    setCreating(false);
    setDropping(null);
    onChanged(op);
  };
  const properties = (i: MongoIndex) =>
    [i.unique && t('structure.unique'), i.sparse && t('mongo.sparse'), i.ttl !== undefined && `TTL ${i.ttl} s`, i.options].filter(Boolean).join(' · ');

  return (
    <div className="info">
      {canWrite && <div className="actions"><button onClick={() => setCreating(true)}>{t('admin.ops.createIndex')}</button></div>}
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {query.data && (
        <div className="scroll">
          <table>
            <thead><tr><th>{t('structure.name')}</th><th>{t('mongo.keys')}</th><th>{t('mongo.properties')}</th>{canWrite && <th />}</tr></thead>
            <tbody>
              {query.data.map((i) => (
                <tr key={i.name}>
                  <td>{i.name}</td>
                  <td><code>{i.keys.map(([field, order]) => `${field}: ${order}`).join(', ')}</code></td>
                  <td>{properties(i)}</td>
                  {canWrite && (
                    <td>
                      {i.name !== '_id_' && (
                        <button className="danger" aria-label={`${t('common.delete')} ${i.name}`} onClick={() => setDropping(i.name)}>{t('common.delete')}</button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <IndexForm target={target} fields={fields.data ?? []} onClose={() => setCreating(false)} onDone={done} />}
      {dropping !== null && (
        <AdminDialog context={target} request={{ kind: 'dropIndex', name: target.name, index: dropping }} onClose={() => setDropping(null)} onDone={done} />
      )}
    </div>
  );
}
