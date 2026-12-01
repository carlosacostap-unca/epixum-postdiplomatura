/* global routerAdd, onRecordEnrich, $apis */

// The server worker prepares the feedback outside the transaction. Recheck the
// opt-in and the exact submission while holding the PocketBase write transaction.
routerAdd('POST', '/api/epixum/publish-ai-evaluation', (event) => {
  const body = event.requestInfo().body;
  const status = body.status ?? 'published';
  if (status !== 'draft' && status !== 'published') return event.json(400, { applied: false, published: false });
  let applied = false;
  event.app.runInTransaction((tx) => {
    const attempt = tx.findRecordById('ai_preevaluations', body.attemptId);
    const delivery = tx.findRecordById('deliveries', body.deliveryId);
    const assignment = tx.findRecordById('assignments', delivery.getString('assignment'));
    const course = tx.findRecordById('courses', assignment.getString('course'));
    const config = tx.findFirstRecordByFilter('assignment_ai_configs', 'assignment = {:id}', { id: assignment.id });
    const version = delivery.getInt('submissionVersion') || 1;
    const mode = config.getString('automationMode') || (config.getBool('autoPublish') ? 'publish' : 'review');
    if (!course.getBool('aiPreevaluationEnabled') || !config.getBool('active') || mode !== (status === 'draft' ? 'draft' : 'publish') ||
      !['', 'pending'].includes(delivery.getString('status')) || version !== body.version ||
      delivery.getString('repositoryUrl') !== body.repositoryUrl ||
      attempt.getString('delivery') !== delivery.id || attempt.getString('assignment') !== assignment.id ||
      attempt.getString('course') !== course.id || attempt.getInt('submissionVersion') !== version ||
      attempt.getInt('configVersion') !== config.getInt('version') || attempt.getString('adoptedAs') ||
      attempt.getString('status') !== 'completed') return;

    const result = JSON.parse(attempt.getString('result'));
    if (typeof body.feedback !== 'string' || !body.feedback.trim() || result.verdict !== body.verdict || result.suggestedGrade !== body.grade) return;
    const now = new Date().toISOString();
    if (status === 'published') {
      delivery.set('verdict', result.verdict);
      delivery.set('grade', result.suggestedGrade);
      delivery.set('evaluationWithoutGrade', result.suggestedGrade === null);
      delivery.set('feedback', body.feedback);
      delivery.set('evaluatedVersion', version);
      delivery.set('evaluatedAt', now);
    } else {
      if (!delivery.collection().fields.getByName('aiEvaluationDraft')) throw new Error('Falta el campo privado del borrador de IA.');
      delivery.set('aiEvaluationDraft', { version, verdict: result.verdict, grade: result.suggestedGrade, feedback: body.feedback });
    }
    delivery.set('status', status);
    attempt.set('adoptedAt', now);
    attempt.set('adoptedBy', '');
    attempt.set('adoptedAs', status);
    attempt.set('errorCategory', '');
    attempt.set('errorMessage', '');
    tx.save(delivery);
    tx.save(attempt);
    applied = true;
  });
  return event.json(200, { applied, published: applied && status === 'published' });
}, $apis.requireSuperuserAuth());

onRecordEnrich((event) => {
  const delivery = event.record;
  // A PocketBase number field stores zero for an empty grade.
  if (delivery.getBool('evaluationWithoutGrade')) delivery.hide('grade');
  if (delivery.getString('status') !== 'draft') return event.next();
  const auth = event.requestInfo?.auth;
  let canReview = event.requestInfo?.hasSuperuserAuth() || auth?.getString('role') === 'admin';
  if (!canReview && auth) {
    const assignment = event.app.findRecordById('assignments', delivery.getString('assignment'));
    const courseId = assignment.getString('course');
    canReview = Boolean(courseId && event.app.findRecordById('courses', courseId).getStringSlice('teachers').includes(auth.id));
  }
  if (!canReview) {
    delivery.hide('feedback', 'grade', 'verdict');
    return event.next();
  }
  const stored = delivery.getString('aiEvaluationDraft');
  const draft = stored ? JSON.parse(stored) : null;
  if (draft?.version === (delivery.getInt('submissionVersion') || 1)) {
    delivery.set('feedback', draft.feedback);
    delivery.set('verdict', draft.verdict);
    if (draft.grade === null) delivery.hide('grade');
    else delivery.set('grade', draft.grade);
  }
  return event.next();
}, 'deliveries');
