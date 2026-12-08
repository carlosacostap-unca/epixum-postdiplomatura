import { testAdmin } from './live-test-fixtures.mjs';
import { applyClassStagesSchema } from './class-stages-schema.mjs';

const pb = await testAdmin();
await pb.health.check();
await applyClassStagesSchema(pb);
console.log('Etapas de clase disponibles para la modalidad por módulos y clases.');
