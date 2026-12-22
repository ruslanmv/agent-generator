// Geometric inline icons. Stroke-based, 16x16 grid. Keep them simple — no
// complex artwork, no fills outside the few that need it (play/dot/kebab).

import type { CSSProperties } from 'react';

export type IconName =
  | 'arrow' | 'arrow-l' | 'arrow-up' | 'arrow-down' | 'plus' | 'check' | 'x'
  | 'play' | 'pause' | 'dot' | 'square' | 'grid' | 'list'
  | 'flow' | 'spark' | 'cube' | 'wand' | 'cog'
  | 'folder' | 'doc' | 'download' | 'search' | 'bell'
  | 'kebab' | 'menu' | 'chev-d' | 'chev-r'
  | 'agent' | 'tool' | 'llm' | 'link' | 'send' | 'history' | 'star'
  | 'trash' | 'edit' | 'copy' | 'refresh' | 'external' | 'warning' | 'info'
  | 'upload' | 'stop' | 'user' | 'lock' | 'eye' | 'eye-off' | 'chat' | 'book' | 'activity' | 'code'
  | 'beaker' | 'sidebar' | 'sun' | 'moon' | 'monitor' | 'keyboard' | 'shield' | 'layers'
  | 'zoom-in' | 'zoom-out' | 'undo' | 'redo' | 'maximize' | 'terminal' | 'filter' | 'rocket'
  | 'store' | 'database' | 'git' | 'globe' | 'clock' | 'more' | 'command' | 'home';

interface IconProps {
  name: IconName;
  size?: number;
  stroke?: string;
  style?: CSSProperties;
  className?: string;
  title?: string;
}

