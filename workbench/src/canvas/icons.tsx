// Small inline icon set. The workbench avoids a second icon dependency:
// every glyph here is the same 16px stroke language as the canvas chrome.

export type IconName =
  | 'chevron-up'
  | 'chevron-down'
  | 'chevron-right'
  | 'chevron-left'
  | 'close'
  | 'trash'
  | 'copy'
  | 'archive'
  | 'unarchive'
  | 'link'
  | 'link-off'
  | 'sticky'
  | 'paperclip'
  | 'file'
  | 'folder'
  | 'book'
  | 'cube'
  | 'database'
  | 'refresh'
  | 'fit'
  | 'layout'
  | 'undo'
  | 'redo'
  | 'check'
  | 'alert'
  | 'clock'
  | 'spark'
  | 'frame'
  | 'filter'
  | 'copy-clipboard'
  | 'thought'
  | 'draft'
  | 'chart'
  | 'compass'
  | 'layers'
  | 'quote'
  | 'crop'
  | 'scale'
  | 'help'
  | 'triage'
  | 'spotlight'
  | 'lineage'
  | 'more'
  | 'search'
  | 'sliders'
  | 'lock'
  | 'unlock'
  | 'edit'
  | 'info'
  | 'perception'
  | 'mic'
  | 'mic-off'
  | 'desktop'
  | 'pen'
  | 'shield-stop';

