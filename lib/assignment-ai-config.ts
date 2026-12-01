import type { AssignmentAIConfig } from '@/types';
import type { AssignmentAIConfigInput } from './ai-preevaluation-schema';

export interface AssignmentAIConfigDTO extends AssignmentAIConfigInput {
  id?: string;
  version: number;
}

export function assignmentAIAutomationMode(config: Pick<AssignmentAIConfig, 'automationMode' | 'autoPublish'>) {
  return config.automationMode || (config.autoPublish ? 'publish' : 'review');
}

export function assignmentAIGradeScale(record: Partial<Pick<AssignmentAIConfig, 'gradeEnabled' | 'gradeMin' | 'gradeMax'>>) {
  // PocketBase number fields return 0 for empty values. A disabled scale has no bounds.
  return {
    gradeMin: record.gradeEnabled && typeof record.gradeMin === 'number' ? record.gradeMin : null,
    gradeMax: record.gradeEnabled && typeof record.gradeMax === 'number' ? record.gradeMax : null,
  };
}

export function assignmentAIConfigDTO(record: Partial<AssignmentAIConfig>): AssignmentAIConfigDTO {
  const automationMode = assignmentAIAutomationMode(record);
  return {
    id: record.id,
    active: Boolean(record.active),
    automationMode,
    autoPublish: automationMode === 'publish',
    criteria: Array.isArray(record.criteria) ? record.criteria : [],
    requiredChecks: Array.isArray(record.requiredChecks) ? record.requiredChecks : [],
    allowedVerdicts: Array.isArray(record.allowedVerdicts) ? record.allowedVerdicts : [],
    gradeEnabled: Boolean(record.gradeEnabled),
    ...assignmentAIGradeScale(record),
    messageGuidance: String(record.messageGuidance || ''),
    studentFeedbackMode: record.studentFeedbackMode || undefined,
    additionalInstructions: String(record.additionalInstructions || ''),
    version: Math.max(1, Number(record.version || 1)),
  };
}

export function emptyAssignmentAIConfig(): AssignmentAIConfigDTO {
  return {
    active: false,
    automationMode: 'manual',
    criteria: [],
    requiredChecks: [],
    allowedVerdicts: ['Aprobado', 'Desaprobado', 'Corregir y reenviar'],
    gradeEnabled: false,
    gradeMin: null,
    gradeMax: null,
    messageGuidance: 'Redactá una devolución clara, respetuosa y accionable para el estudiante.',
    additionalInstructions: '',
    version: 1,
  };
}
