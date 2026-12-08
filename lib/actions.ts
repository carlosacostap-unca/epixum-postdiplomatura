"use server";

import { createServerClient } from "@/lib/pocketbase-server";
import { revalidatePath } from "next/cache";
import { getPresignedUploadUrl, getPresignedDownloadUrl, configureBucketCors } from "./s3";
import {
  isValidDeliveryUrl,
  isGithubDeliverySubmission,
  parseDeliverySubmission,
  type AIVerdict,
  type CourseWeek,
  type Delivery,
  type Class,
  type Assignment,
  type CourseContent,
} from "@/types";
import { teacherCanManageCourse } from "./teacher-scope";
import { getErrorResponse, getErrorMessage } from "./errors";
import { isPublished, isPublicationVisible, publicationPatch, scheduledPublicationPatch } from "./publication";
import { isSharedResourceAudience, resourceAudiencePatch } from './resource-audience';
import { isWeekEffectivelyVisible } from "./course-weeks";
import { getExclusiveResourceParent, resourceParentField, type ResourceParent } from "./resource-parent";
import { serializeDeliveryUrlForAssignment } from "./delivery-github";
import { GithubRepositoryError } from "./github-repository";
import { createServiceClient } from "./pocketbase-service";
import { initialDeliveryWorkflow, normalizeDeliveryWorkflow, prepareDeliveryRevision } from "./delivery-workflow";
import { canSubmitAssignment, createDeadlineSnapshot, isAfterDeadline, lateSubmissionsFromForm } from './assignment-deadline';
import { prepareDocumentEvidence, submissionReferenceHash } from './document-preevaluation';
import type { AIPreevaluationAttempt } from '@/types';

type ServerPocketBase = Awaited<ReturnType<typeof createServerClient>>;

async function canManageCourse(
  pb: ServerPocketBase,
  user: { id: string; role?: string },
  courseId?: string,
) {
  if (!courseId) return false;
  try {
    const course = await pb.collection("courses").getOne(courseId, { fields: "id,teachers" });
    return teacherCanManageCourse(course, { id: user.id, role: user.role || "" });
  } catch {
    return false;
  }
}

async function studentCanAccessCourse(
  pb: ServerPocketBase,
  user: { id: string; role?: string },
  courseId?: string,
) {
  if (!courseId) return false;
  try {
    await pb.collection("course_enrollments").getFirstListItem(
      pb.filter("course = {:courseId} && student = {:studentId}", { courseId, studentId: user.id }),
      { fields: "id" },
    );
    return true;
  } catch {
    return false;
  }
}

async function studentCanAccessContent(
  pb: ServerPocketBase,
  user: { id: string; role?: string },
  collection: "classes" | "assignments",
  recordId: string,
) {
  try {
    const record = await pb.collection(collection).getOne<Class | Assignment>(recordId, { fields: "id,course,week,publicationStatus,publishAt" });
    if (!isPublicationVisible(record)) return false;
    if (!record.course || !(await studentCanAccessCourse(pb, user, record.course))) return false;
    const course = await pb.collection("courses").getOne(record.course, { fields: "id,organizationMode" });
    if (course.organizationMode !== "semanal") return true;
    if (!record.week) return false;
    const week = await pb.collection("course_weeks").getOne<CourseWeek>(record.week, { fields: "id,course,status,publishAt" });
    return week.course === record.course && isWeekEffectivelyVisible(week);
  } catch {
    return false;
  }
}

async function classCourseId(pb: ServerPocketBase, classId: string) {
  const record = await pb.collection("classes").getOne(classId, { fields: "course" });
  return record.course as string | undefined;
}

async function assignmentCourseId(pb: ServerPocketBase, assignmentId: string) {
  const record = await pb.collection("assignments").getOne(assignmentId, { fields: "course" });
  return record.course as string | undefined;
}

function revalidateDeliveryViews(courseId: string | undefined, assignmentId: string, deliveryId?: string) {
  revalidatePath(`/assignments/${assignmentId}`);
  if (deliveryId) revalidatePath(`/assignments/${assignmentId}/deliveries/${deliveryId}`);
  if (courseId) {
    revalidatePath(`/estudiantes/cursos/${courseId}/tps/${assignmentId}`);
    revalidatePath(`/docentes/cursos/${courseId}/tps/${assignmentId}`);
  }
  revalidatePath('/docentes', 'layout');
  revalidatePath('/estudiantes', 'layout');
}

async function createVersionedDelivery(assignmentId: string, studentId: string, repositoryUrl: string) {
  const servicePb = await createServiceClient();
  const assignment = await servicePb.collection('assignments').getOne<Assignment>(assignmentId);
  const now = new Date().toISOString();
  if (!canSubmitAssignment(assignment, now)) return { success: false as const, error: 'El plazo de entrega ha finalizado' };
  await servicePb.collection('deliveries').create({
    assignment: assignmentId,
    student: studentId,
    repositoryUrl,
    ...initialDeliveryWorkflow(now),
    deadlineSnapshot: createDeadlineSnapshot(assignment.dueDate, now),
  });
  return { success: true as const };
}

async function updateVersionedDelivery(
  deliveryId: string,
  expectedStudentId: string,
  expectedAssignmentId: string,
  repositoryUrl: string,
) {
  const servicePb = await createServiceClient();
  const current = await servicePb.collection('deliveries').getOne<Delivery>(deliveryId);
  if (current.student !== expectedStudentId || current.assignment !== expectedAssignmentId) {
    return { success: false as const, error: 'No autorizado' };
  }
  const assignment = await servicePb.collection('assignments').getOne<Assignment>(expectedAssignmentId);
  const now = new Date().toISOString();
  const transition = prepareDeliveryRevision(current, repositoryUrl, now, isAfterDeadline(assignment.dueDate, now), assignment.allowLateSubmissions === true, createDeadlineSnapshot(assignment.dueDate, now));
  if (!transition.success) return transition;
  await servicePb.collection('deliveries').update(deliveryId, { ...transition.patch, aiEvaluationDraft: null, evaluationWithoutGrade: false });
  return { success: true as const, correctionResubmission: transition.correctionResubmission };
}

