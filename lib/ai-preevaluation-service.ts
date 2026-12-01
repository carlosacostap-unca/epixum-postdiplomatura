import 'server-only';

import type PocketBase from 'pocketbase';
import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { ZodError } from 'zod';
import { createServerClient } from './pocketbase-server';
import { createServiceClient } from './pocketbase-service';
import { isAdmin } from './course-roles';
import { teacherCanManageCourse } from './teacher-scope';
import { assignmentAIAutomationMode, assignmentAIGradeScale } from './assignment-ai-config';
import { assignmentAIConfigInputSchema, createAIPreevaluationResultSchema, validateAIResultForConfig } from './ai-preevaluation-schema';
import { AI_PREEVALUATION_INSTRUCTIONS, buildAIPreevaluationInput } from './ai-preevaluation-prompt';
import { downloadGithubZipball, GithubRepositoryError, prepareRepositoryEvidence, resolvePublicGithubRepository } from './github-repository';
import { parseGithubRepositoryUrl } from './github-url';
import { isDocumentSubmission } from './document-submission';
import { DocumentEvidenceError, prepareDocumentEvidence, submissionReferenceHash } from './document-preevaluation';
import { normalizeDeliveryWorkflow } from './delivery-workflow';
import { buildAIPreevaluationFeedback } from './ai-preevaluation-report';
import { currentPreevaluationFilter } from './ai-preevaluation-attempts';
import type { ResponseInputFile } from 'openai/resources/responses/responses';
import {
  isGithubDeliverySubmission,
  parseDeliverySubmission,
  serializeDeliveryUrl,
  type AIPreevaluationAttempt,
  type AIPreevaluationErrorCategory,
  type AIPreevaluationResult,
  type AIEvaluationCriterion,
  type Assignment,
  type AssignmentAIConfig,
  type Course,
  type Delivery,
  type RepositoryCoverage,
} from '@/types';

const MODEL = 'gpt-5.6-luna';
const STALE_PROCESSING_MS = 10 * 60 * 1_000;

export interface AIPreevaluationDTO {
  id: string;
  status: 'processing' | 'completed' | 'failed';
  commitSha: string;
  sourceType?: 'github' | 'documents';
  sourceDigest?: string;
  submissionReferenceHash?: string;
  submissionVersion?: number;
  captureSource: 'student-submission' | 'student-update' | 'legacy-first-evaluation';
  model: string;
  configVersion: number;
  coverage?: RepositoryCoverage;
  result?: AIPreevaluationResult;
  rubric?: AIEvaluationCriterion[];
  studentFeedbackMode?: AssignmentAIConfig['studentFeedbackMode'];
  autoPublish?: boolean;
  automationMode?: AssignmentAIConfig['automationMode'];
  errorCategory?: AIPreevaluationErrorCategory;
  errorMessage?: string;
  created: string;
  updated: string;
  adoptedAt?: string;
  adoptedAs?: 'draft' | 'published';
  publishedAutomatically?: boolean;
}

interface AuthorizedContext {
  user?: { id: string; role: string };
  delivery: Delivery;
  assignment: Assignment;
  course: Course;
}

function dto(record: Partial<AIPreevaluationAttempt>, captureSource: AIPreevaluationDTO['captureSource'] = 'student-submission'): AIPreevaluationDTO {
  return {
    id: String(record.id || ''), status: record.status || 'failed', commitSha: String(record.commitSha || ''), captureSource,
    submissionReferenceHash: record.submissionReferenceHash,
    sourceType: record.sourceType || 'github', sourceDigest: record.sourceDigest || undefined, submissionVersion: record.submissionVersion || undefined,
    model: String(record.model || MODEL), configVersion: Number(record.configVersion || 1), coverage: record.coverage,
    result: record.result, errorCategory: record.errorCategory, errorMessage: record.errorMessage,
    rubric: record.configSnapshot?.criteria?.map(({ id, title, description, weight }) => ({ id, title, description, weight })),
    studentFeedbackMode: record.configSnapshot?.studentFeedbackMode,
    autoPublish: record.configSnapshot?.autoPublish,
    automationMode: record.configSnapshot && assignmentAIAutomationMode(record.configSnapshot),
    created: String(record.created || ''), updated: String(record.updated || ''), adoptedAt: record.adoptedAt, adoptedAs: record.adoptedAs,
    publishedAutomatically: record.configSnapshot?.autoPublish === true && record.adoptedAs === 'published' && !record.adoptedBy,
  };
}

