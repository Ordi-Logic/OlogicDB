import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStored } from '../useStored';

const MIN_TOP = 40;
/** Hauteur toujours laissée à la zone du bas, poignée comprise (voir `.split-top`). */
const MIN_BOTTOM = 167;

/** Partie droite divisée à l'horizontale : commandes en haut, résultats en bas. */
export function Split({ name, className, top, children, open = true }: {
  name: string; className: string; top: ReactNode; children: ReactNode; /** Faux : le haut et la poignée sont masqués, sans être démontés. */ open?: boolean;
}) {
  const { t } = useTranslation();
  /** null : le haut prend la hauteur de son contenu. */
  const [height, setHeight] = useStored<number | null>(`split:${name}`, null);
  const root = useRef<HTMLDivElement>(null);
  const upper = useRef<HTMLDivElement>(null);

  const resize = (next: number) =>
    setHeight(Math.round(Math.max(MIN_TOP, Math.min(next, root.current!.clientHeight - MIN_BOTTOM))));
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientY - upper.current!.getBoundingClientRect().top);
  };
  const nudge = (e: KeyboardEvent) => {
    const step = { ArrowUp: -20, ArrowDown: 20 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    resize(upper.current!.offsetHeight + step);
  };

  return (
    <div className={`split ${className}`} ref={root}>
      <div className={height === null ? 'split-top' : 'split-top sized'} ref={upper} style={{ height: height ?? undefined }} hidden={!open}>
        {top}
      </div>
      <div
        className="split-handle"
        hidden={!open}
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('split.resize')}
        aria-valuenow={height ?? undefined}
        title={t('split.help')}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onDoubleClick={() => setHeight(null)}
        onKeyDown={nudge}
      />
      <div className="split-bottom">{children}</div>
    </div>
  );
}
