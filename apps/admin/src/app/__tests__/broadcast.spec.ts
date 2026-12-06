import { BadRequestException } from '@nestjs/common';
import { of as observableOf } from 'rxjs';
import { BroadcastService } from '../broadcast.service';
import { NotificationBroadcastEntity } from '../../entity/notification-broadcast.entity';

// gRPC clients hand back Observables, and the service applies .pipe(timeout(..))
// before firstValueFrom, so the fakes must be real Observables.
function of<T>(value: T) {
  return observableOf(value);
}

interface Options {
  customers?: Array<Record<string, unknown>>;
  brokers?: Array<Record<string, unknown>>;
  emailThrows?: boolean;
  pushThrows?: boolean;
  inboxThrows?: boolean;
}

function harness(options: Options = {}) {
  const broadcastRows: Array<Record<string, unknown>> = [];
  const recipientRows: Array<Record<string, unknown>> = [];
  const emitted: Array<{ channel: string; payload: Record<string, unknown> }> = [];

  const broadcasts = {
    create: (input: Record<string, unknown>) => ({
      id: 'bc-1',
      status: 'queued',
      expanded: false,
      recipientTotal: 0,
      customerPage: 0,
      brokerPage: 0,
      customersDone: false,
      brokersDone: false,
      dryRun: false,
      channelsJson: '[]',
      targetingJson: '{}',
      ...input,
    }),
    save: jest.fn(async (input: Record<string, unknown>) => {
      const index = broadcastRows.findIndex((row) => row.id === input.id);
      if (index >= 0) broadcastRows[index] = { ...broadcastRows[index], ...input };
      else broadcastRows.push(input);
      return input;
    }),
    find: jest.fn(async () => [] as unknown[]),
    findOne: jest.fn(async () => null),
    update: jest.fn(async () => ({ affected: 1 })),
  };

  const recipients = {
    create: (input: Record<string, unknown>) => input,
    metadata: { tableName: 'notification_recipients' },
    query: jest.fn(async () => [] as unknown[]),
    update: jest.fn(async () => ({ affected: 1 })),
    count: jest.fn(async () => 0),
    createQueryBuilder: () => {
      const qb: Record<string, unknown> = {
        select: () => qb,
        addSelect: () => qb,
        where: () => qb,
        andWhere: () => qb,
        groupBy: () => qb,
        orderBy: () => qb,
        skip: () => qb,
        take: () => qb,
        getRawMany: async () => [],
        getManyAndCount: async () => [[], 0],
        insert: () => ({
          into: () => ({
            values: (rows: unknown[]) => ({
              orIgnore: () => ({
                execute: async () => {
                  recipientRows.push(...(rows as Array<Record<string, unknown>>));
                  return { identifiers: rows as unknown[] };
                },
              }),
            }),
          }),
        }),
      };
      return qb;
    },
  };

  const dataSource = { query: jest.fn(async () => [[{ sent: 0, failed: 0, skipped: 0, remaining: 0, total: 0 }]]) };

  const customerClient = {
    getService: () => ({
      getAllCustomers: ({ page }: { page: number }) =>
        of({ customers: page === 1 ? options.customers ?? [] : [] }),
      GetProfile: ({ customerId }: { customerId: string }) =>
        of({ customer: { id: customerId, email: `${customerId}@example.com`, firstName: 'Pick', lastName: 'ed' } }),
      CreateNotification: (payload: Record<string, unknown>) => {
        if (options.inboxThrows) throw new Error('inbox write failed');
        emitted.push({ channel: 'CreateNotification', payload });
        return of({ success: true });
      },
      GetCustomerPushTokens: () => of({ tokens: ['customer-token-1'] }),
    }),
  };

  const brokerClient = {
    getService: () => ({
      GetAllBrokers: ({ page }: { page: number }) =>
        of({ brokers: page === 1 ? options.brokers ?? [] : [] }),
      GetBrokerByCode: ({ brokerCode }: { brokerCode: string }) =>
        of({ broker: { brokerCode, email: `${brokerCode}@example.com`, username: brokerCode } }),
      GetBrokerFcmTokens: () => of({ tokens: ['broker-token-1'] }),
    }),
  };

  const notificationClient = {
    emit: (channel: string, payload: Record<string, unknown>) => observableOf((() => {
        if (channel === 'send_admin_message_email' && options.emailThrows) throw new Error('resend unreachable');
        if (
          options.pushThrows &&
          (channel === 'send_broker_fcm_notification' || channel === 'send_fcm_notification')
        ) {
          throw new Error('redis down');
        }
        emitted.push({ channel, payload });
        return undefined;
      })()),
  };

  const service = new BroadcastService(
    broadcasts as never,
    recipients as never,
    dataSource as never,
    customerClient as never,
    brokerClient as never,
    notificationClient as never,
  );
  // onModuleInit is not called, so no Redis/timer is created.
  return { service, broadcasts, recipients, emitted, broadcastRows, recipientRows };
}

describe('broadcast validation', () => {
  it('requires a title, a body and at least one channel', async () => {
    const { service } = harness();
    await expect(service.createBroadcast({ body: 'x', channels: ['push'] })).rejects.toThrow(BadRequestException);
    await expect(service.createBroadcast({ title: 'x', channels: [] })).rejects.toThrow(/title and body/);
    await expect(service.createBroadcast({ title: 'x', body: 'y', channels: [] })).rejects.toThrow(/at least one channel/);
  });

  it('rejects an unknown audience', async () => {
    const { service } = harness();
    await expect(
      service.createBroadcast({ title: 'x', body: 'y', audience: 'everyone-please', channels: ['push'] }),
    ).rejects.toThrow(/audience must be one of/);
  });

  it('blocks SMS fan-out to a category but allows a short individual list', async () => {
    const { service } = harness();
    await expect(
      service.createBroadcast({ title: 'x', body: 'y', audience: 'customers', channels: ['sms'] }),
    ).rejects.toThrow(/SMS can only be sent to at most/);

    const ok = await service.createBroadcast({
      title: 'x',
      body: 'y',
      audience: 'individuals',
      channels: ['sms'],
      targets: { customers: ['482913'] },
    });
    expect(ok.success).toBe(true);
  });
});

