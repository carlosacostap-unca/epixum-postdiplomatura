import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReviewAgenda } from './ReviewAgenda';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
const mocks = vi.hoisted(() => ({ reserve: vi.fn().mockResolvedValue({ success: true }), reschedule: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock('@/lib/actions-review-appointments', () => ({ reserveReviewAction: mocks.reserve, rescheduleReviewBlockAction: mocks.reschedule }));

const data = {
  course: { id: 'course', teachers: ['teacher'] },
  review: { id: 'review', course: 'course', number: 1, title: 'Revisión', instructions: '', revision: '1', open: true },
  blocks: [], slots: [{ id: 'slot', teacher: 'teacher', startsAt: '2026-01-01T12:00:00Z', endsAt: '2026-01-01T12:15:00Z' }],
  bookings: [{ id: 'booking', slot: 'slot', student: 'student', status: 'passed', feedback: 'Buen trabajo' }],
  names: { student: 'Alumno', teacher: 'Docente' }, teachers: [{ id: 'teacher', name: 'Docente' }],
  teacherNotes: { booking: 'Observación interna confidencial' }, now: Date.parse('2026-01-02T00:00:00Z'),
} as unknown as Parameters<typeof ReviewAgenda>[0]['data'];

const studentBlock = {
  id: 'block', active: true, teacher: 'teacher', duration: 15,
  startsAt: '2026-01-03T12:00:00Z', endsAt: '2026-01-03T13:00:00Z',
  lastSlotStart: Date.parse('2026-01-03T12:45:00Z'),
  lastFreeSlotStart: Date.parse('2026-01-03T12:30:00Z'),
};

describe('resultado y notas privadas del turno', () => {
  beforeEach(() => { mocks.reserve.mockReset().mockResolvedValue({ success: true }); mocks.reschedule.mockReset().mockResolvedValue({ success: true }); });
  afterEach(() => vi.useRealTimers());
  it.each([
    ['2026-01-01T11:59:59.999Z', false],
    ['2026-01-01T12:00:00Z', true],
    ['2026-01-01T12:07:00Z', true],
    ['2026-01-01T12:15:00Z', true],
    ['2026-01-01T13:00:00Z', true],
  ])('habilita la evaluación docente desde el inicio, a las %s: %s', (now, enabled) => {
    const agenda = { ...data, now: Date.parse(now), bookings: data.bookings.map(booking => ({ ...booking, status: 'reserved' })) } as typeof data;
    render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: /^Ver detalle$/ }));
    const summary = screen.queryByText('Evaluar turno: resultado, devolución y notas privadas');
    if (enabled) {
      expect(summary).toBeInTheDocument();
      expect(screen.queryByText('La evaluación se habilita al comenzar el turno.')).not.toBeInTheDocument();
      expect(screen.queryByText('Pendientes de evaluación')).not.toBeInTheDocument();
    } else {
      expect(summary).not.toBeInTheDocument();
      expect(screen.getByText('La evaluación se habilita al comenzar el turno.')).toBeInTheDocument();
    }
  });
  it('habilita el formulario al llegar al inicio sin recargar la página', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-01-01T11:59:45Z'));
    const agenda = { ...data, now: Date.now(), bookings: data.bookings.map(booking => ({ ...booking, status: 'reserved' })) } as typeof data;
    render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    expect(screen.queryByText('Evaluar turno: resultado, devolución y notas privadas')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Ver detalle$/ }));
    act(() => vi.advanceTimersByTime(15000));
    expect(screen.getByText('Evaluar turno: resultado, devolución y notas privadas')).toBeInTheDocument();
  });
  it.each(['passed', 'not_passed', 'cancelled'])('no ofrece evaluar reservas %s', status => {
    const agenda = { ...data, bookings: data.bookings.map(booking => ({ ...booking, status })) } as typeof data;
    render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    expect(screen.queryByText('Evaluar turno: resultado, devolución y notas privadas')).not.toBeInTheDocument();
  });
  it('no ofrece evaluar al alumno durante su turno', () => {
    const agenda = { ...data, now: Date.parse('2026-01-01T12:07:00Z'), bookings: data.bookings.map(booking => ({ ...booking, status: 'reserved' })) } as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.queryByText('Evaluar turno: resultado, devolución y notas privadas')).not.toBeInTheDocument();
  });
  const futureBlock = { id: 'block', review: 'review', active: true, teacher: 'teacher00000001', date: '2026-10-29', start: '15:00', end: '17:00', startsAt: '2026-10-29T18:00:00Z', endsAt: '2026-10-29T20:00:00Z', duration: 15, breakEvery: 0, breakMinutes: 0, meetUrl: '', lastSlotStart: Date.parse('2026-10-29T19:45:00Z'), lastFreeSlotStart: Date.parse('2026-10-29T19:45:00Z') };
  function editableAgenda(reserved: boolean) {
    return { ...data, course: { ...data.course, teachers: [futureBlock.teacher] }, teachers: [{ id: futureBlock.teacher, name: 'Docente' }], blocks: [futureBlock],
      slots: [{ id: 'slot', block: futureBlock.id, teacher: futureBlock.teacher, active: true, occupied: reserved, startsAt: futureBlock.startsAt, endsAt: '2026-10-29T18:15:00Z' }],
      bookings: reserved ? [{ ...data.bookings[0], status: 'reserved' }] : [],
    } as typeof data;
  }
  function contactAgenda(contact = { email: 'alumna@example.invalid', phone: '+54 9 383 400-0000' }) {
    return { ...editableAgenda(true), studentContacts: { student: contact } };
  }
  it('evita sobrescribir una sala que no cargó y mantiene los turnos visibles', () => {
    const agenda = { ...editableAgenda(false), unavailableMeetingBlocks: [futureBlock.id] };
    render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll('details').forEach(details => { details.open = true; });
    expect(screen.getByText(/No se pudo cargar el enlace/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar' })).toBeDisabled();
    expect(screen.queryByText('Configurar enlace de la sala')).not.toBeInTheDocument();
    expect(screen.getByText('Libre')).toBeInTheDocument();
  });
  it('distingue la falla de una sala de un enlace todavía sin configurar', () => {
    const agenda = { ...editableAgenda(true), unavailableMeetingBlocks: [futureBlock.id] };
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.getByText(/No se pudo cargar el enlace/)).toBeInTheDocument();
    expect(screen.queryByText(/El docente todavía no cargó/)).not.toBeInTheDocument();
  });
  it('abre el alumno y sus contactos desde la tarjeta del turno reservado y permite cerrar', () => {
    render(<ReviewAgenda data={contactAgenda()} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    const button = screen.getByRole('button', { name: 'Ver detalle del turno de Alumno' });
    expect(button).toHaveTextContent('Alumno');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Detalle del turno reservado' });
    expect(dialog).toHaveAccessibleDescription('jueves, 29/10/2026, 15:00–15:15. Horario de Argentina (UTC−3).');
    expect(within(dialog).getByText('Alumno', { selector: 'dd' })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'alumna@example.invalid' })).toHaveAttribute('href', 'mailto:alumna%40example.invalid');
    expect(within(dialog).getByText('+54 9 383 400-0000')).toBeInTheDocument();
    const whatsapp = within(dialog).getByRole('link', { name: 'Escribir por WhatsApp' });
    expect(whatsapp).toHaveAttribute('href', 'https://wa.me/5493834000000');
    expect(whatsapp).toHaveAttribute('target', '_blank');
    expect(whatsapp).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('permite abrir el mismo detalle desde la lista de reservas y avisa si faltan contactos', () => {
    render(<ReviewAgenda data={contactAgenda({ email: '', phone: '' })} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: /^Ver detalle$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle y contacto' }));
    const dialog = screen.getByRole('dialog', { name: 'Detalle del turno reservado' });
    expect(within(dialog).getByText('Email no registrado')).toBeInTheDocument();
    expect(within(dialog).getByText('Teléfono no registrado')).toBeInTheDocument();
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
  });
  it('muestra un teléfono incompleto sin crear un enlace de WhatsApp erróneo', () => {
    render(<ReviewAgenda data={contactAgenda({ email: '', phone: '4000000' })} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle del turno de Alumno' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('4000000')).toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: 'Escribir por WhatsApp' })).not.toBeInTheDocument();
  });
  it('no muestra contactos ni permite abrir detalles docentes en la vista estudiantil', () => {
    render(<ReviewAgenda data={contactAgenda()} mode="student" />);
    expect(screen.queryByRole('button', { name: /Ver detalle/ })).not.toBeInTheDocument();
    expect(screen.queryByText('alumna@example.invalid')).not.toBeInTheDocument();
    expect(screen.queryByText('+54 9 383 400-0000')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Escribir por WhatsApp' })).not.toBeInTheDocument();
  });
  it('cierra el detalle al dejar de estar vigente la reserva y no ofrece contacto en turnos libres', () => {
    const agenda = contactAgenda();
    const { rerender } = render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle del turno de Alumno' }));
    rerender(<ReviewAgenda data={{ ...agenda, bookings: agenda.bookings.map(booking => ({ ...booking, status: 'cancelled' })) }} mode="teacher" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ver detalle del turno/ })).not.toBeInTheDocument();
  });
  it('abre la edición completa en un diálogo con los datos de la franja y permite cerrar', () => {
    render(<ReviewAgenda data={editableAgenda(false)} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar franja' });
    expect(within(dialog).getByLabelText('Fecha')).toHaveValue('2026-10-29');
    expect(within(dialog).getByLabelText('Hora de inicio')).toHaveValue('15:00');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('permite cambiar jueves por viernes con reservas, únicamente después de previsualizar y confirmar', async () => {
    render(<ReviewAgenda data={editableAgenda(true)} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    expect(screen.getByRole('button', { name: 'Editar' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Retirar' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar franja' });
    expect(within(dialog).getByText(/Esta franja tiene reservas pendientes/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Hora de inicio')).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Nueva fecha'), { target: { value: '2026-10-30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsualizar cambio de fecha' }));
    expect(within(dialog).getByText(/viernes, 30\/10\/2026, 15:00–17:00/)).toBeInTheDocument();
    expect(mocks.reschedule).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar cambio de fecha' }));
    expect(mocks.reschedule).toHaveBeenCalledWith('course', 'review', '1', 'block', '2026-10-30');
    await screen.findByText('La franja tiene reservas pendientes. Desde Editar podés cambiar la fecha conservando los turnos; no se puede retirar ni cambiar los horarios.');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('descarta la confirmación anterior si se cambia la fecha y muestra errores sin cerrar', async () => {
    mocks.reschedule.mockResolvedValue({ success: false, error: 'Este docente ya tiene una franja superpuesta.' });
    render(<ReviewAgenda data={editableAgenda(true)} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar franja' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsualizar cambio de fecha' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Elegí una fecha diferente');
    fireEvent.change(within(dialog).getByLabelText('Nueva fecha'), { target: { value: '2026-10-30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsualizar cambio de fecha' }));
    fireEvent.change(within(dialog).getByLabelText('Nueva fecha'), { target: { value: '2026-10-31' } });
    expect(within(dialog).queryByRole('button', { name: 'Confirmar cambio de fecha' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsualizar cambio de fecha' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar cambio de fecha' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('superpuesta');
    expect(dialog).toBeInTheDocument();
  });
  it('abre también la creación en un diálogo sin reutilizar los datos editados', () => {
    render(<ReviewAgenda data={editableAgenda(false)} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Agregar franja' }));
    expect(within(screen.getByRole('dialog', { name: 'Nueva franja docente' })).getByLabelText('Fecha')).toHaveValue('');
  });
  it('actualiza los datos del editor y descarta una previsualización al cambiar la revisión del servidor', () => {
    const agenda = editableAgenda(true);
    const { rerender } = render(<ReviewAgenda data={agenda} mode="teacher" />);
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar franja' });
    fireEvent.change(within(dialog).getByLabelText('Nueva fecha'), { target: { value: '2026-10-30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsualizar cambio de fecha' }));
    rerender(<ReviewAgenda data={{ ...agenda, review: { ...agenda.review, revision: '2' }, blocks: agenda.blocks.map(block => ({ ...block, date: '2026-10-31', startsAt: '2026-10-31T18:00:00Z', endsAt: '2026-10-31T20:00:00Z' })) }} mode="teacher" />);
    expect(within(dialog).getByLabelText('Nueva fecha')).toHaveValue('2026-10-31');
    expect(within(dialog).queryByRole('button', { name: 'Confirmar cambio de fecha' })).not.toBeInTheDocument();
  });
  it('muestra resultado, devolución y notas a los docentes', () => {
    render(<ReviewAgenda data={data} mode="teacher" />);
    fireEvent.click(screen.getByRole('button', { name: /^Ver detalle$/ }));
    expect(within(screen.getByRole('dialog')).getByText('Aprobado')).toBeInTheDocument();
    expect(screen.getByText('Buen trabajo')).toBeInTheDocument();
    expect(screen.getByText('Observación interna confidencial')).toBeInTheDocument();
  });
  it('muestra resultado y devolución al alumno sin renderizar notas privadas', () => {
    render(<ReviewAgenda data={data} mode="student" />);
    expect(screen.getByText('Aprobado')).toBeInTheDocument();
    expect(screen.getByText('Buen trabajo')).toBeInTheDocument();
    expect(screen.queryByText('Observación interna confidencial')).not.toBeInTheDocument();
    expect(screen.queryByText('Notas privadas · Solo docentes')).not.toBeInTheDocument();
  });
  it('muestra el enlace de la sala de la reserva asignada', () => {
    const agenda = { ...data, bookings: data.bookings.map(booking => ({ ...booking, status: 'reserved' })), meetingLinks: { booking: 'https://meet.google.com/abc-defg-hij' } } as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    const link = screen.getByRole('link', { name: 'Unirme a la sala de reunión' });
    expect(link).toHaveAttribute('href', 'https://meet.google.com/abc-defg-hij');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
  it('no muestra el enlace de una reserva cancelada', () => {
    const agenda = { ...data, bookings: data.bookings.map(booking => ({ ...booking, status: 'cancelled' })), meetingLinks: { booking: 'https://meet.google.com/abc-defg-hij' } } as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.queryByRole('link', { name: 'Unirme a la sala de reunión' })).not.toBeInTheDocument();
  });
  it('permite solicitar una franja sin mostrar docentes ni elegir horarios individuales', async () => {
    const agenda = { ...data, bookings: [], blocks: [studentBlock],
      slots: [{ id: 'specific-slot', block: 'block', active: true, teacher: 'teacher', startsAt: '2026-01-03T12:15:00Z', endsAt: '2026-01-03T12:30:00Z' }],
      names: { teacher: 'Nombre privado del docente' }, teachers: [{ id: 'teacher', name: 'Nombre privado del docente' }, { id: 'peer', name: 'Otro docente' }],
    } as unknown as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.getByText('sábado, 03/01/2026, 09:00–10:00')).toBeInTheDocument();
    expect(screen.getByText('Hay turnos disponibles')).toBeInTheDocument();
    expect(screen.queryByText('09:15–09:30')).not.toBeInTheDocument();
    expect(screen.queryByText('Nombre privado del docente')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Filtrar por docente')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reservar' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar turno en esta franja' }));
    expect(mocks.reserve).toHaveBeenCalledWith('course', 'review', 'block');
    await screen.findByText('Cambios guardados.');
  });
  it('inhabilita la solicitud de una franja sin cupos', () => {
    const agenda = { ...data, bookings: [], blocks: [{ ...studentBlock, lastFreeSlotStart: 0 }] } as unknown as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.getByText('No hay turnos disponibles')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Solicitar turno en esta franja' })).toBeDisabled();
  });
  it('actualiza el cartel al empezar el último turno libre y oculta la franja al empezar el último turno', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-03T12:29:45Z'));
    const agenda = { ...data, bookings: [], now: Date.now(), blocks: [studentBlock] } as unknown as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    expect(screen.getByText('Hay turnos disponibles')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(15000));
    expect(screen.getByText('No hay turnos disponibles')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(15 * 60000));
    expect(screen.queryByText('sábado, 03/01/2026, 09:00–10:00')).not.toBeInTheDocument();
    expect(screen.getByText('No hay próximas franjas para esta revisión.')).toBeInTheDocument();
  });
  it('muestra las indicaciones y solicita el turno únicamente después de confirmar', async () => {
    const agenda = { ...data, bookings: [], review: { ...data.review, bookingMessage: 'Traé tu proyecto.\nRevisá los requisitos antes de reservar.' }, blocks: [studentBlock] } as unknown as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar turno en esta franja' }));
    const dialog = screen.getByRole('dialog', { name: 'Antes de solicitar tu turno' });
    expect(dialog).toHaveTextContent('Traé tu proyecto.');
    expect(dialog).toHaveTextContent('Revisá los requisitos antes de reservar.');
    expect(dialog).toHaveAccessibleDescription('Franja: sábado, 03/01/2026, 09:00–10:00. Horario de Argentina (UTC−3).');
    expect(mocks.reserve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver sin reservar' }));
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar turno en esta franja' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar solicitud' }));
    expect(mocks.reserve).toHaveBeenCalledWith('course', 'review', 'block', agenda.review.bookingMessage);
    await screen.findByText('Cambios guardados.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('muestra un error de reserva dentro del diálogo sin confirmar un turno', async () => {
    mocks.reserve.mockResolvedValue({ success: false, error: 'Las indicaciones cambiaron. Actualizá la página.' });
    const agenda = { ...data, bookings: [], review: { ...data.review, bookingMessage: 'Traé tu proyecto.' }, blocks: [studentBlock] } as unknown as typeof data;
    render(<ReviewAgenda data={agenda} mode="student" />);
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar turno en esta franja' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar solicitud' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Las indicaciones cambiaron.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('simplifica la agenda y combina filtros de docente y fecha con franjas contraídas', () => {
    const agenda = { ...editableAgenda(false), review: { ...data.review, instructions: 'Preparar proyecto' }, blocks: [futureBlock, { ...futureBlock, id: 'past', teacher: 'other', startsAt: '2025-01-01T12:00:00Z', endsAt: '2025-01-01T13:00:00Z' }], teachers: [{ id: futureBlock.teacher, name: 'Docente' }, { id: 'other', name: 'Otra docente' }] } as typeof data;
    const { container } = render(<ReviewAgenda data={agenda} mode="teacher" />);
    expect(screen.getByRole('link', { name: 'Editar revisión' })).toHaveAttribute('href', '/docentes/cursos/course/revisiones/review/editar');
    expect(screen.queryByText('Turnos libres futuros')).not.toBeInTheDocument();
    expect(screen.queryByText('Estado de la revisión')).not.toBeInTheDocument();
    expect(screen.getByText('Descripción').closest('details')).not.toHaveAttribute('open');
    const summaries = () => [...container.querySelectorAll('summary')].filter(node => node.textContent?.includes('turnos'));
    expect(summaries()).toHaveLength(2);
    expect(summaries()[0].closest('details')).not.toHaveAttribute('open');
    fireEvent.change(screen.getByLabelText('Filtrar por franja'), { target: { value: 'past' } });
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]).toHaveTextContent('01/01/2025');
    fireEvent.change(screen.getByLabelText('Filtrar por docente'), { target: { value: futureBlock.teacher } });
    expect(screen.getByText('No hay franjas para los filtros seleccionados.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filtrar por franja'), { target: { value: 'upcoming' } });
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]).toHaveTextContent('29/10/2026');
  });
  it('pagina las reservas en grupos de diez y permite volver', () => {
    const agenda = { ...data, bookings: Array.from({ length: 12 }, (_, index) => ({ ...data.bookings[0], id: 'booking-' + index })) };
    render(<ReviewAgenda data={agenda} mode="teacher" />);
    expect(screen.getAllByRole('button', { name: /^Ver detalle$/ })).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getAllByRole('button', { name: /^Ver detalle$/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
    expect(screen.getByText(/Página 2 de 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(screen.getAllByRole('button', { name: /^Ver detalle$/ })).toHaveLength(10);
  });

});
