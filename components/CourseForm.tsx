'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Course, Class, Assignment, Inquiry } from '@/types';
import { createCourse, updateCourse } from '@/lib/actions-courses';
import RichTextEditor from '@/components/RichTextEditor';
import Link from 'next/link';
import { Button, useToast } from '@/components/ui';

interface CourseFormProps {
  compact?: boolean;
  course?: Course;
  availableClasses: Class[];
  availableAssignments: Assignment[];
  availableInquiries: Inquiry[];
}

function ContentSelection({ label, name, items, selected = [] }: { label: string; name: string; items: { id: string; title: string }[]; selected?: string[] }) {
  return <fieldset className="min-w-0 space-y-3">
    <legend className="text-sm font-semibold">{label}</legend>
    {items.length ? <div className="max-h-56 space-y-1 overflow-y-auto rounded-[var(--epixum-radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-2">{items.map((item) => <label key={item.id} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg p-3 text-sm hover:bg-[var(--color-surface-container)]"><input type="checkbox" name={name} value={item.id} defaultChecked={selected.includes(item.id)} className="mt-0.5 size-5 shrink-0" /><span>{item.title || "Sin título"}</span></label>)}</div> : <p className="rounded-xl bg-[var(--color-surface-container-lowest)] p-4 text-sm text-[var(--color-text-muted)]">Todavía no hay {label.toLocaleLowerCase("es")} para vincular.</p>}
    {items.length > 0 && <p className="text-xs text-[var(--color-text-muted)]">Marcá los elementos que pertenecen a este curso.</p>}
  </fieldset>;
}

export default function CourseForm({ 
  compact = false,
  course, 
  availableClasses, 
  availableAssignments, 
  availableInquiries 
}: CourseFormProps) {
  const router = useRouter();
  const { notify } = useToast();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [section, setSection] = useState('information');
  const feedbackRef = useRef<HTMLDivElement>(null);
  
  // Usar estado para la descripción del RichTextEditor
  const [description, setDescription] = useState(course?.description || '');
  const isEdit = !!course;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    const formData = new FormData(e.currentTarget);
    // Asegurarse de inyectar la descripción del editor en el form data
    formData.set('description', description);

    try {
      if (isEdit) {
        const result = await updateCourse(course.id, formData);
        if (!result.success) throw new Error(result.error);
        notify({ title: 'Curso actualizado', description: 'Los cambios ya están visibles.', tone: 'success' });
        router.push(`/admin/courses/${course.id}`);
      } else {
        const created = await createCourse(formData);
        notify({ title: 'Curso creado', description: 'El nuevo curso ya figura en el catálogo.', tone: 'success' });
        router.push(`/admin/courses/${created.id}/participants`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error al guardar el curso');
      setLoading(false);
      requestAnimationFrame(() => {
        feedbackRef.current?.focus();
        feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  };

  const inputClass = "mt-1 block w-full rounded-[var(--epixum-radius-md)] border border-[var(--color-outline)] bg-[var(--color-surface-container-lowest)] px-4 py-2.5 text-sm text-[var(--color-on-surface)] placeholder:text-[var(--color-text-muted)]";
  const labelClass = "mb-1 block text-sm font-bold text-[var(--color-on-surface)]";

  return (
    <form onSubmit={handleSubmit} className={compact ? "admin-course-form" : "space-y-6 p-6 md:p-8"} onInvalidCapture={event => {
      if (!compact) return;
      const target = event.target as HTMLElement;
      const invalidSection = target.closest<HTMLElement>('[data-course-form-section]')?.dataset.courseFormSection;
      if (invalidSection) {
        if (invalidSection !== section) event.preventDefault();
        setSection(invalidSection);
        requestAnimationFrame(() => target.focus());
      }
    }}>
      {compact && <div className="admin-form-tabs" role="tablist" aria-label="Configuración del curso">{[
        ['information', 'Información'], ['tools', 'Herramientas'], ['content', 'Contenido vinculado'],
      ].map(([value, label]) => <button key={value} id={`course-form-tab-${value}`} type="button" role="tab" tabIndex={section === value ? 0 : -1} aria-selected={section === value} aria-controls={`course-form-panel-${value}`} onClick={() => setSection(value)} onKeyDown={event => {
        const tabs = ['information', 'tools', 'content'];
        const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!offset && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[2] : tabs[(tabs.indexOf(value) + offset + tabs.length) % tabs.length];
        setSection(next);
        event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#course-form-tab-${next}`)?.focus();
      }}>{label}</button>)}</div>}
      <div className={compact ? 'admin-course-form-section' : 'space-y-6'} data-course-form-section="information" id={compact ? 'course-form-panel-information' : undefined} role={compact ? 'tabpanel' : undefined} aria-labelledby={compact ? 'course-form-tab-information' : undefined} hidden={compact && section !== 'information'}>
      <div>
        <label htmlFor="title" className={labelClass}>Título del Curso *</label>
        <input
          type="text"
          id="title"
          name="title"
          required
          defaultValue={course?.title}
          className={inputClass}
        />
      </div>

      <div>
        <label className={labelClass}>Descripción</label>
        <div className="overflow-hidden rounded-[var(--epixum-radius-md)] border border-[var(--color-outline)] bg-[var(--color-surface-container-lowest)]">
          <RichTextEditor 
            content={description} 
            onChange={setDescription} 
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div>
          <label htmlFor="startDate" className={labelClass}>Fecha de Inicio</label>
          <input
            type="date"
            id="startDate"
            name="startDate"
            defaultValue={course?.startDate ? new Date(course.startDate).toISOString().split('T')[0] : ''}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="endDate" className={labelClass}>Fecha de Finalización</label>
          <input
            type="date"
            id="endDate"
            name="endDate"
            defaultValue={course?.endDate ? new Date(course.endDate).toISOString().split('T')[0] : ''}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="status" className={labelClass}>Estado</label>
          <select
            id="status"
            name="status"
            defaultValue={course?.status || 'borrador'}
            className={inputClass}
          >
            <option value="borrador">Borrador</option>
            <option value="en curso">En Curso</option>
            <option value="finalizado">Finalizado</option>
          </select>
        </div>
      </div>

      <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
        <label htmlFor="organizationMode" className={labelClass}>Organización del curso</label>
        <select
          id="organizationMode"
          name="organizationMode"
          defaultValue={course?.sprintsEnabled && course.organizationMode === 'semanal' ? 'sprints' : course?.organizationMode || 'tradicional'}
          className={inputClass}
        >
          <option value="tradicional">Tradicional · listas de clases, trabajos y consultas</option>
          <option value="semanal">Por unidades</option>
          <option value="sprints">Por módulos y sprints</option>
          <option value="modulos_clases">Por módulos y clases</option>
        </select>
        <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
          Cambiar la modalidad no crea ni elimina contenido. La organización por unidades existente se conserva si después volvés a activarla.
        </p>
      </div>

      </div>
      <div className={compact ? 'admin-course-tools admin-course-form-section' : 'space-y-6'} data-course-form-section="tools" id={compact ? 'course-form-panel-tools' : undefined} role={compact ? 'tabpanel' : undefined} aria-labelledby={compact ? 'course-form-tab-tools' : undefined} hidden={compact && section !== 'tools'}>
      <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
        <label className="flex cursor-pointer items-start gap-3" htmlFor="aiPreevaluationEnabled">
          <input
            type="checkbox"
            id="aiPreevaluationEnabled"
            name="aiPreevaluationEnabled"
            value="true"
            defaultChecked={course?.aiPreevaluationEnabled ?? false}
            className="mt-1 size-5 rounded border-[var(--color-outline)] text-[var(--color-primary)]"
          />
          <span>
            <span className="block text-sm font-bold text-[var(--color-on-surface)]">Habilitar preevaluación asistida por IA</span>
            <span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">
              Los docentes podrán configurar cada TP para analizar entregas de repositorios públicos de GitHub. Deshabilitarla conserva configuraciones e intentos previos.
            </span>
          </span>
        </label>
      </div>

      <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
        <label className="flex cursor-pointer items-start gap-3" htmlFor="contentsEnabled">
          <input
            type="checkbox"
            id="contentsEnabled"
            name="contentsEnabled"
            value="true"
            defaultChecked={course?.contentsEnabled ?? false}
            className="mt-1 size-5 rounded border-[var(--color-outline)] text-[var(--color-primary)]"
          />
          <span>
            <span className="block text-sm font-bold text-[var(--color-on-surface)]">Habilitar contenidos</span>
            <span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">
              Añade una sección independiente para materiales ordenados manualmente. Si la deshabilitás, los contenidos y sus recursos se conservan ocultos hasta volver a activarla.
            </span>
          </span>
        </label>
      </div>

      <div className="rounded-xl border border-[var(--color-outline-variant)] p-5">
        <label className="flex items-start gap-3" htmlFor="examsEnabled">
          <input type="checkbox" id="examsEnabled" name="examsEnabled" value="true" defaultChecked={course?.examsEnabled ?? false} className="mt-1 size-5" />
          <span><span className="block font-bold">Habilitar parciales</span><span className="mt-1 block text-sm text-[var(--color-text-muted)]">Evaluaciones con cámara obligatoria, guardado automático y fechas de activación y cierre. Administradores y docentes del curso pueden gestionarlas. Deshabilitar conserva los intentos.</span></span>
        </label>
      </div>

      <section className="space-y-5 border-t border-[var(--color-outline-variant)] pt-5" aria-label="Herramientas adicionales">
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="outcomesEnabled">
            <input type="checkbox" id="outcomesEnabled" name="outcomesEnabled" value="true" defaultChecked={course?.outcomesEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)]" />
            <span><span className="block text-sm font-bold">Habilitar resultados de cursada</span><span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Los docentes podrán preparar y publicar el resultado final de cada alumno, con nota y devolución opcionales. Cada alumno verá solamente su resultado publicado. Deshabilitar conserva los datos y el historial.</span></span>
          </label>
        </div>
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="surveysEnabled">
            <input type="checkbox" id="surveysEnabled" name="surveysEnabled" value="true" defaultChecked={course?.surveysEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)]" />
            <span><span className="block text-sm font-bold">Habilitar encuestas</span><span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Los docentes del curso podrán diseñar encuestas anónimas o identificadas para sus alumnos y consultar resultados. Deshabilitar conserva las encuestas y respuestas.</span></span>
          </label>
        </div>
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="onboardingEnabled">
            <input type="checkbox" id="onboardingEnabled" name="onboardingEnabled" value="true" defaultChecked={course?.onboardingEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)]" />
            <span><span className="block text-sm font-bold">Habilitar onboarding de IA</span><span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Verificación de datos, encuesta inicial y requisitos para prácticas en vivo con IA. Requiere conocimientos previos. Deshabilitar conserva las respuestas.</span></span>
          </label>
        </div>
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="reviewsEnabled">
            <input type="checkbox" id="reviewsEnabled" name="reviewsEnabled" value="true" defaultChecked={course?.reviewsEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)] text-[var(--color-primary)]" />
            <span><span className="block text-sm font-bold">Habilitar revisiones por turnos</span><span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Los docentes crean revisiones y horarios; los alumnos reservan turnos hasta aprobar. Deshabilitar conserva las reservas y devoluciones, pero oculta la agenda.</span></span>
          </label>
        </div>
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="preparationEnabled">
            <input type="checkbox" id="preparationEnabled" name="preparationEnabled" value="true" defaultChecked={course?.preparationEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)] text-[var(--color-primary)]" />
            <span><span className="block text-sm font-bold">Habilitar preparación</span><span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Incluye simulaciones de parciales y exámenes de opción múltiple con duración y nota de 0 a 10. Administradores y docentes del curso gestionan cuestionarios y consultan resultados. Deshabilitar conserva el historial.</span></span>
          </label>
        </div>
        <div className="rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-5">
          <label className="flex cursor-pointer items-start gap-3" htmlFor="interactiveClassesEnabled">
            <input type="checkbox" id="interactiveClassesEnabled" name="interactiveClassesEnabled" value="true" defaultChecked={course?.interactiveClassesEnabled ?? false} className="mt-1 size-5 rounded border-[var(--color-outline)] text-[var(--color-primary)]" />
            <span>
              <span className="block text-sm font-bold">Habilitar clases interactivas</span>
              <span className="mt-1 block text-sm text-[var(--color-on-surface-variant)]">Los docentes podrán preparar pantallas y actividades y asociarlas a las clases del curso. Al deshabilitar, los materiales se conservan y quedan ocultos.</span>
            </span>
          </label>
        </div>

      </section>
      </div>
      <section className={compact ? 'admin-course-form-section' : 'space-y-5'} data-course-form-section="content" id={compact ? 'course-form-panel-content' : undefined} role={compact ? 'tabpanel' : undefined} aria-labelledby={compact ? 'course-form-tab-content' : 'course-links-title'} hidden={compact && section !== 'content'}>
        <div><h2 id="course-links-title" className="font-headline text-lg font-bold">Contenido vinculado</h2><p className="mt-1 text-sm text-[var(--color-text-muted)]">Seleccioná las clases, trabajos y consultas que pertenecen al curso.</p></div>
        <div className="grid gap-5 xl:grid-cols-2">
          <ContentSelection label="Clases" name="classes" items={availableClasses} selected={course?.classes} />
          <ContentSelection label="Trabajos prácticos" name="assignments" items={availableAssignments} selected={course?.assignments} />
          <ContentSelection label="Consultas" name="inquiries" items={availableInquiries} selected={course?.inquiries} />
        </div>
      </section>

      <div className="admin-form-footer flex flex-col-reverse justify-end gap-3 pt-6 sm:flex-row">
        {error && (
          <div
            ref={feedbackRef}
            className="w-full rounded-[var(--epixum-radius-md)] bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)] p-4 text-sm font-medium text-[var(--color-error)] sm:mr-auto sm:w-auto sm:flex-1"
            role="alert"
            tabIndex={-1}
          >
            {error}
          </div>
        )}
        <Link
          href="/admin/courses"
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--color-surface-container-highest)] px-5 text-sm font-bold text-[var(--color-on-surface)]"
        >
          Cancelar
        </Link>
        <Button
          type="submit"
          isPending={loading}
          pendingLabel="Guardando…"
        >
          {isEdit ? 'Actualizar curso' : 'Crear curso'}
        </Button>
      </div>
    </form>
  );
}