async function contentCourseId(pb: ServerPocketBase, contentId: string) {
  const record = await pb.collection("course_contents").getOne(contentId, { fields: "course" });
  return record.course as string | undefined;
}

async function canManageResourceParent(pb: ServerPocketBase, user: { id: string; role?: string }, parent: ResourceParent) {
  const courseId = parent.type === 'class'
    ? await classCourseId(pb, parent.id)
    : parent.type === 'assignment'
      ? await assignmentCourseId(pb, parent.id)
      : await contentCourseId(pb, parent.id);
  if (parent.type !== 'content') return { allowed: await canManageCourse(pb, user, courseId), courseId };
  if (!courseId) return { allowed: false, courseId };
  try {
    const course = await pb.collection('courses').getOne(courseId, { fields: 'id,teachers,contentsEnabled' });
    return { allowed: Boolean(course.contentsEnabled && teacherCanManageCourse(course, { id: user.id, role: user.role || '' })), courseId };
  } catch {
    return { allowed: false, courseId };
  }
}

async function studentCanAccessIndependentContent(pb: ServerPocketBase, user: { id: string; role?: string }, contentId: string) {
  try {
    const content = await pb.collection('course_contents').getOne<CourseContent>(contentId, { fields: 'id,course,publicationStatus,publishAt' });
    if (!isPublicationVisible(content)) return false;
    const courseId = content.course;
    if (!(await studentCanAccessCourse(pb, user, courseId))) return false;
    const course = await pb.collection('courses').getOne(courseId!, { fields: 'id,contentsEnabled' });
    return course.contentsEnabled === true;
  } catch {
    return false;
  }
}

async function validatedWeekId(pb: ServerPocketBase, courseId: string, value: FormDataEntryValue | null) {
  const weekId = typeof value === "string" ? value.trim() : "";
  if (!weekId) return null;
  const week = await pb.collection("course_weeks").getOne(weekId, { fields: "id,course" });
  if (week.course !== courseId) throw new Error("La unidad no pertenece a este curso");
  return weekId;
}

async function classPlacement(pb: ServerPocketBase, courseId: string, formData: FormData) {
  if (!formData.has('module')) {
    return { week: await validatedWeekId(pb, courseId, formData.get('week')) };
  }
  const moduleId = String(formData.get('module') || '');
  if (!moduleId) throw new Error('Seleccioná un módulo para la clase.');
  const module = await pb.collection('course_modules').getOne(moduleId, {
    fields: 'course,expand.course.organizationMode',
    expand: 'course',
  });
  if (module.course !== courseId || module.expand?.course?.organizationMode !== 'modulos_clases') {
    throw new Error('Seleccioná un módulo de este curso.');
  }
  return { module: moduleId };
}

async function linkParent(pb: ServerPocketBase, linkId: string) {
  const link = await pb.collection('links').getOne(linkId, { fields: 'class,assignment,content' });
  return getExclusiveResourceParent({ classId: link.class, assignmentId: link.assignment, contentId: link.content });
}

function revalidateResourceViews(parent: ResourceParent, courseId?: string) {
  const segment = parent.type === 'class' ? 'clases' : parent.type === 'assignment' ? 'tps' : 'contenidos';
  if (courseId) {
    for (const role of ['docentes', 'estudiantes']) {
      revalidatePath(`/${role}/cursos/${courseId}/${segment}/${parent.id}`);
      revalidatePath(`/${role}/cursos/${courseId}`);
    }
  }
  revalidatePath('/bedeles', 'layout');
  if (parent.type === 'class') revalidatePath(`/classes/${parent.id}`);
  if (parent.type === 'assignment') revalidatePath(`/assignments/${parent.id}`);
}

function getStorageKeyFromUrl(fileUrl: string) {
  let key = fileUrl;
  if (fileUrl.startsWith('http')) {
    const urlObj = new URL(fileUrl);
    key = decodeURIComponent(urlObj.pathname.split('/').pop() || '');
  }
  return key;
}

export async function ensureCorsConfigured() {
  try {
    const success = await configureBucketCors();
    return { success };
  } catch (error) {
    console.error("Failed to configure CORS:", error);
    return { success: false, error: String(error) };
  }
}

export async function getUploadUrl(filename: string, fileType: string, assignmentId: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user || !(await studentCanAccessContent(pb, user, 'assignments', assignmentId))) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const { url, fields } = await getPresignedUploadUrl(filename, fileType);
    return { success: true, url, fields };
  } catch (error) {
    console.error('Failed to get upload URL:', error);
    return { success: false, error: 'Failed to get upload URL' };
  }
}

export async function getResourceUploadUrl(filename: string, fileType: string, parentIds?: { classId?: string; assignmentId?: string; contentId?: string }) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const parent = getExclusiveResourceParent(parentIds || {});
    if (!parent) return { success: false, error: 'Debe indicar exactamente un contenido padre' };
    const access = await canManageResourceParent(pb, user, parent);
    if (!access.allowed) return { success: false, error: 'No tienes permisos para subir recursos en este curso' };
    const { url, fields } = await getPresignedUploadUrl(filename, fileType);
    return { success: true, url, fields };
  } catch (error) {
    console.error('Failed to get resource upload URL:', error);
    return { success: false, error: 'Failed to get resource upload URL' };
  }
}

