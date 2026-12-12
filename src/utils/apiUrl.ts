const DEFAULT_REMOTE_API_BASE =
  "https://ais-pre-ydv22a4quuq5xf5b5hsqil-709581071317.europe-west3.run.app";

export function isNativeCapacitorApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean };
    }
  ).Capacitor;
  if (cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform()) {
    return true;
  }
  if (window.location.protocol === "capacitor:") return true;
  // Capacitor Android WebView serves on https://localhost or http://localhost without a custom dev port
  if (
    window.location.hostname === "localhost" &&
    window.location.port === ""
  ) {
    return true;
  }
  return false;
}

export function getApiUrl(path: string): string {
  if (!isNativeCapacitorApp()) {
    return path;
  }
  const envBase = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  ).env?.VITE_API_BASE_URL;
  const base = (envBase || DEFAULT_REMOTE_API_BASE).replace(/\/+$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}
