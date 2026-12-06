'use client';

import { useState } from 'react';
import type { Link as LinkType } from '@/types';
import { EmptyState, useToast } from '@/components/ui';
import { getResourceDownloadUrl } from '@/lib/actions';

function resourceAction(link: LinkType, file: boolean) {
  if (file) return { label: 'Descargar archivo', icon: 'download' };
  const host = URL.canParse(link.url) ? new URL(link.url).hostname : '';
  if (host === 'meet.google.com') return { label: 'Ingresar a la videollamada', icon: 'videocam' };
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) {
    return { label: /grabaci[oó]n/i.test(link.title) ? 'Ver grabación' : 'Ver video', icon: 'play_circle' };
  }
  return { label: 'Abrir enlace', icon: 'open_in_new' };
}

export function ResourceReader({
  links,
  heading = 'Material de estudio',
  emptyDescription = 'El docente todavía no añadió recursos.',
  showHeading = true,
  downloadResource = getResourceDownloadUrl,
}: {
  links: LinkType[];
  heading?: string;
  emptyDescription?: string;
  showHeading?: boolean;
  downloadResource?: (linkId: string) => Promise<{ success: boolean; url?: string; error?: string }>;
}) {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const { notify } = useToast();
  const isFile = (link: LinkType) => link.type === 'file' || link.url.includes('idrivee2.com') || link.url.includes('epixum-javascript-storage');
  const open = async (event: React.MouseEvent<HTMLAnchorElement>, link: LinkType) => {
    if (!isFile(link)) return;
    event.preventDefault();
    setDownloadingId(link.id);
    try {
      const result = await downloadResource(link.id);
      if (!result.success || !result.url) {
        notify({ title: 'No se pudo descargar', description: result.error, tone: 'error', duration: null });
        return;
      }
      window.open(result.url, '_blank', 'noopener,noreferrer');
    } catch {
      notify({ title: 'No se pudo descargar', description: 'Intentá nuevamente.', tone: 'error', duration: null });
    } finally {
      setDownloadingId(null);
    }
  };

  if (links.length === 0) return <EmptyState icon="folder_off" title="Sin recursos" description={emptyDescription} />;

  return <section aria-label={heading} className="space-y-5">
    {showHeading && <div><h2 className="font-headline text-xl font-bold">{heading}</h2><p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">{links.length} {links.length === 1 ? 'recurso disponible' : 'recursos disponibles'}</p></div>}
    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))' }}>
      {links.map(link => {
        const file = isFile(link);
        const action = resourceAction(link, file);
        const busy = downloadingId === link.id;
        const title = link.title && link.title !== link.url ? link.title : '';
        return <a key={link.id} href={file ? '#' : link.url} target="_blank" rel="noopener noreferrer"
          onClick={event => open(event, link)} aria-busy={busy}
          className="flex min-w-0 items-center gap-3 rounded-[var(--epixum-radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 transition-colors hover:bg-[var(--color-surface-container)]">
          <span className="material-symbols-outlined flex size-10 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)]/10 text-[var(--color-primary)]" aria-hidden="true">
            {busy ? 'progress_activity' : action.icon}
          </span>
          <span className="min-w-0">
            <strong className="block break-words text-sm">{title || action.label}</strong>
            <span className="text-sm text-[var(--color-primary)]">{busy ? 'Preparando descarga…' : title ? action.label : 'Abrir en otra pestaña'}</span>
          </span>
        </a>;
      })}
    </div>
  </section>;
}
