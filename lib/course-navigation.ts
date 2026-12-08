import type { Course } from "@/types";
import { getCourseGame } from "@/lib/course-game/catalog";

export interface StudentCourseNavigationItem { href: string; label: string; icon: string; isActive?: boolean }

function courseOverviewHref(course: Course) {
  const base = `/estudiantes/cursos/${course.id}`;
  return getCourseGame(course) ? `${base}?vista=clasica` : base;
}

export function activityReturnLink(course: Course, section: "clases" | "trabajos", week?: string) {
  const overview = courseOverviewHref(course);
  if (course.organizationMode !== "semanal") {
    return { href: `${overview}#${section}`, label: section === "clases" ? "Volver a clases" : "Volver a trabajos prácticos" };
  }
  if (!week) return { href: `${overview}#semanas`, label: course.sprintsEnabled ? "Volver a sprints" : "Volver a unidades" };
  const separator = overview.includes("?") ? "&" : "?";
  const id = encodeURIComponent(week);
  return { href: `${overview}${separator}unidad=${id}#unit-${id}`, label: course.sprintsEnabled ? "Volver al sprint" : "Volver a la unidad" };
}

export function studentCourseNavigation(course: Course, current = "resumen"): StudentCourseNavigationItem[] {
  const base = `/estudiantes/cursos/${course.id}`;
  const overview = courseOverviewHref(course);
  return [
    { href: overview, label: "Resumen", icon: "dashboard", isActive: current === "resumen" },
    ...(getCourseGame(course) ? [{ href: `${base}/aventura`, label: "Aventura", icon: "explore", isActive: current === "aventura" }] : []),
    ...courseLearningNavigation(course, overview, current),
    ...(course.contentsEnabled ? [{ href: `${base}/contenidos`, label: "Contenidos", icon: "library_books", isActive: current === "contenidos" }] : []),
    ...(course.examsEnabled ? [{ href: `${base}/parciales`, label: "Parciales", icon: "assignment", isActive: current === "parciales" }] : []),
    ...(course.preparationEnabled ? [{ href: `${base}/preparacion`, label: "Preparación", icon: "quiz", isActive: current === "preparacion" }] : []),
    ...(course.reviewsEnabled ? [{ href: `${base}/revisiones`, label: "Revisiones", icon: "event_available", isActive: current === "revisiones" }] : []),
    ...(course.surveysEnabled ? [{ href: `${base}/encuestas`, label: "Encuestas", icon: "poll", isActive: current === "encuestas" }] : []),
    { href: `${base}/consultas`, label: "Consultas", icon: "forum", isActive: current === "consultas" },
  ];
}

/** Match the destinations rendered by each course organization mode. */
export function courseLearningNavigation(course: Pick<Course, "organizationMode" | "sprintsEnabled">, base: string, current: string) {
  if (course.organizationMode === "semanal") {
    return [{ href: `${base}#semanas`, label: course.sprintsEnabled ? "Sprints" : "Unidades", icon: "view_agenda", isActive: current === "clases" || current === "trabajos" }];
  }
  return [
    { href: `${base}#clases`, label: course.organizationMode === "modulos_clases" ? "Módulos y clases" : "Clases", icon: "menu_book", isActive: current === "clases" },
    { href: `${base}#trabajos`, label: "Trabajos", icon: "assignment", isActive: current === "trabajos" },
  ];
}
