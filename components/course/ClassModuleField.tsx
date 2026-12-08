import { Field, Select } from "@/components/ui";
import type { CourseModule } from "@/types";

export function ClassModuleField({ modules, selected }: { modules: CourseModule[]; selected?: string }) {
  return <Field id="module" label="Módulo" required>
    <Select name="module" defaultValue={selected || ""}>
      <option value="">{modules.length ? "Elegí un módulo" : "Creá primero un módulo en el curso"}</option>
      {modules.map(module => <option key={module.id} value={module.id}>Módulo {module.number} · {module.title}</option>)}
    </Select>
  </Field>;
}
