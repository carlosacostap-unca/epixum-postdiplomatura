import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveClassStages } from './actions-class-stages';

const mocks = vi.hoisted(() => ({
  course: vi.fn(), lesson: vi.fn(), options: vi.fn(), current: vi.fn(), create: vi.fn(), update: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('./class-stages-data', () => ({ readClassStages: mocks.current, teachingStageOptions: mocks.options }));
vi.mock('./pocketbase-server', () => ({ createServerClient: async () => ({
  authStore: { isValid: true, record: { id: 'docente', role: 'docente' } },
  collection: (name: string) => ({
    getOne: name === 'courses' ? mocks.course : mocks.lesson,
    create: mocks.create, update: mocks.update,
  }),
}) }));

describe('configurar etapas de clase', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.course.mockResolvedValue({ id: 'curso', teachers: ['docente'], organizationMode: 'modulos_clases' });
    mocks.lesson.mockResolvedValue({ course: 'curso' });
    mocks.options.mockResolvedValue({ quizzes: [{ id: 'quiz' }], assignments: [{ id: 'tp' }] });
  });
  it.each([
    ['semanal', true, ['docente']], ['semanal', false, ['docente']],
    ['tradicional', false, ['docente']], ['modulos_clases', false, ['otra persona']],
  ] as const)('rechaza escrituras fuera del alcance autorizado (%s, %s, %s)', async (organizationMode, sprintsEnabled, teachers) => {
    mocks.course.mockResolvedValue({ id: 'curso', teachers, organizationMode, sprintsEnabled });
    expect(await saveClassStages('curso', 'clase', new FormData())).toHaveProperty('error');
    expect(mocks.lesson).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('rechaza actividades ajenas y enlaces inválidos antes de escribir', async () => {
    for (const [key, value] of [['quiz', 'ajeno'], ['assignment', 'sin-ia'], ['meetingUrls', 'javascript:alert(1)']]) {
      const form = new FormData();
      form.set(key, value);
      expect(await saveClassStages('curso', 'clase', form)).toHaveProperty('error');
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('guarda las relaciones y permite retirar una actividad', async () => {
    const form = new FormData();
    form.set('meetingUrls', ' https://example.org/sala\nhttps://example.org/sala');
    form.set('quiz', 'quiz');
    form.set('assignment', 'tp');
    expect(await saveClassStages('curso', 'clase', form)).toEqual({ success: true });
    expect(mocks.create).toHaveBeenCalledWith({ lesson: 'clase', quiz: 'quiz', assignment: 'tp', meetingUrls: 'https://example.org/sala' });
    mocks.current.mockResolvedValue({ id: 'etapas', quiz: 'quiz', assignment: 'tp' });
    form.delete('assignment');
    expect(await saveClassStages('curso', 'clase', form)).toEqual({ success: true });
    expect(mocks.update).toHaveBeenCalledWith('etapas', expect.objectContaining({ assignment: '' }));
  });
});
