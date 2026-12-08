import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ModularClassStages } from './ModularClassStages';
import { ClassStageEditor } from './ClassStageEditor';
import { saveClassStages } from '@/lib/actions-class-stages';
import type { Class, Course } from '@/types';

const mocks = vi.hoisted(() => ({ client: vi.fn(), stages: vi.fn(), activities: vi.fn() }));
vi.mock('@/lib/pocketbase-server', () => ({ createServerClient: mocks.client }));
vi.mock('@/lib/class-stages-data', () => ({ readClassStages: mocks.stages, studentStageActivities: mocks.activities }));
vi.mock('@/lib/actions-class-stages', () => ({ saveClassStages: vi.fn() }));
vi.mock('@/components/preparation/PracticeRunner', () => ({ BeginPracticeButton: ({ quizId }: { quizId: string }) => <button>{quizId}</button> }));
const base = { id: 'course1', title: 'Curso', description: '', created: '', updated: '', collectionId: '', collectionName: '' };
const course: Course = { ...base, status: 'en curso', organizationMode: 'modulos_clases' };
const lesson: Class = { ...base, id: 'lesson1', course: course.id, date: '' };
const resources = <span>Apunte y video</span>;
beforeEach(() => vi.clearAllMocks());

it.each([
  { organizationMode: 'semanal', sprintsEnabled: true },
  { organizationMode: 'semanal', sprintsEnabled: false },
  { organizationMode: 'tradicional' },
  {},
] as Partial<Course>[])('omite las etapas y sus consultas para las otras modalidades %o', async mode => {
  for (const teacher of [true, false]) {
    expect(await ModularClassStages({ course: { ...course, organizationMode: undefined, ...mode }, lesson, resources, teacher })).toBeNull();
  }
  expect(mocks.client).not.toHaveBeenCalled();
});

it('muestra los recursos, el cuestionario, los enlaces válidos y el TP de la clase modular', async () => {
  mocks.stages.mockResolvedValue({ meetingUrls: 'https://meet.example/room\njavascript:alert(1)' });
  mocks.activities.mockResolvedValue({ quiz: { id: 'quiz1', title: 'Teoría' }, assignment: { id: 'tp1', title: 'Trabajo' } });
  render(await ModularClassStages({ course, lesson, resources }));
  expect(screen.getByRole('heading', { name: 'Antes del encuentro' })).toBeVisible();
  expect(screen.getByText('Apunte y video')).toBeVisible();
  expect(screen.getByRole('button', { name: 'quiz1' })).toBeVisible();
  expect(screen.getAllByRole('link', { name: /Ingresar al encuentro/ })).toHaveLength(1);
  expect(screen.getByRole('link', { name: /entregar trabajo/ })).toHaveAttribute('href', '/estudiantes/cursos/course1/tps/tp1');
});

it('guarda los controles de las tres secciones en el formulario docente', async () => {
  vi.mocked(saveClassStages).mockResolvedValue({ success: true });
  render(<ClassStageEditor courseId={course.id} lessonId={lesson.id} stages={null} quizzes={[{ id: 'q1', title: 'Teoría' }]}
    assignments={[{ id: 'a1', title: 'TP' }]} preparationEnabled aiEnabled resources={resources} />);
  fireEvent.change(screen.getByLabelText('Cuestionario de teoría'), { target: { value: 'q1' } });
  fireEvent.change(screen.getByLabelText('Enlaces para ingresar'), { target: { value: 'https://meet.example/room' } });
  fireEvent.change(screen.getByLabelText('Trabajo con evaluación por IA'), { target: { value: 'a1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar etapas' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Etapas guardadas.'));
  expect(Object.fromEntries(vi.mocked(saveClassStages).mock.calls[0][2])).toEqual({
    quiz: 'q1', meetingUrls: 'https://meet.example/room', assignment: 'a1',
  });
});
