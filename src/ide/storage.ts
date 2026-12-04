import JSZip from 'jszip';
import { createSampleWorkspaceProjects, PROJECT_TEMPLATES, ProjectTemplate } from './templates';
import { AsmFile, AsmProject } from './types';

const STORAGE_KEY = 'simulador8086_workspace_v2';
const THEME_KEY = 'simulador8086_theme_v2';

export interface WorkspaceSnapshot {
  projects: AsmProject[];
  activeProjectId: string;
}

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

export function loadWorkspaceFromStorage(): WorkspaceSnapshot {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WorkspaceSnapshot;
      if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Fallback to defaults if storage is unavailable or corrupted
  }

  const defaults = createSampleWorkspaceProjects().map((item) => {
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === item.templateId) ?? PROJECT_TEMPLATES[0];
    return createProjectFromTemplate(tpl, item.name);
  });

  return {
    projects: defaults,
    activeProjectId: defaults[0].id,
  };
}

export function saveWorkspaceToStorage(snapshot: WorkspaceSnapshot): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors cleanly
  }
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
  const cleanName = filename.toLowerCase().endsWith('.asm') ? filename : `${filename}.asm`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = cleanName;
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
