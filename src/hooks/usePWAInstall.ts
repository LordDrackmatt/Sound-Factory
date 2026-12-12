import { useEffect, useRef, useState } from "react";
import { registerSW } from "virtual:pwa-register";
import { isNativeCapacitorApp } from "../utils/apiUrl";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isNativeApp, setIsNativeApp] = useState(() => isNativeCapacitorApp());
  const [isInstalled, setIsInstalled] = useState(() => isNativeCapacitorApp());
  const [isIOS, setIsIOS] = useState(false);
  const [insideIframe, setInsideIframe] = useState(false);
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(
    null
  );

  useEffect(() => {
    const native = isNativeCapacitorApp();
    setIsNativeApp(native);

    const isStandalone =
      native ||
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone ===
        true;
    setIsInstalled(isStandalone);

    if (native) {
      return;
    }

    try {
      setInsideIframe(window.self !== window.top);
    } catch {
      setInsideIframe(true);
    }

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

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    let registrationRef: ServiceWorkerRegistration | undefined;
    let lastCheckAt = Date.now();

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
      },
      onRegisteredSW(_swUrl, registration) {
        registrationRef = registration;
        if (!registration) return;

        // Check for in-place updates right after launch
        void registration.update().catch(() => {});
      },
    });
    updateSwFnRef.current = updateSW;

    const triggerUpdateCheck = () => {
      if (!registrationRef || !navigator.onLine) return;
      const now = Date.now();
      if (now - lastCheckAt < 30_000) return;
      lastCheckAt = now;
      void registrationRef.update().catch(() => {});
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        triggerUpdateCheck();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    const intervalId = window.setInterval(triggerUpdateCheck, 10 * 60 * 1000);

    return () => {
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(intervalId);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  const applyUpdate = async () => {
    if (updateSwFnRef.current) {
      await updateSwFnRef.current(true);
    } else {
      window.location.reload();
    }
  };

  return {
    isInstallable: !!deferredPrompt && !isInstalled && !isNativeApp,
    isInstalled,
    isNativeApp,
    isIOS,
    insideIframe,
    needRefresh: needRefresh && !isNativeApp,
    install,
    applyUpdate,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return isOnline;
}
