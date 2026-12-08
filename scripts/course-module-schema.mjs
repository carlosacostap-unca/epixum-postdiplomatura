import { withClassModuleScope, withSprintScope } from './weekly-schema.mjs';
import { draftVisibility } from './course-draft-schema.mjs';

export async function applyCourseModuleSchema(pb) {
  let courses = await pb.collections.getOne('courses');
  const assignments = await pb.collections.getOne('assignments');
  const weeks = await pb.collections.getOne('course_weeks');
  const has = (collection, name) => collection.fields.some(field => field.name === name);
  const relation = (name, collectionId, required = false) => ({ name, type: 'relation', collectionId, maxSelect: 1, required, cascadeDelete: required });
  if (!has(courses, 'sprintsEnabled')) {
    const guard = '(@request.auth.role = "admin" || @request.body.sprintsEnabled:isset = false)';
    const updateRule = courses.updateRule == null ? null : [courses.updateRule, guard]
      .filter(Boolean).map(rule => `(${rule})`).join(' && ');
    courses = await pb.collections.update(courses.id, { fields: [...courses.fields, { name: 'sprintsEnabled', type: 'bool' }], updateRule });
  }
  let modules;
  try { modules = await pb.collections.getOne('course_modules'); }
  catch (error) { if (error.status !== 404) throw error; }
  const mode = '(course.organizationMode = "modulos_clases" || (course.organizationMode = "semanal" && course.sprintsEnabled = true))';
  const manage = '(@request.auth.role = "admin" || course.teachers.id ?= @request.auth.id) && ' + mode;
  const read = '(' + manage + ') || (' + draftVisibility('course.') + ' && ' + mode + ' && course.course_enrollments_via_course.student.id ?= @request.auth.id)';
  const scoped = '(' + manage + ') && (assignment = "" || assignment.course.id = course.id)';
  const moduleRules = { listRule: read, viewRule: read, createRule: scoped, updateRule: scoped + ' && @request.body.course:changed = false', deleteRule: manage };
  if (!modules) {
    modules = await pb.collections.create({
      name: 'course_modules', type: 'base',
      fields: [relation('course', courses.id, true), { name: 'number', type: 'number', onlyInt: true, required: true, min: 1 }, { name: 'title', type: 'text', required: true, max: 160 }, relation('assignment', assignments.id)],
      indexes: ['CREATE UNIQUE INDEX idx_course_module_number ON course_modules(course, number)', "CREATE UNIQUE INDEX idx_course_module_assignment ON course_modules(assignment) WHERE assignment != ''"],
      ...moduleRules,
    });
  } else {
    const changes = {};
    for (const key of Object.keys(moduleRules)) {
      const rule = modules[key];
      if (typeof rule !== 'string' || rule.includes('modulos_clases')) continue;
      // Extend only the old mode check, preserving any extra access restrictions.
      const updated = rule.replace(/course\.sprintsEnabled = true(?: && course\.organizationMode = "semanal")?/g, mode);
      if (updated !== rule) changes[key] = updated;
    }
    if (Object.keys(changes).length) await pb.collections.update(modules.id, changes);
  }
  if (!has(weeks, 'module')) {
    const fields = [...weeks.fields, relation('module', modules.id)];
    await pb.collections.update(weeks.id, { fields, ...withSprintScope({ createRule: weeks.createRule, updateRule: weeks.updateRule }, fields) });
  }
  const classes = await pb.collections.getOne('classes');
  if (!has(classes, 'module')) {
    const fields = [...classes.fields, relation('module', modules.id)];
    const rules = withClassModuleScope({ createRule: classes.createRule, updateRule: classes.updateRule }, fields);
    await pb.collections.update(classes.id, { fields, ...rules });
  }

  // Enable selection only after the relations and their access rules are ready.
  const organization = courses.fields.find(field => field.name === 'organizationMode');
  if (!organization.values.includes('modulos_clases')) {
    const fields = courses.fields.map(field => field === organization
      ? { ...field, values: [...field.values, 'modulos_clases'] }
      : field);
    await pb.collections.update(courses.id, { fields });
  }
}
