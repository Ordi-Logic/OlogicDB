import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoOperation, MongoServerStatus } from '@ologicdb/shared/model';
import { api } from '../../api';
import { ErrorMessage } from '../ui';
import { bytes } from './format';

const EVERY_MS = 2000;
const POINTS = 60;

type Sample = { at: number; status: MongoServerStatus };

function Metric({ label, value, history }: { label: string; value: string; history: number[] }) {
  const max = Math.max(1, ...history);
  const points = history.map((v, i) => `${((i + POINTS - history.length) / (POINTS - 1)) * 100},${28 - (v / max) * 26}`).join(' ');
  return (
    <div className="metric">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points={points} /></svg>
    </div>
  );
}

/** Tableau de bord : les débits se déduisent de deux relevés successifs. */
export function ServerStatus({ url, active }: { url: string; active: boolean }) {
  const { t } = useTranslation();
  const samples = useRef<Sample[]>([]);
  const query = useQuery({
    queryKey: ['mongo-server', url, 'status'],
    queryFn: async () => {
      const status = await api<MongoServerStatus>(`${url}/status`);
      samples.current = [...samples.current, { at: Date.now(), status }].slice(-POINTS - 1);
      return status;
    },
    refetchInterval: active ? EVERY_MS : false,
    gcTime: 0,
  });
  const status = query.data;
  if (!status) return query.error ? <ErrorMessage error={query.error} /> : <p>{t('common.loading')}</p>;

  const rate = (read: (s: MongoServerStatus) => number) =>
    samples.current.slice(1).map(({ at, status: now }, i) => {
      const before = samples.current[i]!;
      return Math.max(0, (read(now) - read(before.status)) / Math.max(1, (at - before.at) / 1000));
    });
  const series = (read: (s: MongoServerStatus) => number) => samples.current.map((s) => read(s.status)).slice(-POINTS);
  const last = (values: number[]) => values.at(-1) ?? 0;
  const ops = rate((s) => Object.values(s.operations).reduce((a, b) => a + b, 0));
  const received = rate((s) => s.network.bytesIn);
  const sent = rate((s) => s.network.bytesOut);

  return (
    <>
      <dl className="facts">
        <dt>{t('mongo.server.version')}</dt><dd>{status.version}</dd>
        <dt>{t('mongo.server.host')}</dt><dd>{status.host}</dd>
        <dt>{t('mongo.server.topology')}</dt><dd>{t(`mongo.server.topologies.${status.topology}`)}{status.setName && ` (${status.setName})`}</dd>
        <dt>{t('mongo.server.uptime')}</dt><dd>{`${Math.floor(status.uptime / 86400)} ${t('mongo.server.days')} ${new Date((status.uptime % 86400) * 1000).toISOString().slice(11, 19)}`}</dd>
      </dl>
      <div className="metrics">
        <Metric label={t('mongo.server.operationsPerSecond')} value={Math.round(last(ops)).toLocaleString()} history={ops} />
        <Metric label={t('mongo.server.connections')} value={`${status.connections.current} / ${status.connections.current + status.connections.available}`} history={series((s) => s.connections.current)} />
        <Metric label={t('mongo.server.received')} value={`${bytes(Math.round(last(received)))}/s`} history={received} />
        <Metric label={t('mongo.server.sent')} value={`${bytes(Math.round(last(sent)))}/s`} history={sent} />
        {status.memory !== null && <Metric label={t('mongo.server.memory')} value={bytes(status.memory)} history={series((s) => s.memory ?? 0)} />}
        {status.cache && <Metric label={t('mongo.server.cache')} value={`${bytes(status.cache.used)} / ${bytes(status.cache.max)}`} history={series((s) => s.cache?.used ?? 0)} />}
      </div>
      <ErrorMessage error={query.error} />
    </>
  );
}

export function Operations({ url }: { url: string }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ['mongo-server', url, 'operations'], queryFn: () => api<MongoOperation[]>(`${url}/operations`), gcTime: 0 });
  const kill = useMutation({ mutationFn: (id: string) => api(`${url}/kill`, 'POST', { id }), onSettled: () => query.refetch() });
  return (
    <>
      <div className="actions"><button onClick={() => void query.refetch()} disabled={query.isFetching}>{t('common.refresh')}</button></div>
      <ErrorMessage error={query.error ?? kill.error} />
      {query.data && !query.data.length && <p className="muted">{t('mongo.server.noOperation')}</p>}
      {!!query.data?.length && (
        <div className="scroll">
          <table>
            <thead><tr><th>opid</th><th>op</th><th>ns</th><th>{t('mongo.duration')}</th><th>{t('mongo.server.client')}</th><th>{t('mongo.server.command')}</th><th /></tr></thead>
            <tbody>
              {query.data.map((o) => (
                <tr key={o.id}>
                  <td>{o.id}</td><td>{o.op}</td><td>{o.namespace}</td><td className="number">{o.seconds} s</td><td>{o.client}</td>
                  <td><code title={o.command}>{o.command.slice(0, 80)}</code></td>
                  <td>
                    <button className="danger" aria-label={`${t('mongo.server.kill')} ${o.id}`} onClick={() => window.confirm(t('mongo.server.confirmKill', { id: o.id })) && kill.mutate(o.id)}>
                      {t('mongo.server.kill')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