export async function getResourceDownloadUrl(linkId: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const link = await pb.collection('links').getOne(linkId);
    const parent = getExclusiveResourceParent({ classId: link.class, assignmentId: link.assignment, contentId: link.content });
    if (!parent) return { success: false, error: 'El recurso no tiene un padre válido' };
    const managerAllowed = (await canManageResourceParent(pb, user, parent)).allowed;
    const studentAllowed = parent.type === 'class'
      ? await studentCanAccessContent(pb, user, 'classes', parent.id)
      : parent.type === 'assignment'
        ? await studentCanAccessContent(pb, user, 'assignments', parent.id)
        : await studentCanAccessIndependentContent(pb, user, parent.id);
    if (!managerAllowed && (!studentAllowed || (parent.type !== 'content' && (!isPublished(link.publicationStatus) || !isSharedResourceAudience(link.audience))))) {
      return { success: false, error: 'No autorizado para este curso' };
    }

    // Extract key from url
    // Assuming url is like https://endpoint/bucket/filename.ext or just filename
    let key = link.url;
    if (link.url.startsWith('http')) {
        const urlObj = new URL(link.url);
        // Extract filename from path
        const pathname = urlObj.pathname;
        const filename = pathname.split('/').pop() || '';
        // Decode URI component to handle spaces and special characters
        key = decodeURIComponent(filename);
    }

    if (!key) {
        return { success: false, error: 'Invalid file key' };
    }

    const downloadUrl = await getPresignedDownloadUrl(key);
    return { success: true, url: downloadUrl };

  } catch (error) {
    console.error('Failed to get resource download URL:', error);
    return { success: false, error: 'Failed to get resource download URL' };
  }
}

export async function getDeliveryDownloadUrl(deliveryId: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const delivery = await pb.collection('deliveries').getOne(deliveryId);

    const courseId = await assignmentCourseId(pb, delivery.assignment);
    const ownerAllowed = delivery.student === user.id && await studentCanAccessCourse(pb, user, courseId);
    const managerAllowed = await canManageCourse(pb, user, courseId);
    if (!ownerAllowed && !managerAllowed) {
      return { success: false, error: "No autorizado para este curso" };
    }

    const submission = parseDeliverySubmission(delivery.repositoryUrl);
    if (submission.type !== 'files') {
      return { success: false, error: 'Esta entrega corresponde a un enlace externo' };
    }
    const key = submission.files[0] ? getStorageKeyFromUrl(submission.files[0].url) : '';

    if (!key) {
        return { success: false, error: 'Invalid file key' };
    }

    const downloadUrl = await getPresignedDownloadUrl(key);
    return { success: true, url: downloadUrl };

  } catch (error) {
    console.error('Failed to get download URL:', error);
    return { success: false, error: 'Failed to get download URL' };
  }
}

export async function updateUserAdminAccess(userId: string, isAdministrator: boolean) {
  const pb = await createServerClient();
  
  // Verify current user is admin
  if (!pb.authStore.isValid || pb.authStore.model?.role !== 'admin') {
    throw new Error("Unauthorized");
  }

  try {
    const targetRole = isAdministrator ? 'admin' : 'estudiante';
    await pb.collection('users').update(userId, { role: targetRole });
    const updated = await pb.collection('users').getOne(userId, { fields: 'id,role' });
    if (updated.role !== targetRole) throw new Error('No se pudo verificar el privilegio administrativo');
    revalidatePath('/admin/users');
    revalidatePath('/admin');
    return { success: true };
  } catch (error) {
    console.error('Failed to update role:', error);
    return { success: false, error: 'Failed to update role' };
  }
}

// Classes

