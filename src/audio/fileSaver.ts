export interface SaveFileTypeOption {
  description: string;
  accept: Record<string, string[]>;
}

interface WritableStreamLike {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLike {
  createWritable: () => Promise<WritableStreamLike>;
}

interface DirectoryHandleLike {
  name: string;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<FileHandleLike>;
  queryPermission?: (opts?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (opts?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
}

interface PickerWindow extends Window {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    types?: SaveFileTypeOption[];
  }) => Promise<FileHandleLike>;
  showDirectoryPicker?: (opts?: {
    mode?: "read" | "readwrite";
  }) => Promise<DirectoryHandleLike>;
}

export interface SaveOutcome {
  status: "saved" | "cancelled";
  method: "directory" | "picker" | "share" | "download";
  directoryName?: string;
  iframeBlocked?: boolean;
  mobileFolderUnsupported?: boolean;
  shareFile?: File;
}

export interface PreparedSaveTarget {
  cancelled?: boolean;
  iframeBlocked?: boolean;
  method: "directory" | "picker" | "download";
  commit: (blob: Blob) => Promise<SaveOutcome>;
}

let activeExportDirectory: DirectoryHandleLike | null = null;

export function isRunningInsideIframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getSelectedExportFolderName(): string | null {
  return activeExportDirectory?.name ?? null;
}

export function clearSelectedExportFolder(): void {
  activeExportDirectory = null;
}

export function supportsCustomFolderSelection(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as PickerWindow;
  return (
    typeof win.showSaveFilePicker === "function" ||
    typeof win.showDirectoryPicker === "function"
  );
}

export async function pickDefaultExportFolder(): Promise<{
  ok: boolean;
  folderName?: string;
  cancelled?: boolean;
  iframeBlocked?: boolean;
  unsupported?: boolean;
}> {
  const win = window as PickerWindow;
  if (typeof win.showDirectoryPicker !== "function") {
    return { ok: false, unsupported: true };
  }
  try {
    const dir = await win.showDirectoryPicker({ mode: "readwrite" });
    activeExportDirectory = dir;
    return { ok: true, folderName: dir.name };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, cancelled: true };
    }
    if (err instanceof DOMException && err.name === "SecurityError") {
      return { ok: false, iframeBlocked: true };
    }
    return { ok: false, iframeBlocked: isRunningInsideIframe() };
  }
}

export function triggerAnchorDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function shareFileToLocation(file: File): Promise<{
  ok: boolean;
  cancelled?: boolean;
  iframeBlocked?: boolean;
}> {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
    return { ok: false };
  }
  try {
    await navigator.share({
      files: [file],
      title: file.name,
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, cancelled: true };
    }
    if (
      err instanceof DOMException &&
      (err.name === "NotAllowedError" || err.name === "SecurityError")
    ) {
      return { ok: false, iframeBlocked: isRunningInsideIframe() };
    }
    return { ok: false };
  }
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    Filesystem?: {
      writeFile: (opts: {
        path: string;
        data: string;
        directory?: string;
        recursive?: boolean;
      }) => Promise<{ uri: string }>;
    };
    Share?: {
      share: (opts: {
        title?: string;
        url?: string;
        dialogTitle?: string;
      }) => Promise<unknown>;
    };
  };
}

function getCapacitorNative(): CapacitorGlobal | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (cap?.isNativePlatform?.() && cap.Plugins?.Filesystem) {
    return cap;
  }
  return null;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function prepareSaveTarget(
  suggestedName: string,
  types: SaveFileTypeOption[],
  mimeType: string
): Promise<PreparedSaveTarget> {
  const win = window as PickerWindow;
  let iframeBlocked = isRunningInsideIframe();

  // -1. Native Android APK (Capacitor): write via Filesystem plugin and share/save to any folder
  const cap = getCapacitorNative();
  if (cap?.Plugins?.Filesystem) {
    return {
      method: "download",
      commit: async (blob: Blob) => {
        const base64 = await blobToBase64(blob);
        const fs = cap.Plugins!.Filesystem!;
        try {
          const written = await fs.writeFile({
            path: suggestedName,
            data: base64,
            directory: "CACHE",
            recursive: true,
          });
          if (cap.Plugins?.Share) {
            await cap.Plugins.Share.share({
              title: suggestedName,
              url: written.uri,
              dialogTitle: `Guardar ${suggestedName}`,
            });
            return { status: "saved", method: "share" };
          }
        } catch {
          // Fall back to Documents directory inside Android
        }
        try {
          await fs.writeFile({
            path: `SoundFactory/${suggestedName}`,
            data: base64,
            directory: "DOCUMENTS",
            recursive: true,
          });
          return {
            status: "saved",
            method: "directory",
            directoryName: "Documentos/SoundFactory",
          };
        } catch {
          triggerAnchorDownload(blob, suggestedName);
          return { status: "saved", method: "download" };
        }
      },
    };
  }

  // 0. If user selected a default export folder via showDirectoryPicker, write directly there
  if (activeExportDirectory) {
    try {
      if (activeExportDirectory.queryPermission) {
        const perm = await activeExportDirectory.queryPermission({ mode: "readwrite" });
        if (perm !== "granted" && activeExportDirectory.requestPermission) {
          await activeExportDirectory.requestPermission({ mode: "readwrite" });
        }
      }
      const handle = await activeExportDirectory.getFileHandle(suggestedName, { create: true });
      const dirName = activeExportDirectory.name;
      return {
        method: "directory",
        commit: async (blob: Blob) => {
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return {
            status: "saved",
            method: "directory",
            directoryName: dirName,
          };
        },
      };
    } catch {
      activeExportDirectory = null;
    }
  }

  // 1. Desktop Chrome/Edge native "Save As" picker (lets user pick any exact folder)
  if (typeof win.showSaveFilePicker === "function") {
    try {
      const handle = await win.showSaveFilePicker({
        suggestedName,
        types,
      });
      return {
        method: "picker",
        commit: async (blob: Blob) => {
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return {
            status: "saved",
            method: "picker",
          };
        },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return {
          cancelled: true,
          method: "picker",
          commit: async () => ({ status: "cancelled", method: "picker" }),
        };
      }
      if (err instanceof DOMException && err.name === "SecurityError") {
        iframeBlocked = true;
      }
    }
  }

  // 2. Android/Mobile or iframe fallback: try OS Share Sheet (Files / Drive / File Manager), then download
  return {
    method: "download",
    iframeBlocked,
    commit: async (blob: Blob) => {
      const file = new File([blob], suggestedName, { type: mimeType });
      const canUseShareApi =
        typeof navigator !== "undefined" && typeof navigator.share === "function";

      if (canUseShareApi && typeof win.showSaveFilePicker !== "function") {
        const shared = await shareFileToLocation(file);
        if (shared.ok) {
          return { status: "saved", method: "share" };
        }
        if (shared.cancelled) {
          return { status: "cancelled", method: "share" };
        }
        if (shared.iframeBlocked) {
          iframeBlocked = true;
        }
      }

      triggerAnchorDownload(blob, suggestedName);
      return {
        status: "saved",
        method: "download",
        iframeBlocked,
        mobileFolderUnsupported: typeof win.showSaveFilePicker !== "function",
        shareFile: canUseShareApi ? file : undefined,
      };
    },
  };
}
