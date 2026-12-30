import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { NotificationItem, NotificationType } from '../types.js';

export const notificationsRouter = Router();

export function triggerNotification(
  userId: string,
  type: NotificationType,
  title: string,
  message: string,
  actionUrl?: string
): NotificationItem | null {
  const oneDayAgo = Date.now() - 24 * 3600 * 1000;
  for (const n of db.notifications.values()) {
    if (
      n.userId === userId &&
      n.type === type &&
      n.title === title &&
      new Date(n.timestamp).getTime() > oneDayAgo
    ) {
      return null;
    }
  }

  const notifId = 'notif-' + crypto.randomBytes(6).toString('hex');
  const newNotif: NotificationItem = {
    id: notifId,
    userId,
    type,
    title,
    message,
    timestamp: new Date().toISOString(),
    isRead: false,
    actionUrl,
  };

  db.notifications.set(notifId, newNotif);
  const adapter = getDatabaseAdapter();
  if (adapter.isInitialized()) {
    adapter.saveNotification(newNotif).catch(() => {});
  }
  return newNotif;
}

notificationsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    let list = await adapter.getNotificationsForUser(userId);
    if (list.length === 0) {
      list = Array.from(db.notifications.values())
        .filter((n) => n.userId === userId)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    }

    const unreadCount = list.filter((n) => !n.isRead).length;

    return res.json({
      notifications: list,
      unreadCount,
      totalCount: list.length,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve notifications.' });
  }
});

notificationsRouter.patch('/:id/read', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const notifId = req.params.id;
    const adapter = getDatabaseAdapter();

    const updatedInDb = await adapter.markNotificationRead(notifId, userId);
    const notif = db.notifications.get(notifId);

    if (!updatedInDb && (!notif || notif.userId !== userId)) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    if (notif && notif.userId === userId) {
      notif.isRead = true;
    }
    return res.json({
      message: 'Notification marked as read.',
      notification: notif || { id: notifId, isRead: true },
    });
  } catch {
    return res.status(500).json({ error: 'Failed to update notification status.' });
  }
});

notificationsRouter.post('/mark-all-read', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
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
    return res.json({ message: `Marked ${count} notifications as read.`, updatedCount: count });
  } catch {
    return res.status(500).json({ error: 'Failed to mark notifications as read.' });
  }
});

notificationsRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const notifId = req.params.id;
    const adapter = getDatabaseAdapter();
    const existing = await adapter.query(
      `SELECT id FROM notifications WHERE id = $1 AND user_id = $2 LIMIT 1;`,
      [notifId, userId]
    );
    const memNotif = db.notifications.get(notifId);

    if (existing.length === 0 && (!memNotif || memNotif.userId !== userId)) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    await adapter.deleteNotification(notifId);
    db.notifications.delete(notifId);
    return res.json({ message: 'Notification deleted successfully.' });
  } catch {
    return res.status(500).json({ error: 'Failed to delete notification.' });
  }
});

notificationsRouter.post('/dispatch-simulated', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const { type, title, message, actionUrl } = req.body;

    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }

    const notif = triggerNotification(userId, type || 'SYSTEM', title, message, actionUrl);
    if (notif) {
      const adapter = getDatabaseAdapter();
      await adapter.saveNotification(notif).catch(() => {});
    }

    return res.status(201).json({
      message: 'Simulated development notification dispatched successfully.',
      provider: 'Development Email Simulation (SimulatedEmailProvider)',
      notification: notif,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to dispatch simulated notification.' });
  }
});