export async function createClassForCourse(courseId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  if (!(await canManageCourse(pb, user, courseId))) {
    return { success: false, error: "No tienes permisos para gestionar este curso" };
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const dateStr = formData.get('date') as string;
  const timeStr = formData.get('time') as string;

  if (!title) {
     return { success: false, error: 'Title is required' };
  }

  try {
    const placement = await classPlacement(pb, courseId, formData);
    let dateObj = null;
    if (dateStr) {
      // Check if dateStr is already an ISO string
      if (dateStr.includes('T') && dateStr.endsWith('Z')) {
        dateObj = dateStr;
      } else {
        // Combine date and time if available
        const dateTimeStr = timeStr ? `${dateStr}T${timeStr}` : `${dateStr}T00:00:00`;
        dateObj = new Date(dateTimeStr).toISOString();
      }
    }

    // Create the class
    const data: Record<string, unknown> = {
      title,
      description,
      date: dateObj,
      course: courseId, // Relacionar directamente la clase con el curso
      ...placement,
      ...scheduledPublicationPatch(formData, true),
    };
    
    const newClass = await pb.collection('classes').create(data);
    
    revalidateResourceViews({ type: 'class', id: newClass.id }, courseId);
    return { success: true, classId: newClass.id };
  } catch (error) {
    console.error('Failed to create class for course:', error);
    return { success: false, error: getErrorMessage(error, 'No pudimos crear la clase') };
  }
}

export async function createClass(formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user || user.role !== 'admin') {
    throw new Error("Unauthorized");
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const date = formData.get('date') as string;

  if (!title) {
     return { success: false, error: 'Title is required' };
  }

  try {
    const data: Record<string, unknown> = {
      title,
      description,
      date: date ? new Date(date).toISOString() : null,
      ...scheduledPublicationPatch(formData, true),
    };
    
    await pb.collection('classes').create(data);
    revalidatePath('/');
    return { success: true };
  } catch (error) {
    console.error('Failed to create class:', error);
    return { success: false, error: 'Failed to create class' };
  }
}

export async function updateClass(classId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const scopedCourseId = await classCourseId(pb, classId).catch(() => undefined);
  if (!(await canManageCourse(pb, user, scopedCourseId))) {
    return { success: false, error: "No tienes permisos para gestionar esta clase" };
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const dateStr = formData.get('date') as string;
  const timeStr = formData.get('time') as string;

  try {
    const placement = await classPlacement(pb, scopedCourseId!, formData);
    let dateObj = null;
    if (dateStr) {
      if (dateStr.includes('T') && dateStr.endsWith('Z')) {
        dateObj = dateStr;
      } else {
        const dateTimeStr = timeStr ? `${dateStr}T${timeStr}` : `${dateStr}T00:00:00`;
        dateObj = new Date(dateTimeStr).toISOString();
      }
    }

    const data: Record<string, unknown> = {
      title,
      description,
      date: dateObj,
      ...placement,
      ...scheduledPublicationPatch(formData),
    };

    await pb.collection('classes').update(classId, data);
    revalidateResourceViews({ type: 'class', id: classId }, scopedCourseId);
    
    revalidatePath('/');
    revalidatePath(`/classes/${classId}`);
    revalidatePath('/docentes', 'layout');
    return { success: true };
  } catch (error) {
    console.error('Failed to update class:', error);
    return { success: false, error: getErrorMessage(error, 'No pudimos actualizar la clase') };
  }
}

export async function deleteClass(classId: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const scopedCourseId = await classCourseId(pb, classId).catch(() => undefined);
  if (!(await canManageCourse(pb, user, scopedCourseId))) {
    return { success: false, error: "No tienes permisos para gestionar esta clase" };
  }

  try {
    await pb.collection('classes').delete(classId);
    revalidatePath('/');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete class:', error);
    return { success: false, error: 'Failed to delete class' };
  }
}

// Assignments

export async function createAssignmentForCourse(courseId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  if (!(await canManageCourse(pb, user, courseId))) {
    return { success: false, error: "No tienes permisos para gestionar este curso" };
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const dueDateStr = formData.get('dueDate') as string;
  const timeStr = formData.get('time') as string;
  const systemPrompt = formData.get('systemPrompt') as string;

  if (!title) {
     return { success: false, error: 'Title is required' };
  }

  try {
    const week = await validatedWeekId(pb, courseId, formData.get('week'));
    let dateObj = null;
    if (dueDateStr) {
      if (dueDateStr.includes('T') && dueDateStr.endsWith('Z')) {
        dateObj = dueDateStr;
      } else {
        const dateTimeStr = timeStr ? `${dueDateStr}T${timeStr}` : `${dueDateStr}T23:59:59`;
        dateObj = new Date(dateTimeStr).toISOString();
      }
    }

    const data: Record<string, unknown> = {
      ...scheduledPublicationPatch(formData, true),
      title,
      description,
      dueDate: dateObj,
      allowLateSubmissions: lateSubmissionsFromForm(formData),
      systemPrompt: systemPrompt || "",
      course: courseId,
      week,
    };
    
    // Create the assignment
    const newAssignment = await pb.collection('assignments').create(data);
    
    // Get the course
    const course = await pb.collection('courses').getOne(courseId);
    
    // Append the new assignment id
    const updatedAssignments = [...(course.assignments || []), newAssignment.id];
    
    // Update the course
    await pb.collection('courses').update(courseId, { assignments: updatedAssignments });
    
    revalidatePath(`/courses/${courseId}`);
    revalidatePath(`/docentes/cursos/${courseId}`);
    revalidatePath(`/estudiantes/cursos/${courseId}`);
    return { success: true, assignmentId: newAssignment.id };
  } catch (error) {
    console.error('Failed to create assignment for course:', error);
    return { success: false, error: getErrorMessage(error, 'No pudimos crear el trabajo práctico') };
  }
}

export async function createAssignment(formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user || user.role !== 'admin') {
    throw new Error("Unauthorized");
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const dueDate = formData.get('dueDate') as string;
  const systemPrompt = formData.get('systemPrompt') as string;

  if (!title) {
     return { success: false, error: 'Title is required' };
  }

  try {
    const data: Record<string, unknown> = {
      ...scheduledPublicationPatch(formData, true),
      title,
      description,
      systemPrompt: systemPrompt || "",
      allowLateSubmissions: lateSubmissionsFromForm(formData),
    };
    if (dueDate) data.dueDate = new Date(dueDate).toISOString();
    
    await pb.collection('assignments').create(data);
    revalidatePath('/');
    return { success: true };
  } catch (error: unknown) {
    console.error('Failed to create assignment:', error);
    const response = getErrorResponse(error);
    if (response) {
      console.error('PocketBase validation errors:', JSON.stringify(response, null, 2));
    }
    return { success: false, error: 'Failed to create assignment' };
  }
}

export async function updateAssignment(assignmentId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const scopedCourseId = await assignmentCourseId(pb, assignmentId).catch(() => undefined);
  if (!(await canManageCourse(pb, user, scopedCourseId))) {
    return { success: false, error: "No tienes permisos para gestionar este trabajo" };
  }

  const title = formData.get('title') as string;
  const description = formData.get('description') as string;
  const dueDate = formData.get('dueDate') as string;
  const systemPrompt = formData.get('systemPrompt') as string;
  const courseId = scopedCourseId;

  try {
    const week = await validatedWeekId(pb, scopedCourseId!, formData.get('week'));
    const data: Record<string, unknown> = {
      ...scheduledPublicationPatch(formData),
      title,
      description,
      systemPrompt: systemPrompt || "",
      dueDate: dueDate ? new Date(dueDate).toISOString() : null,
      allowLateSubmissions: lateSubmissionsFromForm(formData),
      week,
    };

    await pb.collection('assignments').update(assignmentId, data);
    
    revalidatePath('/');
    revalidatePath('/estudiantes', 'layout');
    revalidatePath('/bedeles', 'layout');
    revalidatePath(`/assignments/${assignmentId}`);
    if (courseId) {
      revalidatePath(`/docentes/cursos/${courseId}`);
      revalidatePath(`/docentes/cursos/${courseId}/tps/${assignmentId}`);
      revalidatePath(`/estudiantes/cursos/${courseId}`);
      revalidatePath(`/estudiantes/cursos/${courseId}/tps/${assignmentId}`);
    }
    return { success: true };
  } catch (error: unknown) {
    console.error('Failed to update assignment:', error);
    const response = getErrorResponse(error);
    if (response) {
      console.error('PocketBase validation errors:', JSON.stringify(response, null, 2));
    }
    return { success: false, error: getErrorMessage(error, 'No pudimos actualizar el trabajo práctico') };
  }
}

export async function updateAssignmentLateSubmissions(assignmentId: string, allowLateSubmissions: boolean) {
  const pb = await createServerClient();
  const user = pb.authStore.model;
  if (!user || typeof allowLateSubmissions !== 'boolean') return { success: false, error: 'No autorizado o valor inválido' };
  const courseId = await assignmentCourseId(pb, assignmentId).catch(() => undefined);
  if (!courseId || !(await canManageCourse(pb, user, courseId))) return { success: false, error: 'No tienes permisos para gestionar este trabajo' };
  try {
    await pb.collection('assignments').update(assignmentId, { allowLateSubmissions });
    revalidateDeliveryViews(courseId, assignmentId);
    revalidatePath(`/admin/courses/${courseId}`);
    revalidatePath(`/docentes/cursos/${courseId}`);
    revalidatePath(`/estudiantes/cursos/${courseId}`);
    return { success: true };
  } catch {
    return { success: false, error: 'No pudimos guardar la política de entregas' };
  }
}

export async function updateAssignmentSystemPrompt(assignmentId: string, systemPrompt: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const scopedCourseId = await assignmentCourseId(pb, assignmentId).catch(() => undefined);
  if (!(await canManageCourse(pb, user, scopedCourseId))) {
    return { success: false, error: "No tienes permisos para gestionar este trabajo" };
  }

  try {
    await pb.collection('assignments').update(assignmentId, {
      systemPrompt: systemPrompt || "",
    });
    
    revalidatePath(`/assignments/${assignmentId}`);
    return { success: true };
  } catch (error: unknown) {
    console.error('Failed to update system prompt:', error);
    return { success: false, error: 'Failed to update system prompt' };
  }
}

export async function deleteAssignment(assignmentId: string, courseId?: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }

  const scopedCourseId = courseId || await assignmentCourseId(pb, assignmentId).catch(() => undefined);
  if (!(await canManageCourse(pb, user, scopedCourseId))) {
    return { success: false, error: "No tienes permisos para gestionar este trabajo" };
  }

  try {
    const targetCourseId = courseId || (await pb.collection('assignments').getOne(assignmentId)).course;
    if (targetCourseId) {
      const course = await pb.collection('courses').getOne(targetCourseId);
      const assignments = Array.isArray(course.assignments) ? course.assignments : [];
      await pb.collection('courses').update(targetCourseId, {
        assignments: assignments.filter((id: string) => id !== assignmentId),
      });
    }

    await pb.collection('assignments').delete(assignmentId);

    revalidatePath('/');
    revalidatePath('/docentes', 'layout');
    revalidatePath('/estudiantes', 'layout');
    if (targetCourseId) {
      revalidatePath(`/docentes/cursos/${targetCourseId}`);
      revalidatePath(`/estudiantes/cursos/${targetCourseId}`);
    }
    return { success: true };
  } catch (error) {
    console.error('Failed to delete assignment:', error);
    return { success: false, error: 'Failed to delete assignment' };
  }
}

// Links

export async function createLink(formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }

  const title = formData.get('title') as string;
  const url = formData.get('url') as string;
  const type = formData.get('type') as 'link' | 'file' || 'link';
  const classId = formData.get('classId') as string;
  const assignmentId = formData.get('assignmentId') as string;
  const contentId = formData.get('contentId') as string;
  const parent = getExclusiveResourceParent({ classId, assignmentId, contentId });

  if (!title || !url || !parent) {
     return { success: false, error: 'Título, URL y exactamente un padre son obligatorios' };
  }
  const access = await canManageResourceParent(pb, user, parent).catch(() => ({ allowed: false, courseId: undefined }));
  if (!access.allowed) {
    return { success: false, error: "No tienes permisos para gestionar recursos en este curso" };
  }

  try {
    const data: Record<string, unknown> = {
      ...(parent.type !== 'content' ? publicationPatch(formData.get('publicationStatus'), true) : {}),
      ...(parent.type !== 'content' ? resourceAudiencePatch(formData.get('audience'), true) : {}),
      title,
      url,
      type,
    };
    data[resourceParentField(parent)] = parent.id;
    
    await pb.collection('links').create(data);
    
    revalidateResourceViews(parent, access.courseId);

    return { success: true };
  } catch (error) {
    console.error('Failed to create link:', error);
    return { success: false, error: 'Failed to create link' };
  }
}

export async function updateLink(linkId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const parent = await linkParent(pb, linkId).catch(() => null);
  if (!parent) return { success: false, error: 'El recurso no tiene un padre válido' };
  const access = await canManageResourceParent(pb, user, parent).catch(() => ({ allowed: false, courseId: undefined }));
  if (!access.allowed) {
    return { success: false, error: "No tienes permisos para gestionar este recurso" };
  }

  const title = formData.get('title') as string;
  const url = formData.get('url') as string;
  const type = formData.get('type') as 'link' | 'file';

  try {
    const data: Record<string, unknown> = {
      ...(parent.type !== 'content' ? publicationPatch(formData.get('publicationStatus')) : {}),
      ...(parent.type !== 'content' ? resourceAudiencePatch(formData.get('audience')) : {}),
      title,
      url,
    };
    if (type) data.type = type;

    await pb.collection('links').update(linkId, data);
    
    revalidateResourceViews(parent, access.courseId);

    return { success: true };
  } catch (error) {
    console.error('Failed to update link:', error);
    return { success: false, error: 'Failed to update link' };
  }
}

export async function deleteLink(linkId: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    throw new Error("Unauthorized");
  }
  const parent = await linkParent(pb, linkId).catch(() => null);
  if (!parent) return { success: false, error: 'El recurso no tiene un padre válido' };
  const access = await canManageResourceParent(pb, user, parent).catch(() => ({ allowed: false, courseId: undefined }));
  if (!access.allowed) {
    return { success: false, error: "No tienes permisos para gestionar este recurso" };
  }

  try {
    await pb.collection('links').delete(linkId);
    
    revalidateResourceViews(parent, access.courseId);

    return { success: true };
  } catch (error) {
    console.error('Failed to delete link:', error);
    return { success: false, error: 'Failed to delete link' };
  }
}

