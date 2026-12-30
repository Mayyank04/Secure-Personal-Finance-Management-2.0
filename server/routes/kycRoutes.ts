import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import { sendSuccess, sendError } from '../apiResponse.js';
import { getEnvConfig } from '../config/env.js';
import { containsRegulatedIdentityNumber } from '../services/piiRedaction.js';
import {
  createExpiringDownloadToken,
  deletePrivateFileForUser,
  getPrivateFileMetadataForUser,
  storeEncryptedPrivateFile,
} from '../services/privateFileService.js';
import { KycRecord, KycDocumentType } from '../types.js';

export const kycRouter = Router();

const KYC_SIMULATION_NOTICE =
  'Simulated KYC demonstration workflow only. This application does not perform regulated identity verification and does not collect real Aadhaar or PAN numbers.';

const ALLOWED_DEMO_DOC_TYPES: KycDocumentType[] = [
  'DEMO_ID',
  'PASSPORT',
  'DRIVING_LICENSE',
  'NATIONAL_ID',
  'VOTER_ID',
];

const DISALLOWED_REGULATED_DOC_TYPES = new Set(['AADHAAR', 'PAN']);

function maskDocumentNumber(docNum: string): string {
  if (!docNum) return '•••• •••• ••••';
  const clean = docNum.trim().replace(/[\s-]/g, '');
  if (clean.length <= 4) return '•••• ' + clean;
  const last4 = clean.slice(-4);
  return '•••• •••• ' + last4;
}

/**
 * Strips raw document numbers and inline base64 attachments from every API response
 * and attaches explicit simulated-demonstration metadata.
 */
function sanitizeKycForResponse(kyc: KycRecord): KycRecord {
  const { documentImageUri: _ignored, ...rest } = kyc;
  const maskedOcr = kyc.ocrExtractedData
    ? {
        ...kyc.ocrExtractedData,
        docNumber: kyc.ocrExtractedData.docNumber
          ? maskDocumentNumber(kyc.ocrExtractedData.docNumber)
          : undefined,
      }
    : undefined;

  return {
    ...rest,
    documentNumber: kyc.maskedDocumentNumber,
    maskedDocumentNumber: kyc.maskedDocumentNumber,
    ocrExtractedData: maskedOcr,
    hasDocumentFile: Boolean(kyc.privateFileId),
    isSimulatedDemo: true,
    simulationNotice: KYC_SIMULATION_NOTICE,
  };
}

kycRouter.get('/status', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();

    let kyc = await adapter.getKycRecordForUser(userId);
    if (!kyc) {
      kyc = db.getUserKyc(userId) || null;
    }

    if (!kyc) {
      return sendSuccess(
        res,
        200,
        {
          status: 'NOT_STARTED',
          isSimulatedDemo: true,
          simulationNotice: KYC_SIMULATION_NOTICE,
          kyc: null,
        },
        'No simulated KYC submission found.'
      );
    }

    return sendSuccess(res, 200, {
      status: kyc.status,
      isSimulatedDemo: true,
      simulationNotice: KYC_SIMULATION_NOTICE,
      kyc: sanitizeKycForResponse(kyc),
    });
  } catch {
    return sendError(res, 500, 'KYC_STATUS_ERROR', 'Failed to retrieve KYC status.');
  }
});

kycRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();

    let kyc = await adapter.getKycRecordForUser(userId);
    if (!kyc) {
      kyc = db.getUserKyc(userId) || null;
    }

    if (!kyc) {
      return sendError(res, 404, 'KYC_NOT_FOUND', 'No KYC record exists for this user account.');
    }

    return sendSuccess(res, 200, {
      isSimulatedDemo: true,
      simulationNotice: KYC_SIMULATION_NOTICE,
      kyc: sanitizeKycForResponse(kyc),
    });
  } catch {
    return sendError(res, 500, 'KYC_FETCH_ERROR', 'Failed to retrieve KYC record.');
  }
});

