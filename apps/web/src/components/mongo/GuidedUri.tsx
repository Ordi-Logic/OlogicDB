import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COMPRESSORS, MONGO_MECHANISMS, previewUri, READ_PREFERENCES, type UriForm, type UriOption } from '@ologicdb/shared/model';
import { Field } from '../ui';

const TOPOLOGIES = ['single', 'replicaSet', 'srv', 'sharded'] as const;
type Topology = (typeof TOPOLOGIES)[number];

const topologyOf = (f: UriForm): Topology => (f.srv ? 'srv' : f.options.replicaSet ? 'replicaSet' : f.hosts.length > 1 ? 'sharded' : 'single');

/** Formulaire guidé d'une URI ; `keep` : un mot de passe est enregistré et n'est pas connu ici. */
export function GuidedUri({ value, keep, onChange }: { value: UriForm; keep: boolean; onChange: (v: UriForm) => void }) {
  const { t } = useTranslation();
  const [topology, setTopology] = useState<Topology>(() => topologyOf(value));
  const [hosts, setHosts] = useState(() => value.hosts.join('\n'));
  const set = (patch: Partial<UriForm>) => onChange({ ...value, ...patch });
  const option = (name: UriOption, next: string) => set({ options: { ...value.options, [name]: next } });
  const many = topology === 'replicaSet' || topology === 'sharded';

  const choose = (next: Topology) => {
    setTopology(next);
    const first = value.hosts[0] ?? '';
    const list = next === 'replicaSet' || next === 'sharded' ? value.hosts : [next === 'srv' ? first.replace(/:\d+$/, '') : first];
    setHosts(list.join('\n'));
    set({
      srv: next === 'srv',
      hosts: list,
      options: { ...value.options, replicaSet: next === 'replicaSet' ? value.options.replicaSet || 'rs0' : '', directConnection: next === 'single' ? value.options.directConnection : '' },
    });
  };
  const select = (name: UriOption, choices: readonly string[]) => (
    <Field label={t(`connections.guided.${name}`)}>
      <select value={value.options[name]} onChange={(e) => option(name, e.target.value)}>
        <option value="">{t('connections.guided.default')}</option>
        {choices.map((c) => <option key={c} value={c}>{c === 'true' ? t('common.yes') : c === 'false' ? t('common.no') : c}</option>)}
      </select>
    </Field>
  );
  const text = (name: UriOption, type = 'text') => (
    <Field label={t(`connections.guided.${name}`)}><input type={type} value={value.options[name]} onChange={(e) => option(name, e.target.value)} /></Field>
  );

  return (
    <>
      <Field label={t('connections.guided.topology')}>
        <select value={topology} onChange={(e) => choose(e.target.value as Topology)}>
          {TOPOLOGIES.map((x) => <option key={x} value={x}>{t(`connections.guided.topologies.${x}`)}</option>)}
        </select>
      </Field>
      <Field label={t(many ? 'connections.guided.hosts' : 'connections.host')} help={t(topology === 'srv' ? 'connections.guided.srvHelp' : 'connections.guided.hostHelp')}>
        {many ? (
          <textarea required rows={3} value={hosts} onChange={(e) => { setHosts(e.target.value); set({ hosts: e.target.value.split(/[\n,]/).map((h) => h.trim()).filter(Boolean) }); }} />
        ) : (
          <input required value={hosts} onChange={(e) => { setHosts(e.target.value); set({ hosts: [e.target.value.trim()] }); }} />
        )}
      </Field>
      {topology === 'replicaSet' && text('replicaSet')}
      <Field label={t('connections.username')}><input autoComplete="off" value={value.username} onChange={(e) => set({ username: e.target.value })} /></Field>
      <Field label={t('connections.password')} help={keep ? t('connections.guided.retype') : undefined}>
        <input type="password" autoComplete="new-password" value={value.password} onChange={(e) => set({ password: e.target.value })} />
      </Field>
      <Field label={t('connections.guided.database')}><input value={value.database} onChange={(e) => set({ database: e.target.value })} /></Field>
      {text('authSource')}
      {select('authMechanism', MONGO_MECHANISMS)}
      {select('tls', ['true', 'false'])}
      {select('tlsAllowInvalidCertificates', ['true', 'false'])}
      {value.options.tlsAllowInvalidCertificates === 'true' && <p className="error" role="alert">{t('connections.guided.insecure')}</p>}
      <details>
        <summary>{t('connections.guided.advanced')}</summary>
        {select('readPreference', READ_PREFERENCES)}
        {text('w')}
        {select('retryWrites', ['true', 'false'])}
        <Field label={t('connections.guided.compressors')} help={COMPRESSORS.join(', ')}>
          <input value={value.options.compressors} onChange={(e) => option('compressors', e.target.value)} />
        </Field>
        {text('connectTimeoutMS', 'number')}
        {topology === 'single' && select('directConnection', ['true', 'false'])}
        {text('appName')}
      </details>
      <Field label={t('connections.guided.preview')}><output className="uri">{previewUri(value)}</output></Field>
    </>
  );
}
