import { createServerClient } from './pocketbase-server';
import { Class, Link, Assignment, User, Delivery, Course, CourseEnrollment, Inquiry, CourseWeek, CourseEnrollmentInvitation } from '@/types';
import { unstable_cache } from 'next/cache';
import { cache } from 'react';
import PocketBase from 'pocketbase';
import { cookies } from 'next/headers';
import { extractEnrolledCourses } from './student-learning';
import { filterContentForCourseMode, groupContentByWeek, isWeekEffectivelyVisible, unassignedContent } from './course-weeks';
import { buildUserParticipationSummaries } from './user-participations';
import type { AIPreevaluationAttempt, CourseModule, DeliveryEvaluationDraft } from '@/types';
import { canSubmitAssignment } from './assignment-deadline';
import { currentPreevaluationFilter } from './ai-preevaluation-attempts';
import { normalizeDeliveryWorkflow } from './delivery-workflow';
import { teacherCanManageCourse } from './teacher-scope';
import { createServiceClient } from './pocketbase-service';

const getDeliveryDraftService = cache(createServiceClient);

// Helper to create client with token for cached functions
const createClientWithToken = (token: string | undefined) => {
    const url = process.env['NEXT_PUBLIC_POCKETBASE_URL'];
    if (!url) {
        console.error("CRITICAL ERROR: NEXT_PUBLIC_POCKETBASE_URL is not set");
    }
    const pb = new PocketBase(url);
    // Disable autoCancellation to avoid issues in cached context
    pb.autoCancellation(false);
    if (token) {
        pb.authStore.save(token, null);
    }
    return pb;
};

// Cached fetchers using unstable_cache (Data Cache)
const getUsersCached = unstable_cache(
    async (token: string | undefined) => {
        const pb = createClientWithToken(token);
        return await pb.collection('users').getFullList<User>({
            sort: 'created',
        });
    },
    ['users-list'],
    { revalidate: 60, tags: ['users'] }
);

const getStudentsCached = unstable_cache(
    async (token: string | undefined) => {
        const pb = createClientWithToken(token);
        return await pb.collection('users').getFullList<User>({
            filter: 'role = "estudiante"',
            sort: 'name',
        });
    },
    ['students-list'],
    { revalidate: 60, tags: ['users'] }
);

// Exported functions with request memoization (React.cache)

export const getUsers = cache(async () => {
    const cookieStore = await cookies();
    const token = cookieStore.get('pb_auth')?.value;
    return getUsersCached(token);
});

export const getStudents = cache(async () => {
    const cookieStore = await cookies();
    const token = cookieStore.get('pb_auth')?.value;
    return getStudentsCached(token);
});

export async function getAllCourses() {
    const pb = await createServerClient();
    const records = await pb.collection('courses').getFullList<Course>({
        sort: '-created',
        expand: 'teachers'
    });
    return records;
}

export async function getUserParticipationSummaries() {
  const pb = await createServerClient();
  const [courses, enrollments] = await Promise.all([
    pb.collection('courses').getFullList<Course>({ fields: 'id,title,teachers', sort: 'title' }),
    pb.collection('course_enrollments').getFullList<CourseEnrollment>({ fields: 'id,course,student' }),
  ]);
  return buildUserParticipationSummaries(courses, enrollments);
}

export async function getTeacherCourses(teacherId: string) {
    const pb = await createServerClient();
    const records = await pb.collection('courses').getFullList<Course>({
        filter: `teachers ~ "${teacherId}"`,
        sort: '-created',
        expand: 'teachers'
    });
    return records;
}

export type TeacherDashboardDelivery = Omit<Delivery, "expand"> & {
  expand?: {
    assignment?: Assignment;
    student?: User;
  };
};

export interface TeacherDashboardData {
  courses: Course[];
  pendingDeliveries: TeacherDashboardDelivery[];
  pendingDeliveryCount: number;
  pendingInquiries: Inquiry[];
  pendingInquiryCount: number;
  aiFailures: TeacherAIFailure[];
}

interface TeacherAIFailure {
  delivery: TeacherDashboardDelivery;
  message: string;
}

function relationFilter(
  pb: PocketBase,
  field: string,
  ids: string[],
) {
  const values: Record<string, string> = {};
  const conditions = ids.map((id, index) => {
    const key = `id${index}`;
    values[key] = id;
    return `${field} = {:${key}}`;
  });
  return pb.filter(`(${conditions.join(" || ")})`, values);
}