kycRouter.post('/submit', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const {
      fullName,
      dateOfBirth,
      address,
      country = 'India',
      documentType,
      documentNumber,
      documentImageUri,
      ocrExtractedData,
    } = req.body || {};

    if (!fullName || typeof fullName !== 'string' || fullName.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Full name is required for simulated KYC submission.');
    }
    if (!documentType || typeof documentType !== 'string') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Document type is required.');
    }
    if (!documentNumber || typeof documentNumber !== 'string' || documentNumber.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Synthetic document identifier is required.');
    }

    const normalizedType = documentType.trim().toUpperCase();
    if (DISALLOWED_REGULATED_DOC_TYPES.has(normalizedType)) {
      return sendError(
        res,
        400,
        'DATA_MINIMIZATION_POLICY',
        'Regulated government identifiers (Aadhaar and PAN) are not collected by this simulated KYC demonstration. Please submit a synthetic demonstration ID instead.'
      );
    }

    if (!ALLOWED_DEMO_DOC_TYPES.includes(normalizedType as KycDocumentType)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        `Invalid document type. Allowed demonstration types: ${ALLOWED_DEMO_DOC_TYPES.join(', ')}.`
      );
    }

    const regulatedCheck = containsRegulatedIdentityNumber(documentNumber);
    if (regulatedCheck.detected) {
      return sendError(
        res,
        400,
        'DATA_MINIMIZATION_POLICY',
        `Real or regulated ${regulatedCheck.kind} identifiers are blocked under data minimization policy. Please enter a non-sensitive synthetic demonstration identifier (e.g., DEMO-SIM-4821).`
      );
    }

    const adapter = getDatabaseAdapter();
    const existingKyc = await adapter.getKycRecordForUser(userId);
    const maskedDocumentNumber = maskDocumentNumber(documentNumber);
    const kycId = existingKyc?.id || 'kyc-' + crypto.randomBytes(6).toString('hex');
    const now = new Date().toISOString();

    let privateFileId = existingKyc?.privateFileId;
    if (typeof documentImageUri === 'string' && documentImageUri.trim().length > 0) {
      try {
        const stored = await storeEncryptedPrivateFile({
          userId,
          resourceType: 'KYC_DEMO',
          resourceId: kycId,
          dataUriOrBase64: documentImageUri.trim(),
        });
        if (existingKyc?.privateFileId && existingKyc.privateFileId !== stored.id) {
          await deletePrivateFileForUser(existingKyc.privateFileId, userId);
        }
        privateFileId = stored.id;
      } catch (uploadErr: any) {
        const code = uploadErr?.message || 'INVALID_UPLOAD';
        if (code === 'FILE_TOO_LARGE') {
          return sendError(res, 400, 'FILE_TOO_LARGE', 'Uploaded attachment exceeds the 5 MB limit.');
        }
        return sendError(
          res,
          400,
          'UNSUPPORTED_FILE_TYPE',
          'Only valid PNG, JPEG, WebP, or PDF attachments are accepted.'
        );
      }
    }

    const sanitizedOcr =
      ocrExtractedData && typeof ocrExtractedData === 'object'
        ? {
            name: typeof ocrExtractedData.name === 'string' ? ocrExtractedData.name.trim() : undefined,
            dob: typeof ocrExtractedData.dob === 'string' ? ocrExtractedData.dob.trim() : undefined,
            docNumber: maskedDocumentNumber,
            confidence: Number(ocrExtractedData.confidence) || undefined,
          }
        : undefined;

    const newKycRecord: KycRecord = {
      id: kycId,
      userId,
      fullName: fullName.trim(),
      dateOfBirth: typeof dateOfBirth === 'string' ? dateOfBirth.trim() : '',
      address: typeof address === 'string' ? address.trim() : '',
      country: typeof country === 'string' && country.trim() ? country.trim() : 'India',
      documentType: normalizedType as KycDocumentType,
      documentNumber: documentNumber.trim(),
      maskedDocumentNumber,
      status: 'UNDER_REVIEW',
      privateFileId,
      hasDocumentFile: Boolean(privateFileId),
      isSimulatedDemo: true,
      simulationNotice: KYC_SIMULATION_NOTICE,
      ocrExtractedData: sanitizedOcr,
      reviewerNotes: 'Simulated demonstration submission queued for review.',
      submittedAt: now,
      createdAt: existingKyc?.createdAt || now,
      updatedAt: now,
    };

    await adapter.saveKycRecord(newKycRecord);
    db.kycRecords.set(userId, newKycRecord);

    const docHash = crypto
      .createHash('sha256')
      .update(`${kycId}:${userId}:${normalizedType}:${maskedDocumentNumber}:${now}`)
      .digest('hex');

    blockchainAdapter.recordAuditEvent(kycId, docHash);

    db.recordAuditEvent({
      userId,
      eventType: 'KYC_DOCUMENT_SUBMITTED',
      description: `Submitted simulated ${normalizedType} (${maskedDocumentNumber}) in demonstration KYC workflow.`,
    });

    return sendSuccess(
      res,
      201,
      {
        status: 'UNDER_REVIEW',
        isSimulatedDemo: true,
        simulationNotice: KYC_SIMULATION_NOTICE,
        kyc: sanitizeKycForResponse(newKycRecord),
      },
      'Simulated KYC submission saved. Status is now UNDER_REVIEW.'
    );
  } catch {
    return sendError(res, 500, 'KYC_SUBMIT_ERROR', 'Failed to process KYC submission.');
  }
});

