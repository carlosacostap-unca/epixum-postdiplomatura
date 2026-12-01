import PocketBase from 'pocketbase';
import { beforeEach, expect, it, vi } from 'vitest';
import { getDeliveries, getUserDelivery } from './data';

const mocks = vi.hoisted(() => ({
  user: { id: 'teacher', role: 'estudiante' },
  collection: vi.fn(),
  service: vi.fn(),
}));
vi.mock('./pocketbase-server', () => ({
  createServerClient: async () => ({ authStore: { record: mocks.user }, collection: mocks.collection, filter: new PocketBase('https://example.invalid').filter }),
}));
vi.mock('./pocketbase-service', () => ({ createServiceClient: mocks.service }));

const delivery = { id: 'd1', assignment: 'tp', status: 'draft', submissionVersion: 2, grade: 0, feedback: '' };

beforeEach(() => {
  mocks.user = { id: 'teacher', role: 'estudiante' };
  mocks.collection.mockReset().mockImplementation(name => ({
    getOne: async () => ({ id: 'tp', expand: { course: { id: 'course', teachers: ['teacher'] } } }),
    getFullList: async () => name === 'deliveries' ? [delivery] : [{ delivery: delivery.id, automaticDraft: { version: 2, grade: 7, feedback: 'Propuesta privada', verdict: 'Aprobado' } }],
  }));
  mocks.service.mockReset().mockResolvedValue({ collection: () => ({ getFullList: async () => [] }) });
});

it('carga el borrador de IA únicamente en la revisión del docente asignado', async () => {
  await expect(getDeliveries('tp')).resolves.toEqual([expect.objectContaining({ feedback: 'Propuesta privada', grade: 7 })]);
  mocks.user = { id: 'student', role: 'estudiante' };
  mocks.service.mockClear();
  await expect(getDeliveries('tp')).resolves.toEqual([delivery]);
  expect(mocks.service).not.toHaveBeenCalled();
});

it('recupera la edición manual del borrador en lugar de la primera sugerencia', async () => {
  mocks.service.mockResolvedValue({ collection: () => ({ getFullList: async () => [
    { id: delivery.id, aiEvaluationDraft: { version: 2, grade: null, feedback: '', verdict: '' } },
  ] }) });
  await expect(getDeliveries('tp')).resolves.toEqual([expect.objectContaining({ grade: undefined, feedback: '', verdict: undefined })]);
});

it('omite el borrador en la respuesta estudiantil y distingue cero de una evaluación sin nota', async () => {
  const find = vi.fn().mockResolvedValueOnce({ ...delivery, feedback: 'Borrador heredado' })
    .mockResolvedValueOnce({ ...delivery, status: 'published', evaluationWithoutGrade: true })
    .mockResolvedValueOnce({ ...delivery, status: 'published', evaluationWithoutGrade: false });
  mocks.collection.mockReturnValue({ getFirstListItem: find });
  await expect(getUserDelivery('tp', 'student')).resolves.toMatchObject({ feedback: undefined, grade: undefined });
  await expect(getUserDelivery('tp', 'student')).resolves.toMatchObject({ grade: undefined });
  await expect(getUserDelivery('tp', 'student')).resolves.toMatchObject({ grade: 0 });
});