async function authorizeDelivery(deliveryId: string): Promise<AuthorizedContext> {
  if (!/^[a-z0-9]{15}$/i.test(deliveryId)) throw new Error('No autorizado');
  const pb = await createServerClient();
  const user = pb.authStore.model;
  if (!user) throw new Error('No autorizado');
  const context = await loadDelivery(pb, deliveryId);
  if (!teacherCanManageCourse(context.course, { id: user.id, role: user.role })) throw new Error('No autorizado');
  return { ...context, user: { id: user.id, role: user.role } };
}

async function loadDelivery(pb: PocketBase, deliveryId: string) {
  const delivery = await pb.collection('deliveries').getOne<Delivery>(deliveryId, { fields: 'id,assignment,status,repositoryUrl,submissionVersion,created,updated' });
  const assignment = await pb.collection('assignments').getOne<Assignment>(delivery.assignment, { fields: 'id,title,description,course' });
  if (!assignment.course) throw new Error('No autorizado');
  const course = await pb.collection('courses').getOne<Course>(assignment.course, { fields: 'id,teachers,aiPreevaluationEnabled' });
  return { delivery, assignment, course };
}

async function activeConfig(servicePb: Awaited<ReturnType<typeof createServiceClient>>, context: AuthorizedContext) {
  if (!context.course.aiPreevaluationEnabled) throw new Error('La preevaluación con IA está deshabilitada para este curso.');
  let record: AssignmentAIConfig;
  try {
    record = await servicePb.collection('assignment_ai_configs').getFirstListItem<AssignmentAIConfig>(servicePb.filter('assignment = {:assignmentId}', { assignmentId: context.assignment.id }));
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    throw new Error('Este trabajo práctico no tiene una configuración de IA activa.');
  }
  const parsed = assignmentAIConfigInputSchema.safeParse({
    autoPublish: record.autoPublish === true,
    automationMode: assignmentAIAutomationMode(record),
    active: record.active, criteria: record.criteria, requiredChecks: record.requiredChecks, allowedVerdicts: record.allowedVerdicts,
    gradeEnabled: record.gradeEnabled, ...assignmentAIGradeScale(record),
    messageGuidance: record.messageGuidance || '', additionalInstructions: record.additionalInstructions || '',
    studentFeedbackMode: record.studentFeedbackMode || undefined,
  });
  if (!parsed.success || !parsed.data.active) throw new Error('Este trabajo práctico no tiene una configuración de IA completa y activa.');
  return { parsed: parsed.data, version: Math.max(1, Number(record.version || 1)) };
}

async function capturedRepository(servicePb: Awaited<ReturnType<typeof createServiceClient>>, context: AuthorizedContext) {
  const submission = parseDeliverySubmission(context.delivery.repositoryUrl);
  if (submission.type !== 'url') throw new Error('La entrega no es un repositorio público de GitHub elegible.');
  if (isGithubDeliverySubmission(submission)) {
    const parsed = parseGithubRepositoryUrl(submission.url);
    if (!parsed || parsed.fullName.toLowerCase() !== submission.repositoryFullName.toLowerCase()) throw new Error('La captura GitHub de la entrega no es consistente.');
    return submission;
  }
  const parsed = parseGithubRepositoryUrl(submission.url);
  if (!parsed) throw new Error('La entrega no es la URL raíz de un repositorio público de GitHub.');
  const repository = await resolvePublicGithubRepository(parsed);
  const capturedAt = new Date().toISOString();
  const repositoryUrl = serializeDeliveryUrl(repository.canonicalUrl, {
    provider: 'github', repositoryFullName: repository.fullName, commitSha: repository.commitSha,
    commitCapturedAt: capturedAt, captureSource: 'legacy-first-evaluation',
  });
  const current = await servicePb.collection('deliveries').getOne<Delivery>(context.delivery.id, { fields: 'id,repositoryUrl,submissionVersion' });
  if (current.repositoryUrl !== context.delivery.repositoryUrl || normalizeDeliveryWorkflow(current).submissionVersion !== normalizeDeliveryWorkflow(context.delivery).submissionVersion) {
    throw new Error('La entrega cambió durante la captura del repositorio. Solicitá una nueva preevaluación.');
  }
  await servicePb.collection('deliveries').update(context.delivery.id, { repositoryUrl });
  return { type: 'url' as const, url: repository.canonicalUrl, provider: 'github' as const, repositoryFullName: repository.fullName,
    commitSha: repository.commitSha, commitCapturedAt: capturedAt, captureSource: 'legacy-first-evaluation' as const };
}