export function Icon({ name, size = 16, stroke = 'currentColor', style, className, title }: IconProps) {
  const sw = 1.4;
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none' as const,
    stroke,
    strokeWidth: sw,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    style,
    className,
    role: title ? 'img' : 'presentation',
    'aria-label': title,
  };

  switch (name) {
    case 'arrow':    return <svg {...common}><path d="M3 8h10M9 4l4 4-4 4" /></svg>;
    case 'arrow-l':  return <svg {...common}><path d="M13 8H3M7 4 3 8l4 4" /></svg>;
    case 'arrow-up': return <svg {...common}><path d="M8 13V3M4 7l4-4 4 4" /></svg>;
    case 'arrow-down': return <svg {...common}><path d="M8 3v10M4 9l4 4 4-4" /></svg>;
    case 'plus':     return <svg {...common}><path d="M8 3v10M3 8h10" /></svg>;
    case 'check':    return <svg {...common}><path d="M3 8.5 6.5 12 13 5" /></svg>;
    case 'x':        return <svg {...common}><path d="M4 4l8 8M12 4l-8 8" /></svg>;
    case 'play':     return <svg {...common}><path d="M5 3v10l8-5z" fill={stroke} /></svg>;
    case 'pause':    return <svg {...common}><path d="M5 3v10M11 3v10" /></svg>;
    case 'dot':      return <svg {...common}><circle cx="8" cy="8" r="3" fill={stroke} /></svg>;
    case 'square':   return <svg {...common}><rect x="3" y="3" width="10" height="10" /></svg>;
    case 'grid':     return <svg {...common}><rect x="3" y="3" width="4" height="4" /><rect x="9" y="3" width="4" height="4" /><rect x="3" y="9" width="4" height="4" /><rect x="9" y="9" width="4" height="4" /></svg>;
    case 'list':     return <svg {...common}><path d="M3 4h10M3 8h10M3 12h10" /></svg>;
    case 'flow':     return <svg {...common}><circle cx="3.5" cy="4" r="1.6" /><circle cx="3.5" cy="12" r="1.6" /><circle cx="12.5" cy="8" r="1.6" /><path d="M5 4h2.5a3 3 0 0 1 3 3M5 12h2.5a3 3 0 0 0 3-3" /></svg>;
    case 'spark':    return <svg {...common}><path d="M8 2v4M8 10v4M2 8h4M10 8h4M4 4l2 2M10 10l2 2M12 4l-2 2M4 12l2-2" /></svg>;
    case 'cube':     return <svg {...common}><path d="M8 2 2.5 5v6L8 14l5.5-3V5L8 2zM2.5 5 8 8l5.5-3M8 8v6" /></svg>;
    case 'wand':     return <svg {...common}><path d="M3 13 12 4M11 3l2 2" /></svg>;
    case 'cog':      return <svg {...common}><circle cx="8" cy="8" r="2.2" /><path d="M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M3.8 12.2l1.4-1.4M10.8 5.2l1.4-1.4" /></svg>;
    case 'folder':   return <svg {...common}><path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5z" /></svg>;
    case 'doc':      return <svg {...common}><path d="M4 2h6l3 3v9H4V2zM10 2v3h3" /></svg>;
    case 'download': return <svg {...common}><path d="M8 2v8M4 7l4 4 4-4M3 13h10" /></svg>;
    case 'search':   return <svg {...common}><circle cx="7" cy="7" r="4" /><path d="m13 13-3-3" /></svg>;
    case 'bell':     return <svg {...common}><path d="M4 11V8a4 4 0 1 1 8 0v3l1 1.5H3L4 11zM6.5 13.5a1.5 1.5 0 0 0 3 0" /></svg>;
    case 'kebab':    return <svg {...common}><circle cx="8" cy="3.5" r=".8" fill={stroke} /><circle cx="8" cy="8" r=".8" fill={stroke} /><circle cx="8" cy="12.5" r=".8" fill={stroke} /></svg>;
    case 'menu':     return <svg {...common}><path d="M2 4h12M2 8h12M2 12h12" /></svg>;
    case 'chev-d':   return <svg {...common}><path d="m4 6 4 4 4-4" /></svg>;
    case 'chev-r':   return <svg {...common}><path d="m6 4 4 4-4 4" /></svg>;
    case 'agent':    return <svg {...common}><circle cx="8" cy="6" r="2.5" /><path d="M3 14c0-2.8 2.2-5 5-5s5 2.2 5 5" /></svg>;
    case 'tool':     return <svg {...common}><path d="m3 13 5-5M11 5l2 2M9 4l3 3-2 2-3-3 2-2zM3 13v1h1l1-1" /></svg>;
    case 'llm':      return <svg {...common}><circle cx="8" cy="8" r="5" /><path d="M3 8h10M8 3c1.7 1.5 1.7 8.5 0 10M8 3c-1.7 1.5-1.7 8.5 0 10" /></svg>;
    case 'link':     return <svg {...common}><path d="M7 5h-2a3 3 0 0 0 0 6h2M9 11h2a3 3 0 0 0 0-6H9M5.5 8h5" /></svg>;
    case 'send':     return <svg {...common}><path d="m13 3-10 5 4 1.5L9 13l4-10zM7 9.5 13 3" /></svg>;
    case 'history':  return <svg {...common}><path d="M2 8a6 6 0 1 0 1.8-4.3M2 2v3h3M8 5v3l2 2" /></svg>;
    case 'star':     return <svg {...common}><path d="M8 2.5 9.7 6l3.8.5-2.7 2.6.6 3.8L8 11.1 4.6 13l.6-3.8L2.5 6.5 6.3 6 8 2.5z" /></svg>;
    case 'trash':    return <svg {...common}><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" /></svg>;
    case 'edit':     return <svg {...common}><path d="M3 13l.6-2.6L10.5 3.5l2 2-6.9 6.9L3 13zM9.3 4.7l2 2" /></svg>;
    case 'copy':     return <svg {...common}><rect x="5.5" y="5.5" width="7.5" height="7.5" /><path d="M3 10.5V3h7.5" /></svg>;
    case 'refresh':  return <svg {...common}><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" /></svg>;
    case 'external': return <svg {...common}><path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5" /></svg>;
    case 'warning':  return <svg {...common}><path d="M8 2.5 14 13H2L8 2.5zM8 6.5v3M8 11.3v.2" /></svg>;
    case 'info':     return <svg {...common}><circle cx="8" cy="8" r="5.5" /><path d="M8 7.3V11M8 5v.2" /></svg>;
    case 'upload':   return <svg {...common}><path d="M8 11V3M4.5 6.5 8 3l3.5 3.5M3 13h10" /></svg>;
    case 'stop':     return <svg {...common}><rect x="4" y="4" width="8" height="8" fill={stroke} /></svg>;
    case 'user':     return <svg {...common}><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.4 2.6-4 5-4s4.4 1.6 5 4" /></svg>;
    case 'lock':     return <svg {...common}><rect x="3.5" y="7" width="9" height="6.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>;
    case 'eye':      return <svg {...common}><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /></svg>;
    case 'eye-off':  return <svg {...common}><path d="M6.1 4A6.6 6.6 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-1.7 2.2M10.1 11.9a6 6 0 0 1-2.1.6C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.6-3.1M6.6 6.6a2 2 0 0 0 2.8 2.8M2 2l12 12" /></svg>;
    case 'chat':     return <svg {...common}><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2v-7z" /></svg>;
    case 'book':     return <svg {...common}><path d="M2.5 3h4A1.5 1.5 0 0 1 8 4.5V13a1.5 1.5 0 0 0-1.5-1.5h-4V3zM13.5 3h-4A1.5 1.5 0 0 0 8 4.5V13a1.5 1.5 0 0 1 1.5-1.5h4V3z" /></svg>;
    case 'activity': return <svg {...common}><path d="M1.5 8h3l2-4.5 3 9 2-4.5h3" /></svg>;
    case 'code':     return <svg {...common}><path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" /></svg>;
    case 'beaker':   return <svg {...common}><path d="M6 2h4M6.5 2v4.2L3 12.6a1 1 0 0 0 .9 1.4h8.2a1 1 0 0 0 .9-1.4L9.5 6.2V2M4.6 10h6.8" /></svg>;
    case 'sidebar':  return <svg {...common}><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M6 3v10" /></svg>;
    case 'sun':      return <svg {...common}><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></svg>;
    case 'moon':     return <svg {...common}><path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" /></svg>;
    case 'monitor':  return <svg {...common}><rect x="2" y="3" width="12" height="8" rx="1.2" /><path d="M6 14h4M8 11v3" /></svg>;
    case 'keyboard': return <svg {...common}><rect x="1.5" y="4" width="13" height="8" rx="1.2" /><path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4.5 9.5h7" /></svg>;
    case 'shield':   return <svg {...common}><path d="M8 2 3 4v4c0 3 2.2 5.2 5 6 2.8-.8 5-3 5-6V4L8 2z" /><path d="m5.8 8 1.6 1.6L10.4 6.6" /></svg>;
    case 'layers':   return <svg {...common}><path d="m8 2 6 3-6 3-6-3 6-3zM2 8l6 3 6-3M2 11l6 3 6-3" /></svg>;
    case 'zoom-in':  return <svg {...common}><circle cx="7" cy="7" r="4.5" /><path d="m13.5 13.5-3.3-3.3M5 7h4M7 5v4" /></svg>;
    case 'zoom-out': return <svg {...common}><circle cx="7" cy="7" r="4.5" /><path d="m13.5 13.5-3.3-3.3M5 7h4" /></svg>;
    case 'undo':     return <svg {...common}><path d="M5 7H10.5a3 3 0 0 1 0 6H8M5 7l2.5-2.5M5 7l2.5 2.5" /></svg>;
    case 'redo':     return <svg {...common}><path d="M11 7H5.5a3 3 0 0 0 0 6H8M11 7 8.5 4.5M11 7l-2.5 2.5" /></svg>;
    case 'maximize': return <svg {...common}><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg>;
    case 'terminal': return <svg {...common}><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="m4.5 6 2 2-2 2M8.5 10.5h3" /></svg>;
    case 'filter':   return <svg {...common}><path d="M2 3h12L9.5 8.5V13l-3-1.5v-3L2 3z" /></svg>;
    case 'rocket':   return <svg {...common}><path d="M9.5 2.5c2.5 0 4 1.5 4 4L9 11 5 7l4.5-4.5zM5 7 2.5 7.5 4 5.5 6.5 5M9 11l-.5 2.5 2-1.5.5-2.5M4.5 11.5 3 13" /></svg>;
    case 'store':    return <svg {...common}><path d="M2.5 6 3.5 2.5h9l1 3.5M2.5 6v7.5h11V6M2.5 6a1.8 1.8 0 0 0 3.6 0 1.8 1.8 0 0 0 3.8 0 1.8 1.8 0 0 0 3.6 0M6.5 13.5V10h3v3.5" /></svg>;
    case 'database': return <svg {...common}><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" /></svg>;
    case 'git':      return <svg {...common}><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="6" r="1.5" /><path d="M4.5 5v6M11.5 7.5c0 2-2 2.5-5.5 3.5" /></svg>;
    case 'globe':    return <svg {...common}><circle cx="8" cy="8" r="6" /><path d="M2 8h12M8 2c1.8 2 1.8 10 0 12M8 2c-1.8 2-1.8 10 0 12" /></svg>;
    case 'clock':    return <svg {...common}><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></svg>;
    case 'more':     return <svg {...common}><circle cx="3.5" cy="8" r=".9" fill={stroke} /><circle cx="8" cy="8" r=".9" fill={stroke} /><circle cx="12.5" cy="8" r=".9" fill={stroke} /></svg>;
    case 'command':  return <svg {...common}><path d="M6 6V4.5A1.5 1.5 0 1 0 4.5 6H6zm0 0h4M6 6v4m4-4V4.5A1.5 1.5 0 1 1 11.5 6H10zm0 0v4m0 0h1.5a1.5 1.5 0 1 1-1.5 1.5V10zm0 0H6m0 0v1.5A1.5 1.5 0 1 1 4.5 10H6z" /></svg>;
    case 'home':     return <svg {...common}><path d="M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5" /></svg>;
  }
}
