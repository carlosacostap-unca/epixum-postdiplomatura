import { randomBytes } from 'node:crypto';

const workerCollection = 'ai_evaluation_workers';
export const workerId = 'aievalworker001';
const workerRule = `@request.auth.id = "${workerId}" && @request.auth.evaluationWorker = true && @request.context = "batch"`;
const config = 'assignment.assignment_ai_configs_via_assignment';
const omit = (fields) => fields.map(field => `@request.body.${field}:isset = false`).join(' && ');

export const AUTOMATIC_DELIVERY_UPDATE_RULE = [
  workerRule, '(status = "" || status = "pending")',
  '(@request.body.submissionVersion = submissionVersion || (submissionVersion = 0 && @request.body.submissionVersion = 1))',
  '@request.body.repositoryUrl = repositoryUrl',
  'assignment.course.aiPreevaluationEnabled = true',
  `${config}.active ?= true`, `${config}.version ?= @request.query.expectedConfig`,
  `((@request.body.status = "draft" && ${config}.automationMode ?= "draft" && ${omit(['feedback', 'grade', 'verdict', 'evaluationWithoutGrade', 'evaluatedVersion', 'evaluatedAt'])}) || (@request.body.status = "published" && @request.body.evaluatedVersion = @request.body.submissionVersion && (${config}.automationMode ?= "publish" || (${config}.automationMode ?= "" && ${config}.autoPublish ?= true))))`,
  omit(['assignment', 'student', 'submittedAt', 'history', 'resubmissionCount', 'deadlineSnapshot']),
].join(' && ');

export const AUTOMATIC_ATTEMPT_UPDATE_RULE = [
  workerRule, 'status = "completed"', 'adoptedAs = ""',
  '@request.query.expectedDelivery = delivery', 'delivery.status = @request.body.adoptedAs',
  'delivery.submissionVersion = submissionVersion', 'configVersion = @request.query.expectedConfig',
  omit(['course', 'assignment', 'delivery', 'requestedBy', 'status', 'commitSha', 'model', 'configSnapshot', 'configVersion', 'coverage', 'result', 'usage', 'providerResponseId', 'sourceType', 'sourceDigest', 'submissionReferenceHash', 'submissionVersion']),
].join(' && ');

export async function applyAIEvaluationWorkerSchema(pb) {
  const getIfExists = async (operation) => {
    try { return await operation(); }
    catch (error) { if (error?.status !== 404) throw error; return null; }
  };
  const [deliveries, attempts, workerSchema, settings] = await Promise.all([
    pb.collections.getOne('deliveries'), pb.collections.getOne('ai_preevaluations'),
    getIfExists(() => pb.collections.getOne(workerCollection)), pb.settings.getAll(),
  ]);
  for (const [collection, rule] of [[deliveries, AUTOMATIC_DELIVERY_UPDATE_RULE], [attempts, AUTOMATIC_ATTEMPT_UPDATE_RULE]]) {
    if (collection.updateRule !== null && collection.updateRule !== rule) throw new Error(`Regla de escritura inesperada en ${collection.name}`);
  }
  const lockedRules = ['authRule', 'listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule', 'manageRule'];
  if (workerSchema && (workerSchema.type !== 'auth' || lockedRules.some(rule => workerSchema[rule] !== null))) {
    throw new Error('La colección de servicio tiene permisos inesperados');
  }
  if (!workerSchema) await pb.collections.create({
    name: workerCollection, type: 'auth', authRule: null, listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, manageRule: null,
    fields: [{ name: 'evaluationWorker', type: 'bool', required: true }],
  });
  const workers = pb.collection(workerCollection);
  const worker = await getIfExists(() => workers.getOne(workerId));
  if (!worker) {
    const password = randomBytes(32).toString('base64url');
    await workers.create({ id: workerId, email: 'ai-evaluation-worker@example.invalid', verified: true, evaluationWorker: true, password, passwordConfirm: password });
  } else if (worker.evaluationWorker !== true) {
    throw new Error('La cuenta de servicio existente no es válida');
  }
  if (deliveries.updateRule !== AUTOMATIC_DELIVERY_UPDATE_RULE) await pb.collections.update(deliveries.id, { updateRule: AUTOMATIC_DELIVERY_UPDATE_RULE });
  const draft = { name: 'automaticDraft', type: 'json', required: false, maxSize: 1_000_000 };
  const storedDraft = attempts.fields.find(field => field.name === draft.name);
  if (storedDraft && storedDraft.type !== draft.type) throw new Error('Tipo incompatible para el borrador automático');
  if (!storedDraft || attempts.updateRule !== AUTOMATIC_ATTEMPT_UPDATE_RULE) {
    await pb.collections.update(attempts.id, {
      updateRule: AUTOMATIC_ATTEMPT_UPDATE_RULE,
      fields: storedDraft ? attempts.fields : [...attempts.fields, draft],
    });
  }
  if (!settings.batch?.enabled || settings.batch.maxRequests < 2) {
    await pb.settings.update({ batch: { ...settings.batch, enabled: true, maxRequests: Math.max(2, settings.batch?.maxRequests || 50) } });
  }
}