async function findReusableAttempt(servicePb: Awaited<ReturnType<typeof createServiceClient>>, deliveryId: string, commitSha: string, configVersion: number, sourceDigest?: string, submissionVersion?: number, reuseCompleted = false, publicationReference?: string) {
  const completedMatch = ['status = "completed"'];
  if (sourceDigest) completedMatch.push('sourceDigest = {:sourceDigest}');
  if (sourceDigest || publicationReference) completedMatch.push('submissionVersion = {:submissionVersion}');
  if (sourceDigest && publicationReference) completedMatch.push('submissionReferenceHash = {:publicationReference}');
  const statuses = reuseCompleted ? `(status = "processing" || (${completedMatch.join(' && ')}))` : 'status = "processing"';
  try {
    const record = await servicePb.collection('ai_preevaluations').getFirstListItem<AIPreevaluationAttempt>(
      servicePb.filter(`delivery = {:deliveryId} && commitSha = {:commitSha} && configVersion = {:configVersion} && ${statuses}`, {
        deliveryId, commitSha, configVersion,
        sourceDigest: sourceDigest ?? null,
        submissionVersion: submissionVersion ?? null,
        publicationReference: publicationReference ?? null,
      }), { sort: '-created' },
    );
    if (record.status === 'completed') return record;
    const updated = Date.parse(record.updated || record.created);
    if (Number.isFinite(updated) && Date.now() - updated < STALE_PROCESSING_MS) return record;
    await servicePb.collection('ai_preevaluations').update(record.id, { status: 'failed', errorCategory: 'unknown', errorMessage: 'El intento anterior quedó interrumpido y puede reintentarse.' });
  } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
  return null;
}

function sanitizedFailure(error: unknown): { category: AIPreevaluationErrorCategory; message: string } {
  if (error instanceof DocumentEvidenceError) return { category: 'insufficient_evidence', message: error.message };
  if (error instanceof GithubRepositoryError) return { category: error.category, message: error.message };
  if (error instanceof ZodError || (error instanceof Error && /proveedor|respuesta|veredicto|criterios|nota sugerida/i.test(error.message))) {
    return { category: 'openai_invalid_response', message: 'OpenAI no devolvió una preevaluación utilizable. Podés volver a intentar.' };
  }
  if (error instanceof OpenAI.APIError) {
    if (error.status === 401 || error.status === 403) return { category: 'configuration', message: 'OpenAI rechazó la configuración del servidor.' };
    if (error.status === 429) return { category: 'openai_unavailable', message: 'OpenAI alcanzó temporalmente su límite de uso. Intentá más tarde.' };
    return { category: 'openai_unavailable', message: 'OpenAI no está disponible en este momento. Podés volver a intentar.' };
  }
  return { category: 'unknown', message: 'No se pudo completar la preevaluación. Podés volver a intentar.' };
}

async function callOpenAI(params: { assignment: Assignment; config: ReturnType<typeof assignmentAIConfigInputSchema.parse>; commitSha: string; sourceDigest?: string; evidence: string; files?: ResponseInputFile[] }) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY_MISSING');
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60_000, maxRetries: 1 });
  const inputText = buildAIPreevaluationInput({ assignmentTitle: params.assignment.title, assignmentDescription: params.assignment.description || '', config: params.config, commitSha: params.commitSha, sourceDigest: params.sourceDigest, evidence: params.evidence });
  const response = await client.responses.parse({
    model: MODEL, reasoning: { effort: 'medium' }, store: false, tools: [], max_output_tokens: 8_000,
    instructions: AI_PREEVALUATION_INSTRUCTIONS,
    input: params.files?.length ? [{ role: 'user', content: [{ type: 'input_text', text: inputText }, ...params.files] }] : inputText,
    text: { format: zodTextFormat(createAIPreevaluationResultSchema(params.config.allowedVerdicts, { enabled: params.config.gradeEnabled, min: params.config.gradeMin, max: params.config.gradeMax }), 'academic_preevaluation') },
  });
  if (!response.output_parsed) throw new Error('Respuesta del proveedor ausente o rechazada.');
  return { response, result: validateAIResultForConfig(response.output_parsed, params.config) };
}