async function getTeacherAIFailures(pb: PocketBase, courseIds: string[]): Promise<TeacherAIFailure[]> {
  const attempts = pb.collection('ai_preevaluations');
  const failures: TeacherAIFailure[] = [];
  const checked = new Set<string>();
  const limit = 6;
  for (let page = 1; failures.length < limit; page += 1) {
    const { items, totalPages } = await attempts.getList<AIPreevaluationAttempt & { expand?: { delivery?: TeacherDashboardDelivery } }>(page, 25, {
      filter: `${relationFilter(pb, 'course', courseIds)} && delivery.status != "published" && delivery.status != "draft" && errorMessage != "" && ((status = "failed" && requestedBy = "") || (status = "completed" && adoptedAs = ""))`,
      sort: '-updated,-id', expand: 'delivery.student,delivery.assignment',
      fields: 'id,expand.delivery.id,expand.delivery.assignment,expand.delivery.repositoryUrl,expand.delivery.submissionVersion,expand.delivery.status,expand.delivery.expand.assignment.title,expand.delivery.expand.student.firstName,expand.delivery.expand.student.lastName,expand.delivery.expand.student.name',
    });
    for (const { expand } of items) {
      const delivery = expand?.delivery;
      if (!delivery || delivery.status === 'draft' || delivery.status === 'published' || checked.has(delivery.id)) continue;
      checked.add(delivery.id);
      const { items: [latest] } = await attempts.getList<AIPreevaluationAttempt>(1, 1, {
        filter: `${currentPreevaluationFilter(pb, delivery)} && (status = "completed" || (status = "failed" && requestedBy = ""))`,
        sort: '-created,-id', fields: 'errorMessage', skipTotal: true,
      });
      if (latest?.errorMessage) failures.push({ delivery, message: latest.errorMessage });
      if (failures.length === limit) break;
    }
    if (page >= totalPages) break;
  }
  return failures;
}

export async function getTeacherDashboardData(teacherId: string): Promise<TeacherDashboardData> {
  const courses = await getTeacherCourses(teacherId);
  if (courses.length === 0) {
    return {
      courses,
      pendingDeliveries: [],
      pendingDeliveryCount: 0,
      pendingInquiries: [],
      pendingInquiryCount: 0,
      aiFailures: [],
    };
  }

  const pb = await createServerClient();
  const courseIds = courses.map((course) => course.id);
  const assignments = await pb.collection("assignments").getFullList<Assignment>({
    filter: relationFilter(pb, "course", courseIds),
    fields: "id,course,title,dueDate",
    sort: "dueDate",
  });

  const inquiryPromise = pb.collection("inquiries").getList<Inquiry>(1, 6, {
    filter: `${relationFilter(pb, "course", courseIds)} && status = "Pendiente"`,
    sort: "created",
    expand: "author,course,class,assignment",
  });

  const deliveryPromise = assignments.length > 0
    ? pb.collection("deliveries").getList<TeacherDashboardDelivery>(1, 6, {
        filter: `${relationFilter(pb, "assignment", assignments.map((assignment) => assignment.id))} && status != "published"`,
        sort: "-updated",
        expand: "student,assignment",
      })
    : Promise.resolve({ items: [], totalItems: 0 });

  const [inquiryResult, deliveryResult, aiFailures] = await Promise.all([
    inquiryPromise, deliveryPromise, getTeacherAIFailures(pb, courseIds).catch((error) => {
      if (error?.status !== 404) console.error('No se pudieron consultar los avisos de preevaluación automática.');
      return [];
    }),
  ]);

  return {
    courses,
    pendingDeliveries: deliveryResult.items,
    pendingDeliveryCount: deliveryResult.totalItems,
    pendingInquiries: inquiryResult.items,
    pendingInquiryCount: inquiryResult.totalItems,
    aiFailures,
  };
}

