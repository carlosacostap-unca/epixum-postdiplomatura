'use server';

import { revalidatePath } from 'next/cache';
import { createServerClient } from './pocketbase-server';
import { teacherCanManageCourse } from './teacher-scope';
import { parseMeetingUrls, usesClassStages } from './class-stages';
import { readClassStages, teachingStageOptions } from './class-stages-data';
import type { Class, Course } from '@/types';

export async function saveClassStages(courseId: string, lessonId: string, form: FormData) {
  try {
    const pb = await createServerClient();
    const user = pb.authStore.record;
    if (!user || !pb.authStore.isValid) return { error: 'Iniciá sesión para continuar.' };
    const course = await pb.collection('courses').getOne<Course>(courseId);
    if (!usesClassStages(course) || !teacherCanManageCourse(course, { id: user.id, role: user.role })) {
      return { error: 'No tenés acceso a las etapas de este curso.' };
    }
    const lesson = await pb.collection('classes').getOne<Class>(lessonId, { fields: 'id,course' });
    if (lesson.course !== course.id) return { error: 'La clase pertenece a otro curso.' };
    const text = String(form.get('meetingUrls') ?? '');
    let meetingUrls: string;
    try { meetingUrls = parseMeetingUrls(text).join('\n'); }
    catch { return { error: 'Ingresá un enlace HTTP o HTTPS válido por línea.' }; }
    if (meetingUrls.length > 8000) return { error: 'La lista de enlaces es demasiado larga.' };
    const [current, options] = await Promise.all([readClassStages(pb, lessonId), teachingStageOptions(pb, course)]);
    const quiz = String(form.get('quiz') ?? '');
    const assignment = String(form.get('assignment') ?? '');
    if (quiz && quiz !== current?.quiz && !options.quizzes.some(item => item.id === quiz)) {
      return { error: 'Elegí un cuestionario de teoría disponible en este curso.' };
    }
    if (assignment && assignment !== current?.assignment && !options.assignments.some(item => item.id === assignment)) {
      return { error: 'Elegí un trabajo del curso con evaluación automática por IA activa.' };
    }
    const collection = pb.collection('class_stages');
    const data = { meetingUrls, quiz, assignment };
    if (current) await collection.update(current.id, data);
    else await collection.create({ ...data, lesson: lessonId });
    for (const role of ['docentes', 'estudiantes']) revalidatePath(`/${role}/cursos/${courseId}/clases/${lessonId}`);
    return { success: true };
  } catch { return { error: 'No se pudieron guardar las etapas. Volvé a intentar.' }; }
}
