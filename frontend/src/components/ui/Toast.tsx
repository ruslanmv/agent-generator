// Short confirmations ("Agent created", "Secret saved"). Errors stay inline instead, next
// to the thing that failed, so they are not missed.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Icon } from '@/components/icons/Icon';
import { tokens } from '@/styles/tokens';

interface Toast {
  id: number;
  text: string;
}

const ToastContext = createContext<(text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all.slice(-2), { id, text }]);
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), 3200);
  }, []);
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="ag-toasts"
        style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 95, display: 'flex', flexDirection: 'column', gap: 8, pointerEvents: 'none' }}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            style={{
              background: tokens.ink,
              color: tokens.bg,
              padding: '10px 14px',
              fontSize: 13,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              borderRadius: tokens.radius,
              boxShadow: tokens.shadowLg,
              animation: 'ag-pop 160ms ease-out',
            }}
          >
            <Icon name="check" size={13} stroke={tokens.termOk} />
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): (text: string) => void {
  return useContext(ToastContext);
}
