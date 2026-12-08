import Link from 'next/link';
import type { ReactNode } from 'react';
import FormattedDate from '@/components/FormattedDate';
import { Card, CardContent } from '@/components/ui';
import { BeginPracticeButton } from '@/components/preparation/PracticeRunner';
import { createServerClient } from '@/lib/pocketbase-server';
import { readClassStages, studentStageActivities, teachingStageOptions } from '@/lib/class-stages-data';
import { safeResourceUrl } from '@/lib/course-game/board';
import { usesClassStages } from '@/lib/class-stages';
import type { Class, Course } from '@/types';
import { ClassStageEditor } from './ClassStageEditor';

export async function ModularClassStages({ course, lesson, resources, teacher = false }: {
  course: Course; lesson: Class; resources: ReactNode; teacher?: boolean;
}) {
  if (!usesClassStages(course) || lesson.course !== course.id) return null;
  const pb = await createServerClient();
  const stages = await readClassStages(pb, lesson.id);
  if (teacher) {
    const options = await teachingStageOptions(pb, course);
    return <ClassStageEditor courseId={course.id} lessonId={lesson.id} stages={stages} {...options}
      preparationEnabled={!!course.preparationEnabled} aiEnabled={!!course.aiPreevaluationEnabled} resources={resources} />;
  }
  const { quiz, assignment } = await studentStageActivities(course, stages);
  const urls = (stages?.meetingUrls || '').split('\n').map(line => safeResourceUrl(line.trim())).filter((url): url is string => !!url);
  const base = `/estudiantes/cursos/${course.id}`;
  return <div className="space-y-5">
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Antes del encuentro</h2>
      {resources}
      <h3 className="text-lg font-bold">Evaluación de la teoría</h3>
      {quiz ? <><p>{quiz.title}</p><BeginPracticeButton courseId={course.id} quizId={quiz.id} />
        <Link className="underline" href={`${base}/preparacion?q=${quiz.id}#practice-history`}>Ver mis resultados</Link></>
        : <p>Todavía no hay un cuestionario disponible.</p>}
    </CardContent></Card>
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Encuentro en vivo</h2>
      {lesson.date && <FormattedDate date={lesson.date} showTime />}
      {urls.length ? <ul className="space-y-2">{urls.map((url, i) =>
        <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" className="student-button">
          Ingresar al encuentro{urls.length > 1 && ` · Enlace ${i + 1}`} ({new URL(url).hostname})
        </a></li>)}</ul> : <p>Todavía no hay un enlace disponible.</p>}
    </CardContent></Card>
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Después del encuentro</h2>
      {assignment ? <><p>{assignment.title}</p><Link className="student-button" href={`${base}/tps/${assignment.id}`}>
        Ver consigna, entregar trabajo y consultar devolución
      </Link></> : <p>Todavía no hay un trabajo disponible para entregar.</p>}
    </CardContent></Card>
  </div>;
}