export async function getStudentCourses(studentId: string) {
    const pb = await createServerClient();
    const enrollments: CourseEnrollment[] = [];
    let page = 1;
    let totalPages = 1;

    // This PocketBase collection rejects server-side sorting when its relation
    // access rule is evaluated. Page normally, then preserve the intended
    // newest-first order in memory.
    do {
      const result = await pb.collection('course_enrollments').getList<CourseEnrollment>(page, 100, {
          filter: pb.filter('student = {:studentId}', { studentId }),
          expand: 'course,course.teachers'
      });
      enrollments.push(...result.items);
      totalPages = result.totalPages;
      page += 1;
    } while (page <= totalPages);

    enrollments.sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")));
    return extractEnrolledCourses(enrollments);
}

export type StudentDashboardClass = Omit<Class, "expand"> & {
  expand?: { course?: Course };
};

export type StudentDashboardAssignment = Omit<Assignment, "expand"> & {
  expand?: { course?: Course };
};

export interface StudentDashboardData {
  courses: Course[];
  nextActivityByCourse: Record<string, { date?: string; href: string; title: string; type: "class" | "assignment" }>;
  nextClass: StudentDashboardClass | null;
  upcomingClasses: StudentDashboardClass[];
  pendingAssignments: StudentDashboardAssignment[];
  pendingAssignmentCount: number;
  pendingInquiries: Inquiry[];
  pendingInquiryCount: number;
}

export async function getStudentDashboardData(studentId: string): Promise<StudentDashboardData> {
  const courses = await getStudentCourses(studentId);
  if (courses.length === 0) {
    return { courses, nextActivityByCourse: {}, nextClass: null, upcomingClasses: [], pendingAssignments: [], pendingAssignmentCount: 0, pendingInquiries: [], pendingInquiryCount: 0 };
  }

  const pb = await createServerClient();
  const courseIds = courses.map((course) => course.id);
  const [rawClasses, rawAssignments, rawInquiries] = await Promise.all([
    pb.collection("classes").getFullList<StudentDashboardClass>({
      filter: relationFilter(pb, "course", courseIds),
      sort: "date",
      expand: "course",
    }),
    pb.collection("assignments").getFullList<StudentDashboardAssignment>({
      filter: relationFilter(pb, "course", courseIds),
      sort: "dueDate",
      expand: "course",
    }),
    pb.collection("inquiries").getFullList<Inquiry>({
      filter: `${relationFilter(pb, "course", courseIds)} && author = ${JSON.stringify(studentId)} && status = "Pendiente"`,
      sort: "-updated",
      fields: "id,title,course,week,expand.course.title",
      expand: "course",
    }),
  ]);

  const weeklyCourseIds = courses.filter((course) => course.organizationMode === 'semanal').map((course) => course.id);
  const weeks = weeklyCourseIds.length
    ? await pb.collection('course_weeks').getFullList<CourseWeek>({ filter: relationFilter(pb, 'course', weeklyCourseIds) })
    : [];
  const visibleWeekIdSet = new Set(weeks.filter((week) => isWeekEffectivelyVisible(week)).map((week) => week.id));
  const weeklyCourseIdSet = new Set(weeklyCourseIds);
  const isDashboardRecordVisible = (record: { course?: string; week?: string }) =>
    Boolean(record.course && (!weeklyCourseIdSet.has(record.course) || (record.week && visibleWeekIdSet.has(record.week))));
  const classes = rawClasses.filter(isDashboardRecordVisible);
  const assignments = rawAssignments.filter(isDashboardRecordVisible);
  const visiblePendingInquiries = rawInquiries.filter(isDashboardRecordVisible);

  const assignmentIds = assignments.map((assignment) => assignment.id);
  const deliveries = assignmentIds.length > 0
    ? await pb.collection("deliveries").getFullList<Delivery>({
        filter: `${relationFilter(pb, "assignment", assignmentIds)} && student = ${JSON.stringify(studentId)}`,
        fields: "id,assignment,status",
      })
    : [];
  const deliveredIds = new Set(deliveries.map((delivery) => delivery.assignment));
  const now = new Date();
  const pendingAssignments = assignments
    .filter((assignment) => !deliveredIds.has(assignment.id) && canSubmitAssignment(assignment, now))
    .sort((a, b) => {
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
    });
  const upcomingClasses = classes.filter(item => item.date && new Date(item.date) >= now);
  const nextClass = upcomingClasses[0] ?? null;
  const nextActivityByCourse: StudentDashboardData["nextActivityByCourse"] = {};
  for (const course of courses) {
    const courseClass = classes.find((classItem) => classItem.course === course.id && classItem.date && new Date(classItem.date) >= now);
    const courseAssignment = pendingAssignments.find((assignment) => assignment.course === course.id);
    const classTime = courseClass?.date ? new Date(courseClass.date).getTime() : Number.POSITIVE_INFINITY;
    const assignmentTime = courseAssignment?.dueDate ? new Date(courseAssignment.dueDate).getTime() : Number.POSITIVE_INFINITY;
    if (courseAssignment && assignmentTime <= classTime) {
      nextActivityByCourse[course.id] = { type: "assignment", title: courseAssignment.title, date: courseAssignment.dueDate, href: `/estudiantes/cursos/${course.id}/tps/${courseAssignment.id}` };
    } else if (courseClass) {
      nextActivityByCourse[course.id] = { type: "class", title: courseClass.title, date: courseClass.date, href: `/estudiantes/cursos/${course.id}/clases/${courseClass.id}` };
    } else if (courseAssignment) {
      nextActivityByCourse[course.id] = { type: "assignment", title: courseAssignment.title, date: courseAssignment.dueDate, href: `/estudiantes/cursos/${course.id}/tps/${courseAssignment.id}` };
    }
  }

  return {
    courses,
    nextActivityByCourse,
    nextClass,
    upcomingClasses,
    pendingAssignments: pendingAssignments.slice(0, 6),
    pendingAssignmentCount: pendingAssignments.length,
    pendingInquiries: visiblePendingInquiries,
    pendingInquiryCount: visiblePendingInquiries.length,
  };
}

