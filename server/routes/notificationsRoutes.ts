import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import type { NotificationItem, NotificationType } from '../types.js';
import {
  createDurableNotification,
  getNotificationDeliveryCapabilities,
  getOrCreateNotificationPreferences,
  syncLedgerAlertNotifications,
} from '../services/notificationService.js';

export const notificationsRouter = Router();

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
}

/**
 * Legacy helper retained for cross-module alert triggers — persists with deduplication key.
 */
export function triggerNotification(
  userId: string,
  type: NotificationType,
  title: string,
  message: string,
  actionUrl?: string,
  dedupeKey?: string
): NotificationItem | null {
  const effectiveKey =
    dedupeKey || `${type}:${title.toLowerCase().slice(0, 64)}:${new Date().toISOString().slice(0, 10)}`;

  const adapter = getDatabaseAdapter();
  if (adapter.isInitialized()) {
    createDurableNotification(adapter, {
      userId,
      type,
      title,
      message,
      actionUrl,
      dedupeKey: effectiveKey,
    })
      .then((res) => {
        if (res.notification) {
          db.notifications.set(res.notification.id, res.notification);
        }
      })
      .catch(() => {});
  }

  const notifId = 'notif-' + crypto.randomBytes(6).toString('hex');
  const optimistic: NotificationItem = {
    id: notifId,
    userId,
    type,
    title,
    message,
    dedupeKey: effectiveKey,
    deliveryChannel: 'IN_APP',
    deliveryStatus: 'DELIVERED',
    timestamp: new Date().toISOString(),
    isRead: false,
    actionUrl,
  };
  return optimistic;
}

notificationsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const adapter = getDatabaseAdapter();
    const filter = String(req.query.filter || 'all').toLowerCase();
    const typeFilter = typeof req.query.type === 'string' ? req.query.type.trim() : '';

    const [allNotifications, preferences] = await Promise.all([
      adapter.getNotificationsForUser(userId),
      getOrCreateNotificationPreferences(adapter, userId),
    ]);

    const filtered = allNotifications.filter((n) => {
      if (filter === 'unread' && n.isRead) return false;
      if (filter === 'read' && !n.isRead) return false;
      if (typeFilter && n.type !== typeFilter) return false;
      return true;
    });

    const unreadCount = allNotifications.filter((n) => !n.isRead).length;
    setNoStore(res);
    return res.json({
      notifications: filtered,
      unreadCount,
      totalCount: allNotifications.length,
      preferences,
      deliveryCapabilities: getNotificationDeliveryCapabilities(),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve notifications.' });
  }
});

notificationsRouter.get('/preferences', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const adapter = getDatabaseAdapter();
    const preferences = await getOrCreateNotificationPreferences(adapter, userId);
    setNoStore(res);
    return res.json({
      preferences,
      deliveryCapabilities: getNotificationDeliveryCapabilities(),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to load notification preferences.' });
  }
});

notificationsRouter.patch('/preferences', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const adapter = getDatabaseAdapter();
    const current = await getOrCreateNotificationPreferences(adapter, userId);
    const body = (req.body || {}) as Record<string, unknown>;
    const capabilities = getNotificationDeliveryCapabilities();

    const boolOr = (key: string, fallback: boolean): boolean =>
      typeof body[key] === 'boolean' ? (body[key] as boolean) : fallback;

    const quietStart =
      typeof body.quietHoursStart === 'string' && /^\d{2}:\d{2}$/.test(body.quietHoursStart)
        ? body.quietHoursStart
        : body.quietHoursStart === '' || body.quietHoursStart === null
          ? undefined
          : current.quietHoursStart;

    const quietEnd =
      typeof body.quietHoursEnd === 'string' && /^\d{2}:\d{2}$/.test(body.quietHoursEnd)
        ? body.quietHoursEnd
        : body.quietHoursEnd === '' || body.quietHoursEnd === null
          ? undefined
          : current.quietHoursEnd;

    // Never allow claiming active push/email delivery when external provider is not configured
    const requestedEmail = boolOr('emailEnabled', current.emailEnabled);
    const requestedPush = boolOr('pushEnabled', current.pushEnabled);

    const updated = {
      userId,
      inAppEnabled: boolOr('inAppEnabled', current.inAppEnabled),
      budgetAlerts: boolOr('budgetAlerts', current.budgetAlerts),
      billReminders: boolOr('billReminders', current.billReminders),
      anomalyAlerts: boolOr('anomalyAlerts', current.anomalyAlerts),
      subscriptionRenewals: boolOr('subscriptionRenewals', current.subscriptionRenewals),
      securityAlerts: true, // Security alerts remain enabled for account protection
      goalMilestones: boolOr('goalMilestones', current.goalMilestones),
      emailEnabled: capabilities.email.available ? requestedEmail : false,
      pushEnabled: capabilities.push.available ? requestedPush : false,
      quietHoursStart: quietStart,
      quietHoursEnd: quietEnd,
      updatedAt: new Date().toISOString(),
    };

    await adapter.saveNotificationPreferences(updated);
    setNoStore(res);
    return res.json({
      message: 'Notification preferences saved.',
      preferences: updated,
      deliveryCapabilities: capabilities,
      providerNote:
        (requestedEmail && !capabilities.email.available) ||
        (requestedPush && !capabilities.push.available)
          ? 'Email and push channels remain disabled because no live external delivery provider is configured in this environment.'
          : undefined,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to update notification preferences.' });
  }
});