export function requestAIPreevaluationForDelivery(deliveryId: string, origin: 'review' | 'center' = 'review') {
  return generatePreevaluation(deliveryId, origin);
}

// Only called by the background scheduler, never exposed as a server action.
export async function automaticallyPreevaluateDelivery(pb: PocketBase, deliveryId: string) {
  const generated = await generatePreevaluation(deliveryId, 'automatic', pb);
  if (!generated.success) return generated;
  const { attempt } = generated;
  const mode = attempt.automationMode ?? (attempt.autoPublish ? 'publish' : 'review');
  if ((mode !== 'publish' && mode !== 'draft') || attempt.status !== 'completed' || !attempt.result || attempt.adoptedAt) return generated;
  if (attempt.errorMessage && Date.parse(attempt.updated) > Date.now() - AUTOMATIC_RETRY_MS) return generated;
  const status = mode === 'publish' ? 'published' : 'draft';
  try {
    const delivery = await pb.collection('deliveries').getOne<Delivery>(deliveryId);
    if (delivery.status === 'draft' || delivery.status === 'published' ||
      normalizeDeliveryWorkflow(delivery).submissionVersion !== attempt.submissionVersion) return generated;
    const submission = parseDeliverySubmission(delivery.repositoryUrl);
    if (attempt.sourceType === 'documents') {
      if (attempt.submissionReferenceHash !== submissionReferenceHash(delivery)) return generated;
      if ((await prepareDocumentEvidence(delivery)).sourceDigest !== attempt.sourceDigest) return generated;
    } else if (!isGithubDeliverySubmission(submission) || submission.commitSha !== attempt.commitSha) return generated;
    const feedback = buildAIPreevaluationFeedback({ ...attempt, result: attempt.result, automaticPublication: status === 'published' });
    const saved = await pb.send<{ applied?: boolean; published: boolean }>('/api/epixum/publish-ai-evaluation', { method: 'POST', body: {
      attemptId: attempt.id, deliveryId, version: attempt.submissionVersion, repositoryUrl: delivery.repositoryUrl, status,
      feedback, grade: attempt.result.suggestedGrade, verdict: attempt.result.verdict,
    } });
    if (status === 'draft' && typeof saved.applied !== 'boolean') throw new Error('PocketBase no admite el borrador automático.');
    return generated;
  } catch {
    const error = status === 'published'
      ? 'No se pudo publicar automáticamente la evaluación. El informe está disponible para revisión.'
      : 'No se pudo guardar automáticamente el borrador. El informe está disponible para revisión.';
    const saved = await pb.collection('ai_preevaluations').update<AIPreevaluationAttempt>(attempt.id, { errorCategory: 'unknown', errorMessage: error }).catch(() => null);
    return { success: false as const, error, attempt: saved ? dto(saved) : attempt };
  }
}

const AUTOMATIC_RETRY_MS = 60 * 60_000;