export async function isStudentEnrolled(courseId: string, studentId: string) {
  const pb = await createServerClient();
  try {
    await pb.collection('course_enrollments').getFirstListItem(
      pb.filter('course = {:courseId} && student = {:studentId}', { courseId, studentId })
    );
    return true;
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      error.status === 404
    ) {
      return false;
    }
    throw error;
  }
}

export async function getCourseStudents(courseId: string) {
  const pb = await createServerClient();
  const enrollments: CourseEnrollment[] = [];
  let page = 1;
  let totalPages = 1;

  // PocketBase rejects server-side sorting for this collection when its
  // relational access rule is evaluated. Fetch every allowed page first and
  // restore the intended oldest-first order locally.
  do {
    const result = await pb.collection('course_enrollments').getList<CourseEnrollment>(page, 100, {
      filter: pb.filter('course = {:courseId}', { courseId }),
      expand: 'student',
    });
    enrollments.push(...result.items);
    totalPages = result.totalPages;
    page += 1;
  } while (page <= totalPages);

  enrollments.sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));

  return enrollments
    .map((enrollment) => enrollment.expand?.student)
    .filter((student): student is User => Boolean(student));
}

export async function getCourseInvitations(
  courseId: string,
  page = 1,
  status?: 'pendiente' | 'activada' | 'revocada',
) {
  const pb = await createServerClient();
  const statusFilter = status ? ' && status = {:status}' : '';
  return pb.collection('course_enrollment_invitations').getList<CourseEnrollmentInvitation>(page, 25, {
    filter: pb.filter(`course = {:courseId}${statusFilter}`, { courseId, status: status || '' }),
    sort: '-created',
    expand: 'activatedStudent',
  });
}

export async function getStudentPendingInvitations() {
  const pb = await createServerClient();
  return pb.collection('course_enrollment_invitations').getFullList<CourseEnrollmentInvitation>({
    filter: 'status = "pendiente" && course.enrollmentMode = "invitacion_contrasena" && course.status != "borrador"',
    sort: '-created',
    expand: 'course',
  });
}

export async function getCourse(id: string) {
  const pb = await createServerClient();
  const record = await pb.collection('courses').getOne<Course>(id, {
      expand: 'teachers,classes,assignments,inquiries'
  });
  return record;
}

export async function getCourseWeeks(courseId: string) {
  const pb = await createServerClient();
  const records = await pb.collection('course_weeks').getFullList<CourseWeek>({
    filter: pb.filter('course = {:courseId}', { courseId }),
    expand: 'course',
  });
  return records.sort((a, b) => a.number - b.number || a.title.localeCompare(b.title, 'es'));
}

