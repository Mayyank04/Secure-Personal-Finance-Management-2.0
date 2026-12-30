import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import type { User, UserProfile, UserSession } from '../types.js';

export class AuthRepository {
  public async findUserByEmail(normalizedEmail: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    const inDb = await adapter.getUserByEmail(normalizedEmail);
    if (inDb) {
      db.users.set(inDb.id, inDb);
      return inDb;
    }
    return (
      Array.from(db.users.values()).find((u) => u.email.toLowerCase() === normalizedEmail) || null
    );
  }

  public async findUserByEmailStrict(normalizedEmail: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    const user = await adapter.getUserByEmail(normalizedEmail);
    if (user) {
      db.users.set(user.id, user);
    }
    return user;
  }

  public async findUserById(userId: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    const inDb = await adapter.getUserById(userId);
    if (inDb) {
      db.users.set(inDb.id, inDb);
      return inDb;
    }
    return db.users.get(userId) || null;
  }

  public async createUserAndProfile(user: User, profile: UserProfile): Promise<void> {
    const adapter = getDatabaseAdapter();
    await adapter.withTransaction(async (tx) => {
      await tx.createUser(user);
      await tx.createProfile(profile);
    });
    db.users.set(user.id, user);
    db.profiles.set(user.id, profile);
  }

  public async updateUser(userPatch: Partial<User> & { id: string }): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    await adapter.updateUser(userPatch);
    const updated = await adapter.getUserById(userPatch.id);
    if (updated) {
      db.users.set(updated.id, updated);
    }
    return updated;
  }

  public async findProfileByUserId(userId: string): Promise<UserProfile | null> {
    const adapter = getDatabaseAdapter();
    try {
      const profile = await adapter.getProfileForUser(userId);
      if (profile) {
        db.profiles.set(userId, profile);
        return profile;
      }
    } catch {
      // fallback to cache below
    }
    return db.profiles.get(userId) || null;
  }

  public async createProfileBestEffort(profile: UserProfile): Promise<void> {
    const adapter = getDatabaseAdapter();
    db.profiles.set(profile.userId, profile);
    await adapter.createProfile(profile);
  }

  public async updateProfile(
    profile: Partial<UserProfile> & { userId: string }
  ): Promise<UserProfile | null> {
    const adapter = getDatabaseAdapter();
    await adapter.updateProfile(profile);
    const updated = await adapter.getProfileForUser(profile.userId);
    if (updated) {
      db.profiles.set(profile.userId, updated);
    }
    return updated;
  }

  /**
   * Authoritative persistent lookup by opaque token (hashed internally by adapter).
   * Never falls back to stale in-memory session maps so revocations take effect immediately.
   */
  public async findSessionByToken(rawToken: string): Promise<UserSession | null> {
    const adapter = getDatabaseAdapter();
    return adapter.getSessionByToken(rawToken);
  }

  public async getSessionsForUser(userId: string): Promise<UserSession[]> {
    const adapter = getDatabaseAdapter();
    return adapter.getSessionsForUser(userId);
  }

  public async persistSession(session: UserSession): Promise<void> {
    const adapter = getDatabaseAdapter();
    await adapter.createSession(session);
    db.sessions.set(session.id, { ...session, token: '[REDACTED]' });
  }

  public async rotateSession(
    oldSessionId: string | undefined,
    newSession: UserSession,
    reason = 'SESSION_ROTATED'
  ): Promise<void> {
    const adapter = getDatabaseAdapter();
    await adapter.rotateSessionAtomic(oldSessionId, newSession, reason);
    if (oldSessionId) {
      db.sessions.delete(oldSessionId);
    }
    db.sessions.set(newSession.id, { ...newSession, token: '[REDACTED]' });
  }

  public async revokeSessionById(
    sessionId: string,
    userId: string,
    reason = 'SESSION_REVOKED'
  ): Promise<boolean> {
    const adapter = getDatabaseAdapter();
    const revoked = await adapter.revokeSessionByIdForUser(sessionId, userId, reason);
    if (revoked) {
      db.sessions.delete(sessionId);
    }
    return revoked;
  }

  public async revokeAllSessions(
    userId: string,
    exceptSessionId?: string,
    reason = 'ALL_SESSIONS_REVOKED'
  ): Promise<number> {
    const adapter = getDatabaseAdapter();
    const count = await adapter.revokeAllSessionsForUser(userId, exceptSessionId, reason);
    for (const [id, sess] of db.sessions) {
      if (sess.userId === userId && id !== exceptSessionId) {
        db.sessions.delete(id);
      }
    }
    return count;
  }

  public async deleteSession(sessionId: string): Promise<void> {
    const adapter = getDatabaseAdapter();
    db.sessions.delete(sessionId);
    await adapter.deleteSession(sessionId);
  }
}

export const authRepository = new AuthRepository();
