"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import { Tabs } from "@/components/ui";
import type { StudentCourseNavigationItem } from "@/lib/course-navigation";

export const CourseRailContext = createContext<HTMLDivElement | null>(null);
type Props = { courseTitle: string; items: StudentCourseNavigationItem[] };

export function StudentCourseSections(props: Props) {
  const rail = useContext(CourseRailContext);
  return rail ? <StudentCourseNavigation {...props} /> : <Tabs label={`Secciones de ${props.courseTitle}`} items={props.items} />;
}

export default function StudentCourseNavigation({ courseTitle, items }: Props) {
  const rail = useContext(CourseRailContext);
  const router = useRouter();
  const links = <nav className="student-course-navigation" aria-label={`Secciones de ${courseTitle}`}>
    <p className="student-nav-caption">Secciones del curso</p>
    <div className="student-course-nav-links">{items.map(item =>
      <Link key={item.href} href={item.href} title={item.label} aria-current={item.isActive ? "page" : undefined}>
        <span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span><span>{item.label}</span>
      </Link>
    )}</div>
  </nav>;
  return <>
    {rail ? createPortal(links, rail) : links}
    <label className="student-course-mobile-navigation"><span>Sección del curso</span>
      <select value={items.find(item => item.isActive)?.href ?? items[0]?.href} onChange={event => router.push(event.target.value)}>
        {items.map(item => <option key={item.href} value={item.href}>{item.label}</option>)}
      </select>
    </label>
  </>;
}
