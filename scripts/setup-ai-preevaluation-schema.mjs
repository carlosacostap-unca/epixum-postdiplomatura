import dotenv from 'dotenv';
import PocketBase from 'pocketbase';
import { applyAIPreevaluationAutomationSchema, applyAIPreevaluationSchema } from './ai-preevaluation-schema.mjs';
import { applyAIEvaluationWorkerSchema } from './ai-evaluation-worker-schema.mjs';

dotenv.config({ path: '.env.local', quiet: true });
const url = process.env.NEXT_PUBLIC_POCKETBASE_URL;
const email = process.env.POCKETBASE_SUPERUSER_EMAIL || process.env.POCKETBASE_ADMIN_EMAIL;
const password = process.env.POCKETBASE_SUPERUSER_PASSWORD || process.env.POCKETBASE_ADMIN_PASSWORD;
if (!url || !email || !password) throw new Error('Faltan las credenciales de PocketBase en .env.local');
const pb = new PocketBase(url);
pb.autoCancellation(false);
await pb.collection('_superusers').authWithPassword(email, password);
if (process.argv.includes('--automation-only')) {
  await applyAIPreevaluationAutomationSchema(pb);
  await applyAIEvaluationWorkerSchema(pb);
  console.log('Campos de automatización de IA actualizados.');
} else {
  const result = await applyAIPreevaluationSchema(pb);
  await applyAIEvaluationWorkerSchema(pb);
  console.log(`- preevaluación IA configurada (${result.migratedPrompts} prompts heredados migrados)`);
}
