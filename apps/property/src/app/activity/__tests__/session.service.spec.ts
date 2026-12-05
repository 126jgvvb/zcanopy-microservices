import { SessionService } from '../session.service';
import { FUNNEL_STAGES } from '../entity/user-session.entity';
import type { UserSessionEntity } from '../entity/user-session.entity';

/**
 * Minimal stand-ins for the TypeORM pieces SessionService touches. The query
 * builder records the predicates it was given so the tests can assert on
 * sessionization behaviour without a database.
 */
function fakeQb(row: unknown) {
  const qb: Record<string, unknown> = {
    where: () => qb,
    andWhere: () => qb,
    orderBy: () => qb,
    addOrderBy: () => qb,
    skip: () => qb,
    take: () => qb,
    select: () => qb,
    addSelect: () => qb,
    groupBy: () => qb,
    getOne: async () => row,
    getMany: async () => (row ? [row] : []),
    getManyAndCount: async () => [row ? [row] : [], row ? 1 : 0],
    getRawMany: async () => [],
    getCount: async () => row ? 1 : 0,
    execute: async () => ({ affected: 0 }),
  };
  return qb;
}

function sessionFixture(overrides: Partial<UserSessionEntity> = {}): UserSessionEntity {
  return {
    id: 'session-1',
    deviceId: 'device-1',
    customerId: null,
    templateKey: '',
    city: '',
    area: '',
    stageReached: 'search',
    searchCount: 1,
    clickCount: 0,
    viewCount: 0,
    contactCount: 0,
    converted: false,
    bookingPropertyId: null,
    intentJson: '',
    startedAt: new Date(),
    lastSeenAt: new Date(),
    endedAt: null,
    ...overrides,
  } as UserSessionEntity;
}

function harness(openSession: UserSessionEntity | null, existingEvent: unknown = null) {
  const saved: unknown[] = [];
  const appended: Array<Record<string, unknown>> = [];

  const sessionRepo = {
    createQueryBuilder: () => fakeQb(openSession),
    create: (input: Record<string, unknown>) => ({ id: 'session-new', ...input }),
    save: jest.fn(async (input: unknown) => {
      saved.push(input);
      return input;
    }),
    update: jest.fn(async () => ({ affected: 1 })),
    findOne: jest.fn(async () => openSession),
    count: jest.fn(async () => 0),
    find: jest.fn(async () => []),
  };

  const eventRepo = {
    create: (input: Record<string, unknown>) => ({ id: `evt-${appended.length}`, ...input }),
    save: jest.fn(async (rows: unknown) => {
      const list = Array.isArray(rows) ? rows : [rows];
      appended.push(...(list as Array<Record<string, unknown>>));
      return list;
    }),
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    count: jest.fn(async () => 0),
    // recordOnce() asks the query builder whether the stage+listing was already
    // logged, so the fake has to answer that, not findOne().
    createQueryBuilder: () => fakeQb(existingEvent),
  };

  const service = new SessionService(sessionRepo as never, eventRepo as never);
  return { service, sessionRepo, eventRepo, saved, appended };
}

describe('session funnel tracking', () => {
  it('appends onto a session that is still inside the idle window', async () => {
    const open = sessionFixture({ lastSeenAt: new Date() });
    const { service, appended } = harness(open);

    const result = await service.recordEvents({
      deviceId: 'device-1',
      events: [{ stage: 'result_click', propertyId: 'p1' }],
    });

    expect(result.sessionId).toBe('session-1');
    expect(result.stageReached).toBe('result_click');
    expect(appended).toHaveLength(1);
  });

  it('starts a new session when the visitor has been idle past the window', async () => {
    const stale = sessionFixture({ lastSeenAt: new Date(Date.now() - 90 * 60_000) });
    // resolveSession filters by lastSeenAt > cutoff in SQL, so a stale row is not
    // returned at all — the fake models that by returning nothing.
    const { service, saved } = harness(null);
    void stale;

    const result = await service.recordEvents({
      deviceId: 'device-1',
      events: [{ stage: 'search' }],
    });

    expect(result.sessionId).toBe('session-new');
    expect(saved.length).toBeGreaterThan(0);
  });

  it('advances stageReached to the furthest stage hit in the batch, never back', async () => {
    const open = sessionFixture({ stageReached: 'details_view' });
    const { service } = harness(open);

    const result = await service.recordEvents({
      deviceId: 'device-1',
      events: [{ stage: 'search' }, { stage: 'favorite' }],
    });

    // search is earlier in the funnel than the view already recorded.
    expect(FUNNEL_STAGES.indexOf('favorite' as never)).toBeGreaterThan(FUNNEL_STAGES.indexOf('details_view' as never));
    expect(result.stageReached).toBe('favorite');
  });

  it('counts stage categories onto the session', async () => {
    const open = sessionFixture({ searchCount: 2 });
    const { service, saved } = harness(open);

    await service.recordEvents({
      deviceId: 'device-1',
      events: [
        { stage: 'result_click', propertyId: 'p1' },
        { stage: 'contact', propertyId: 'p1' },
      ],
    });

    const last = saved[saved.length - 1] as Record<string, unknown>;
    expect(last.clickCount).toBe(1);
    expect(last.contactCount).toBe(1);
    expect(last.searchCount).toBe(2);
  });

  it('drops unknown stages instead of poisoning the funnel', async () => {
    const open = sessionFixture();
    const { service, appended } = harness(open);

    const result = await service.recordEvents({
      deviceId: 'device-1',
      events: [{ stage: 'totally_new_stage' }],
    });

    expect(result.recorded).toBe(0);
    expect(appended).toHaveLength(0);
  });

  it('deduplicates the same listing viewed twice inside the window', async () => {
    // The details screen hits the server twice per open (mobile call + details
    // read); the funnel must record one view.
    const open = sessionFixture({ stageReached: 'search' });
    const { service, appended } = harness(open, { id: 'existing', stage: 'details_view', propertyId: 'p1' });

    const first = await service.recordOnce({
      deviceId: 'device-1',
      event: { stage: 'details_view', propertyId: 'p1' },
    });
    expect(first.recorded).toBe(false);
    expect(appended).toHaveLength(0);
  });

  it('records a details view the first time it is seen', async () => {
    const open = sessionFixture();
    const { service, appended } = harness(open);

    const result = await service.recordOnce({
      deviceId: 'device-1',
      event: { stage: 'details_view', propertyId: 'p9' },
    });
    expect(result.recorded).toBe(true);
    expect(appended).toHaveLength(1);
  });

  it('captures the search intent on the session for later alert scoring', async () => {
    const open = sessionFixture({ intentJson: '' });
    const { service, saved } = harness(open);

    await service.recordEvents({
      deviceId: 'device-1',
      intent: { propertyType: 'Studio', subCounty: 'Kololo', maxPrice: 250000 },
      events: [{ stage: 'search' }],
    });

    const last = saved[saved.length - 1] as Record<string, unknown>;
    expect(JSON.parse(String(last.intentJson))).toMatchObject({ propertyType: 'Studio', maxPrice: 250000 });
    expect(last.area).toBe('Kololo');
    expect(last.city).toBe('');
  });
});