export async function studentCanAccessCourseContent(course: Course, weekId?: string) {
  if (course.organizationMode !== 'semanal') return true;
  if (!weekId) return false;
  const pb = await createServerClient();
  try {
    const week = await pb.collection('course_weeks').getOne<CourseWeek>(weekId, {
      fields: 'id,course,status,publishAt',
    });
    return week.course === course.id && isWeekEffectivelyVisible(week);
  } catch {
    return false;
  }
}

export interface CourseWeekGroup {
  week: CourseWeek;
  classes: Class[];
  assignments: Assignment[];
  inquiries: Inquiry[];
}

export interface CourseOrganizationData {
  modules: CourseModule[];
  weeks: CourseWeek[];
  groups: CourseWeekGroup[];
  allClasses: Class[];
  allAssignments: Assignment[];
  allInquiries: Inquiry[];
  classes: Class[];
  assignments: Assignment[];
  inquiries: Inquiry[];
  unassigned: { classes: Class[]; assignments: Assignment[]; inquiries: Inquiry[] };
}

export async function getCourseModules(courseId: string) {
  const pb = await createServerClient();
  return pb.collection('course_modules').getFullList<CourseModule>({
    filter: pb.filter('course = {:courseId}', { courseId }),
    sort: 'number,id',
  });
}

export async function getCourseOrganizationData(course: Course, now = new Date()): Promise<CourseOrganizationData> {
  const pb = await createServerClient();
  const filter = pb.filter('course = {:courseId}', { courseId: course.id });
  const [weeks, classes, assignments, inquiries, modules] = await Promise.all([
    pb.collection('course_weeks').getFullList<CourseWeek>({ filter, expand: 'course' }),
    pb.collection('classes').getFullList<Class>({ filter }),
    pb.collection('assignments').getFullList<Assignment>({ filter }),
    pb.collection('inquiries').getFullList<Inquiry>({ filter, expand: 'author,class,assignment,week' }),
    course.sprintsEnabled ? pb.collection('course_modules').getFullList<CourseModule>({ filter, sort: 'number,id' }) : [],
  ]);
  weeks.sort((a, b) => a.number - b.number || a.title.localeCompare(b.title, 'es'));
  classes.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (course.sprintsEnabled ? a.title.localeCompare(b.title, 'es', { numeric: true }) : 0));
  assignments.sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  inquiries.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));

  const visibleClasses = filterContentForCourseMode(course, weeks, classes, now);
  const visibleAssignments = filterContentForCourseMode(course, weeks, assignments, now);
  const visibleInquiries = filterContentForCourseMode(course, weeks, inquiries, now);
  const classGroups = groupContentByWeek(weeks, classes);
  const assignmentGroups = groupContentByWeek(weeks, assignments);
  const inquiryGroups = groupContentByWeek(weeks, inquiries);

  return {
    weeks,
    modules,
    groups: weeks.map((week) => ({
      week,
      classes: classGroups.get(week.id) || [],
      assignments: assignmentGroups.get(week.id) || [],
      inquiries: inquiryGroups.get(week.id) || [],
    })),
    allClasses: classes,
    allAssignments: assignments,
    allInquiries: inquiries,
    classes: visibleClasses,
    assignments: visibleAssignments,
    inquiries: visibleInquiries,
    unassigned: {
      classes: unassignedContent(classes),
      assignments: unassignedContent(assignments),
      inquiries: unassignedContent(inquiries),
    },
  };
}

