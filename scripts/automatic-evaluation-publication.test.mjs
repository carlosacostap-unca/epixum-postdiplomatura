import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAIEvaluationWorkerSchema, AUTOMATIC_ATTEMPT_UPDATE_RULE, AUTOMATIC_DELIVERY_UPDATE_RULE, workerId } from './ai-evaluation-worker-schema.mjs';

function fixture({ batch = { enabled: true, maxRequests: 200, timeout: 3 }, updateRule = null } = {}) {
  const records = new Map();
  const schema = new Map([
    ['deliveries', { id: 'deliveries', name: 'deliveries', fields: [{ name: 'grade', type: 'number' }], updateRule, viewRule: 'student = @request.auth.id' }],
    ['ai_preevaluations', { id: 'ai_preevaluations', name: 'ai_preevaluations', fields: [], updateRule: null, viewRule: 'course.teachers.id ?= @request.auth.id' }],
  ]);
  const missing = () => Object.assign(new Error('Not found'), { status: 404 });
  const operations = [];
  const pb = {
    settings: {
      getAll: async () => ({ batch }),
      update: async settings => { batch = settings.batch; operations.push('batch'); },
    },
    collections: {
      getOne: async name => { if (!schema.has(name)) throw missing(); return schema.get(name); },
      create: async data => { schema.set(data.name, data); operations.push('create schema'); },
      update: async (id, data) => { schema.set(id, { ...schema.get(id), ...data }); operations.push(id); },
    },
    collection: () => ({
      getOne: async id => { if (!records.has(id)) throw missing(); return records.get(id); },
      create: async data => { records.set(data.id, data); operations.push('create worker'); },
    }),
  };
  return { pb, schema, operations, getBatch: () => batch };
}

test('habilita únicamente las escrituras condicionales de la cuenta de servicio y conserva las lecturas', async () => {
  const { pb, schema, operations } = fixture();
  await applyAIEvaluationWorkerSchema(pb);
  await applyAIEvaluationWorkerSchema(pb);
  const delivery = schema.get('deliveries');
  const attempt = schema.get('ai_preevaluations');
  assert.deepEqual(operations, ['create schema', 'create worker', 'deliveries', 'ai_preevaluations']);
  assert.equal(delivery.viewRule, 'student = @request.auth.id');
  assert.equal(attempt.viewRule, 'course.teachers.id ?= @request.auth.id');
  assert.equal(schema.get('ai_evaluation_workers').authRule, null);
  assert.equal(schema.get('ai_evaluation_workers').createRule, null);
  assert.equal(delivery.updateRule, AUTOMATIC_DELIVERY_UPDATE_RULE);
  assert.equal(attempt.updateRule, AUTOMATIC_ATTEMPT_UPDATE_RULE);
  for (const rule of [delivery.updateRule, attempt.updateRule]) {
    assert.ok(rule.includes(`@request.auth.id = "${workerId}"`));
    assert.ok(rule.includes('@request.auth.evaluationWorker = true'));
    assert.ok(rule.includes('@request.context = "batch"'));
  }
});

test('comprueba la entrega pendiente, la evidencia, el modo, la rúbrica y la adopción en el lote', () => {
  for (const invariant of ['status = "pending"', '@request.body.submissionVersion = submissionVersion', '@request.body.repositoryUrl = repositoryUrl', 'aiPreevaluationEnabled = true', '@request.query.expectedConfig', 'automationMode ?= "draft"', 'automationMode ?= "publish"']) {
    assert.ok(AUTOMATIC_DELIVERY_UPDATE_RULE.includes(invariant));
  }
  for (const invariant of ['status = "completed"', 'adoptedAs = ""', '@request.query.expectedDelivery = delivery', 'delivery.submissionVersion = submissionVersion']) {
    assert.ok(AUTOMATIC_ATTEMPT_UPDATE_RULE.includes(invariant));
  }
});

test('rechaza escrituras preexistentes inesperadas sin cambiar permisos', async () => {
  const { pb, operations } = fixture({ updateRule: 'existing rule' });
  await assert.rejects(applyAIEvaluationWorkerSchema(pb), /Regla de escritura inesperada/);
  assert.deepEqual(operations, []);
});

test('habilita lotes donde faltan y conserva los límites configurados', async () => {
  const { pb, getBatch } = fixture({ batch: { enabled: false, maxRequests: 50, timeout: 2 } });
  await applyAIEvaluationWorkerSchema(pb);
  assert.deepEqual(getBatch(), { enabled: true, maxRequests: 50, timeout: 2 });
});
