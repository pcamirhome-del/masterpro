import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, Smartphone, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    install,
  };
}

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="fluent-reveal-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-sky-100 whitespace-nowrap shrink-0"
      >
        <Download className="h-4 w-4 text-sky-400 shrink-0" />
        <span>تثبيت التطبيق</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="fluent-reveal-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-sky-100 whitespace-nowrap shrink-0"
        >
          <Smartphone className="h-4 w-4 text-sky-400 shrink-0" />
          <span>تثبيت iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="fluent-glass-elevated w-full max-w-sm rounded-2xl p-5 text-right">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-base font-bold text-white">تثبيت التطبيق على iPhone / iPad</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="إغلاق"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 hover:bg-white/10"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-sm text-slate-200 leading-relaxed">
                <li>1. اضغط على زر <strong>المشاركة (Share)</strong> أسفل متصفح Safari.</li>
                <li>2. مرر للأسفل واختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong>.</li>
                <li>3. اضغط <strong>إضافة</strong> ليعمل المحرر كتطبيق مستقل أوفلاين.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full min-h-[44px] rounded-xl bg-sky-500 font-semibold text-slate-950 text-sm hover:bg-sky-400 transition-colors"
              >
                فهمت
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 left-3 z-40 flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-950/90 px-3 py-2 text-xs font-medium text-amber-100 shadow-lg backdrop-blur-md"
    >
      <WifiOff className="h-4 w-4 text-amber-300 shrink-0" />
      <span>وضع عدم الاتصال — المحرر يعمل محلياً 100%</span>
    </div>
  );
};

export const PWAUpdateToast: React.FC = () => {
  const [updated, setUpdated] = useState(false);

  useEffect(() => {
    const onUpdated = () => setUpdated(true);
    window.addEventListener('qascut:pwa-updated', onUpdated);
    return () => {
      window.removeEventListener('qascut:pwa-updated', onUpdated);
    };
  }, []);

  if (!updated) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 right-3 z-50 flex items-center gap-2.5 rounded-xl border border-sky-400/40 bg-[#071530]/95 px-3.5 py-2.5 text-xs font-medium text-sky-100 shadow-xl backdrop-blur-md"
    >
      <RefreshCw className="h-4 w-4 text-sky-400 shrink-0" />
      <span>تم تنزيل أحدث نسخة من التطبيق وتفعيلها محلياً</span>
      <button
        type="button"
        onClick={() => setUpdated(false)}
        aria-label="إغلاق إشعار التحديث"
        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-300 hover:bg-white/10"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};
