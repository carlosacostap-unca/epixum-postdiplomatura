'use client';

import Link from 'next/link';
import { useState, useTransition, type ReactNode } from 'react';
import { Button, Card, CardContent, Field, Select } from '@/components/ui';
import { saveClassStages } from '@/lib/actions-class-stages';
import type { ClassStages, StageActivity } from '@/lib/class-stages';

interface Props {
  courseId: string;
  lessonId: string;
  stages: ClassStages | null;
  quizzes: StageActivity[];
  assignments: StageActivity[];
  preparationEnabled: boolean;
  aiEnabled: boolean;
  resources: ReactNode;
}

function ActivityField({ name, label, selected, options }: {
  name: string; label: string; selected?: string; options: StageActivity[];
}) {
  return <Field id={name} label={label}>
    <Select name={name} form="class-stages-form" defaultValue={selected || ''}>
      <option value="">Sin vincular</option>
      {selected && !options.some(item => item.id === selected) && <option value={selected}>Actividad vinculada actualmente no disponible</option>}
      {options.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
    </Select>
  </Field>;
}

export function ClassStageEditor({ courseId, lessonId, stages, quizzes, assignments, preparationEnabled, aiEnabled, resources }: Props) {
  const [pending, start] = useTransition();
  const [feedback, setFeedback] = useState('');
  const base = `/docentes/cursos/${courseId}`;
  return <div className="space-y-5">
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Antes del encuentro</h2>
      <p>Agregá los apuntes y videos para preparar esta clase.</p>
      {resources}
      <ActivityField name="quiz" label="Cuestionario de teoría" selected={stages?.quiz} options={quizzes} />
      {preparationEnabled ? <Link className="underline" href={base + '/preparacion/nueva'}>Crear un cuestionario de opción múltiple sin límite de tiempo</Link>
        : <p>Para vincular un cuestionario, Administración debe habilitar Preparación en el curso.</p>}
    </CardContent></Card>
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Encuentro en vivo</h2>
      <Field id="meetingUrls" label="Enlaces para ingresar" hint="Escribí una dirección por línea.">
        <textarea form="class-stages-form" name="meetingUrls" rows={3} maxLength={8000} defaultValue={stages?.meetingUrls || ''} className="w-full rounded-xl border p-3" />
      </Field>
    </CardContent></Card>
    <Card><CardContent className="space-y-4">
      <h2 className="font-headline text-2xl font-bold">Después del encuentro</h2>
      <ActivityField name="assignment" label="Trabajo con evaluación por IA" selected={stages?.assignment} options={assignments} />
      {aiEnabled ? <p>Elegí un trabajo con rúbrica activa y preevaluación automática. Podés configurar la devolución desde el <Link className="underline" href={base + '#trabajos'}>listado de trabajos</Link> o <Link className="underline" href={base + '/tps/nuevo'}>crear un trabajo</Link>.</p>
        : <p>Para vincular un trabajo, Administración debe habilitar la preevaluación con IA en el curso.</p>}
    </CardContent></Card>
    <form id="class-stages-form" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setFeedback('');
      start(async () => {
        try {
          const result = await saveClassStages(courseId, lessonId, data);
          setFeedback(result.error || 'Etapas guardadas.');
        } catch { setFeedback('No se pudo conectar con el servidor. Volvé a intentar.'); }
      });
    }}>
      <Button type="submit" isPending={pending}>Guardar etapas</Button>
      <p role="status" className="mt-2">{feedback}</p>
    </form>
  </div>;
}
