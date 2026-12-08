import type { Course } from '@/types';
import { safeResourceUrl } from './course-game/board';

export function usesClassStages(course: Pick<Course, 'organizationMode'>) {
  return course.organizationMode === 'modulos_clases';
}

export interface ClassStages {
  id: string;
  lesson: string;
  quiz: string;
  assignment: string;
  meetingUrls: string;
}

export interface StageActivity { id: string; title: string }

export function parseMeetingUrls(text: string) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const urls = lines.map(safeResourceUrl);
  if (urls.some(url => !url)) throw new Error('Ingresá un enlace HTTP o HTTPS válido por línea.');
  return [...new Set(urls as string[])];
}
