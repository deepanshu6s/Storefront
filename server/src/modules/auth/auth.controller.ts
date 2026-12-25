import type { Request, Response } from 'express';
import type { AppConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { AuthService } from './auth.service.js';
import type { LoginBody, RegisterBody } from './auth.validator.js';
import { clearAuthCookies, getRefreshCookieName, setAuthCookies } from './tokens.js';

function getRequestMeta(req: Request) {
  return {
    deviceInfo: req.header('user-agent') ?? null,
    ipAddress: req.ip ?? null,
    requestId: req.requestId,
  };
}

export function createAuthController(authService: AuthService, config: AppConfig) {
  const refreshCookieName = getRefreshCookieName(config);

  return {
    async register(req: Request, res: Response): Promise<void> {
      const body = req.body as RegisterBody;
      const result = await authService.register(body, getRequestMeta(req));
      setAuthCookies(res, result.rawRefreshToken, result.refreshTokenHash, config);
      res.status(201).json({
        data: {
          user: result.user,
          accessToken: result.accessToken,
          expiresInSeconds: result.expiresInSeconds,
        },
        meta: { requestId: req.requestId },
      });
    },

    async login(req: Request, res: Response): Promise<void> {
      const body = req.body as LoginBody;
      const result = await authService.login(body, getRequestMeta(req));
      setAuthCookies(res, result.rawRefreshToken, result.refreshTokenHash, config);
      res.status(200).json({
        data: {
          user: result.user,
          accessToken: result.accessToken,
          expiresInSeconds: result.expiresInSeconds,
        },
        meta: { requestId: req.requestId },
      });
    },

    async refresh(req: Request, res: Response): Promise<void> {
      const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
      const rawRefreshToken = cookies[refreshCookieName];
      if (!rawRefreshToken) {
        clearAuthCookies(res, config);
        throw new AppError(401, 'REFRESH_TOKEN_MISSING', 'Refresh session is missing.');
      }
      try {
        const result = await authService.refresh(rawRefreshToken, getRequestMeta(req));
        setAuthCookies(res, result.rawRefreshToken, result.refreshTokenHash, config);
        res.status(200).json({
          data: {
            user: result.user,
            accessToken: result.accessToken,
            expiresInSeconds: result.expiresInSeconds,
          },
          meta: { requestId: req.requestId },
        });
      } catch (err) {
        clearAuthCookies(res, config);
        throw err;
      }
    },

    async logout(req: Request, res: Response): Promise<void> {
      const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
      const rawRefreshToken = cookies[refreshCookieName];
      await authService.logout(rawRefreshToken);
      clearAuthCookies(res, config);
      res.status(200).json({
        data: { loggedOut: true },
        meta: { requestId: req.requestId },
      });
    },

    async logoutAll(req: Request, res: Response): Promise<void> {
      await authService.logoutAll(req.user!.id);
      clearAuthCookies(res, config);
      res.status(200).json({
        data: { loggedOutAll: true },
        meta: { requestId: req.requestId },
      });
    },
  };
}
