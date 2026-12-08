import { redirect } from "next/navigation";
import { TeacherCourseContext } from "@/components/course/TeacherCourseContext";
import { getClass, getCourse, getCourseWeeks, getCourseModules } from "@/lib/data";
import { getCurrentUser } from "@/lib/pocketbase-server";
import EditClassForm from "./EditClassForm";

export default async function EditClassPage({ params }: { params: Promise<{ id: string; classId: string }> }) {
  const { id, classId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const [course, classData] = await Promise.all([getCourse(id), getClass(classId)]);
  if (!course?.teachers?.includes(user.id) || classData.course !== course.id) redirect("/docentes");
  const weeks = course.organizationMode === "semanal" ? await getCourseWeeks(course.id) : [];

  const modules = course.organizationMode === "modulos_clases" ? await getCourseModules(course.id) : undefined;

  return <div className="page-container space-y-8">
    <TeacherCourseContext course={course} current="clases" title={`Editar ${classData.title}`} description="Actualizá la información y la programación de esta clase." />
    <EditClassForm modules={modules} modular={course.sprintsEnabled} courseId={course.id} classData={classData} weeks={weeks} />
  </div>;
}