// Deliveries

export async function createDelivery(formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized: Only students can submit' };
  }

  const assignmentId = (formData.get('assignmentId') as string)?.trim();
  const repositoryUrl = (formData.get('repositoryUrl') as string)?.trim();

  if (!assignmentId || !repositoryUrl) {
     return { success: false, error: 'Assignment ID and Repository URL are required' };
  }

  try {
    // Check deadline
    const assignment = await pb.collection('assignments').getOne<Assignment>(assignmentId);
    if (!(await studentCanAccessContent(pb, user, "assignments", assignmentId))) {
      return { success: false, error: "No estás matriculado en este curso" };
    }
    if (!canSubmitAssignment(assignment)) {
        return { success: false, error: 'El plazo de entrega ha finalizado' };
    }

    const result = await createVersionedDelivery(assignmentId, user.id, repositoryUrl);
    if (!result.success) return result;
    revalidateDeliveryViews(assignment.course, assignmentId);
    return { success: true };
  } catch (error) {
    console.error('Failed to create delivery:', error);
    // Check for unique constraint violation
    if (String(error).includes('unique')) {
        return { success: false, error: 'You have already submitted for this assignment' };
    }
    return { success: false, error: 'Failed to create delivery' };
  }
}

export async function createDeliveryWithFiles(assignmentId: string, courseId: string, files: { name: string; url: string }[]) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'No autorizado: Solo estudiantes pueden entregar' };
  }

  if (!assignmentId || files.length === 0) {
    return { success: false, error: 'Se requiere el TP y al menos un archivo' };
  }

  try {
    const assignment = await pb.collection('assignments').getOne<Assignment>(assignmentId);
    if (assignment.course !== courseId || !(await studentCanAccessContent(pb, user, "assignments", assignmentId))) {
      return { success: false, error: "No estás matriculado en este curso" };
    }
    if (!canSubmitAssignment(assignment)) {
      return { success: false, error: 'El plazo de entrega ha finalizado' };
    }

    const repositoryUrl = JSON.stringify(files);
    const result = await createVersionedDelivery(assignmentId, user.id, repositoryUrl);
    if (!result.success) return result;
    revalidateDeliveryViews(courseId, assignmentId);
    return { success: true };
  } catch (error) {
    console.error('Failed to create delivery with files:', error);
    if (String(error).includes('unique')) {
      return { success: false, error: 'Ya enviaste una entrega para este trabajo práctico' };
    }
    return { success: false, error: 'Error al guardar la entrega' };
  }
}