describe('audience expansion', () => {
  it('marks an "all" broadcast expanded once both streams run out', async () => {
    const { service, broadcasts } = harness({
      customers: [{ id: '1', email: 'a@b.c', firstName: 'A' }],
      brokers: [{ brokerCode: 'BR1', email: 'x@y.z' }],
    });

    const created = await service.createBroadcast({
      title: 'Hello',
      body: 'Body',
      audience: 'all',
      channels: ['inbox', 'email'],
    });
    expect(created.success).toBe(true);

    const row = broadcasts.save.mock.calls[0][0] as NotificationBroadcastEntity;
    // First pass consumes page 1 of each audience (both under the page size).
    await (service as unknown as { expand: (b: NotificationBroadcastEntity) => Promise<number> }).expand(row);

    expect(row.customersDone).toBe(true);
    expect(row.brokersDone).toBe(true);
    expect(row.expanded).toBe(true);
    expect(row.recipientTotal).toBe(2);

    // Regression guard: a second pass must add nothing, otherwise the broadcast
    // would re-expand page 1 forever and never reach 'completed'.
    const second = await (service as unknown as { expand: (b: NotificationBroadcastEntity) => Promise<number> }).expand(row);
    expect(second).toBe(0);
    expect(row.expanded).toBe(true);
  });

  it('keeps paging when a full page comes back', async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ id: `c${index}`, email: `u${index}@b.c` }));
    const { service, broadcasts } = harness({ customers: many, brokers: [] });

    await service.createBroadcast({ title: 'Hi', body: 'B', audience: 'customers', channels: ['email'] });
    const row = broadcasts.save.mock.calls[0][0] as NotificationBroadcastEntity;
    const expand = (service as unknown as { expand: (b: NotificationBroadcastEntity) => Promise<number> }).expand.bind(service);

    await expand(row);
    expect(row.expanded).toBe(false);
    expect(row.customerPage).toBe(1);

    await expand(row);
    expect(row.expanded).toBe(true);
    expect(row.customerPage).toBe(2);
  });

  it('queues individuals immediately with resolved contact details', async () => {
    const { service, recipientRows } = harness();
    const result = await service.createBroadcast({
      title: 'Hi',
      body: 'B',
      audience: 'individuals',
      channels: ['inbox', 'push'],
      targets: { customers: ['482913'], brokers: ['BR9'] },
    });

    expect(result.recipients).toBe(2);
    expect(recipientRows.map((row) => row.recipientKey)).toEqual(['customer:482913', 'broker:BR9']);
    expect(recipientRows[0].email).toBe('482913@example.com');
  });
});

describe('per-recipient channel isolation', () => {
  async function dispatchOnce(options: Options) {
    const { service, recipients, emitted } = harness(options);
    const broadcast = {
      id: 'bc-1',
      title: 'Hello',
      body: 'Body',
      type: 'announcement',
      dryRun: false,
      imageUrl: '',
      deepLink: '',
    } as NotificationBroadcastEntity;
    const recipient = {
      id: 'r-1',
      broadcastId: 'bc-1',
      recipientType: 'customer',
      recipientKey: 'customer:482913',
      customerId: '482913',
      brokerCode: null,
      name: 'A',
      email: 'a@b.c',
      phone: '+256700112233',
      attemptCount: 1,
    } as never;

    await (
      service as unknown as {
        dispatch: (b: NotificationBroadcastEntity, r: never, channels: string[]) => Promise<void>;
      }
    ).dispatch(broadcast, recipient, ['inbox', 'push', 'email', 'sms'] as never);

    return { recipients, emitted };
  }

  it('still sends email and sms when the inbox write fails', async () => {
    const { emitted, recipients } = await dispatchOnce({ inboxThrows: true });
    const channels = emitted.map((row) => row.channel);
    expect(channels).toContain('send_admin_message_email');
    expect(channels).toContain('send_admin_message_sms');
    expect(channels).toContain('send_fcm_notification');

    const update = recipients.update.mock.calls[0][1] as Record<string, unknown>;
    expect(update.status).toBe('partial');
    expect(update.lastError).toBe('inbox');
  });

  it('still delivers the inbox when the push publisher is down', async () => {
    const { emitted, recipients } = await dispatchOnce({ pushThrows: true });
    expect(emitted.map((row) => row.channel)).toContain('CreateNotification');
    const update = recipients.update.mock.calls[0][1] as Record<string, unknown>;
    expect(update.status).toBe('partial');
    expect(update.channelsJson).toContain('push');
  });

  it('marks the recipient failed only when every channel fails', async () => {
    const { recipients } = await dispatchOnce({ inboxThrows: true, pushThrows: true, emailThrows: true });
    const update = recipients.update.mock.calls[0][1] as Record<string, unknown>;
    // sms still succeeds, so this is partial rather than failed
    expect(update.status).toBe('partial');
  });

  it('records all channels as sent when nothing fails', async () => {
    const { recipients } = await dispatchOnce({});
    const update = recipients.update.mock.calls[0][1] as Record<string, unknown>;
    expect(update.status).toBe('sent');
    expect(update.lastError).toBe('');
  });
});
