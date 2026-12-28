import { useTranslation } from 'react-i18next';
import type { Cell } from '@ologicdb/shared/model';

export const cellText = (cell: Cell): string => (cell === null ? '' : typeof cell === 'object' ? ('truncated' in cell ? `${cell.truncated}…` : '') : String(cell));

export function CellValue({ cell }: { cell: Cell }) {
  const { t } = useTranslation();
  if (cell === null) return <em className="muted">NULL</em>;
  if (typeof cell === 'object' && 'binary' in cell) return <em className="muted">{t('data.binary', { count: cell.binary })}</em>;
  return <>{cellText(cell)}</>;
}