const PATHS: Record<IconName, string[]> = {
  'chevron-up': ['M3.5 10l4.5-4.5L12.5 10'],
  'chevron-down': ['M3.5 6l4.5 4.5L12.5 6'],
  'chevron-right': ['M6 3.5L10.5 8 6 12.5'],
  'chevron-left': ['M10 3.5L5.5 8 10 12.5'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  trash: ['M3 5h10', 'M6 5V3.5h4V5', 'M4.5 5l.6 8.5h5.8l.6-8.5', 'M6.5 7.5v4', 'M9.5 7.5v4'],
  copy: ['M5.5 5.5h7v7h-7z', 'M3.5 10.5v-7h7'],
  archive: ['M2.5 3.5h11v3h-11z', 'M3.5 6.5h9v6h-9z', 'M6.5 9h3'],
  unarchive: ['M2.5 3.5h11v3h-11z', 'M3.5 6.5h9v6h-9z', 'M6.5 9h3', 'M8 8l2 2-2 2'],
  link: ['M6.5 9.5l3-3', 'M7 4.5l1-1a2.3 2.3 0 013.3 3.3l-1 1', 'M9 11.5l-1 1A2.3 2.3 0 014.7 9.2l1-1'],
  'link-off': ['M6.5 9.5l3-3', 'M7 4.5l1-1a2.3 2.3 0 013.3 3.3', 'M9 11.5l-1 1A2.3 2.3 0 014.7 9.2', 'M2.5 2.5l11 11'],
  sticky: ['M3 3h10v7l-3 3H3z', 'M10 10h3', 'M5 6h6', 'M5 8.5h4'],
  paperclip: ['M11.5 7.5l-4.8 4.8a2.6 2.6 0 01-3.7-3.7l5.2-5.2a1.8 1.8 0 012.6 2.6L6 10.7a1 1 0 01-1.4-1.4l4.6-4.6'],
  file: ['M4 2.5h5l3 3v8H4z', 'M9 2.5v3h3', 'M6 8h4', 'M6 10.5h4'],
  folder: ['M2.25 4.25A1.25 1.25 0 0 1 3.5 3h3l1.35 1.5h4.65a1.25 1.25 0 0 1 1.25 1.25v6A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-7.5Z'],
  book: ['M3 3.5h4.5A1.5 1.5 0 019 5v8a1.2 1.2 0 00-1.2-1.2H3z', 'M13 3.5H8.5A1.5 1.5 0 007 5v8a1.2 1.2 0 011.2-1.2H13z'],
  cube: ['M8 1.8L13.5 4.9v6.2L8 14.2 2.5 11.1V4.9z', 'M2.5 4.9L8 8l5.5-3.1', 'M8 8v6.2'],
  database: ['M3 4.2C3 3 5.2 2 8 2s5 1 5 2.2S10.8 6.4 8 6.4 3 5.4 3 4.2z', 'M3 4.2v7.6C3 13 5.2 14 8 14s5-1 5-2.2V4.2', 'M3 8c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2'],
  refresh: ['M12.5 8a4.5 4.5 0 11-1.4-3.2', 'M12.5 2.5v3h-3'],
  fit: ['M2.5 5.5v-3h3', 'M10 2.5h3.5v3', 'M13.5 10.5v3h-3', 'M5.5 13.5h-3v-3', 'M5 5h6v6H5z'],
  layout: ['M2.5 2.5h4v4h-4z', 'M9.5 2.5h4v4h-4z', 'M6 9.5h4v4H6z', 'M8 6.5v3'],
  undo: ['M5 4L2.5 6.5 5 9', 'M2.5 6.5h6A3.5 3.5 0 0112 10a3.5 3.5 0 01-3.5 3.5'],
  redo: ['M11 4l2.5 2.5L11 9', 'M13.5 6.5h-6A3.5 3.5 0 004 10a3.5 3.5 0 003.5 3.5'],
  check: ['M3 8.5l3.2 3L13 4.5'],
  alert: ['M8 2.5l6 11H2z', 'M8 6v3.5', 'M8 11.5v.2'],
  clock: ['M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z', 'M8 4.8V8l2.4 1.6'],
  spark: ['M8 1.5l1.2 4.3L13.5 7l-4.3 1.2L8 12.5 6.8 8.2 2.5 7l4.3-1.2z'],
  frame: ['M2.5 2.5h11v11h-11z', 'M2.5 6h11', 'M2.5 10h11'],
  filter: ['M2.5 3.5h11', 'M4.5 8h7', 'M6.5 12.5h3'],
  'copy-clipboard': ['M5.5 4.5h6v9h-6z', 'M7.5 4.5v-2h4v2', 'M7 8h3', 'M7 10.5h3'],
  thought: ['M3 3.5h10a1.5 1.5 0 011.5 1.5v5a1.5 1.5 0 01-1.5 1.5H7.5L4.5 13.8v-2.3H3A1.5 1.5 0 011.5 10V5A1.5 1.5 0 013 3.5z'],
  draft: ['M2.5 13.5h11', 'M9.8 3.2l3 3L6.4 12.6H3.4v-3z'],
  chart: ['M2.5 2.5v11h11', 'M5.5 11V8', 'M8.5 11V5', 'M11.5 11V6.5'],
  compass: ['M8 2a6 6 0 100 12 6 6 0 000-12z', 'M10.4 5.6L9 9l-3.4 1.4L7 7z'],
  layers: ['M8 2.5L13.5 5.5 8 8.5 2.5 5.5z', 'M2.5 8.5L8 11.5l5.5-3', 'M2.5 11.3L8 14.3l5.5-3'],
  quote: ['M3.5 6.5h3v3h-3z', 'M3.5 9.5c0 1.5-.6 2.4-1.5 3', 'M9.5 6.5h3v3h-3z', 'M9.5 9.5c0 1.5-.6 2.4-1.5 3'],
  crop: ['M4.5 2.5v9h9', 'M2.5 4.5h9v9'],
  scale: ['M8 2.5v11', 'M4.5 13.5h7', 'M3 5.5h10', 'M3.5 5.5L2 9.5h3z', 'M12.5 5.5L11 9.5h3z'],
  help: ['M6.1 5.8a2 2 0 113.3 1.4c-.7.6-1.4 1.1-1.4 2.1', 'M8 12.2v.2'],
  info: ['M8 2.2a5.8 5.8 0 100 11.6 5.8 5.8 0 000-11.6z', 'M8 7.3v3.5', 'M8 5.2v.2'],
  triage: [
    'M5.8 2.2h4.4v2H5.8z',
    'M5.8 3.2H4a1 1 0 00-1 1v9.1a1 1 0 001 1h8a1 1 0 001-1V4.2a1 1 0 00-1-1h-1.8',
    'M8 7.2v3.6',
    'M6.2 9h3.6',
  ],
  spotlight: [
    'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z',
    'M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z',
    'M8 7.9v.2',
  ],
  lineage: [
    'M4.5 2.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    'M4.5 10.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    'M4.5 5.5v5',
    'M11.5 3.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    'M11.5 6.5v.5a2.5 2.5 0 01-2.5 2.5H4.5',
  ],
  more: [
    'M3.5 7.55a.45.45 0 100 .9.45.45 0 000-.9z',
    'M8 7.55a.45.45 0 100 .9.45.45 0 000-.9z',
    'M12.5 7.55a.45.45 0 100 .9.45.45 0 000-.9z',
  ],
  search: ['M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9z', 'M10.4 10.4L13.5 13.5'],
  sliders: [
    'M2.5 4h2.5',
    'M8 4h5.5',
    'M6.5 2.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    'M2.5 8h6',
    'M11.5 8h2',
    'M10 6.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    'M2.5 12h3',
    'M8.5 12h5',
    'M7 10.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
  ],
  lock: [
    'M4.5 7.5h7a1 1 0 011 1v4.5a1 1 0 01-1 1h-7a1 1 0 01-1-1V8.5a1 1 0 011-1z',
    'M5.5 7.5V5.5a2.5 2.5 0 015 0v2',
  ],
  unlock: [
    'M4.5 7.5h7a1 1 0 011 1v4.5a1 1 0 01-1 1h-7a1 1 0 01-1-1V8.5a1 1 0 011-1z',
    'M5.5 7.5V5.5a2.5 2.5 0 014.6-1.3',
  ],
  edit: [
    'M11.2 2.8l2 2-7.4 7.4-2.6.6.6-2.6 7.4-7.4z',
    'M9.8 4.2l2 2',
  ],
  perception: [
    'M8 8m-1.5 0a1.5 1.5 0 103 0 1.5 1.5 0 10-3 0',
    'M4.8 4.8a4.5 4.5 0 000 6.4',
    'M11.2 4.8a4.5 4.5 0 010 6.4',
    'M2.6 2.8a7.4 7.4 0 000 10.4',
    'M13.4 2.8a7.4 7.4 0 010 10.4',
  ],
  mic: [
    'M8 2.2a2.2 2.2 0 012.2 2.2v3.2a2.2 2.2 0 01-4.4 0V4.4A2.2 2.2 0 018 2.2z',
    'M4.2 7.5a3.8 3.8 0 007.6 0',
    'M8 11.3v2.5',
    'M5.8 13.8h4.4',
  ],
  'mic-off': [
    'M2.5 2.5l11 11',
    'M6.2 4.2a2.2 2.2 0 014 1.3v1.6',
    'M10.2 10.2A2.2 2.2 0 015.8 7.6V6.2',
    'M4.2 7.5a3.8 3.8 0 006.3 2.8',
    'M8 11.3v2.5',
    'M5.8 13.8h4.4',
  ],
  desktop: [
    'M2.2 3.2h11.6v8H2.2z',
    'M5.5 13.5h5',
    'M8 11.2v2.3',
  ],
  pen: [
    'M11.5 2.5l2 2-6.8 6.8-3 .7.7-3 7.1-6.5z',
    'M2.5 13.5h11',
  ],
  'shield-stop': [
    'M8 2L3 4.2v3.6c0 3.1 2.1 5.2 5 6.2 2.9-1 5-3.1 5-6.2V4.2L8 2z',
    'M6 6h4v4H6z',
  ],
};

export function Icon({
  name,
  size = 14,
  className = '',
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {PATHS[name].map((path) => <path key={path} d={path} />)}
    </svg>
  );
}
