import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Track if a Service Worker was already controlling this page before any new update activates
const hadController =
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  Boolean(navigator.serviceWorker.controller);

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  let notified = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !notified) {
      notified = true;
      window.dispatchEvent(new CustomEvent('qascut:pwa-updated'));
    }
  });
}

// Silent autoUpdate registration with instant foreground/reconnect update checks (zero forced reload)
registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;

    const checkUpdate = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void registration.update().catch(() => undefined);
    };

    // Immediate background check
    checkUpdate();

    // Check immediately whenever user returns to the installed PWA from background
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkUpdate();
      }
    });

    // Check immediately upon reconnecting online
    window.addEventListener('online', checkUpdate);

    // Lightweight periodic SW check (every 5 minutes when online & visible)
    window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkUpdate();
      }
    }, 5 * 60 * 1000);
  },
});

createRoot(document.getElementById('root')!).render(<App />);
