import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui";
import CourseForm from "./CourseForm";
import type { Course } from "@/types";
import { updateCourse } from "@/lib/actions-courses";

const mocks = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/actions-courses", () => ({ createCourse: vi.fn(), updateCourse: vi.fn() }));
vi.mock("@/components/RichTextEditor", () => ({ default: () => <div data-testid="editor" /> }));

const course: Course = {
  id: "course-1",
  collectionId: "courses",
  collectionName: "courses",
  created: "2026-08-09 00:00:00.000Z",
  updated: "2026-08-09 00:00:00.000Z",
  title: "Curso existente",
  description: "Descripción",
  status: "en curso",
  organizationMode: "tradicional",
  enrollmentMode: "clave",
  teachers: [],
  classes: [],
  assignments: [],
  inquiries: [],
};

describe("CourseForm", () => {
  it("permite cambiar de módulos y sprints a módulos y clases", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: true, courseId: course.id });
    render(<ToastProvider><CourseForm course={{ ...course, organizationMode: "semanal", sprintsEnabled: true }} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    const select = screen.getByLabelText("Organización del curso");
    expect(select).toHaveValue("sprints");
    await user.selectOptions(select, "Por módulos y clases");
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));
    expect(vi.mocked(updateCourse).mock.lastCall?.[1].get("organizationMode")).toBe("modulos_clases");
  });
  it("conserva los valores de las secciones ocultas al guardar la configuración compacta", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: true, courseId: course.id });
    render(<ToastProvider><CourseForm compact course={{ ...course, contentsEnabled: true }} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    await user.clear(screen.getByLabelText(/Título del Curso/));
    await user.type(screen.getByLabelText(/Título del Curso/), "Título actualizado");
    screen.getByRole("tab", { name: "Información" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Herramientas" })).toHaveFocus();
    await user.click(screen.getByRole("checkbox", { name: /habilitar encuestas/i }));
    await user.click(screen.getByRole("tab", { name: "Contenido vinculado" }));
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));
    const sent = vi.mocked(updateCourse).mock.calls.at(-1)?.[1];
    expect(sent?.get("title")).toBe("Título actualizado");
    expect(sent?.get("contentsEnabled")).toBe("true");
    expect(sent?.get("surveysEnabled")).toBe("true");
    expect(sent?.get("organizationMode")).toBe("tradicional");
  });

  it("abre la sección del campo obligatorio si se intenta guardar desde otra sección", async () => {
    const user = userEvent.setup();
    render(<ToastProvider><CourseForm compact availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    await user.click(screen.getByRole("tab", { name: "Herramientas" }));
    await user.click(screen.getByRole("button", { name: "Crear curso" }));
    expect(screen.getByRole("tab", { name: "Información" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText(/Título del Curso/)).toBeVisible();
  });
  it("permite vincular varios contenidos con casillas y conserva el contrato de guardado", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: true, courseId: course.id });
    const base = { collectionId: "classes", collectionName: "classes", created: "", updated: "", description: "", date: "" };
    render(<ToastProvider><CourseForm course={{ ...course, classes: ["class-1"] }} availableClasses={[{ ...base, id: "class-1", title: "Clase inicial" }, { ...base, id: "class-2", title: "Clase siguiente" }]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.getByRole("checkbox", { name: "Clase inicial" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Clase siguiente" }));
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));
    const sent = vi.mocked(updateCourse).mock.calls.at(-1)?.[1];
    expect(sent?.getAll("classes")).toEqual(["class-1", "class-2"]);
  });

  it("permite vincular varios contenidos con casillas y conserva el contrato de guardado", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: true, courseId: course.id });
    const base = { collectionId: "classes", collectionName: "classes", created: "", updated: "", description: "", date: "" };
    render(<ToastProvider><CourseForm course={{ ...course, classes: ["class-1"] }} availableClasses={[{ ...base, id: "class-1", title: "Clase inicial" }, { ...base, id: "class-2", title: "Clase siguiente" }]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.getByRole("checkbox", { name: "Clase inicial" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Clase siguiente" }));
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));
    const sent = vi.mocked(updateCourse).mock.calls.at(-1)?.[1];
    expect(sent?.getAll("classes")).toEqual(["class-1", "class-2"]);
  });

  it("muestra contenidos deshabilitados por defecto y explica que conserva los datos", () => {
    render(<ToastProvider><CourseForm availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.getByRole("checkbox", { name: /habilitar contenidos/i })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /habilitar encuestas/i })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /habilitar resultados de cursada/i })).not.toBeChecked();
    expect(screen.getByText(/contenidos y sus recursos se conservan ocultos/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /habilitar preevaluación asistida por ia/i })).not.toBeChecked();
  });

  it("refleja la habilitación administrativa de IA guardada", () => {
    render(<ToastProvider><CourseForm course={{ ...course, aiPreevaluationEnabled: true }} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.getByRole("checkbox", { name: /habilitar preevaluación asistida por ia/i })).toBeChecked();
  });

  it("refleja la configuración guardada del curso", () => {
    render(<ToastProvider><CourseForm course={{ ...course, contentsEnabled: true }} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.getByRole("checkbox", { name: /habilitar contenidos/i })).toBeChecked();
  });

  it("separa docentes y acceso de la configuración general", () => {
    render(<ToastProvider><CourseForm availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    expect(screen.queryByLabelText("Docentes Asignados")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Modalidad de matrícula")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Clave de matriculación")).not.toBeInTheDocument();
  });

  it("envía la actualización al presionar el botón", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: true, courseId: course.id });

    render(<ToastProvider><CourseForm course={course} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));

    expect(updateCourse).toHaveBeenCalledWith("course-1", expect.any(FormData));
    expect(mocks.push).toHaveBeenCalledWith("/admin/courses/course-1");
  });

  it("muestra el error junto al botón cuando la actualización falla", async () => {
    const user = userEvent.setup();
    vi.mocked(updateCourse).mockResolvedValue({ success: false, error: "No tienes permisos para administrar cursos" });
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });

    render(<ToastProvider><CourseForm course={course} availableClasses={[]} availableAssignments={[]} availableInquiries={[]} /></ToastProvider>);
    await user.click(screen.getByRole("button", { name: "Actualizar curso" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No tienes permisos para administrar cursos");
    expect(screen.getByRole("button", { name: "Actualizar curso" })).toBeEnabled();
  });
});
