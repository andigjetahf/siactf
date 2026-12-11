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
    }) as SiaJwtPayload;

    if (
      !payload ||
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

  try {
    const coreUsers = await coreBackendClient.getUsersSnapshot(2500).catch(() => null);
    if (coreUsers) {
      const matched = coreUsers.find((u) => u.id === req.user!.id);
      if (matched) {
        if (matched.role !== 'ADMIN') {
          res.status(403).json({ error: 'Forbidden: Admin access required' });
          return;
        }
        req.user.role = 'ADMIN';
        next();
        return;
      }
    }
  } catch {
    // Fallback to verified JWT claim when core-backend snapshot is temporarily unreachable
  }

  if (req.user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Forbidden: Admin access required' });
    return;
  }
  next();
};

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

  if (req.user?.role === 'ADMIN' || req.user?.isTester) {
    next();
    return;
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
