'use client';

import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { requestAIPreevaluation } from '@/app/actions/openai';
import { updateDeliveryEvaluation } from '@/lib/actions';
import type { AIPreevaluationDTO } from '@/lib/ai-preevaluation-service';
import { buildAIPreevaluationFeedback } from '@/lib/ai-preevaluation-report';
import type { AIVerdict } from '@/types';
import { Badge, Button, Card, CardContent, ConfirmDialog, Field, Select, useToast } from '@/components/ui';
import { useReviewEditing } from '@/components/teacher/ReviewWorkspace';

interface Props {
  submission?: ReactNode;
  deliveryId: string;
  submissionVersion: number;
  aiEligible: boolean;
  sourceType?: 'github' | 'documents';
  repositoryUrl?: string;
  repositoryFullName?: string;
  commitSha?: string;
  captureSource?: 'student-submission' | 'student-update' | 'legacy-first-evaluation';
  providerStatus: { openaiConfigured: boolean; githubTokenConfigured: boolean; githubPublicAccessAvailable: boolean };
  initialAttempt: AIPreevaluationDTO | null;
  initialGrade?: number | null;
  initialFeedback?: string;
  initialVerdict?: AIVerdict;
  initialStatus?: 'pending' | 'draft' | 'published';
}

const sourceCopy = {
  'student-submission': 'capturado al entregar',
  'student-update': 'capturado al actualizar la entrega',
  'legacy-first-evaluation': 'capturado al solicitar la primera preevaluación',
};

