import { Router, type Request, type Response } from 'express';
import { authenticate, extractSessionToken } from '../middleware/authenticate.js';
import { authRepository } from '../repositories/authRepository.js';
import {
  createExpiringDownloadToken,
  deletePrivateFileForUser,
  getPrivateFileMetadataForUser,
  readDecryptedPrivateFileForUser,
  verifyExpiringDownloadToken,
} from '../services/privateFileService.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

export const privateFileController = Router();

/**
 * Issues a short-lived (60-second) HMAC-signed expiring download authorization token
 * strictly for a private file owned by the authenticated user.
 */
privateFileController.post(
  '/api/files/:fileId/download-token',
  authenticate,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const fileId = String(req.params.fileId || '').trim();
      const meta = await getPrivateFileMetadataForUser(fileId, userId);

      if (!meta) {
        return res.status(404).json({
          error: 'Private file not found or access denied.',
          code: 'PRIVATE_FILE_NOT_FOUND',
        });
      }

      const issued = createExpiringDownloadToken({
        userId,
        resourceId: fileId,
        purpose: 'PRIVATE_FILE',
        ttlSeconds: 60,
      });

      return res.json({
        fileId,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes,
        token: issued.token,
        expiresAt: issued.expiresAt,
        expiresInSeconds: issued.expiresInSeconds,
        downloadUrl: `/api/files/${encodeURIComponent(fileId)}/download?token=${encodeURIComponent(issued.token)}`,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to issue expiring download authorization.' });
    }
  }
);

/**
 * Streams a decrypted private file only when presented with a valid, unexpired,
 * resource-bound HMAC download token. Cross-tenant authenticated sessions are explicitly rejected.
 */
privateFileController.get('/api/files/:fileId/download', async (req: Request, res: Response) => {
  try {
    const fileId = String(req.params.fileId || '').trim();
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';

    if (!rawToken) {
      return res.status(401).json({
        error: 'An expiring download authorization token is required to access private files.',
        code: 'DOWNLOAD_TOKEN_REQUIRED',
      });
    }

    const verified = verifyExpiringDownloadToken(rawToken, fileId, 'PRIVATE_FILE');
    if (!verified.valid) {
      const message =
        verified.reason === 'EXPIRED'
          ? 'Download authorization token has expired. Request a new download link.'
          : 'Invalid or mismatched download authorization token.';
      return res.status(401).json({
        error: message,
        code: verified.reason === 'EXPIRED' ? 'DOWNLOAD_TOKEN_EXPIRED' : 'DOWNLOAD_TOKEN_INVALID',
      });
    }

    // If caller also presents an active session, enforce that it matches the token owner
    const sessionToken = extractSessionToken(req);
    if (sessionToken) {
      const session = await authRepository.findSessionByToken(sessionToken);
      if (session && session.userId !== verified.userId) {
        return res.status(403).json({
          error: 'Access Denied: You are not authorized to download another user’s private file.',
          code: 'PRIVATE_FILE_FORBIDDEN',
        });
      }
    }

    const file = await readDecryptedPrivateFileForUser(fileId, verified.userId);
    if (!file) {
      return res.status(404).json({
        error: 'Private file not found or has expired.',
        code: 'PRIVATE_FILE_NOT_FOUND',
      });
    }

    const ext =
      file.mimeType === 'application/pdf'
        ? 'pdf'
        : file.mimeType === 'image/png'
          ? 'png'
          : file.mimeType === 'image/webp'
            ? 'webp'
            : 'jpg';

    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.buffer.length));
    res.setHeader('Content-Disposition', `attachment; filename="${file.id}.${ext}"`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(file.buffer);
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve private file.' });
  }
});

privateFileController.delete(
  '/api/files/:fileId',
  authenticate,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const fileId = String(req.params.fileId || '').trim();
      const deleted = await deletePrivateFileForUser(fileId, userId);
      if (!deleted) {
        return res.status(404).json({ error: 'Private file not found.' });
      }
      return res.json({ message: 'Private encrypted file permanently deleted.' });
    } catch {
      return res.status(500).json({ error: 'Failed to delete private file.' });
    }
  }
);