export async function updateDeliveryWithFiles(deliveryId: string, courseId: string, assignmentId: string, files: { name: string; url: string }[]) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'No autorizado' };
  }

  if (files.length === 0) {
    return { success: false, error: 'Debes adjuntar al menos un archivo' };
  }

  try {
    const delivery = await pb.collection('deliveries').getOne(deliveryId);
    if (delivery.student !== user.id || delivery.assignment !== assignmentId) {
      return { success: false, error: 'No autorizado' };
    }
    const assignment = await pb.collection('assignments').getOne(delivery.assignment);
    if (assignment.course !== courseId || !(await studentCanAccessContent(pb, user, "assignments", assignmentId))) {
      return { success: false, error: "No estás matriculado en este curso" };
    }
    const result = await updateVersionedDelivery(
      deliveryId,
      user.id,
      assignmentId,
      JSON.stringify(files),
    );
    if (!result.success) return result;
    revalidateDeliveryViews(courseId, assignmentId, deliveryId);
    return { success: true, resubmitted: result.correctionResubmission };
  } catch (error) {
    console.error('Failed to update delivery with files:', error);
    return { success: false, error: 'Error al actualizar la entrega' };
  }
}

export async function createDeliveryWithUrl(assignmentId: string, courseId: string, value: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;
  const url = value.trim();

  if (!user || !(await studentCanAccessContent(pb, user, 'assignments', assignmentId))) {
    return { success: false, error: 'No autorizado: Solo estudiantes pueden entregar' };
  }

  if (!assignmentId || !courseId || !isValidDeliveryUrl(url)) {
    return { success: false, error: 'Ingresá una URL absoluta que comience con http:// o https://' };
  }

  try {
    const assignment = await pb.collection('assignments').getOne<Assignment>(assignmentId);
    if (assignment.course !== courseId || !(await studentCanAccessContent(pb, user, 'assignments', assignmentId))) {
      return { success: false, error: 'No estás matriculado en este curso' };
    }
    if (!canSubmitAssignment(assignment)) {
      return { success: false, error: 'El plazo de entrega ha finalizado' };
    }

    const repositoryUrl = await serializeDeliveryUrlForAssignment(assignmentId, courseId, url, 'student-submission');
    const result = await createVersionedDelivery(assignmentId, user.id, repositoryUrl);
    if (!result.success) return result;
    revalidateDeliveryViews(courseId, assignmentId);
    return { success: true };
  } catch (error) {
    console.error('Failed to create delivery with URL:', error);
    if (String(error).toLowerCase().includes('unique')) {
      return { success: false, error: 'Ya enviaste una entrega para este trabajo práctico' };
    }
    if (error instanceof GithubRepositoryError || (error instanceof Error && error.message.startsWith('Este trabajo requiere'))) {
      return { success: false, error: error.message };
    }
    return { success: false, error: 'Error al guardar la entrega' };
  }
}

