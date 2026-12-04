import { AsyncLocalStorage } from 'async_hooks';

export interface RequestContextValue {
  deviceId: string;
  customerId: string;
  sessionToken: string;
}

const storage = new AsyncLocalStorage<RequestContextValue>();

function firstString(values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) return value[0].trim();
  }
  return '';
}

export const RequestContext = {
  run<T>(value: RequestContextValue, fn: () => T): T {
    return storage.run(value, fn);
  },
  get(): RequestContextValue | undefined {
    return storage.getStore();
  },
  parse(req: {
    headers?: Record<string, unknown>;
    body?: unknown;
    query?: unknown;
  }): RequestContextValue {
    const headers = req.headers ?? {};
    const body = (req.body ?? {}) as Record<string, unknown>;
    const query = (req.query ?? {}) as Record<string, unknown>;

    return {
      deviceId: firstString([
        headers['x-device-id'],
        headers['device-id'],
        body.deviceId,
        body.device_id,
        query.deviceId,
      ]),
      customerId: firstString([
        body.customerId,
        body.customer_id,
        body.customerID,
        query.customerId,
      ]),
      sessionToken: firstString([
        headers['x-session-id'],
        headers['session-id'],
        body.sessionToken,
        body.sessionID,
        body.session_id,
        query.sessionToken,
      ]),
    };
  },
  enrich<T>(data: T): T {
    const context = storage.getStore();
    if (!context || data === null || typeof data !== 'object' || Array.isArray(data)) {
      return data;
    }

    const payload = data as Record<string, unknown>;
    const next = { ...payload };

    if (!next.deviceId && context.deviceId) next.deviceId = context.deviceId;
    if (!next.customerId && context.customerId) next.customerId = context.customerId;
    if (!next.sessionToken && context.sessionToken) next.sessionToken = context.sessionToken;

    return next as T;
  },
};
