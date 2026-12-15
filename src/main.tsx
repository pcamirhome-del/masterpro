import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare const __BUILD_TIME__: string;

const VERSION_STORAGE_KEY = 'qascut_build_version';
const RELOAD_GUARD_KEY = 'qascut_reloaded_for_version';
const UPDATE_INTERVAL_MS = 5 * 60 * 1000;

if (import.meta.env.PROD && typeof window !== 'undefined') {
  const currentBuildVersion = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '';
  let isRefreshing = false;
  let isCheckingVersion = false;
  let activeRegistration: ServiceWorkerRegistration | undefined;

  const triggerSingleReload = () => {
    if (isRefreshing) return;
    isRefreshing = true;
    window.location.reload();
  };

  try {
    const stored = window.localStorage.getItem(VERSION_STORAGE_KEY);
    if (!stored && currentBuildVersion) {
      window.localStorage.setItem(VERSION_STORAGE_KEY, currentBuildVersion);
    }
  } catch {
    // Ignore storage quota/private-mode restrictions
  }

  const checkRemoteVersion = async (registration?: ServiceWorkerRegistration) => {
    if (isCheckingVersion || isRefreshing) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    isCheckingVersion = true;
    try {
      const response = await fetch(`/version.json?t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
      });
      if (!response.ok) return;

      const data = (await response.json()) as { version?: unknown };
      const remoteVersion = typeof data?.version === 'string' ? data.version.trim() : '';
      if (!remoteVersion) return;

      let storedVersion: string | null = null;
      let lastReloadedVersion: string | null = null;
      try {
        storedVersion = window.localStorage.getItem(VERSION_STORAGE_KEY);
        lastReloadedVersion = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
      } catch {
        // Ignore storage read errors
      }

      const differsFromRunningBuild =
        Boolean(currentBuildVersion) && remoteVersion !== currentBuildVersion;
      const differsFromStored =
        Boolean(storedVersion) && remoteVersion !== storedVersion;

      if (differsFromRunningBuild || differsFromStored) {
        try {
          window.localStorage.setItem(VERSION_STORAGE_KEY, remoteVersion);
        } catch {
          // Ignore storage write errors
        }

        const reg = registration ?? activeRegistration;
        if (reg) {
          await reg.update().catch(() => undefined);
        }

        if (differsFromRunningBuild && lastReloadedVersion !== remoteVersion) {
          try {
            window.sessionStorage.setItem(RELOAD_GUARD_KEY, remoteVersion);
          } catch {
            // Ignore sessionStorage errors
          }
          triggerSingleReload();
        }
      }
    } catch {
      // Offline or transient network error — keep app working locally
    } finally {
      isCheckingVersion = false;
    }
  };

  // Track if a Service Worker was already controlling this page before any new update activates
  const hadController =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) {
        triggerSingleReload();
      }
    });
  }

  // Trigger an immediate startup version check and foreground visibility check
  void checkRemoteVersion();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkRemoteVersion(activeRegistration);
    }
  });

  // Production autoUpdate SW registration with instant foreground/reconnect update checks
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      activeRegistration = registration;

      const checkUpdate = () => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        void registration.update().catch(() => undefined);
        void checkRemoteVersion(registration);
      };

      // Initial check on app open
      checkUpdate();

      // Check immediately whenever user returns to the installed PWA from background
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkUpdate();
        }
      });

      // Check immediately upon reconnecting online
      window.addEventListener('online', checkUpdate);

      // Periodic lightweight check every 5 minutes when visible & online
      window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          checkUpdate();
        }
      }, UPDATE_INTERVAL_MS);
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
