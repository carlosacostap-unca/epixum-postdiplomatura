import { getCourseGame } from '@/lib/course-game/catalog';
import { ClassModuleGroups } from "@/components/course/ClassModuleGroups";
import { ModuleEditor } from "@/components/course/ModuleEditor";
import { PublicationBadge } from '@/components/course/PublicationBadge';
import Link from "next/link";
import FormattedDate from "@/components/FormattedDate";
import DeliveryTimingBadge from '@/components/DeliveryTimingBadge';
import CourseKeyManager from "@/components/CourseKeyManager";
import { TeacherCourseContext } from "@/components/course/TeacherCourseContext";
import TeacherWeeklyCourseManager from "@/components/course/TeacherWeeklyCourseManager";
import { Badge, Card, CardContent, EmptyState, StatCard } from "@/components/ui";
import { getInquiries } from "@/lib/actions-inquiries";
import {
  getAssignmentsByCourse,
  getClassesByCourse,
  getCourse,
  getCourseOrganizationData,
  getCourseModules,
  getDeliveries,
} from "@/lib/data";
import { getCurrentUser } from "@/lib/pocketbase-server";
import { isDeliveryPendingReview, normalizeDeliveryWorkflow } from "@/lib/delivery-workflow";
import { teacherDeliveryPresentation } from "@/lib/delivery-presentation";
import { redirect } from "next/navigation";
import { getStudentProgress } from '@/lib/student-progress-data';
import { StudentProgressSummary } from '@/components/course/StudentProgressSummary';
import { deliveryReviewHref } from '@/lib/teacher-review';

const primaryLink = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[var(--color-primary)] px-5 py-2.5 text-sm font-bold text-[var(--color-on-primary)]";

