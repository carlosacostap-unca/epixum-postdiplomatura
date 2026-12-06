import { StudentCourseSections } from "@/components/student/StudentCourseNavigation";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Course } from "@/types";
import { Badge, Breadcrumbs, PageHeader } from "@/components/ui";
import { activityReturnLink, studentCourseNavigation } from "@/lib/course-navigation";
import FormattedDate from "@/components/FormattedDate";
import { fiaCourseId, getPendingFiaMakeup } from "@/lib/fia-makeup";
import { getCurrentUser } from "@/lib/pocketbase-server";
import { getFinalMakeupFeedback } from "@/lib/final-makeup-feedback";

export type StudentCourseSection = "resumen" | "clases" | "trabajos" | "contenidos" | "consultas" | "preparacion" | "parciales" | "revisiones" | "encuestas";

const labels: Record<StudentCourseSection, string> = { resumen: "Resumen", clases: "Clases", trabajos: "Trabajos", contenidos: "Contenidos", consultas: "Consultas", preparacion: "Preparación", parciales: "Parciales", revisiones: "Revisiones", encuestas: "Encuestas" };

async function FiaCourseTabs({ course, current }: { course: Course; current: StudentCourseSection }) {
  const user = await getCurrentUser();
  const pending = user && await getPendingFiaMakeup(course.id, user.id);
  const blocked = pending && user && !await getFinalMakeupFeedback(course.id, user.id);
  return <StudentCourseSections courseTitle={course.title} items={studentCourseNavigation(blocked ? { ...course, surveysEnabled: false } : course, current)} />;
}

export function StudentCourseContext({ actions, compact = false, course, current, description, title, week }: { week?: string; actions?: ReactNode; compact?: boolean; course: Course; current: StudentCourseSection; description?: ReactNode; title?: ReactNode }) {
  if (compact) return <header className="student-course-header">
    <Breadcrumbs items={[{ href: "/estudiantes", label: "Mis cursos" }, { label: course.title }]} />
    <div className="student-course-title"><h1>{title ?? course.title}</h1><Badge tone={course.status === "en curso" ? "success" : "neutral"}>{course.status}</Badge></div>
    <p className="student-secondary">{course.expand?.teachers?.map(teacher => teacher.name || teacher.username).join(" · ") || "Equipo docente"}{course.startDate && <> · <FormattedDate date={course.startDate} /></>}{course.endDate && <> — <FormattedDate date={course.endDate} /></>}</p>
    {description && <details className="student-course-description"><summary>Acerca del curso</summary><div>{description}</div></details>}
    {actions}
  </header>;
  const back = title && (current === "clases" || current === "trabajos") ? activityReturnLink(course, current, week) : null;
  return <div className="student-detail-heading space-y-4">
    <Breadcrumbs items={[{ href: "/estudiantes", label: "Mis cursos" }, { href: `/estudiantes/cursos/${course.id}`, label: course.title }, { label: labels[current] }]} />
    {back && <Link className="student-text-action" href={back.href}><span className="material-symbols-outlined" aria-hidden="true">arrow_back</span>{back.label}</Link>}
    <PageHeader eyebrow={back ? undefined : "Curso"} title={title ?? course.title} description={description ?? course.description} metadata={!back && <Badge tone={course.status === "en curso" ? "success" : "neutral"}>{course.status}</Badge>} actions={actions} />
    {course.id === fiaCourseId && course.surveysEnabled ? <FiaCourseTabs course={course} current={current} /> : <StudentCourseSections courseTitle={course.title} items={studentCourseNavigation(course, current)} />}
  </div>;
}
