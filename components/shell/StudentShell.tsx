"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { CourseRailContext } from "@/components/student/StudentCourseNavigation";
import ProfileModalButton from "@/components/ProfileModalButton";
import { Dialog, IconButton } from "@/components/ui";
import { roleNavigation } from "@/lib/navigation";
import type { WorkspaceAccess } from "@/lib/course-roles";
import type { User } from "@/types";

export default function StudentShell({ children, user, workspaceAccess, pocketbaseUrl }: { children: ReactNode; user: User; workspaceAccess: WorkspaceAccess; pocketbaseUrl: string }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [courseRail, setCourseRail] = useState<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstName = user.firstName || user.name || user.email;
  const initials = (user.name || user.email).split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const avatar = user.avatar
    ? <Image unoptimized src={`${pocketbaseUrl}/api/files/_pb_users_auth_/${user.id}/${user.avatar}`} alt="" width={32} height={32} className="student-avatar" />
    : <span className="student-avatar" aria-hidden="true">{initials}</span>;
  const navigation = (mobile = false) => <nav aria-label={mobile ? "Navegación móvil de Estudio" : "Secciones de Estudio"} className="student-global-navigation">
    <Link href="/estudiantes" title="Mis cursos" onClick={() => setMenuOpen(false)} aria-current={pathname.startsWith("/estudiantes") ? "page" : undefined}><span className="material-symbols-outlined" aria-hidden="true">local_library</span><span>Mis cursos</span></Link>
    <Link href="/interactivas" title="Clase en vivo" aria-label="Ingresar a clase en vivo" onClick={() => setMenuOpen(false)}><span className="material-symbols-outlined" aria-hidden="true">videocam</span><span>Clase en vivo</span></Link>
  </nav>;

  return <div className="student-workspace" data-rail-collapsed={collapsed}>
    <a href="#main-content" className="student-skip-link" onClick={event => {
      const target = mainRef.current?.querySelector<HTMLElement>(".student-page, .page-container") ?? mainRef.current?.firstElementChild;
      if (!(target instanceof HTMLElement)) return;
      event.preventDefault(); target.tabIndex = -1; target.focus(); target.scrollIntoView?.({ block: "start" });
    }}>Saltar al contenido</a>
    <header className="student-shell-header">
      <Link href="/estudiantes" className="student-brand" aria-label="Ir al inicio de Estudio"><Image src="/epixum-logo.png" alt="" width={28} height={28} style={{ width: 28, height: 28, objectFit: "contain" }} /><span>epixum<span>.</span></span></Link>
      <div className="student-shell-controls">
        <span className={workspaceAccess.available.length > 1 ? "" : "student-mobile-menu"}>
          <IconButton label="Abrir menú de navegación" variant="ghost" icon={<span className="material-symbols-outlined">menu</span>} onClick={() => setMenuOpen(true)} aria-expanded={menuOpen} aria-haspopup="dialog" />
        </span>
        <ProfileModalButton compact showLogout user={user} pocketbaseUrl={pocketbaseUrl}>{avatar}</ProfileModalButton>
      </div>
    </header>
    <div className="student-shell-body">
      <aside className="student-rail" aria-label="Navegación principal">
        <div className="student-rail-scroll">
          <div className="student-rail-heading"><p className="student-nav-caption">Mi espacio</p>
            <button type="button" aria-expanded={!collapsed} aria-controls="student-rail-links" title={collapsed ? "Expandir navegación" : "Contraer navegación"} onClick={() => setCollapsed(!collapsed)}>
              <span className="material-symbols-outlined" aria-hidden="true">{collapsed ? "left_panel_open" : "left_panel_close"}</span>
              <span className="sr-only">{collapsed ? "Expandir navegación" : "Contraer navegación"}</span>
            </button>
          </div>
          <div id="student-rail-links">
            {navigation()}
            {pathname === "/estudiantes" && <nav className="student-home-anchors" aria-label="Página actual">
              <p className="student-nav-caption">Página actual</p>
              <a href="#proximos-trabajos" title="Próximas entregas"><span className="material-symbols-outlined" aria-hidden="true">event_note</span><span>Próximas entregas</span></a>
              <a href="#mis-consultas" title="Mis consultas"><span className="material-symbols-outlined" aria-hidden="true">forum</span><span>Mis consultas</span></a>
            </nav>}
            <div ref={setCourseRail} />
          </div>
        </div>
        <div className="student-shell-profile"><ProfileModalButton showLogout user={user} pocketbaseUrl={pocketbaseUrl}>{avatar}<span className="student-profile-name"><strong>{firstName}</strong><small>Estudiante</small></span></ProfileModalButton></div>
      </aside>
      <main ref={mainRef} id="main-content" className="student-main"><CourseRailContext.Provider value={courseRail}>{children}</CourseRailContext.Provider></main>
    </div>
    <Dialog open={menuOpen} onOpenChange={setMenuOpen} title="Navegación" description="Estudio">
      <div className="space-y-5 pb-5">{navigation(true)}
        {workspaceAccess.available.length > 1 && <nav aria-label="Cambiar espacio" className="student-global-navigation"><p className="student-nav-caption">Tus espacios</p>{workspaceAccess.available.map(workspace => <Link key={workspace} href={roleNavigation[workspace].homeHref} aria-current={workspace === "estudiante" ? "page" : undefined} onClick={() => setMenuOpen(false)}>{roleNavigation[workspace].workspaceLabel}</Link>)}</nav>}
      </div>
    </Dialog>
  </div>;
}