function plainText(value?: string) {
  return value?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export default async function TeacherCourseManagementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const course = await getCourse(id);
  if (!course?.teachers?.includes(user.id)) redirect("/docentes");

  const weekly = course.organizationMode === "semanal";
  const [organization, studentProgress, modules] = await Promise.all([
    weekly ? getCourseOrganizationData(course) : null,
    getStudentProgress(course.id),
    course.organizationMode === "modulos_clases" ? getCourseModules(course.id) : undefined,
  ]);
  const [classes, assignments, inquiries] = organization
    ? [organization.allClasses, organization.allAssignments, organization.allInquiries]
    : await Promise.all([
        getClassesByCourse(course.id),
        getAssignmentsByCourse(course.id),
        getInquiries({ courseId: course.id }),
      ]);
  const deliveries = (await Promise.all(assignments.map((assignment) => getDeliveries(assignment.id)))).flat();
  const pendingDeliveries = deliveries.filter(isDeliveryPendingReview);
  const pendingInquiries = inquiries.filter((inquiry) => inquiry.status === "Pendiente");
  const chronologicalClasses = [...classes].sort((a, b) =>
    (a.date ? new Date(a.date).getTime() : Infinity) - (b.date ? new Date(b.date).getTime() : Infinity),
  );

  return (
    <div className="page-container space-y-8">
      <TeacherCourseContext
        course={course}
        current="resumen"
        description={plainText(course.description) || "Gestioná el contenido, la actividad y el acceso del curso."}
      />

      {getCourseGame(course)?.presenterId===user.id && <Link href={`/docentes/cursos/${course.id}/aventura`} className={primaryLink}>Entrar al juego como docente →</Link>}
      <section aria-label="Resumen del curso" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Entregas por revisar" value={pendingDeliveries.length} icon="rate_review" tone={pendingDeliveries.length ? "warning" : "neutral"} href={pendingDeliveries.length ? "#course-pending-title" : weekly ? "#semanas" : "#trabajos"} />
        <StatCard label="Consultas pendientes" value={pendingInquiries.length} icon="forum" tone={pendingInquiries.length ? "warning" : "neutral"} href={`/docentes/cursos/${course.id}/consultas?estado=Pendiente`} />
        <StatCard label="Clases" value={classes.length} icon="menu_book" href={weekly ? "#semanas" : "#clases"} />
        <StatCard label="Estudiantes" value={studentProgress.rows.length} icon="group" href={`/docentes/cursos/${course.id}/estudiantes`} />
      </section>

      {(pendingDeliveries.length > 0 || pendingInquiries.length > 0) && (
        <section aria-labelledby="course-pending-title" className="space-y-5">
          <div>
            <h2 id="course-pending-title" className="font-headline text-2xl font-bold">Requiere atención</h2>
            <p className="mt-1 text-[var(--color-on-surface-variant)]">Pendientes de este curso, antes del contenido general.</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {pendingDeliveries.slice(0, 3).map((delivery) => {
              const assignment = assignments.find((item) => item.id === delivery.assignment);
              const presentation = teacherDeliveryPresentation(delivery);
              const workflow = normalizeDeliveryWorkflow(delivery);
              return (
                <Link key={delivery.id} href={deliveryReviewHref(delivery.assignment, delivery.id, { query: '', filter: 'unreviewed' })} className="rounded-[var(--epixum-radius-xl)] focus-visible:outline-offset-4">
                  <Card className="h-full transition-colors hover:bg-[var(--color-surface-container)]"><CardContent>
                    <Badge tone={presentation.tone}>{presentation.label}</Badge>
                    <DeliveryTimingBadge delivery={delivery} dueDate={assignment?.dueDate} />
                    <h3 className="mt-4 font-bold">{assignment?.title || "Trabajo práctico"}</h3>
                    <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">{delivery.expand?.student?.name || "Estudiante"} · Versión {workflow.submissionVersion} · <FormattedDate date={workflow.submittedAt} /></p>
                  </CardContent></Card>
                </Link>
              );
            })}
            {pendingInquiries.slice(0, 3).map((inquiry) => (
              <Link key={inquiry.id} href={`/docentes/cursos/${course.id}/consultas/${inquiry.id}`} className="rounded-[var(--epixum-radius-xl)] focus-visible:outline-offset-4">
                <Card className="h-full transition-colors hover:bg-[var(--color-surface-container)]"><CardContent>
                  <Badge tone="warning">Consulta pendiente</Badge>
                  <h3 className="mt-4 font-bold">{inquiry.title}</h3>
                  <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">{inquiry.expand?.author?.name || "Estudiante"} · <FormattedDate date={inquiry.created} /></p>
                </CardContent></Card>
              </Link>
            ))}
          </div>
        </section>
      )}

      {organization ? (
        <TeacherWeeklyCourseManager modular={course.sprintsEnabled} modules={organization.modules} courseId={course.id} weeks={organization.weeks} groups={organization.groups} unassigned={organization.unassigned} />
      ) : <><section id="clases" aria-labelledby="classes-title" className="scroll-mt-6 space-y-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div><h2 id="classes-title" className="font-headline text-2xl font-bold md:text-3xl">{modules ? "Módulos y clases" : "Clases"}</h2><p className="mt-1 text-[var(--color-on-surface-variant)]">Sesiones y materiales del curso.</p></div>
          {(!modules || modules.length > 0) && <Link href={`/docentes/cursos/${course.id}/clases/nueva`} className={primaryLink}><span className="material-symbols-outlined text-lg" aria-hidden="true">add</span>Nueva clase</Link>}
        </div>
        {modules && <ModuleEditor courseId={course.id} modules={modules} assignments={assignments} />}
        {classes.length === 0 && !modules?.length ? (
          modules ? <EmptyState icon="view_agenda" title="Todavía no hay módulos" description="Abrí Administrar módulos y creá el primero para agregar sus clases." /> :
          <EmptyState icon="menu_book" title="Todavía no hay clases" description="Programá la primera clase y después agregá sus recursos." action={<Link href={`/docentes/cursos/${course.id}/clases/nueva`} className={primaryLink}>Programar clase</Link>} />
        ) : (
          <ClassModuleGroups modules={modules} classes={chronologicalClasses} gridClass="grid gap-4 md:grid-cols-2"
            assignments={assignments} base={`/docentes/cursos/${course.id}`} teacher
            renderClass={classItem => (
              <Link key={classItem.id} href={`/docentes/cursos/${course.id}/clases/${classItem.id}`} className="rounded-[var(--epixum-radius-xl)] focus-visible:outline-offset-4">
                <Card className="h-full transition-colors hover:bg-[var(--color-surface-container)]"><CardContent>
                  <div className="flex items-start justify-between gap-4"><h3 className="font-headline text-xl font-bold">{classItem.title}</h3><PublicationBadge status={classItem.publicationStatus} publishAt={classItem.publishAt} /><span className="material-symbols-outlined text-[var(--color-primary)]" aria-hidden="true">arrow_forward</span></div>
                  <p className="mt-3 text-sm text-[var(--color-on-surface-variant)]">{classItem.date ? <FormattedDate date={classItem.date} showTime /> : "Sin fecha programada"}</p>
                </CardContent></Card>
              </Link>
            )} />
        )}
      </section>

      <section id="trabajos" aria-labelledby="assignments-title" className="scroll-mt-6 space-y-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div><h2 id="assignments-title" className="font-headline text-2xl font-bold md:text-3xl">Trabajos prácticos</h2><p className="mt-1 text-[var(--color-on-surface-variant)]">Enunciados, entregas y evaluaciones.</p></div>
          <Link href={`/docentes/cursos/${course.id}/tps/nuevo`} className={primaryLink}><span className="material-symbols-outlined text-lg" aria-hidden="true">add</span>Nuevo trabajo</Link>
        </div>
        {assignments.length === 0 ? (
          <EmptyState icon="assignment" title="Todavía no hay trabajos" description="Creá el primer trabajo práctico y definí su fecha límite." action={<Link href={`/docentes/cursos/${course.id}/tps/nuevo`} className={primaryLink}>Crear trabajo</Link>} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {assignments.map((assignment) => {
              const assignmentDeliveries = deliveries.filter((delivery) => delivery.assignment === assignment.id);
              const pendingCount = assignmentDeliveries.filter(isDeliveryPendingReview).length;
              return (
                <Link key={assignment.id} href={`/docentes/cursos/${course.id}/tps/${assignment.id}`} className="rounded-[var(--epixum-radius-xl)] focus-visible:outline-offset-4">
                  <Card className="h-full transition-colors hover:bg-[var(--color-surface-container)]"><CardContent>
                    <div className="flex items-start justify-between gap-4"><h3 className="font-headline text-xl font-bold">{assignment.title}</h3><PublicationBadge status={assignment.publicationStatus} publishAt={assignment.publishAt} />{pendingCount > 0 && <Badge tone="warning">{pendingCount} por revisar</Badge>}</div>
                    <p className="mt-3 text-sm text-[var(--color-on-surface-variant)]">{assignment.dueDate ? <>Vence <FormattedDate date={assignment.dueDate} showTime /></> : "Sin fecha límite"}</p>
                    <p className="mt-2 text-sm font-medium">{assignmentDeliveries.length} {assignmentDeliveries.length === 1 ? "entrega" : "entregas"}</p>
                  </CardContent></Card>
                </Link>
              );
            })}
          </div>
        )}
      </section></>}

      <div className="grid gap-8 xl:grid-cols-2">
        <section id="estudiantes" aria-labelledby="students-title" className="scroll-mt-6 space-y-5">
          <div><h2 id="students-title" className="font-headline text-2xl font-bold">Estudiantes</h2><p className="mt-1 text-[var(--color-on-surface-variant)]">Matrículas vigentes del curso.</p></div>
          <StudentProgressSummary rows={studentProgress.rows} preparationEnabled={studentProgress.preparationEnabled} examsEnabled={studentProgress.examsEnabled} compact />
          <Link className={primaryLink} href={`/docentes/cursos/${course.id}/estudiantes`}>Ver seguimiento y filtrar estudiantes</Link>

        </section>

        <section id="acceso" aria-labelledby="access-title" className="scroll-mt-6 space-y-5">
          <div><h2 id="access-title" className="font-headline text-2xl font-bold">Acceso al curso</h2><p className="mt-1 text-[var(--color-on-surface-variant)]">Administrá la clave que compartís con tus estudiantes.</p></div>
          <CourseKeyManager courseId={course.id} enrollmentMode={course.enrollmentMode || "clave"} />
        </section>
      </div>
    </div>
  );
}