async function generatePreevaluation(deliveryId: string, origin: 'review' | 'center' | 'automatic', worker?: PocketBase): Promise<{ success: true; attempt: AIPreevaluationDTO } | { success: false; error: string; attempt?: AIPreevaluationDTO; skipped?: boolean }> {
  let attemptId = '';
  let servicePb: Awaited<ReturnType<typeof createServiceClient>> | null = null;
  let captureSource: AIPreevaluationDTO['captureSource'] = 'student-submission';
  let automaticFailure: Partial<AIPreevaluationAttempt> | undefined;
  try {
    const context: AuthorizedContext = worker ? await loadDelivery(worker, deliveryId) : await authorizeDelivery(deliveryId);
    if (origin !== 'review') {
      if (!worker && !isAdmin(context.user)) return { success: false, error: 'No autorizado' };
      if (context.delivery.status === 'published') return { success: false, error: 'La evaluación de esta entrega ya fue publicada.', skipped: Boolean(worker) };
    }
    servicePb = worker ?? await createServiceClient();
    if (worker && !context.course.aiPreevaluationEnabled) return { success: false, skipped: true, error: 'La preevaluación con IA está deshabilitada para este curso.' };
    const config = await activeConfig(servicePb, context);
    const mode = assignmentAIAutomationMode(config.parsed);
    const savesEvaluation = mode === 'draft' || mode === 'publish';
    if (worker && (mode === 'manual' || (savesEvaluation && context.delivery.status === 'draft'))) {
      return { success: false, skipped: true, error: 'La entrega no requiere una preevaluación automática.' };
    }
    const submission = parseDeliverySubmission(context.delivery.repositoryUrl);
    const documents = isDocumentSubmission(submission);
    const submissionVersion = normalizeDeliveryWorkflow(context.delivery).submissionVersion;
    const referenceHash = submissionReferenceHash(context.delivery);
    const github = isGithubDeliverySubmission(submission) ? submission : null;
    captureSource = github?.captureSource || 'student-submission';
    const baseAttempt = {
      course: context.course.id, assignment: context.assignment.id, delivery: context.delivery.id, requestedBy: context.user?.id || '',
      model: MODEL, configVersion: config.version, configSnapshot: config.parsed,
      sourceType: documents ? 'documents' as const : 'github' as const, submissionVersion, submissionReferenceHash: referenceHash,
    };
    const automaticId = (evidence: string) => createHash('sha256').update(JSON.stringify([
      deliveryId, evidence, config.version, submissionVersion, Math.floor(Date.now() / AUTOMATIC_RETRY_MS),
    ])).digest('hex').slice(0, 15);
    if (worker) {
      const retryAfter = new Date(Date.now() - AUTOMATIC_RETRY_MS).toISOString().replace('T', ' ');
      const evidenceFilter = github
        ? `((commitSha = {:sha} && submissionVersion = {:version})${savesEvaluation ? '' : ' || (commitSha = {:sha} && submissionVersion = 0)'} || (status = "failed" && submissionReferenceHash = {:referenceHash} && submissionVersion = {:version}))`
        : 'submissionReferenceHash = {:referenceHash} && submissionVersion = {:version}';
      const filter = worker.filter(`delivery = {:deliveryId} && configVersion = {:config} && ${evidenceFilter} && (status = "completed" || (status = "failed" && updated > {:retryAfter}))`, {
        deliveryId, config: config.version, referenceHash, version: submissionVersion, sha: github?.commitSha ?? '', retryAfter,
      });
      const previous = await worker.collection('ai_preevaluations').getList<AIPreevaluationAttempt>(1, 1, { filter, sort: '-created' });
      if (previous.items.length) {
        const attempt = previous.items[0];
        if (attempt.status === 'failed') return { success: false, skipped: true, error: 'Reintento diferido.' };
        if (!documents || !savesEvaluation) return { success: true, attempt: dto(attempt, captureSource) };
      }
      automaticFailure = { ...baseAttempt, id: automaticId(referenceHash), commitSha: github?.commitSha ?? '' };
    }
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY_MISSING');
    const documentEvidence = documents ? await prepareDocumentEvidence(context.delivery) : null;
    const repository = documents ? null : await capturedRepository(servicePb, context);
    const commitSha = repository?.commitSha || '';
    const sourceDigest = documentEvidence?.sourceDigest;
    captureSource = repository?.captureSource || 'student-submission';
    const versionedEvidence = savesEvaluation || Boolean(worker) ? referenceHash : undefined;
    const duplicate = await findReusableAttempt(servicePb, deliveryId, commitSha, config.version, sourceDigest, submissionVersion, origin !== 'review', versionedEvidence);
    if (duplicate) return { success: true, attempt: dto(duplicate, captureSource) };
    let attempt: AIPreevaluationAttempt;
    try {
      // A stable ID also covers two workers that finish their lookup before either creates the attempt.
      attempt = await servicePb.collection('ai_preevaluations').create<AIPreevaluationAttempt>({
        ...baseAttempt, ...(worker ? { id: automaticId(commitSha || sourceDigest || referenceHash) } : {}),
        status: 'processing', commitSha, ...(sourceDigest ? { sourceDigest } : {}),
      });
    } catch (error) {
      const concurrent = await findReusableAttempt(servicePb, deliveryId, commitSha, config.version, sourceDigest, submissionVersion, origin !== 'review', versionedEvidence).catch(() => null);
      if (concurrent) return { success: true, attempt: dto(concurrent, captureSource) };
      throw error;
    }
    attemptId = attempt.id;
    const evidence = documentEvidence || await prepareRepositoryEvidence(await downloadGithubZipball(repository!.repositoryFullName, commitSha), commitSha);
    const generated = await callOpenAI({ assignment: context.assignment, config: config.parsed, commitSha, sourceDigest, evidence: evidence.text, files: documentEvidence?.files });
    const latestDelivery = documents ? await servicePb.collection('deliveries').getOne<Delivery>(deliveryId) : null;
    if (latestDelivery && (submissionReferenceHash(latestDelivery) !== referenceHash || normalizeDeliveryWorkflow(latestDelivery).submissionVersion !== submissionVersion)) throw new DocumentEvidenceError('La entrega cambió durante el análisis. Solicitá una nueva preevaluación.');
    if (documentEvidence?.limitations.length) generated.result.warnings = [...new Set([...generated.result.warnings, ...documentEvidence.limitations])].slice(0, 30);
    const usage = generated.response.usage ? { inputTokens: generated.response.usage.input_tokens, outputTokens: generated.response.usage.output_tokens, totalTokens: generated.response.usage.total_tokens } : undefined;
    const completed = await servicePb.collection('ai_preevaluations').update<AIPreevaluationAttempt>(attemptId, {
      status: 'completed', coverage: evidence.coverage, result: generated.result, usage,
      providerResponseId: generated.response.id, errorCategory: '', errorMessage: '',
    });
    return { success: true, attempt: dto(completed, captureSource) };
  } catch (error) {
    if (!attemptId && !automaticFailure && error instanceof Error && (error.message === 'No autorizado' || error.message.startsWith('La preevaluación') || error.message.startsWith('Este trabajo') || error.message.startsWith('La entrega') || error.message.startsWith('La captura'))) {
      return { success: false, error: error.message };
    }
    const failure = error instanceof Error && error.message === 'OPENAI_API_KEY_MISSING' ? { category: 'configuration' as const, message: 'OpenAI no está configurado en el servidor.' } : sanitizedFailure(error);
    if (servicePb && (attemptId || automaticFailure)) {
      try {
        const attempts = servicePb.collection('ai_preevaluations');
        const data = { status: 'failed', errorCategory: failure.category, errorMessage: failure.message };
        const failed = attemptId
          ? await attempts.update<AIPreevaluationAttempt>(attemptId, data)
          : await attempts.create<AIPreevaluationAttempt>({ ...automaticFailure, ...data });
        return { success: false, error: failure.message, attempt: dto(failed, captureSource) };
      } catch { /* El error principal ya está sanitizado. */ }
    }
    return { success: false, error: failure.message };
  }
}

export async function getLatestAIPreevaluationForDelivery(deliveryId: string): Promise<AIPreevaluationDTO | null> {
  const context = await authorizeDelivery(deliveryId);
  const servicePb = await createServiceClient();
  try {
    const submission = parseDeliverySubmission(context.delivery.repositoryUrl);
    const record = await servicePb.collection('ai_preevaluations').getFirstListItem<AIPreevaluationAttempt>(
      currentPreevaluationFilter(servicePb, context.delivery),
      { sort: '-created' },
    );
    const source = isGithubDeliverySubmission(submission) ? submission.captureSource : 'student-submission';
    return dto(record, source);
  } catch (error) { if ((error as { status?: number }).status === 404) return null; throw error; }
}

export function providerStatus() {
  return { openaiConfigured: Boolean(process.env.OPENAI_API_KEY), githubTokenConfigured: Boolean(process.env.GITHUB_API_TOKEN), githubPublicAccessAvailable: true };
}
