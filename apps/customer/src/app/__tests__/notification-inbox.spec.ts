// customer.entity <-> customer-otp/customer-notification.entity form an import
// cycle that only resolves under the app's bundler; under @swc/jest the eager
// decorator metadata hits a TDZ error at import time. The inbox service is tested
// here for delivery semantics, not ORM metadata, so the root entity is stubbed.
jest.mock('../entity/customer.entity', () => ({ CustomerEntity: class CustomerEntity {} }));

import { of as observableOf } from 'rxjs';
import { NotificationInboxService } from '../notification-inbox.service';

function fakeQb(rows: unknown[]) {
  const qb: Record<string, unknown> = {
    where: () => qb,
    andWhere: () => qb,
    orderBy: () => qb,
    take: () => qb,
    skip: () => qb,
    getMany: async () => rows,
    getCount: async () => rows.length,
    getManyAndCount: async () => [rows, rows.length],
  };
  return qb;
}

interface HarnessOptions {
  tokens?: Array<{ token: string }>;
  saveError?: Error;
  emitError?: Error;
}

function harness(options: HarnessOptions = {}) {
  const saved: Array<Record<string, unknown>> = [];
  const emitted: Array<{ channel: string; payload: Record<string, unknown> }> = [];

  const inboxRepo = {
    create: (input: Record<string, unknown>) => ({ id: 'inbox-1', ...input }),
    save: jest.fn(async (input: Record<string, unknown>) => {
      if (options.saveError) throw options.saveError;
      saved.push(input);
      return { ...input, id: 'inbox-1' };
    }),
    createQueryBuilder: () => fakeQb([]),
  };

  const tokens = options.tokens ?? [{ token: 'token-a' }];
  const tokenRepo = {
    createQueryBuilder: () => fakeQb(tokens),
    update: jest.fn(async () => ({ affected: tokens.length })),
    findOne: jest.fn(async () => null),
    create: (input: Record<string, unknown>) => input,
  };

  const notificationClient = {
    // The service awaits the publish (lastValueFrom), so the fake has to hand
    // back a real Observable rather than the undefined a bare emit() returned.
    emit: jest.fn((channel: string, payload: Record<string, unknown>) => {
      if (options.emitError) return observableOf(Promise.reject(options.emitError));
      emitted.push({ channel, payload });
      return observableOf(undefined);
    }),
    connect: () => undefined,
  };

  const service = new NotificationInboxService(
    inboxRepo as never,
    tokenRepo as never,
    notificationClient as never,
  );
  return { service, saved, emitted, inboxRepo, tokenRepo, notificationClient };
}

const alert = {
  requestId: 'alert-1',
  customerId: '482913',
  deviceId: 'device-1',
  title: 'Still looking? These fit your search',
  body: 'Studio in Ntinda matches what you were looking for.',
  type: 'property_match',
  imageUrl: 'https://cdn/zcanopy/studio-1.jpg',
  dataJson: JSON.stringify({
    propertyId: 'prop-9',
    imageUrl: 'https://cdn/zcanopy/studio-1.jpg',
    deepLink: 'zcanopy://property/prop-9',
    score: 82,
  }),
};

describe('match alert channel isolation', () => {
  it('pushes even when the inbox write fails', async () => {
    const { service, emitted } = harness({ saveError: new Error('customer_db unreachable') });

    const result = await service.deliverMatchAlert(alert);

    expect(emitted).toHaveLength(1);
    expect(emitted[0].channel).toBe('send_fcm_notification');
    expect(result.inbox).toBe(false);
    expect(result.push).toBe(true);
    // The device still got the alert, so the queue must not retry and duplicate.
    expect(result.success).toBe(true);
  });

  it('still writes the inbox row when the push publisher is down', async () => {
    const { service, saved } = harness({ emitError: new Error('Redis connection lost') });

    const result = await service.deliverMatchAlert(alert);

    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe(alert.title);
    expect(result.inbox).toBe(true);
    expect(result.push).toBe(false);
    expect(result.success).toBe(true);
  });

  it('reports total failure only when every channel fails', async () => {
    const { service, emitted } = harness({
      saveError: new Error('db down'),
      emitError: new Error('redis down'),
    });

    const result = await service.deliverMatchAlert(alert);

    expect(result.success).toBe(false);
    expect(result.inbox).toBe(false);
    expect(result.push).toBe(false);
    expect(emitted).toHaveLength(0);
    expect(result.channelsJson).toContain('db down');
  });

  it('treats an identity with no registered device as a push failure, not a crash', async () => {
    const { service, emitted } = harness({ tokens: [] });

    const result = await service.deliverMatchAlert(alert);

    expect(emitted).toHaveLength(0);
    expect(result.push).toBe(false);
    expect(result.inbox).toBe(true);
    expect(result.success).toBe(true);
    expect(JSON.parse(result.channelsJson).push.detail).toMatch(/no active push tokens/);
  });

  it('does not let token housekeeping failures mark a sent push as failed', async () => {
    const { service, tokenRepo } = harness();
    tokenRepo.update.mockRejectedValue(new Error('stale row lock'));

    const result = await service.deliverMatchAlert(alert);

    expect(result.push).toBe(true);
    expect(result.success).toBe(true);
  });
});

describe('inbox payload survives to the client', () => {
  it('derives propertyId, imageUrl and deepLink from dataJson', async () => {
    const { service, saved } = harness();

    await service.deliverMatchAlert(alert);

    expect(saved[0].propertyId).toBe('prop-9');
    expect(saved[0].imageUrl).toBe('https://cdn/zcanopy/studio-1.jpg');
    expect(saved[0].deepLink).toBe('zcanopy://property/prop-9');
  });

  it('lists the payload fields the app needs to render a thumbnail and deep link', async () => {
    const { service, inboxRepo } = harness();
    inboxRepo.createQueryBuilder = () =>
      fakeQb([
        {
          id: 'n1',
          title: 'Still looking?',
          body: 'Studio in Ntinda',
          type: 'property_match',
          isRead: false,
          createdAt: new Date('2026-01-05T10:00:00.000Z'),
          readAt: null,
          dataJson: alert.dataJson,
          propertyId: 'prop-9',
          imageUrl: 'https://cdn/zcanopy/studio-1.jpg',
          deepLink: 'zcanopy://property/prop-9',
        },
      ]);

    const result = await service.list({ customerId: '482913' }, 1, 20);

    expect(result.notifications[0]).toMatchObject({
      propertyId: 'prop-9',
      imageUrl: 'https://cdn/zcanopy/studio-1.jpg',
      deepLink: 'zcanopy://property/prop-9',
    });
    expect(typeof result.notifications[0].createdAt).toBe('string');
  });

  it('refuses to write a row with no identity', async () => {
    const { service, saved } = harness();
    const result = await service.create({ title: 'x', body: 'y' });

    expect(result.success).toBe(false);
    expect(saved).toHaveLength(0);
  });
});