export async function updateDeliveryWithUrl(deliveryId: string, courseId: string, assignmentId: string, value: string) {
  const pb = await createServerClient();
  const user = pb.authStore.model;
  const url = value.trim();

  if (!user) {
    return { success: false, error: 'No autorizado' };
  }

  if (!deliveryId || !assignmentId || !courseId || !isValidDeliveryUrl(url)) {
    return { success: false, error: 'Ingresá una URL absoluta que comience con http:// o https://' };
  }

  try {
    const delivery = await pb.collection('deliveries').getOne(deliveryId);
    if (delivery.student !== user.id || delivery.assignment !== assignmentId) {
      return { success: false, error: 'No autorizado' };
    }

    const assignment = await pb.collection('assignments').getOne(delivery.assignment);
    if (assignment.course !== courseId || !(await studentCanAccessContent(pb, user, 'assignments', assignmentId))) {
      return { success: false, error: 'No estás matriculado en este curso' };
    }
    const repositoryUrl = await serializeDeliveryUrlForAssignment(assignmentId, courseId, url, 'student-update');
    const result = await updateVersionedDelivery(
      deliveryId,
      user.id,
      assignmentId,
      repositoryUrl,
    );
    if (!result.success) return result;
    revalidateDeliveryViews(courseId, assignmentId, deliveryId);
    return { success: true, resubmitted: result.correctionResubmission };
  } catch (error) {
    console.error('Failed to update delivery with URL:', error);
    return { success: false, error: error instanceof GithubRepositoryError || (error instanceof Error && error.message.startsWith('Este trabajo requiere')) ? error.message : 'Error al actualizar la entrega' };
  }
}

function repositoryUrlForDeliveryVersion(delivery: Delivery, version?: number) {
  const workflow = normalizeDeliveryWorkflow(delivery);
  if (version === undefined || version === workflow.submissionVersion) return delivery.repositoryUrl;
  const historical = workflow.history.find((entry) => entry.version === version);
  return historical?.repositoryUrl;
}

export async function getStudentDeliveryFileDownloadUrl(deliveryId: string, fileIndex: number, version?: number) {
  const pb = await createServerClient();
  const user = pb.authStore.model;
  if (!user) return { success: false, error: 'No autorizado' };

  try {
    const delivery = await pb.collection("deliveries").getOne<Delivery>(deliveryId);
    if (delivery.student !== user.id) return { success: false, error: "No autorizado" };
    if (!(await studentCanAccessContent(pb, user, "assignments", delivery.assignment))) return { success: false, error: "No autorizado para este curso" };
    const repositoryUrl = repositoryUrlForDeliveryVersion(delivery, version);
    if (!repositoryUrl) return { success: false, error: 'El contenido de ese intento histórico no está disponible' };
    const submission = parseDeliverySubmission(repositoryUrl);
    if (submission.type !== 'files') return { success: false, error: 'Esta entrega corresponde a un enlace externo' };
    const file = submission.files[fileIndex];
    if (!file?.url) return { success: false, error: "Archivo de entrega inválido" };
    const key = getStorageKeyFromUrl(file.url);
    if (!key) return { success: false, error: 'Clave de archivo inválida' };
    const downloadUrl = await getPresignedDownloadUrl(key);
    return { success: true, url: downloadUrl };
  } catch (error) {
    console.error('Failed to get file download URL:', error);
    return { success: false, error: 'Error al obtener el enlace de descarga' };
  }
}

export async function getTeacherDeliveryFileDownloadUrl(deliveryId: string, fileIndex: number, version?: number) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'No autorizado' };
  }

  try {
    const delivery = await pb.collection('deliveries').getOne<Delivery>(deliveryId);
    const courseId = await assignmentCourseId(pb, delivery.assignment);
    if (!(await canManageCourse(pb, user, courseId))) {
      return { success: false, error: "No autorizado para este curso" };
    }
    const repositoryUrl = repositoryUrlForDeliveryVersion(delivery, version);
    if (!repositoryUrl) return { success: false, error: 'El contenido de ese intento histórico no está disponible' };
    const submission = parseDeliverySubmission(repositoryUrl);
    if (submission.type !== 'files') {
      return { success: false, error: 'Esta entrega corresponde a un enlace externo' };
    }
    const file = submission.files[fileIndex];

    if (!file?.url) {
      return { success: false, error: 'Archivo de entrega inválido' };
    }

    const key = getStorageKeyFromUrl(file.url);
    if (!key) {
      return { success: false, error: 'Clave de archivo inválida' };
    }

    const downloadUrl = await getPresignedDownloadUrl(key);
    return { success: true, url: downloadUrl };
  } catch (error) {
    console.error('Failed to get teacher delivery file download URL:', error);
    return { success: false, error: 'Error al obtener el enlace de descarga' };
  }
}

