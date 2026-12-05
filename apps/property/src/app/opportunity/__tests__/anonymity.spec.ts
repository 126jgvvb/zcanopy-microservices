import { assertNoPii } from '../opportunity-alert.service';
import { DEFAULT_ALERT_SETTINGS, cleanAlerts } from '../../matching/settings.service';

describe('broker demand alert anonymity', () => {
  const validPayload = {
    severity: 'hard',
    opportunity: {
      area: 'Ntinda',
      subCounty: 'Ntinda',
      district: 'Wakiso',
      listingKind: 'rent',
      propertyType: 'Studio',
      priceBand: { min: 150000, max: 250000 },
    },
    demand: { searches: 18, distinctSearchers: 11, sessions: 12, windowDays: 7, lastSeenAt: '2026-01-04T10:00:00.000Z' },
    results: { bestScore: 38.2, medianScore: 31, weakRatio: 0.83 },
    yourFit: { categorySimilarity: 1, priceBandMatch: 1, avgRating: 4.2, activeListings: 6 },
  };

  it('accepts the aggregate-only payload', () => {
    expect(() => assertNoPii(validPayload)).not.toThrow();
  });

  it.each([
    ['customer name', { customerName: 'Sarah Nakato' }],
    ['customer id', { customerId: '482913' }],
    ['phone', { phone: '+256700112233' }],
    ['email', { email: 'sara@example.com' }],
    ['device id', { deviceId: 'b8cb0f0a-1' }],
    ['free text name', { name: 'Sarah' }],
    ['session id', { sessionId: '7f0a-1' }],
    ['the raw search query', { query: 'studio under 200k kololo' }],
  ])('rejects a payload carrying %s', (_label, extra) => {
    expect(() => assertNoPii({ ...validPayload, ...extra })).toThrow(/disclose searcher identity/);
  });

  it('catches identity nested inside the payload', () => {
    expect(() =>
      assertNoPii({ ...validPayload, demand: { ...validPayload.demand, customerPhone: '+256700' } }),
    ).toThrow(/demand.customerPhone/);
  });

  it('catches identity inside arrays', () => {
    expect(() =>
      assertNoPii({ ...validPayload, searchers: [{ email: 'a@b.c' }] }),
    ).toThrow(/searchers\[0\]\.email/);
  });
});

describe('alert settings defaults and clamping', () => {
  it('defaults the weak-score threshold N to 50', () => {
    expect(DEFAULT_ALERT_SETTINGS.weakScoreThreshold).toBe(50);
  });

  it('falls back to defaults for missing or malformed input', () => {
    expect(cleanAlerts(undefined)).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(cleanAlerts('nope')).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(cleanAlerts({})).toEqual(DEFAULT_ALERT_SETTINGS);
  });

  it('clamps out-of-range admin edits', () => {
    const cleaned = cleanAlerts({
      weakScoreThreshold: 400,
      weakRatio: 9,
      matchMinScore: -20,
      dropOffAfterMinutes: 99999,
      demandAlertsEnabled: 'yes',
    });
    expect(cleaned.weakScoreThreshold).toBe(99);
    expect(cleaned.weakRatio).toBe(1);
    expect(cleaned.matchMinScore).toBe(0);
    expect(cleaned.dropOffAfterMinutes).toBe(1440);
    expect(cleaned.demandAlertsEnabled).toBe(true);
  });

  it('keeps unrelated fields at their defaults when partial input is saved', () => {
    const cleaned = cleanAlerts({ weakScoreThreshold: 60 });
    expect(cleaned.weakScoreThreshold).toBe(60);
    expect(cleaned.matchMinScore).toBe(DEFAULT_ALERT_SETTINGS.matchMinScore);
    expect(cleaned.brokerCooldownDays).toBe(DEFAULT_ALERT_SETTINGS.brokerCooldownDays);
  });
});
