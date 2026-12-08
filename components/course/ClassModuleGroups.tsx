import Link from "next/link";
import type { ReactNode } from "react";
import type { Assignment, Class, CourseModule } from "@/types";

interface Props {
  modules?: CourseModule[];
  classes: Class[];
  assignments: Assignment[];
  base: string;
  teacher?: boolean;
  gridClass?: string;
  renderClass: (item: Class) => ReactNode;
}

export function ClassModuleGroups({ modules, classes, assignments, base, teacher, gridClass, renderClass }: Props) {
  if (!modules) return <div className={gridClass}>{classes.map(renderClass)}</div>;
  const byModule = new Map(modules.map(module => [module.id, [] as Class[]]));
  const unassigned: Class[] = [];
  for (const item of classes) {
    const group = byModule.get(item.module || "") ?? unassigned;
    group.push(item);
  }

  return <div className="space-y-6">
    {modules.map(module => {
      const items = byModule.get(module.id)!;
      const assignment = assignments.find(item => item.id === module.assignment);
      if (!teacher && !items.length && !assignment) return null;
      return <section key={module.id} className="space-y-3">
        <h3 className="font-headline text-xl font-bold">Módulo {module.number} · {module.title}</h3>
        {assignment && <Link className="underline" href={`${base}/tps/${assignment.id}`}>Entrega acreditable · {assignment.title}</Link>}
        <div className={gridClass}>{items.map(renderClass)}</div>
        {teacher && <Link className="inline-flex min-h-11 items-center font-semibold underline" href={`${base}/clases/nueva?modulo=${module.id}`}>Agregar clase a este módulo</Link>}
      </section>;
    })}
    {unassigned.length > 0 && <section className="space-y-3">
      <h3 className="font-headline text-xl font-bold">Clases sin módulo</h3>
      <div className={gridClass}>{unassigned.map(renderClass)}</div>
    </section>}
  </div>;
}
