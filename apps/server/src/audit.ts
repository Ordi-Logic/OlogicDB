import type { AuditAction } from '@ologicdb/shared';
import type { AppContext } from './context';

export function audit(ctx: AppContext, username: string, action: AuditAction, target: string, detail = '', connection = '') {
  return ctx.repo().addAudit({ at: Date.now(), username, action, connection, target, detail: detail.slice(0, 500) });
}
