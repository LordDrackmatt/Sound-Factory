import React from "react";
import { FileArchive } from "lucide-react";
import { PWAInstallButton } from "./PWAInstallButton";
import { usePWAInstall } from "../hooks/usePWAInstall";

export type StudioTab = "design" | "dsp" | "soundfont";

interface TopBarProps {
  activeTab: StudioTab;
  bankCount: number;
  isExportingZip?: boolean;
  onSelectTab: (tab: StudioTab) => void;
  onQuickExportSf2: () => void;
  onDownloadProjectZip: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  bankCount,
  isExportingZip = false,
  onSelectTab,
  onQuickExportSf2,
  onDownloadProjectZip,
}) => {
  const { isNativeApp, isInstalled } = usePWAInstall();
  const hideInstallerControls = isNativeApp || isInstalled;

  const navItems: Array<{ id: StudioTab; label: string }> = [
    { id: "design", label: "Diseño de sonido" },
    { id: "dsp", label: "Mezcla y efectos (DSP)" },
    { id: "soundfont", label: "Banco SoundFont" },
  ];

  return (
    <header className="lg:sticky lg:top-0 z-30 border-b border-white/[0.08] bg-[#0D0F12]/95 backdrop-blur-md pt-[env(safe-area-inset-top,0px)]">
      <div className="mx-auto flex flex-wrap max-w-[1440px] items-center justify-between gap-2.5 sm:gap-4 px-3 sm:px-6 py-2 sm:py-3">
        <button
          type="button"
          onClick={() => onSelectTab("design")}
          className="flex items-center gap-2 font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-500"
        >
          <img
            src="/assets/aistudio/file_00000000bb7482109477775880dce89e_035027b1.png"
            alt="Sound Factory"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg object-cover shrink-0 border border-white/10"
          />
          <span>Sound Factory</span>
        </button>

        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer pb-0.5 ${
                  isActive
                    ? "text-white border-b-2 border-amber-500"
                    : "text-neutral-400 hover:text-white border-b-2 border-transparent"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex flex-wrap items-center gap-2 shrink-0 ml-auto lg:ml-0">
          {!hideInstallerControls && (
            <button
              type="button"
              onClick={onDownloadProjectZip}
              disabled={isExportingZip}
              title="Descargar proyecto completo en ZIP para subir a GitHub y compilar la APK"
              className="px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-neutral-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.12] rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
            >
              <FileArchive className="w-3.5 h-3.5 text-amber-400" />
              <span>{isExportingZip ? "Preparando ZIP..." : "ZIP GitHub/APK"}</span>
            </button>
          )}
          {!hideInstallerControls && (
            <PWAInstallButton onDownloadProjectZip={onDownloadProjectZip} />
          )}
          <button
            type="button"
            onClick={onQuickExportSf2}
            disabled={bankCount === 0}
            className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs font-semibold text-[#0D0F12] bg-amber-500 rounded-md hover:bg-amber-400 disabled:bg-white/10 disabled:text-neutral-500 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            Exportar .SF2 ({bankCount})
          </button>
        </div>
      </div>
    </header>
  );
};
