import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { coreBackendClient } from '../services/core-backend-client';

export interface SiaJwtPayload {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
  isTester?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: SiaJwtPayload;
    }
  }
}

export const authenticate = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or malformed Authorization header' });
    return;
  }

  const token = authHeader.slice(7).trim();
  try {
    const payload = jwt.verify(token, config.jwtSharedSecret, {
      issuer: 'ctf-auth-vm1',
      algorithms: ['HS256'],
    }) as SiaJwtPayload & { action?: string };

    if (
      !payload ||
      // Reject password-change intermediate JWTs (`action: 'CHANGE_PASSWORD'`) from accessing Sia APIs
      Boolean(payload.action) ||
      typeof payload.id !== 'string' ||
      !payload.id.trim() ||
      typeof payload.username !== 'string' ||
      !payload.username.trim() ||
      (payload.role !== 'ADMIN' && payload.role !== 'USER')
    ) {
      res.status(401).json({ error: 'Invalid token claims' });
      return;
    }

    req.user = payload;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof jwt.TokenExpiredError ? 'Token expired' : 'Invalid token',
    });
  }
};

export const requireAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  if (req.user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Forbidden: Admin access required' });
    return;
  }

  if (!config.siaInternalSecret) {
    res.status(503).json({
      error: 'Admin verification unavailable: SIA_INTERNAL_SECRET is not configured',
    });
    return;
  }

  // Fail-closed live RBAC: verify live ADMIN role against Core-Backend Postgres on every admin call.
  try {
    const coreUsers = await coreBackendClient.getUsersSnapshot(2500, true);
    const matched = coreUsers.find((u) => u.id === req.user!.id);
    if (!matched || matched.role !== 'ADMIN') {
      res.status(403).json({ error: 'Forbidden: Admin access required' });
      return;
    }
    req.user.role = 'ADMIN';
    next();
  } catch (err: any) {
    console.error('[SiaAuth] Fail-closed requireAdmin verification error:', err?.message || err);
    res.status(503).json({
      error: 'Admin verification unavailable: unable to confirm role with Core-Backend',
    });
  }
};

export async function resolveVerifiedRole(
  user?: Pick<SiaJwtPayload, 'id' | 'role'> | null
): Promise<'ADMIN' | 'USER'> {
  if (!user || user.role !== 'ADMIN' || !config.siaInternalSecret) {
    return 'USER';
  }
  // Fail-closed live RBAC: verify live ADMIN role against Core-Backend Postgres on every admin call.
  try {
    const coreUsers = await coreBackendClient.getUsersSnapshot(2000, true);
    const matched = coreUsers.find((u) => u.id === user.id);
    return matched?.role === 'ADMIN' ? 'ADMIN' : 'USER';
  } catch {
    return 'USER';
  }
}

export const requireNotInMaintenance = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const status = await coreBackendClient.getSystemStatus();
  if (!status.maintenanceEnabled) {
    next();
    return;
  }

  // Always verify current role/tester status against Core-Backend during maintenance (no stale JWT bypass)
  if (req.user?.id) {
    const coreUsers = await coreBackendClient.getUsersSnapshot(2000, true).catch(() => null);
    const matched = coreUsers?.find((u) => u.id === req.user!.id);
    if (matched && (matched.role === 'ADMIN' || matched.isTester)) {
      req.user.role = matched.role;
      req.user.isTester = Boolean(matched.isTester);
      next();
      return;
    }
  }

  res.status(503).json({
    error:
      status.maintenanceMessage ||
      'Platforma është në Përditësim / Mirëmbajtje teknike. Vetëm Administratori dhe Testerët mund të hyjnë.',
    code: 'MAINTENANCE_MODE',
    maintenanceEnabled: true,
    maintenanceMessage: status.maintenanceMessage,
  });
};
