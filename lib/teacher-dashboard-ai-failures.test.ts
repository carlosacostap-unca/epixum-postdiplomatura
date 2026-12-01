import PocketBase from 'pocketbase';
import { expect, it, vi } from 'vitest';
import { getTeacherDashboardData } from './data';

const { collection } = vi.hoisted(() => ({ collection: vi.fn() }));

vi.mock('./pocketbase-server', () => ({
  createServerClient: async () => ({ collection, filter: new PocketBase('https://example.invalid').filter }),
}));

it('avisa solo fallos automáticos vigentes de las entregas pendientes de los cursos asignados', async () => {
  const failed = { id: 'delivery-a', assignment: 'tp-a', repositoryUrl: '[]', submissionVersion: 2, status: 'pending' };
  const recovered = { ...failed, id: 'delivery-b', submissionVersion: 3 };
  const closed = { ...failed, id: 'delivery-c', status: 'published' };
  const getList = vi.fn().mockResolvedValueOnce({
    items: [failed, failed, recovered, closed].map(delivery => ({ expand: { delivery } })), totalPages: 1,
  }).mockResolvedValueOnce({ items: [{ errorMessage: 'El informe no se pudo leer.' }] })
    .mockResolvedValueOnce({ items: [{ errorMessage: '' }] });
  collection.mockImplementation(name => ({
    getFullList: async () => name === 'courses' ? [{ id: 'course-a' }] : [],
    getList: name === 'ai_preevaluations' ? getList : async () => ({ items: [], totalItems: 0 }),
  }));

  const dashboard = await getTeacherDashboardData('teacher-a');

  expect(dashboard.aiFailures).toEqual([{ delivery: failed, message: 'El informe no se pudo leer.' }]);
  expect(getList).toHaveBeenCalledTimes(3);
  expect(getList.mock.calls[0][2].filter).toContain("course = 'course-a'");
  expect(getList.mock.calls[0][2].filter).toContain('requestedBy = ""');
  expect(getList.mock.calls[1][2].filter).toContain('submissionVersion = 2');
  expect(getList.mock.calls[2][2].filter).toContain("delivery = 'delivery-b'");
});
