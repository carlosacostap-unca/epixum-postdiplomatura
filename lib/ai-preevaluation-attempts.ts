import 'server-only';

import type PocketBase from 'pocketbase';
import { isGithubDeliverySubmission, parseDeliverySubmission, type Delivery } from '@/types';
import { submissionReferenceHash } from './document-preevaluation';
import { normalizeDeliveryWorkflow } from './delivery-workflow';

export function currentPreevaluationFilter(pb: PocketBase, delivery: Delivery) {
  const submission = parseDeliverySubmission(delivery.repositoryUrl);
  const sha = isGithubDeliverySubmission(submission) ? submission.commitSha : '';
  const version = normalizeDeliveryWorkflow(delivery).submissionVersion;
  const legacyVersion = version === 1 ? 'submissionVersion = 0' : '(submissionVersion = 0 && status = "completed")';
  const evidence = sha
    ? `((commitSha = {:sha} && (submissionVersion = {:version} || ${legacyVersion})) || (commitSha = "" && status = "failed" && submissionReferenceHash = {:reference} && submissionVersion = {:version}))`
    : 'submissionReferenceHash = {:reference} && submissionVersion = {:version}';
  return pb.filter(`delivery = {:deliveryId} && (${evidence})`, {
    deliveryId: delivery.id, sha, version,
    reference: submissionReferenceHash(delivery),
  });
}
