import { draftVisibility } from './course-draft-schema.mjs';
import { visiblePublicationRule } from './publication-fields.mjs';

export async function applyClassStagesSchema(pb) {
  const [classes, quizzes, assignments] = await Promise.all(
    ['classes', 'practice_quizzes', 'assignments'].map(name => pb.collections.getOne(name)),
  );
  const relation = (name, target, required = false) => ({
    name, type: 'relation', collectionId: target.id, maxSelect: 1, required, cascadeDelete: required,
  });
  const mode = 'lesson.course.organizationMode = "modulos_clases" && @request.auth.id != ""';
  const teacher = '(@request.auth.role = "admin" || lesson.course.teachers.id ?= @request.auth.id)';
  const student = `(lesson.course.course_enrollments_via_course.student.id ?= @request.auth.id && ${draftVisibility('lesson.course.')} && ${visiblePublicationRule('lesson.')})`;
  const read = `${mode} && (${teacher} || ${student})`;
  const write = `${mode} && ${teacher} && (quiz = "" || quiz.course.id = lesson.course.id) && (assignment = "" || assignment.course.id = lesson.course.id)`;
  const data = {
    listRule: read, viewRule: read, createRule: write,
    updateRule: `${write} && @request.body.lesson:changed = false`, deleteRule: null,
    fields: [relation('lesson', classes, true), relation('quiz', quizzes), relation('assignment', assignments),
      { name: 'meetingUrls', type: 'text', max: 8000 }],
    indexes: ['CREATE UNIQUE INDEX idx_class_stages_lesson ON class_stages (lesson)'],
  };
  let existing;
  try { existing = await pb.collections.getOne('class_stages'); }
  catch (error) { if (error.status !== 404) throw error; }
  if (!existing) return pb.collections.create({ name: 'class_stages', type: 'base', ...data });
  const fields = [...existing.fields];
  for (const field of data.fields) {
    const previous = fields.find(f => f.name === field.name);
    if (!previous) fields.push(field);
    else if (previous.type !== field.type || (field.collectionId && previous.collectionId !== field.collectionId)) {
      throw new Error(`Campo incompatible en class_stages: ${field.name}`);
    }
  }
  const indexes = [...new Set([...existing.indexes, ...data.indexes])];
  if (fields.length !== existing.fields.length || indexes.length !== existing.indexes.length ||
      ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'].some(key => existing[key] !== data[key])) {
    return pb.collections.update(existing.id, { ...data, fields, indexes });
  }
  return existing;
}
