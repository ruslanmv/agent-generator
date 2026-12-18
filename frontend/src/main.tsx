import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/ui/Toast';
import { bootAppearance } from './lib/appearance';
import { PrefsProvider } from './lib/prefs';
import { SessionProvider } from './lib/session';
import './styles/global.css';

// Apply the stored theme, density and accent before the first render (no flash).
bootAppearance();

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
