import crypto from 'crypto';
import { getEnvConfig, type EmailProviderMode } from '../config/env.js';
import { logger } from '../core/logger.js';
import { assertSafeOutboundUrl } from '../core/ssrf.js';

export type EmailTemplateType = 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';

export interface CapturedEmail {
  id: string;
  to: string;
  from: string;
  subject: string;
  template: EmailTemplateType;
  text: string;
  html: string;
  actionUrl: string;
  token: string;
  provider: 'capture';
  sentAt: string;
}

export interface EmailSendResult {
  delivered: boolean;
  blocked: boolean;
  provider: EmailProviderMode;
  messageId?: string;
  reason?: string;
}

const MAX_CAPTURE_ENTRIES = 100;
const devMailOutbox: CapturedEmail[] = [];

export function getCapturedEmails(to?: string): CapturedEmail[] {
  if (getEnvConfig().isProduction) {
    return [];
  }
  const normalized = to?.trim().toLowerCase();
  const list = normalized
    ? devMailOutbox.filter((m) => m.to.toLowerCase() === normalized)
    : devMailOutbox;
  return list.slice().reverse();
}

export function getLatestCapturedEmail(
  to: string,
  template?: EmailTemplateType
): CapturedEmail | null {
  if (getEnvConfig().isProduction) {
    return null;
  }
  const normalized = to.trim().toLowerCase();
  for (let i = devMailOutbox.length - 1; i >= 0; i--) {
    const item = devMailOutbox[i];
    if (item.to.toLowerCase() === normalized && (!template || item.template === template)) {
      return item;
    }
  }
  return null;
}

export function clearCapturedEmails(): void {
  devMailOutbox.length = 0;
}

export function getEmailDeliveryStatus(): {
  provider: EmailProviderMode;
  liveDeliveryConfigured: boolean;
  status: 'configured' | 'dev_capture' | 'blocked_no_provider';
} {
  const cfg = getEnvConfig();
  if (cfg.emailProvider === 'resend' || cfg.emailProvider === 'webhook') {
    return {
      provider: cfg.emailProvider,
      liveDeliveryConfigured: true,
      status: 'configured',
    };
  }
  if (cfg.emailProvider === 'capture' && !cfg.isProduction) {
    return {
      provider: 'capture',
      liveDeliveryConfigured: false,
      status: 'dev_capture',
    };
  }
  return {
    provider: 'disabled',
    liveDeliveryConfigured: false,
    status: 'blocked_no_provider',
  };
}

