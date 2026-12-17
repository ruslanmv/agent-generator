import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/ui/Toast';
import { bootAccent } from './lib/accent';
import { PrefsProvider } from './lib/prefs';
import { SessionProvider } from './lib/session';
import './styles/global.css';

// Apply the persisted accent before the first render to avoid a one-frame flash.
bootAccent();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <PrefsProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </PrefsProvider>
      </SessionProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