notificationsRouter.post('/sync-alerts', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const adapter = getDatabaseAdapter();
    const result = await syncLedgerAlertNotifications(adapter, userId);
    setNoStore(res);
    return res.json({
      ...result,
      deliveryCapabilities: getNotificationDeliveryCapabilities(),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to synchronize ledger alerts.' });
  }
});

notificationsRouter.patch('/:id/read', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const notifId = String(req.params.id);
    const isRead = typeof req.body?.isRead === 'boolean' ? req.body.isRead : true;
    const adapter = getDatabaseAdapter();

    const updatedInDb = await adapter.markNotificationRead(notifId, userId, isRead);
    const notif = db.notifications.get(notifId);

    if (!updatedInDb && (!notif || notif.userId !== userId)) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    if (notif && notif.userId === userId) {
      notif.isRead = isRead;
      notif.readAt = isRead ? new Date().toISOString() : undefined;
    }
    setNoStore(res);
    return res.json({
      message: isRead ? 'Notification marked as read.' : 'Notification marked as unread.',
      notification: notif || { id: notifId, isRead },
    });
  } catch {
    return res.status(500).json({ error: 'Failed to update notification status.' });
  }
});

notificationsRouter.post('/mark-all-read', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const adapter = getDatabaseAdapter();
    const dbCount = await adapter.markAllNotificationsRead(userId);
    let memCount = 0;
    for (const notif of db.notifications.values()) {
      if (notif.userId === userId && !notif.isRead) {
        notif.isRead = true;
        memCount++;
      }
    }
    const count = Math.max(dbCount, memCount);
    setNoStore(res);
    return res.json({ message: `Marked ${count} notifications as read.`, updatedCount: count });
  } catch {
    return res.status(500).json({ error: 'Failed to mark notifications as read.' });
  }
});

notificationsRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const notifId = String(req.params.id);
    const adapter = getDatabaseAdapter();
    const isPg = adapter.provider === 'postgresql';
    const existing = await adapter.query(
      isPg
        ? `SELECT id FROM notifications WHERE id = $1 AND user_id = $2 LIMIT 1;`
        : `SELECT id FROM notifications WHERE id = ? AND user_id = ? LIMIT 1;`,
      [notifId, userId]
    );
    const memNotif = db.notifications.get(notifId);

    if (existing.length === 0 && (!memNotif || memNotif.userId !== userId)) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    await adapter.deleteNotification(notifId, userId);
    db.notifications.delete(notifId);
    setNoStore(res);
    return res.json({ message: 'Notification deleted successfully.' });
  } catch {
    return res.status(500).json({ error: 'Failed to delete notification.' });
  }
});

notificationsRouter.post('/dispatch-simulated', async (req: Request, res: Response) => {
  try {
    const userId = (req as { userId?: string }).userId!;
    const { type, title, message, actionUrl, dedupeKey, severity } = (req.body || {}) as {
      type?: NotificationType;
      title?: string;
      message?: string;
      actionUrl?: string;
      dedupeKey?: string;
      severity?: 'INFO' | 'WARNING' | 'ALERT' | 'SUCCESS';
    };

    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }

    const adapter = getDatabaseAdapter();
    const outcome = await createDurableNotification(adapter, {
      userId,
      type: type || 'SYSTEM_NOTIFICATION',
      title,
      message,
      severity,
      actionUrl,
      dedupeKey,
    });

    if (outcome.notification) {
      db.notifications.set(outcome.notification.id, outcome.notification);
    }

    setNoStore(res);
    return res.status(outcome.created ? 201 : 200).json({
      message: outcome.suppressedByPreference
        ? 'Notification suppressed according to your saved in-app notification preferences.'
        : outcome.deduplicated
          ? 'Duplicate notification suppressed by delivery deduplication key.'
          : 'In-app notification stored durably. External email/push providers are not invoked unless configured.',
      created: outcome.created,
      deduplicated: outcome.deduplicated,
      suppressedByPreference: outcome.suppressedByPreference,
      delivery: outcome.delivery,
      provider: 'Persistent In-App Database Inbox (No External Email/Push Claimed)',
      notification: outcome.notification,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to dispatch notification.' });
  }
});
