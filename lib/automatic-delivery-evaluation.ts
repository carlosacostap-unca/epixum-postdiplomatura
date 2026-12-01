import 'server-only';

import type PocketBase from 'pocketbase';
import type { AIVerdict, Delivery } from '@/types';

interface AutomaticEvaluation {
  attemptId: string;
  version: number;
  configVersion: number;
  status: 'draft' | 'published';
  feedback: string;
  grade: number | null;
  verdict: AIVerdict;
}

export async function saveAutomaticDeliveryEvaluation(pb: PocketBase, delivery: Delivery, evaluation: AutomaticEvaluation) {
  const worker = await pb.collection('ai_evaluation_workers').impersonate('aievalworker001', 60);
  const batch = worker.createBatch();
  const { attemptId, version, configVersion, status, feedback, grade, verdict } = evaluation;
  const now = new Date().toISOString();
  const published = status === 'published';
  batch.collection('deliveries').update(delivery.id, {
    repositoryUrl: delivery.repositoryUrl,
    submissionVersion: version,
    status,
    ...(published ? { feedback, grade, verdict, evaluationWithoutGrade: grade === null, evaluatedVersion: version, evaluatedAt: now } : {}),
  }, { query: { expectedConfig: configVersion } });
  batch.collection('ai_preevaluations').update(attemptId, {
    adoptedAt: now, adoptedAs: status, adoptedBy: '', errorMessage: '', errorCategory: '',
    ...(!published ? { automaticDraft: { version, feedback, grade, verdict } } : {}),
  }, { query: { expectedDelivery: delivery.id, expectedConfig: configVersion } });
  try {
    await batch.send();
  } catch (error) {
    const requests = (error as { response?: { data?: { requests?: Record<string, { response?: { status?: number } }> } } }).response?.data?.requests;
    if (!requests || !Object.values(requests).some(request => request.response?.status === 404)) throw error;
    // A teacher, a new submission, or a rubric edit can supersede the attempt while it runs.
    // Confirm the actual record change so schema and permission failures remain visible.
    const [current, attempt] = await Promise.all([
      pb.collection('deliveries').getOne<Delivery>(delivery.id),
      pb.collection('ai_preevaluations').getOne(attemptId),
    ]);
    if (current.status === 'draft' || current.status === 'published' ||
      (current.submissionVersion || 1) !== version || current.repositoryUrl !== delivery.repositoryUrl || attempt.adoptedAs) return;
    const configRecord = await pb.collection('assignment_ai_configs').getFirstListItem(pb.filter('assignment = {:id}', { id: delivery.assignment }), { expand: 'assignment.course' });
    const mode = configRecord.automationMode || (configRecord.autoPublish ? 'publish' : 'review');
    if (!configRecord.active || configRecord.expand?.assignment?.expand?.course?.aiPreevaluationEnabled === false ||
      configRecord.version !== configVersion || mode !== (published ? 'publish' : 'draft')) return;
    throw error;
  }
}
