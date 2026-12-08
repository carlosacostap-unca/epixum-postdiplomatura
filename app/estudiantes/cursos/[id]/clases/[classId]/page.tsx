import Link from "next/link";
import { redirect } from "next/navigation";
import FormattedDate from "@/components/FormattedDate";
import { StudentCourseContext } from "@/components/course/StudentCourseContext";
import { Card, CardContent } from "@/components/ui";
import { getClass, getCourse, getLinks, isStudentEnrolled, studentCanAccessCourseContent } from "@/lib/data";
import { getCurrentUser } from "@/lib/pocketbase-server";
import StudentResourceList from "./StudentResourceList";
import { ModularClassStages } from '@/components/course/ModularClassStages';
import { usesClassStages } from '@/lib/class-stages';

export const dynamic = "force-dynamic";

export default async function EstudianteClassPage({ params }: { params: Promise<{ id: string; classId: string }> }) {
  const { id, classId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const course = await getCourse(id);
  if (!course || !(await isStudentEnrolled(course.id, user.id))) redirect("/estudiantes");
  const classData = await getClass(classId).catch(() => null);
  if (!classData || classData.course !== course.id || !(await studentCanAccessCourseContent(course, classData.week))) redirect(`/estudiantes/cursos/${course.id}${course.organizationMode === "semanal" ? "#semanas" : "#clases"}`);
  const links = await getLinks(classData.id, "class");
  const resources = <StudentResourceList links={links} />;
  const description = classData.description || "";
  const hasContent = Boolean(description.replace(/<[^>]+>|&nbsp;|&#160;/gi, "").trim()) || /<(img|video|audio|iframe|hr)\b/i.test(description);
  return <div className="page-container space-y-6">
    <StudentCourseContext course={course} current="clases" week={classData.week} title={classData.title}
      description={classData.date ? <>Clase programada para <FormattedDate date={classData.date} showTime /></> : "Clase disponible sin fecha programada."} />
    {hasContent && <Card><CardContent>
      <h2 className="font-headline text-xl font-bold">Contenido de la clase</h2>
      <div className="reading-content prose prose-invert mt-4" dangerouslySetInnerHTML={{ __html: description }} />
    </CardContent></Card>}
    {usesClassStages(course) ? <ModularClassStages course={course} lesson={classData} resources={resources} /> : resources}
    <Link href={`/estudiantes/cursos/${course.id}/consultas/nueva?classId=${classData.id}`} className="student-button">
      <span className="material-symbols-outlined" aria-hidden="true">chat_bubble_outline</span>Hacer una consulta sobre esta clase
    </Link>
  </div>;
}
