import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import type { User, UserProfile, UserSession } from '../types.js';

export class AuthRepository {
  public async findUserByEmail(normalizedEmail: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    const inDb = await adapter.getUserByEmail(normalizedEmail);
    if (inDb) return inDb;
    return (
      Array.from(db.users.values()).find((u) => u.email.toLowerCase() === normalizedEmail) || null
    );
  }

  public async findUserByEmailStrict(normalizedEmail: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    return adapter.getUserByEmail(normalizedEmail);
  }

  public async findUserById(userId: string): Promise<User | null> {
    const adapter = getDatabaseAdapter();
    const inDb = await adapter.getUserById(userId);
    if (inDb) return inDb;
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

  public async findProfileByUserId(userId: string): Promise<UserProfile | null> {
    const adapter = getDatabaseAdapter();
    try {
      const profile = await adapter.getProfileForUser(userId);
      if (profile) return profile;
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

  public async findSessionByToken(token: string): Promise<UserSession | null> {
    const adapter = getDatabaseAdapter();
    const session = await adapter.getSessionByToken(token);
    if (session) return session;
    return Array.from(db.sessions.values()).find((s) => s.token === token) || null;
  }

  public async persistSession(session: UserSession): Promise<void> {
    const adapter = getDatabaseAdapter();
    db.sessions.set(session.id, session);
    await adapter.createSession(session);
  }

  public async deleteSession(sessionId: string): Promise<void> {
    const adapter = getDatabaseAdapter();
    db.sessions.delete(sessionId);
    await adapter.deleteSession(sessionId);
  }
}

export const authRepository = new AuthRepository();
