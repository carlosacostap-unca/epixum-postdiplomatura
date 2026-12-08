import 'server-only';
import type PocketBase from 'pocketbase';
import type { Course } from '@/types';
import type { ClassStages, StageActivity } from './class-stages';
import { usesClassStages } from './class-stages';
import { createServerClient } from './pocketbase-server';
import { createServiceClient } from './pocketbase-service';

export async function readClassStages(pb: PocketBase, lesson: string) {
  const records = await pb.collection('class_stages').getList<ClassStages>(1, 1, {
    filter: pb.filter('lesson = {:lesson}', { lesson }),
    fields: 'id,lesson,quiz,assignment,meetingUrls',
  });
  return records.items[0] ?? null;
}

// Also accepts legacy automatic configurations whose mode was stored as an empty string.
const automaticAI = 'active = true && automationMode != "manual"';

export async function teachingStageOptions(pb: PocketBase, course: Course) {
  const [quizzes, configs] = await Promise.all([
    course.preparationEnabled ? pb.collection('practice_quizzes').getFullList<StageActivity>({
      filter: pb.filter('course = {:course} && status != "archived" && durationMinutes = 0', { course: course.id }),
      fields: 'id,title', sort: 'title,id',
    }) : [],
    course.aiPreevaluationEnabled ? pb.collection('assignment_ai_configs').getFullList<{ expand?: { assignment?: StageActivity } }>({
      filter: pb.filter('assignment.course = {:course}', { course: course.id }) + ' && ' + automaticAI,
      expand: 'assignment', fields: 'expand.assignment.id,expand.assignment.title', sort: 'assignment.title',
    }) : [],
  ]);
  return { quizzes, assignments: configs.flatMap(config => config.expand?.assignment ?? []) };
}

export async function studentStageActivities(course: Course, stages: ClassStages | null) {
  if (!usesClassStages(course) || !stages) return { quiz: null, assignment: null };
  const wantsQuiz = Boolean(stages.quiz && course.preparationEnabled);
  const wantsWork = Boolean(stages.assignment && course.aiPreevaluationEnabled);
  if (!wantsQuiz && !wantsWork) return { quiz: null, assignment: null };
  // The caller reads stages with the student's session. Only return public metadata for
  // the linked activities. Quiz answers and AI rubrics are private collections.
  const service = await createServiceClient();
  const pb = await createServerClient();
  const [quizzes, configs, assignments] = await Promise.all([
    wantsQuiz ? service.collection('practice_quizzes').getList<StageActivity>(1, 1, {
      filter: service.filter('id = {:id} && course = {:course} && status = "published" && durationMinutes = 0', { id: stages.quiz, course: course.id }),
      fields: 'id,title',
    }) : null,
    wantsWork ? service.collection('assignment_ai_configs').getList(1, 1, {
      filter: service.filter('assignment = {:id} && assignment.course = {:course}', { id: stages.assignment, course: course.id }) + ' && ' + automaticAI,
      fields: 'id',
    }) : null,
    wantsWork ? pb.collection('assignments').getList<StageActivity>(1, 1, {
      filter: pb.filter('id = {:id} && course = {:course}', { id: stages.assignment, course: course.id }), fields: 'id,title',
    }) : null,
  ]);
  return { quiz: quizzes?.items[0] ?? null, assignment: configs?.items.length ? assignments?.items[0] ?? null : null };
}
