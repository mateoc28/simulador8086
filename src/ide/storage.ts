import JSZip from 'jszip';
import { SerializedVfs } from '../core';
import { COM_HELLO_WORLD_TEMPLATE, ProjectTemplate } from './templates';
import { AsmFile, AsmProject, DisplayFormatPrefs } from './types';

const STORAGE_KEY = 'simulador8086_workspace_v3';
const THEME_KEY = 'simulador8086_theme_v2';
const VFS_STORAGE_KEY = 'simulador8086_vfs_v1';
const LAYOUT_STORAGE_KEY = 'simulador8086_layout_v1';
const DISPLAY_PREFS_KEY = 'simulador8086_display_prefs_v1';

export const DEFAULT_DISPLAY_PREFS: DisplayFormatPrefs = {
  hex: true,
  dec: true,
  bin: false,
  ascii: true,
};

export interface WorkspaceSnapshot {
  projects: AsmProject[];
  activeProjectId: string | null;
}

export interface IdeLayoutSizes {
  explorerWidth: number;
  inspectorWidth: number;
  bottomDockHeight: number;
  registersHeight: number;
}

export const DEFAULT_LAYOUT_SIZES: IdeLayoutSizes = {
  explorerWidth: 240,
  inspectorWidth: 460,
  bottomDockHeight: 280,
  registersHeight: 360,
};

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

export function createProjectFromTemplate(template: ProjectTemplate, customName?: string): AsmProject {
  const now = Date.now();
  const files: AsmFile[] = template.files.map((f) => ({
    id: uid('file'),
    name: f.name,
    content: f.content,
    breakpoints: [],
  }));
  return {
    id: uid('proj'),
    name: (customName ?? template.defaultProjectName).trim() || template.defaultProjectName,
    templateId: template.id,
    createdAt: now,
    updatedAt: now,
    activeFileId: files[0].id,
    openFileIds: [files[0].id],
    files,
  };
}

export function createDefaultComHelloWorldProject(customName?: string): AsmProject {
  return createProjectFromTemplate(COM_HELLO_WORLD_TEMPLATE, customName);
}

export function loadWorkspaceFromStorage(): WorkspaceSnapshot {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WorkspaceSnapshot;
      if (Array.isArray(parsed.projects)) {
        const activeId =
          parsed.activeProjectId && parsed.projects.some((p) => p.id === parsed.activeProjectId)
            ? parsed.activeProjectId
            : parsed.projects[0]?.id ?? null;
        return {
          projects: parsed.projects,
          activeProjectId: activeId,
        };
      }
    }
  } catch {
    // Fallback to clean empty workspace if storage is unavailable or corrupted
  }

  return {
    projects: [],
    activeProjectId: null,
  };
}

export function saveWorkspaceToStorage(snapshot: WorkspaceSnapshot): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadVfsFromStorage(): SerializedVfs | null {
  try {
    const raw = localStorage.getItem(VFS_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as SerializedVfs;
    }
  } catch {
    // Ignore
  }
  return null;
}

export function saveVfsToStorage(vfs: SerializedVfs): void {
  try {
    localStorage.setItem(VFS_STORAGE_KEY, JSON.stringify(vfs));
  } catch {
    // Ignore
  }
}

export function loadLayoutFromStorage(): IdeLayoutSizes {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<IdeLayoutSizes>;
      return {
        explorerWidth: clamp(parsed.explorerWidth ?? DEFAULT_LAYOUT_SIZES.explorerWidth, 180, 440),
        inspectorWidth: clamp(parsed.inspectorWidth ?? DEFAULT_LAYOUT_SIZES.inspectorWidth, 320, 760),
        bottomDockHeight: clamp(parsed.bottomDockHeight ?? DEFAULT_LAYOUT_SIZES.bottomDockHeight, 160, 620),
        registersHeight: clamp(parsed.registersHeight ?? DEFAULT_LAYOUT_SIZES.registersHeight, 180, 620),
      };
    }
  } catch {
    // Ignore
  }
  return { ...DEFAULT_LAYOUT_SIZES };
}

export function saveLayoutToStorage(layout: IdeLayoutSizes): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore
  }
}

export function loadDisplayPrefsFromStorage(): DisplayFormatPrefs {
  try {
    const raw = localStorage.getItem(DISPLAY_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DisplayFormatPrefs>;
      const hex = parsed.hex ?? DEFAULT_DISPLAY_PREFS.hex;
      const dec = parsed.dec ?? DEFAULT_DISPLAY_PREFS.dec;
      const bin = parsed.bin ?? DEFAULT_DISPLAY_PREFS.bin;
      const ascii = parsed.ascii ?? DEFAULT_DISPLAY_PREFS.ascii;
      if (!hex && !dec && !bin) {
        return { ...DEFAULT_DISPLAY_PREFS };
      }
      return { hex, dec, bin, ascii };
    }
  } catch {
    // Ignore
  }
  return { ...DEFAULT_DISPLAY_PREFS };
}

export function saveDisplayPrefsToStorage(prefs: DisplayFormatPrefs): void {
  try {
    localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function loadThemePreference(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore
  }
  return 'light';
}

export function saveThemePreference(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore
  }
}

export function downloadAsmFile(filename: string, content: string): void {
  const cleanName = /\.(com|asm)$/i.test(filename) ? filename : `${filename}.com`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = cleanName;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadBinaryFile(filename: string, data: Uint8Array): void {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  const blob = new Blob([copy], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadProjectZip(project: AsmProject): Promise<void> {
  const zip = new JSZip();
  const folder = zip.folder(project.name) ?? zip;
  for (const file of project.files) {
    folder.file(file.name, file.content);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${project.name}.zip`;
  a.click();
  URL.revokeObjectURL(url);
}
