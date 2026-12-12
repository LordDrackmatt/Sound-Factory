import React, { useState } from "react";
import { Download, ExternalLink, FileArchive, RefreshCw, X } from "lucide-react";
import { useOnlineStatus, usePWAInstall } from "../hooks/usePWAInstall";

interface PWAInstallButtonProps {
  onDownloadProjectZip?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  onDownloadProjectZip,
}) => {
  const {
    isInstallable,
    isInstalled,
    isNativeApp,
    isIOS,
    insideIframe,
    needRefresh,
    install,
    applyUpdate,
  } = usePWAInstall();
  const [guideMode, setGuideMode] = useState<
    "iframe" | "ios" | "manual" | null
  >(null);

  if (isNativeApp) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    if (insideIframe) {
      setGuideMode("iframe");
      return;
    }
    if (isIOS) {
      setGuideMode("ios");
      return;
    }
    setGuideMode("manual");
  };

  return (
    <>
      {needRefresh && (
        <button
          type="button"
          onClick={() => void applyUpdate()}
          className="px-3 py-2 text-xs font-semibold text-[#0D0F12] bg-emerald-400 hover:bg-emerald-300 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Actualizar app
        </button>
      )}

      {!isInstalled && (
        <button
          type="button"
          onClick={() => void handleClick()}
          className="px-3 py-2 text-xs font-semibold text-amber-200 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/50 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-amber-400" />
          <span>Instalar app</span>
        </button>
      )}

      {guideMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setGuideMode(null)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-white/[0.1] bg-[#15181E] p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <img
                  src="/assets/aistudio/file_00000000bb7482109477775880dce89e_035027b1.png"
                  alt="Sound Factory"
                  className="w-9 h-9 rounded-lg object-cover shrink-0 border border-white/10"
                />
                <h3 className="font-display text-base font-semibold text-white">
                  {guideMode === "ios"
                    ? "Instalar Sound Factory en iOS"
                    : "Instalar Sound Factory"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setGuideMode(null)}
                aria-label="Cerrar"
                className="p-1 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {guideMode === "iframe" && (
              <div className="space-y-3 text-xs text-neutral-300 leading-relaxed">
                <p>
                  El navegador bloquea la instalación desde esta vista previa
                  integrada. Pulsa el botón de abajo para abrir{" "}
                  <strong className="text-white">Sound Factory</strong> en una
                  pestaña nueva y luego pulsa{" "}
                  <strong className="text-amber-300">Instalar app</strong> arriba
                  a la derecha.
                </p>
                <p className="text-neutral-400">
                  Cuando haya futuras modificaciones, la aplicación instalada se
                  actualizará sola sobre la existente, sin desinstalar ni
                  perder tus bancos SoundFont.
                </p>
                <a
                  href={typeof window !== "undefined" ? window.location.href : "/"}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setGuideMode(null)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2.5 text-xs font-semibold text-[#0D0F12] hover:bg-amber-400 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Abrir en pestaña nueva para instalar
                </a>
              </div>
            )}

            {guideMode === "ios" && (
              <div className="space-y-3 text-xs text-neutral-300 leading-relaxed">
                <ol className="list-decimal list-inside space-y-1.5">
                  <li>
                    Pulsa el botón <strong className="text-white">Compartir</strong> en la barra de Safari.
                  </li>
                  <li>
                    Desliza y selecciona <strong className="text-white">Añadir a pantalla de inicio</strong>.
                  </li>
                </ol>
                <p className="text-neutral-400">
                  Las próximas modificaciones de Sound Factory se actualizarán solas al abrirla, sin desinstalar nada.
                </p>
              </div>
            )}

            {guideMode === "manual" && (
              <div className="space-y-3 text-xs text-neutral-300 leading-relaxed">
                <p>
                  Puedes instalar <strong className="text-white">Sound Factory</strong> directamente desde tu navegador:
                </p>
                <ol className="list-decimal list-inside space-y-1.5">
                  <li>
                    En Chrome o Edge (PC o Android), abre el menú <strong className="text-white">⋮</strong> o pulsa el icono de instalar en la barra de direcciones.
                  </li>
                  <li>
                    Elige <strong className="text-white">Instalar Sound Factory</strong> (o <strong className="text-white">Añadir a pantalla de inicio</strong>).
                  </li>
                </ol>
                <p className="text-neutral-400">
                  Si ya la tienes instalada y ejecutas una nueva versión, actualizará la existente sin desinstalar ni borrar tus sonidos guardados.
                </p>
              </div>
            )}

            {onDownloadProjectZip && (
              <button
                type="button"
                onClick={() => {
                  setGuideMode(null);
                  onDownloadProjectZip();
                }}
                className="w-full rounded-md border border-amber-500/35 bg-amber-500/10 py-2.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileArchive className="w-3.5 h-3.5 text-amber-400" />
                Descargar ZIP del proyecto para crear APK en GitHub
              </button>
            )}

            <button
              type="button"
              onClick={() => setGuideMode(null)}
              className="w-full rounded-md border border-white/[0.1] bg-white/[0.05] py-2 text-xs font-medium text-neutral-200 hover:bg-white/[0.1] transition-colors cursor-pointer"
            >
              Entendido
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-md border border-amber-500/40 bg-[#15181E] px-3 py-1.5 text-xs font-medium text-amber-200 shadow-lg">
      <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
      Sin conexión — motor de audio y SoundFonts locales activos
    </div>
  );
};