kycRouter.post('/document-token', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const kyc = (await adapter.getKycRecordForUser(userId)) || db.getUserKyc(userId);
    if (!kyc || !kyc.privateFileId) {
      return sendError(res, 404, 'KYC_DOCUMENT_NOT_FOUND', 'No private attachment exists for your KYC submission.');
    }

    const meta = await getPrivateFileMetadataForUser(kyc.privateFileId, userId);
    if (!meta) {
      return sendError(res, 404, 'KYC_DOCUMENT_NOT_FOUND', 'Private attachment metadata not found.');
    }

    const issued = createExpiringDownloadToken({
      userId,
      resourceId: kyc.privateFileId,
      purpose: 'PRIVATE_FILE',
      ttlSeconds: 60,
    });

    return sendSuccess(res, 200, {
      fileId: kyc.privateFileId,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      token: issued.token,
      expiresAt: issued.expiresAt,
      expiresInSeconds: issued.expiresInSeconds,
      downloadUrl: `/api/files/${encodeURIComponent(kyc.privateFileId)}/download?token=${encodeURIComponent(issued.token)}`,
    });
  } catch {
    return sendError(res, 500, 'KYC_DOCUMENT_TOKEN_ERROR', 'Failed to generate download link.');
  }
});

kycRouter.patch('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();

    let kyc = await adapter.getKycRecordForUser(userId);
    if (!kyc) {
      kyc = db.getUserKyc(userId) || null;
    }

    if (!kyc) {
      return sendError(res, 404, 'KYC_NOT_FOUND', 'No KYC record found to update.');
    }

    const { status, verifiedAt, reviewerNotes, rejectionReason, fullName, dateOfBirth, address, country, documentImageUri } =
      req.body || {};

    if (
      status !== undefined ||
      verifiedAt !== undefined ||
      reviewerNotes !== undefined ||
      rejectionReason !== undefined
    ) {
      return sendError(
        res,
        403,
        'FORBIDDEN_PRIVILEGED_MODIFICATION',
        'Forbidden: Verification status and review remarks cannot be altered directly by users.'
      );
    }

    if (fullName !== undefined) {
      if (typeof fullName !== 'string' || fullName.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Full name cannot be empty.');
      }
      kyc.fullName = fullName.trim();
    }

    if (dateOfBirth !== undefined) kyc.dateOfBirth = String(dateOfBirth);
    if (address !== undefined) kyc.address = String(address);
    if (country !== undefined) kyc.country = String(country);

    if (typeof documentImageUri === 'string' && documentImageUri.trim().length > 0) {
      try {
        const stored = await storeEncryptedPrivateFile({
          userId,
          resourceType: 'KYC_DEMO',
          resourceId: kyc.id,
          dataUriOrBase64: documentImageUri.trim(),
        });
        if (kyc.privateFileId && kyc.privateFileId !== stored.id) {
          await deletePrivateFileForUser(kyc.privateFileId, userId);
        }
        kyc.privateFileId = stored.id;
        kyc.hasDocumentFile = true;
      } catch {
        return sendError(
          res,
          400,
          'UNSUPPORTED_FILE_TYPE',
          'Only valid PNG, JPEG, WebP, or PDF attachments up to 5 MB are accepted.'
        );
      }
    }

    kyc.updatedAt = new Date().toISOString();

    await adapter.saveKycRecord(kyc);
    db.kycRecords.set(userId, kyc);

    db.recordAuditEvent({
      userId,
      eventType: 'KYC_PROFILE_UPDATED',
      description: 'Updated simulated KYC profile fields.',
    });

    return sendSuccess(
      res,
      200,
      {
        isSimulatedDemo: true,
        simulationNotice: KYC_SIMULATION_NOTICE,
        kyc: sanitizeKycForResponse(kyc),
      },
      'Simulated KYC profile updated successfully.'
    );
  } catch {
    return sendError(res, 500, 'KYC_UPDATE_ERROR', 'Failed to update KYC profile.');
  }
});