async function dispatchEmail(params: {
  to: string;
  subject: string;
  template: EmailTemplateType;
  text: string;
  html: string;
  actionUrl: string;
  token: string;
}): Promise<EmailSendResult> {
  const cfg = getEnvConfig();
  const provider = cfg.emailProvider;

  if (provider === 'resend' && cfg.resendApiKey) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: cfg.emailFrom,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
      });
      if (!response.ok) {
        logger.error('Resend email delivery failed', {
          module: 'email',
          template: params.template,
          status: response.status,
        });
        return {
          delivered: false,
          blocked: false,
          provider: 'resend',
          reason: `PROVIDER_HTTP_${response.status}`,
        };
      }
      const data = (await response.json().catch(() => ({}))) as { id?: string };
      return {
        delivered: true,
        blocked: false,
        provider: 'resend',
        messageId: data.id,
      };
    } catch (err: unknown) {
      logger.error('Resend email transport error', {
        module: 'email',
        template: params.template,
        err,
      });
      return {
        delivered: false,
        blocked: false,
        provider: 'resend',
        reason: 'TRANSPORT_ERROR',
      };
    }
  }

  if (provider === 'webhook' && cfg.emailWebhookUrl) {
    try {
      const safeWebhookUrl = assertSafeOutboundUrl(cfg.emailWebhookUrl);
      const bodyStr = JSON.stringify({
        from: cfg.emailFrom,
        to: params.to,
        subject: params.subject,
        template: params.template,
        text: params.text,
        html: params.html,
        sentAt: new Date().toISOString(),
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (cfg.emailWebhookSecret) {
        headers['X-CipherLedger-Signature'] = crypto
          .createHmac('sha256', cfg.emailWebhookSecret)
          .update(bodyStr)
          .digest('hex');
      }
      const response = await fetch(safeWebhookUrl.toString(), {
        method: 'POST',
        headers,
        body: bodyStr,
      });
      if (!response.ok) {
        logger.error('Webhook email delivery failed', {
          module: 'email',
          template: params.template,
          status: response.status,
        });
        return {
          delivered: false,
          blocked: false,
          provider: 'webhook',
          reason: `WEBHOOK_HTTP_${response.status}`,
        };
      }
      return {
        delivered: true,
        blocked: false,
        provider: 'webhook',
        messageId: `wh-${crypto.randomBytes(6).toString('hex')}`,
      };
    } catch (err: unknown) {
      logger.error('Webhook email transport error', {
        module: 'email',
        template: params.template,
        err,
      });
      return {
        delivered: false,
        blocked: false,
        provider: 'webhook',
        reason: 'TRANSPORT_ERROR',
      };
    }
  }

  if (provider === 'capture' && !cfg.isProduction) {
    const id = `mail-${crypto.randomBytes(8).toString('hex')}`;
    devMailOutbox.push({
      id,
      to: params.to,
      from: cfg.emailFrom,
      subject: params.subject,
      template: params.template,
      text: params.text,
      html: params.html,
      actionUrl: params.actionUrl,
      token: params.token,
      provider: 'capture',
      sentAt: new Date().toISOString(),
    });
    if (devMailOutbox.length > MAX_CAPTURE_ENTRIES) {
      devMailOutbox.splice(0, devMailOutbox.length - MAX_CAPTURE_ENTRIES);
    }
    logger.info('Email captured in development/test mail outbox (no live provider configured)', {
      module: 'email',
      template: params.template,
      messageId: id,
    });
    return {
      delivered: true,
      blocked: false,
      provider: 'capture',
      messageId: id,
    };
  }

  logger.warn('Live email delivery blocked: no email provider credentials configured', {
    module: 'email',
    template: params.template,
    emailDeliveryBlocked: true,
  });
  return {
    delivered: false,
    blocked: true,
    provider: 'disabled',
    reason: 'NO_EMAIL_PROVIDER_CONFIGURED',
  };
}

export async function sendVerificationEmail(params: {
  to: string;
  name: string;
  token: string;
}): Promise<EmailSendResult> {
  const cfg = getEnvConfig();
  const actionUrl = `${cfg.appPublicUrl}/?verifyEmailToken=${encodeURIComponent(params.token)}`;
  const subject = 'Verify your CipherLedger AI email address';
  const text = [
    `Hello ${params.name},`,
    '',
    'Confirm your email address for CipherLedger AI using this single-use verification link (expires in 24 hours):',
    actionUrl,
    '',
    'If you did not create this account, you can safely ignore this message.',
  ].join('\n');
  const html = `<p>Hello ${params.name.replace(/[<>&"]/g, '')},</p><p>Confirm your email address for CipherLedger AI using this single-use verification link (expires in 24 hours):</p><p><a href="${actionUrl}">Verify Email Address</a></p><p>If you did not create this account, you can ignore this message.</p>`;

  return dispatchEmail({
    to: params.to,
    subject,
    template: 'EMAIL_VERIFICATION',
    text,
    html,
    actionUrl,
    token: params.token,
  });
}

export async function sendPasswordResetEmail(params: {
  to: string;
  name: string;
  token: string;
}): Promise<EmailSendResult> {
  const cfg = getEnvConfig();
  const actionUrl = `${cfg.appPublicUrl}/?resetPasswordToken=${encodeURIComponent(params.token)}`;
  const subject = 'Reset your CipherLedger AI password';
  const text = [
    `Hello ${params.name},`,
    '',
    'A password reset was requested for your CipherLedger AI account. Use this single-use link within 15 minutes:',
    actionUrl,
    '',
    'Completing a password reset revokes all existing active sessions across all devices.',
    'If you did not request this reset, you can safely ignore this email.',
  ].join('\n');
  const html = `<p>Hello ${params.name.replace(/[<>&"]/g, '')},</p><p>A password reset was requested for your CipherLedger AI account. Use this single-use link within 15 minutes:</p><p><a href="${actionUrl}">Reset Password</a></p><p>Completing a password reset revokes all existing active sessions across all devices.</p>`;

  return dispatchEmail({
    to: params.to,
    subject,
    template: 'PASSWORD_RESET',
    text,
    html,
    actionUrl,
    token: params.token,
  });
}