export async function updateDelivery(deliveryId: string, formData: FormData) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized' };
  }

  // We need to fetch the delivery to check ownership, 
  // although PocketBase API rules should handle this, it's good to be explicit or just try/catch
  
  const repositoryUrl = (formData.get('repositoryUrl') as string)?.trim();

  if (!repositoryUrl) {
     return { success: false, error: 'Repository URL is required' };
  }

  try {
    // Check deadline
    const currentDelivery = await pb.collection('deliveries').getOne(deliveryId);
    const assignment = await pb.collection('assignments').getOne(currentDelivery.assignment);
    if (currentDelivery.student !== user.id || !(await studentCanAccessContent(pb, user, "assignments", currentDelivery.assignment))) {
      return { success: false, error: "No autorizado" };
    }
    
    const result = await updateVersionedDelivery(
      deliveryId,
      user.id,
      currentDelivery.assignment,
      repositoryUrl,
    );
    if (!result.success) return result;
    revalidateDeliveryViews(assignment.course, currentDelivery.assignment, deliveryId);
    return { success: true, resubmitted: result.correctionResubmission };
  } catch (error) {
    console.error('Failed to update delivery:', error);
    return { success: false, error: 'Failed to update delivery' };
  }
}

export async function updateDeliveryEvaluation(
  deliveryId: string,
  grade: number | null,
  feedback: string,
  verdict: AIVerdict | undefined,
  status: 'draft' | 'published',
  expectedVersion: number,
  attemptId?: string,
) {
  const pb = await createServerClient();
  const user = pb.authStore.model;

  if (!user) {
    return { success: false, error: 'Unauthorized' };
  }

  if (!deliveryId || deliveryId.length !== 15) {
    return { success: false, error: 'Invalid delivery ID' };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return { success: false, error: 'La versión de la entrega no es válida' };
  if (grade !== null && !Number.isFinite(grade)) return { success: false, error: 'La nota no es válida' };
  if (verdict && !['Aprobado', 'Desaprobado', 'Corregir y reenviar'].includes(verdict)) return { success: false, error: 'El veredicto no es válido' };
  if (status === 'published' && (!feedback.trim() || !verdict)) return { success: false, error: 'La publicación requiere devolución y veredicto' };

  try {
    const delivery = await pb.collection('deliveries').getOne(deliveryId);
    const courseId = await assignmentCourseId(pb, delivery.assignment);
    if (!(await canManageCourse(pb, user, courseId))) {
      return { success: false, error: "No autorizado para evaluar esta entrega" };
    }
    const servicePb = await createServiceClient();
    const currentDelivery = await servicePb.collection('deliveries').getOne<Delivery>(deliveryId);
    const workflow = normalizeDeliveryWorkflow(currentDelivery);
    if (workflow.submissionVersion !== expectedVersion) {
      return { success: false, error: 'La entrega cambió mientras la estabas evaluando. Revisá la versión vigente antes de continuar.' };
    }
    if (status === 'draft' && workflow.status === 'published') {
      return { success: false, error: 'Una evaluación publicada no puede volver a borrador. Editala y publicala nuevamente.' };
    }
    let attempt: Pick<AIPreevaluationAttempt, 'id' | 'delivery' | 'status' | 'commitSha'> | null = null;
    if (attemptId) {
      const selectedAttempt = await servicePb.collection('ai_preevaluations').getOne<AIPreevaluationAttempt>(attemptId, { fields: 'id,delivery,status,commitSha,sourceType,sourceDigest,submissionVersion,submissionReferenceHash' });
      if (selectedAttempt.delivery !== deliveryId || selectedAttempt.status !== 'completed') return { success: false, error: 'La sugerencia de IA no corresponde a esta entrega' };
      const submission = parseDeliverySubmission(currentDelivery.repositoryUrl);
      const matches = selectedAttempt.sourceType === 'documents'
        ? selectedAttempt.submissionVersion === workflow.submissionVersion
          && selectedAttempt.submissionReferenceHash === submissionReferenceHash(currentDelivery)
          && selectedAttempt.sourceDigest === (await prepareDocumentEvidence(currentDelivery)).sourceDigest
        : isGithubDeliverySubmission(submission) && submission.commitSha === selectedAttempt.commitSha
          && (!selectedAttempt.submissionVersion || selectedAttempt.submissionVersion === workflow.submissionVersion);
      if (!matches) {
        return { success: false, error: 'La sugerencia de IA corresponde a una versión anterior. Solicitá una nueva preevaluación.' };
      }
      if (selectedAttempt.sourceType === 'documents') {
        const latest = await servicePb.collection('deliveries').getOne<Delivery>(deliveryId);
        if (normalizeDeliveryWorkflow(latest).submissionVersion !== expectedVersion || submissionReferenceHash(latest) !== selectedAttempt.submissionReferenceHash) {
          return { success: false, error: 'La entrega cambió mientras verificabas los documentos. Revisá la versión vigente.' };
        }
      }
      attempt = selectedAttempt;
    }

    const now = new Date().toISOString();
    await servicePb.collection('deliveries').update(deliveryId, {
      grade: status === 'published' ? grade : null,
      feedback: status === 'published' ? feedback : '',
      verdict: status === 'published' ? verdict : '',
      aiEvaluationDraft: status === 'draft' ? { version: workflow.submissionVersion, feedback, grade, verdict: verdict || '' } : null,
      evaluationWithoutGrade: status === 'published' && grade === null,
      status,
      evaluatedVersion: status === 'published' ? workflow.submissionVersion : workflow.evaluatedVersion,
      evaluatedAt: status === 'published' ? now : '',
    });
    if (attempt) {
      await servicePb.collection('ai_preevaluations').update(attempt.id, {
        adoptedAt: now,
        adoptedBy: user.id,
        adoptedAs: status,
        errorCategory: '',
        errorMessage: '',
      });
    }
    
    revalidateDeliveryViews(courseId, delivery.assignment, deliveryId);
    return { success: true };
  } catch (error) {
    console.error('Failed to update delivery evaluation:', error);
    return { success: false, error: 'Failed to update delivery evaluation' };
  }
}