export default function AIPreevaluationClient(props: Props) {
  const [attempt, setAttempt] = useState(props.initialAttempt);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const hasSavedEvaluation = props.initialStatus === 'draft' || props.initialStatus === 'published';
  const [feedback, setFeedback] = useState(() => {
    if (props.initialFeedback || hasSavedEvaluation) return props.initialFeedback || '';
    const initial = props.initialAttempt;
    return initial?.status === 'completed' && initial.result
      ? buildAIPreevaluationFeedback({ ...initial, result: initial.result })
      : '';
  });
  const [grade, setGrade] = useState(props.initialGrade !== null && props.initialGrade !== undefined
    ? String(props.initialGrade)
    : !hasSavedEvaluation && props.initialAttempt?.result?.suggestedGrade !== null && props.initialAttempt?.result?.suggestedGrade !== undefined
      ? String(props.initialAttempt.result.suggestedGrade)
      : '');
  const [verdict, setVerdict] = useState<AIVerdict | ''>(props.initialVerdict || (!hasSavedEvaluation ? props.initialAttempt?.result?.verdict : undefined) || '');
  const [saving, setSaving] = useState<'draft' | 'published' | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [currentStatus, setCurrentStatus] = useState(props.initialStatus || 'pending');
  const [savedEvaluation, setSavedEvaluation] = useState(() => ({ feedback: props.initialFeedback || '', grade: props.initialGrade == null ? '' : String(props.initialGrade), verdict: props.initialVerdict || '' }));
  const dirty = feedback !== savedEvaluation.feedback || grade !== savedEvaluation.grade || verdict !== savedEvaluation.verdict;
  const busy = processing || saving !== null;
  useReviewEditing({ dirty, busy });
  const { notify } = useToast();

  async function preevaluate() {
    if (busy) return;
    setProcessing(true);
    setError('');
    try {
      const result = await requestAIPreevaluation(props.deliveryId);
      if (!result.success) {
        setError(result.error);
        if (result.attempt) setAttempt(result.attempt);
        return;
      }
      setAttempt(result.attempt);
      if (result.attempt.result) {
        setFeedback(buildAIPreevaluationFeedback({ ...result.attempt, result: result.attempt.result }));
        setGrade(result.attempt.result.suggestedGrade === null ? '' : String(result.attempt.result.suggestedGrade));
        setVerdict(result.attempt.result.verdict);
      }
    } catch {
      setError('No se pudo solicitar la preevaluación. Intentá nuevamente.');
    } finally {
      setProcessing(false);
    }
  }

  async function save(status: 'draft' | 'published') {
    if (busy) return;
    if (status === 'published' && (!feedback.trim() || !verdict)) {
      setError('Para publicar, completá la devolución y seleccioná un veredicto.');
      setConfirmPublish(false);
      return;
    }
    const numericGrade = grade.trim() === '' ? null : Number(grade);
    if (numericGrade !== null && !Number.isFinite(numericGrade)) { setError('La nota debe ser un número o quedar vacía.'); return; }
    setSaving(status);
    setError('');
    try {
      const result = await updateDeliveryEvaluation(props.deliveryId, numericGrade, feedback.trim(), verdict || undefined, status, props.submissionVersion, attempt?.status === 'completed' ? attempt.id : undefined);
      if (!result.success) { setError(result.error || 'No se pudo guardar la evaluación.'); return; }
      if (attempt?.status === 'completed') setAttempt({ ...attempt, adoptedAt: new Date().toISOString(), adoptedAs: status, publishedAutomatically: false });
      setSavedEvaluation({ feedback, grade, verdict });
      setCurrentStatus(status);
      notify(status === 'published' ? { title: 'Evaluación publicada', tone: 'success' } : { title: 'Borrador guardado', tone: 'info' });
    } catch {
      setError('No se pudo guardar la evaluación. Conservamos tus cambios para que vuelvas a intentar.');
    } finally {
      setSaving(null);
      setConfirmPublish(false);
    }
  }

  const effectiveCommit = attempt?.commitSha || props.commitSha;
  const effectiveSource = attempt?.captureSource || props.captureSource;
  const documents = (attempt?.sourceType || props.sourceType) === 'documents';

  return <div className={props.submission ? 'grid items-start gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(22rem,1fr)]' : 'space-y-6'}>
    <div className="min-w-0 space-y-6">
    {props.submission}
    {props.aiEligible && <Card>
      <CardContent className="space-y-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div><h2 className="font-headline text-2xl font-bold">Sugerencia de preevaluación con IA</h2><p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">{documents ? 'Lee los informes entregados y aplica la rúbrica. El docente conserva la decisión final.' : 'Analiza el commit capturado sin ejecutar el código. El docente conserva la decisión final.'}</p></div>
          <Badge tone={attempt?.status === 'completed' ? 'success' : attempt?.status === 'failed' ? 'error' : attempt?.status === 'processing' ? 'warning' : 'neutral'}>{attempt?.status === 'completed' ? 'Lista para revisar' : attempt?.status === 'failed' ? 'Fallida' : attempt?.status === 'processing' ? 'Procesando' : 'Sin solicitar'}</Badge>
        </div>

        <div className="grid gap-3 rounded-[var(--epixum-radius-lg)] bg-[var(--color-surface-container-high)] p-4 text-sm sm:grid-cols-2">
          <p><span className="font-bold">{documents ? 'Informe:' : 'Repositorio:'}</span> {documents ? `versión ${props.submissionVersion}` : props.repositoryFullName || props.repositoryUrl}</p>
          <p><span className="font-bold">{documents ? 'Huella SHA-256:' : 'Commit:'}</span> <code>{documents ? attempt?.sourceDigest?.slice(0, 12) || 'se calculará al solicitar' : effectiveCommit ? effectiveCommit.slice(0, 12) : 'se capturará al solicitar'}</code></p>
          {!documents && effectiveSource && <p className="sm:col-span-2 text-[var(--color-on-surface-variant)]">Origen: {sourceCopy[effectiveSource]}.</p>}
        </div>
        {effectiveSource === 'legacy-first-evaluation' && <p className="rounded-[var(--epixum-radius-md)] bg-[var(--color-warning)]/10 p-4 text-sm">Advertencia: esta entrega era heredada. El commit se fijó al iniciar la primera preevaluación y puede no coincidir con el estado original de la fecha de entrega.</p>}
        {!props.providerStatus.openaiConfigured && <p role="status" className="rounded-[var(--epixum-radius-md)] bg-[var(--color-error)]/10 p-4 text-sm text-[var(--color-error)]">OpenAI no está configurado en el servidor. La evaluación manual sigue disponible.</p>}
        {!documents && !props.providerStatus.githubTokenConfigured && <p className="text-sm text-[var(--color-on-surface-variant)]">GitHub se consultará sin token; el piloto puede encontrar límites compartidos más bajos.</p>}
        {documents && <p className="text-sm text-[var(--color-on-surface-variant)]">Admite PDF, DOCX, TXT, Markdown y Google Docs públicos. Las imágenes y la paginación de un DOCX requieren revisión docente; podés usar PDF para incluirlas.</p>}
        {attempt?.errorMessage && !error && <p role="alert" className="rounded-[var(--epixum-radius-md)] bg-[var(--color-error)]/10 p-4 text-sm text-[var(--color-error)]">{attempt.errorMessage}</p>}
        <Button onClick={preevaluate} isPending={processing} pendingLabel={documents ? 'Analizando informe…' : 'Analizando repositorio…'} disabled={busy || !props.providerStatus.openaiConfigured} leadingIcon={<span className="material-symbols-outlined">auto_awesome</span>}>{attempt ? 'Solicitar nueva preevaluación' : 'Solicitar preevaluación con IA'}</Button>

        {attempt?.coverage && <section className="space-y-3"><h3 className="font-bold">Cobertura analizada</h3><div className="grid gap-3 text-sm sm:grid-cols-3"><p><span className="font-bold">Archivos incluidos:</span> {attempt.coverage.includedFiles.length}</p><p><span className="font-bold">Omitidos:</span> {attempt.coverage.omittedFiles.length}</p><p><span className="font-bold">Texto enviado:</span> {Math.ceil(attempt.coverage.includedBytes / 1024)} KiB</p></div>{attempt.coverage.partial && <details><summary className="cursor-pointer text-sm font-bold">Ver archivos omitidos</summary><ul className="mt-2 max-h-48 space-y-1 overflow-auto text-xs text-[var(--color-on-surface-variant)]">{attempt.coverage.omittedFiles.map((item) => <li key={`${item.path}-${item.reason}`}><code>{item.path}</code>: {item.reason}</li>)}</ul></details>}</section>}

        {attempt?.result && <section className="space-y-5 border-t border-[var(--color-outline-variant)] pt-5">
          <div className="flex flex-wrap gap-3"><Badge tone={attempt.result.verdict === 'Aprobado' ? 'success' : attempt.result.verdict === 'Desaprobado' ? 'error' : 'warning'}>{attempt.result.verdict}</Badge>{attempt.result.suggestedGrade !== null && <Badge tone="info">Nota sugerida: {attempt.result.suggestedGrade}</Badge>}<Badge>Modelo {attempt.model}</Badge></div>
          <div><h3 className="font-bold">Resultados por criterio</h3><div className="mt-3 space-y-3">{attempt.result.criteria.map((criterion) => <article key={criterion.criterionId} className="rounded-[var(--epixum-radius-md)] bg-[var(--color-surface-container-high)] p-4"><p className="font-bold">{criterion.criterion} · {criterion.outcome.replaceAll('_', ' ')}</p><p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">{criterion.observation}</p></article>)}</div></div>
          {attempt.result.strengths.length > 0 && <div><h3 className="font-bold">Fortalezas</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{attempt.result.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div>}
          {attempt.result.corrections.length > 0 && <div><h3 className="font-bold">Correcciones necesarias</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{attempt.result.corrections.map((item) => <li key={item}>{item}</li>)}</ul></div>}
          {attempt.result.warnings.length > 0 && <div><h3 className="font-bold">Advertencias</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{attempt.result.warnings.map((item) => <li key={item}>{item}</li>)}</ul></div>}
          <div><h3 className="font-bold">Mensaje propuesto</h3><div className="reading-content prose prose-invert mt-2 rounded-[var(--epixum-radius-md)] bg-[var(--color-surface-container-high)] p-4 text-sm"><ReactMarkdown remarkPlugins={[remarkGfm]}>{attempt.result.proposedMessage}</ReactMarkdown></div></div>
          <Button variant="ghost" disabled={busy} onClick={() => { setAttempt(null); setFeedback(savedEvaluation.feedback); setGrade(savedEvaluation.grade); setVerdict(savedEvaluation.verdict as AIVerdict | ''); }}>Descartar sugerencia</Button>
          {attempt.adoptedAt && <p className="text-sm text-[var(--color-on-surface-variant)]">{attempt.publishedAutomatically ? 'La evaluación se publicó automáticamente.' : `Esta sugerencia fue adoptada como ${attempt.adoptedAs === 'published' ? 'evaluación publicada' : 'borrador'}.`}</p>}
        </section>}
      </CardContent>
    </Card>}
    </div>

    <Card className={props.submission ? 'self-start xl:sticky xl:top-24 xl:max-h-[calc(100dvh-7rem)] xl:overflow-y-auto' : undefined}><CardContent className="space-y-5">
      <div><h2 className="font-headline text-2xl font-bold">Evaluación oficial</h2><p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">Podés redactar tu devolución o editar la sugerencia antes de guardarla o publicarla.</p></div>
      {error && <p role="alert" className="rounded-[var(--epixum-radius-md)] bg-[var(--color-error)]/10 p-3 text-sm text-[var(--color-error)]">{error}</p>}
      <div className="grid gap-4 sm:grid-cols-[8rem_minmax(0,1fr)]"><Field label="Nota opcional" id="official-grade"><input id="official-grade" type="number" step="0.01" disabled={busy} value={grade} onChange={(event) => setGrade(event.target.value)} className="w-full rounded-[var(--epixum-radius-md)] border border-[var(--color-outline)] bg-[var(--color-surface-container-lowest)] px-4 py-2.5" /></Field><Field label="Veredicto" id="official-verdict"><Select id="official-verdict" disabled={busy} value={verdict} onChange={(event) => setVerdict(event.target.value as AIVerdict | '')}><option value="">Seleccionar</option><option value="Aprobado">Aprobado</option><option value="Desaprobado">Desaprobado</option><option value="Corregir y reenviar">Corregir y reenviar</option></Select></Field></div>
      <Field label="Devolución para el estudiante" id="official-feedback"><textarea id="official-feedback" rows={10} disabled={busy} value={feedback} onChange={(event) => setFeedback(event.target.value)} className="w-full resize-y rounded-[var(--epixum-radius-md)] border border-[var(--color-outline)] bg-[var(--color-surface-container-lowest)] p-4" /></Field>
      <p className="text-sm text-[var(--color-on-surface-variant)]">{attempt?.studentFeedbackMode === 'message_only' ? 'La devolución contiene solo el mensaje para el alumno. El detalle de criterios y cobertura está disponible en la revisión docente.' : 'Las nuevas sugerencias incorporan el mensaje y el informe detallado.'} Podés editar todo el texto. Revisá su coherencia con la nota y el veredicto: el estudiante verá exactamente la devolución que confirmes.</p>
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 space-y-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-5 py-4 md:-mx-6 md:px-6">
        <p role="status" className="text-sm text-[var(--color-on-surface-variant)]">Estado actual: {currentStatus === 'published' ? 'publicada' : currentStatus === 'draft' ? 'borrador' : 'sin publicar'}.{dirty ? ' Tenés cambios sin guardar.' : ' Sin cambios pendientes.'}</p>
        <div className="flex flex-wrap justify-end gap-3">{currentStatus !== 'published' && <Button variant="secondary" disabled={busy} onClick={() => save('draft')} isPending={saving === 'draft'} pendingLabel="Guardando…">Guardar borrador</Button>}<Button disabled={busy} onClick={() => setConfirmPublish(true)} isPending={saving === 'published'} pendingLabel="Publicando…">Publicar evaluación</Button></div>
      </div>
    </CardContent></Card>
    <ConfirmDialog open={confirmPublish} onOpenChange={setConfirmPublish} title="Publicar evaluación" description="El veredicto, la nota si existe y todo el texto de la devolución que hayas revisado quedarán visibles para el estudiante." confirmLabel="Publicar ahora" isPending={saving === 'published'} onConfirm={() => save('published')} />
  </div>;
}