export async function getAllClasses() {
    const pb = await createServerClient();
    const records = await pb.collection('classes').getFullList<Class>();
    return records.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

export async function getClassesByCourse(courseId: string) {
    const pb = await createServerClient();
    const records = await pb.collection('classes').getFullList<Class>({
        filter: pb.filter('course = {:courseId}', { courseId }),
    });
    return records.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

export async function getClass(id: string) {
  const pb = await createServerClient();
  const record = await pb.collection('classes').getOne<Class>(id);
  return record;
}

export async function getAllAssignments() {
  const pb = await createServerClient();
  const records = await pb.collection('assignments').getFullList<Assignment>();
  return records.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
}

export async function getAssignmentsByCourse(courseId: string) {
  try {
    const pb = await createServerClient();
    const records = await pb.collection('assignments').getFullList<Assignment>({
        filter: pb.filter('course = {:courseId}', { courseId }),
    });
    return records.sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
  } catch (error) {
    console.error('Error fetching assignments by course:', error);
    return [];
  }
}

export async function getAssignment(id: string) {
  const pb = await createServerClient();
  const record = await pb.collection('assignments').getOne<Assignment>(id);
  return record;
}

export async function getLinks(parentId: string, parentType: 'class' | 'assignment' = 'class') {
  const pb = await createServerClient();
  const records = await pb.collection('links').getFullList<Link>({
      filter: `${parentType} = "${parentId}"`,
      sort: 'created',
  });
  return records;
}

export async function getDeliveries(assignmentId: string) {
  const pb = await createServerClient();
  try {
     const records = await pb.collection('deliveries').getFullList<Delivery>({
         filter: `assignment = "${assignmentId}"`,
         sort: '-created',
         expand: 'student',
     });
     
     const deliveries = records.map(withoutAbsentGrade);
     if (!deliveries.some(record => record.status === 'draft')) return deliveries;
     try {
       return await loadTeacherDeliveryDrafts(pb, assignmentId, deliveries);
     } catch {
       console.error('No se pudieron leer los borradores de evaluación.');
       return deliveries;
     }
   } catch (error) {
     console.error('Error fetching deliveries:', error);
     return [];
   }
}

function withoutAbsentGrade(delivery: Delivery): Delivery {
  return delivery.evaluationWithoutGrade ? { ...delivery, grade: undefined } : delivery;
}

async function loadTeacherDeliveryDrafts(pb: PocketBase, assignmentId: string, deliveries: Delivery[]) {
  const user = pb.authStore.record;
  if (!user) return deliveries;
  const assignment = await pb.collection('assignments').getOne<Assignment>(assignmentId, { expand: 'course', fields: 'id,expand.course.id,expand.course.teachers' });
  const course = assignment.expand?.course;
  if (!course || !teacherCanManageCourse(course, { id: user.id, role: user.role })) return deliveries;

  const service = await getDeliveryDraftService();
  const match = pb.filter('assignment = {:id}', { id: assignmentId });
  const [privateDrafts, automaticDrafts] = await Promise.all([
    service.collection('deliveries').getFullList<{ id: string; aiEvaluationDraft?: DeliveryEvaluationDraft }>({
      filter: `${match} && status = "draft"`, fields: 'id,aiEvaluationDraft',
    }),
    pb.collection('ai_preevaluations').getFullList<Pick<AIPreevaluationAttempt, 'delivery' | 'automaticDraft'>>({
      filter: `${match} && adoptedAs = "draft"`, sort: 'created,id', fields: 'delivery,automaticDraft',
    }),
  ]);
  const drafts = new Map<string, DeliveryEvaluationDraft>();
  for (const { delivery, automaticDraft } of automaticDrafts) {
    if (automaticDraft) drafts.set(`${delivery}:${automaticDraft.version}`, automaticDraft);
  }
  for (const { id, aiEvaluationDraft } of privateDrafts) {
    if (aiEvaluationDraft) drafts.set(`${id}:${aiEvaluationDraft.version}`, aiEvaluationDraft);
  }
  return deliveries.map(delivery => {
    if (delivery.status !== 'draft') return delivery;
    const draft = drafts.get(`${delivery.id}:${normalizeDeliveryWorkflow(delivery).submissionVersion}`);
    return draft ? { ...delivery, grade: draft.grade ?? undefined, feedback: draft.feedback, verdict: draft.verdict || undefined } : delivery;
  });
}

export async function getUserDelivery(assignmentId: string, userId: string) {
  const pb = await createServerClient();
  try {
    const record = await pb.collection('deliveries').getFirstListItem<Delivery>(
        `assignment = "${assignmentId}" && student = "${userId}"`
    );
    return record.status === 'published' ? withoutAbsentGrade(record) : { ...record, grade: undefined, feedback: undefined, verdict: undefined };
  } catch {
    // It's normal to not have a delivery yet
    return null;
  }
}

export async function getDeliveryById(deliveryId: string) {
  const pb = await createServerClient();
  try {
    const record = await pb.collection('deliveries').getOne<Delivery>(deliveryId, {
        expand: 'student',
    });
    return withoutAbsentGrade(record);
  } catch (error) {
    console.error('Error fetching delivery by ID:', error);
    return null;
  }
}