kycRouter.post('/review', async (req: Request, res: Response) => {
  try {
    const requesterId = (req as any).userId;
    const adapter = getDatabaseAdapter();

    const requesterUser = await adapter.getUserById(requesterId);
    const targetUserId = req.body.targetUserId || requesterId;

    if (requesterUser?.role !== 'ADMIN') {
      return sendError(
        res,
        403,
        'FORBIDDEN_PRIVILEGED_ACTION',
        'Forbidden: Only authorized compliance officers or administrators can approve or reject KYC verifications.'
      );
    }

    const { decision, reviewerNotes, rejectionReason } = req.body;
    let kyc = await adapter.getKycRecordForUser(targetUserId);
    if (!kyc) {
      kyc = db.getUserKyc(targetUserId) || null;
    }

    if (!kyc) {
      return sendError(res, 404, 'KYC_NOT_FOUND', 'No KYC record found for this user.');
    }

    const now = new Date().toISOString();

    if (decision === 'APPROVE') {
      kyc.status = 'VERIFIED';
      kyc.verifiedAt = now;
      kyc.reviewerNotes = reviewerNotes || 'Approved in simulated KYC demonstration review.';
      kyc.rejectionReason = undefined;
      kyc.updatedAt = now;

      const approvalHash = crypto
        .createHash('sha256')
        .update(`KYC_VERIFIED:${kyc.id}:${targetUserId}:${now}`)
        .digest('hex');
      blockchainAdapter.recordAuditEvent(kyc.id, approvalHash);

      db.recordAuditEvent({
        userId: targetUserId,
        eventType: 'KYC_APPROVED',
        description: `Simulated KYC demonstration approved (${kyc.maskedDocumentNumber}) by administrator ${requesterUser.email}.`,
      });
    } else if (decision === 'REJECT') {
      kyc.status = 'REJECTED';
      kyc.rejectionReason =
        rejectionReason || 'Document details could not be matched. Please re-upload a clear sample document.';
      kyc.reviewerNotes = reviewerNotes || 'Rejected during simulated KYC review.';
      kyc.updatedAt = now;

      db.recordAuditEvent({
        userId: targetUserId,
        eventType: 'KYC_REJECTED',
        description: `Simulated KYC demonstration rejected: ${kyc.rejectionReason}`,
      });
    } else {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid decision. Must be APPROVE or REJECT.');
    }

    await adapter.saveKycRecord(kyc);
    db.kycRecords.set(targetUserId, kyc);

    return sendSuccess(
      res,
      200,
      {
        status: kyc.status,
        isSimulatedDemo: true,
        simulationNotice: KYC_SIMULATION_NOTICE,
        kyc: sanitizeKycForResponse(kyc),
      },
      `Simulated KYC status updated to ${kyc.status}.`
    );
  } catch {
    return sendError(res, 500, 'KYC_REVIEW_ERROR', 'Failed to process KYC review.');
  }
});

kycRouter.post('/reset', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const cfg = getEnvConfig();

    if (cfg.isProduction && !cfg.demoMode) {
      const requester = await adapter.getUserById(userId);
      if (requester?.role !== 'ADMIN') {
        return sendError(
          res,
          403,
          'FORBIDDEN_IN_PRODUCTION',
          'KYC reset is restricted to administrators or demonstration environments.'
        );
      }
    }

    const existing = (await adapter.getKycRecordForUser(userId)) || db.getUserKyc(userId);
    if (existing?.privateFileId) {
      await deletePrivateFileForUser(existing.privateFileId, userId);
    }

    const sql =
      adapter.provider === 'postgresql'
        ? `DELETE FROM kyc_records WHERE user_id = $1;`
        : `DELETE FROM kyc_records WHERE user_id = ?;`;
    await adapter.execute(sql, [userId]);
    db.deleteUserKyc(userId);

    db.recordAuditEvent({
      userId,
      eventType: 'KYC_RESET',
      description: 'Simulated KYC demonstration record and encrypted attachment removed.',
    });

    return sendSuccess(res, 200, { status: 'NOT_STARTED', isSimulatedDemo: true }, 'Simulated KYC record reset successfully.');
  } catch {
    return sendError(res, 500, 'KYC_RESET_ERROR', 'Failed to reset KYC record.');
  }
});
