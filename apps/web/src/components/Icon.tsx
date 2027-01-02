/** Icônes au trait, décoratives : le nom accessible vient toujours du bouton qui les porte. */
const PATHS = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  reports: 'M6 3h9l4 4v14H6zM14 3v5h5M9 17v-3M12 17v-6M15 17v-4',
  connections: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14.5a7 7 0 0 1 4 6.5',
  authentication: 'M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5zM9 12l2 2 4-4',
  assistant: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 3v4M17 5h4',
  audit: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  account: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  license: 'M4 4h16v12H4zM8 8h8M8 12h5M14 16v5l3-2 3 2v-5',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  logout: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  plus: 'M12 5v14M5 12h14',
  more: 'M12 4a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM12 18a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  refresh: 'M20 11a8 8 0 1 0-2 6.5M20 4v7h-7',
  close: 'M6 6l12 12M18 6L6 18',
  chevronRight: 'M9 5l7 7-7 7',
  chevronDown: 'M5 9l7 7 7-7',
  database: 'M4 6c0-4 16-4 16 0s-16 4-16 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
  folder: 'M3 6h6l2 2h10v11H3z',
  table: 'M3 5h18v14H3zM3 10h18M10 10v9',
  view: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  braces: 'M9 3c-4 0-1 8-5 9 4 1 1 9 5 9M15 3c4 0 1 8 5 9-4 1-1 9-5 9',
  columns: 'M4 4h16v16H4zM10 4v16M15 4v16',
  hierarchy: 'M4 4v14h6M4 10h6M10 4h10M14 10h6M14 18h6',
  flatten: 'M3 8h18v8H3zM9 8v8M15 8v8',
  chevronLeft: 'M15 5l-7 7 7 7',
  index: 'M13 2L4 14h7l-1 8 10-12h-7z',
  link: 'M10 14l4-4M8 11l-3 3a3.5 3.5 0 0 0 5 5l3-3M16 13l3-3a3.5 3.5 0 0 0-5-5l-3 3',
  key: 'M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 12l9-9M16 7l3 3',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  dot: 'M12 12h.01',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 3',
  panel: 'M3 5h18v14H3zM9 5v14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  pipeline: 'M3 5h18l-7 8v6l-4-2v-4z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7h.01',
  query: 'M4 5l7 7-7 7M13 19h7',
  builder: 'M3 4h7v6H3zM14 14h7v6h-7zM6.5 10v7H14',
  diagram: 'M3 3h7v6H3zM14 15h7v6h-7zM10 6h4a3 3 0 0 1 3 3v6',
  compare: 'M12 3v18M3 7h6M3 12h6M3 17h4M15 7h6M15 12h4M15 17h6',
  admin: 'M4 7h9M17 7h3M15 4v6M4 17h3M11 17h9M9 14v6',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
