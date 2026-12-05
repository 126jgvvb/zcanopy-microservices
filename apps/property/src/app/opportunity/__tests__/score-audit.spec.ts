import { ScoreAuditService, preferenceFromSearch } from '../score-audit.service';
import { DEFAULT_ALERT_SETTINGS } from '../../matching/settings.service';
import type { CustomerSearchEntity } from '../../entity/customer-search.entity';
import type { PropertyEntity } from '../../entity/property.entity';

function search(overrides: Partial<CustomerSearchEntity> = {}): CustomerSearchEntity {
  return {
    id: 1,
    customerId: '',
    deviceId: 'device-1',
    query: '',
    location: 'Ntinda',
    radius: 0,
    propertyType: 'Studio',
    listingKind: 'rent',
    hasVideoTour: false,
    filtersJson: '',
    resultPropertyIdsJson: '',
    resultCount: 0,
    minPrice: 0,
    maxPrice: 0,
    subCounty: 'Ntinda',
    district: 'Wakiso',
    bestScore: 0,
    medianScore: 0,
    weakRatio: 0,
    gapSeverity: '',
    scoreSamplesJson: '',
    auditedCandidates: 0,
    auditedAt: null,
    createdAt: new Date(),
    ...overrides,
  } as CustomerSearchEntity;
}

function harness(scores: number[], entities = 1) {
  const propertyRepo = {
    find: jest.fn().mockResolvedValue(
      Array.from({ length: entities }, (_, index) => ({ id: `p${index}` }) as PropertyEntity),
    ),
  };
  const matching = { scoreAllEntities: jest.fn().mockResolvedValue(scores.map((score, i) => ({ entity: { id: `p${i}` }, listing: {}, score }))) };
  const settings = { getSettings: jest.fn().mockResolvedValue({ alerts: DEFAULT_ALERT_SETTINGS }) };
  const searchRepo = { find: jest.fn().mockResolvedValue([]), save: jest.fn() };
  const service = new ScoreAuditService(searchRepo as never, propertyRepo as never, matching as never, settings as never);
  return { service, matching, propertyRepo, searchRepo };
}

describe('search score audit', () => {
  it('marks a zero-result search a hard gap without scoring anything', async () => {
    const { service, matching, propertyRepo } = harness([]);
    const result = await service.audit(search({ resultCount: 0 }), 50);

    expect(result.severity).toBe('hard');
    expect(result.bestScore).toBe(0);
    expect(result.weakRatio).toBe(1);
    // The point of short-circuiting: no property load, no scoring pass.
    expect(propertyRepo.find).not.toHaveBeenCalled();
    expect(matching.scoreAllEntities).not.toHaveBeenCalled();
  });

  it('hard-gap when even the best result is below N', async () => {
    const { service, propertyRepo } = harness([40, 30, 20], 3);
    const result = await service.audit(search({ resultCount: 3, resultPropertyIdsJson: JSON.stringify(['p0', 'p1', 'p2']) }), 50);

    expect(result.severity).toBe('hard');
    expect(result.bestScore).toBe(40);
    expect(result.weakRatio).toBe(1);
    expect(propertyRepo.find).toHaveBeenCalledTimes(1);
  });

  it('soft-gap when most but not all results are below N', async () => {
    const { service } = harness([90, 40, 30, 20, 10], 5);
    const result = await service.audit(
      search({ resultCount: 5, resultPropertyIdsJson: JSON.stringify(['a', 'b', 'c', 'd', 'e']) }),
      50,
    );

    expect(result.bestScore).toBe(90);
    expect(result.weakRatio).toBe(0.8);
    expect(result.severity).toBe('soft');
  });

  it('reports no gap when results are healthy', async () => {
    const { service } = harness([95, 88, 70, 48], 4);
    const result = await service.audit(
      search({ resultCount: 4, resultPropertyIdsJson: JSON.stringify(['a', 'b', 'c', 'd']) }),
      50,
    );

    expect(result.severity).toBe('none');
    expect(result.weakRatio).toBe(0.25);
  });

  it('audits against the configured threshold, not a hardcoded 50', async () => {
    // One strong result and two middling ones: fine at N=50, a soft gap at N=70.
    const { service } = harness([75, 55, 52], 3);
    const ids = '["a","b","c"]';

    const asFifty = await service.audit(search({ resultCount: 3, resultPropertyIdsJson: ids }), 50);
    const asSeventy = await service.audit(search({ resultCount: 3, resultPropertyIdsJson: ids }), 70);

    expect(asFifty.severity).toBe('none');
    expect(asFifty.weakRatio).toBe(0);
    expect(asSeventy.severity).toBe('soft');
    expect(asSeventy.weakRatio).toBeCloseTo(0.667, 2);
  });

  it('hard-gaps when raising the threshold pushes the best result under it', async () => {
    const { service } = harness([75, 55, 52], 3);
    const result = await service.audit(
      search({ resultCount: 3, resultPropertyIdsJson: '["a","b","c"]' }),
      80,
    );
    expect(result.severity).toBe('hard');
  });

  it('stores the score samples so a later threshold change can reclassify', async () => {
    const { service } = harness([70, 60, 20], 3);
    const result = await service.audit(search({ resultCount: 3, resultPropertyIdsJson: '["a","b","c"]' }), 50);
    // Sorted best-first and serialisable, so DemandGapService can reclassify the
    // same searches if an admin later moves N.
    expect(result.samples).toEqual([70, 60, 20]);
    expect(JSON.parse(JSON.stringify(result.samples))).toEqual(result.samples);
  });
});

describe('preferenceFromSearch', () => {
  it('maps a recorded search onto a matching preference', () => {
    const pref = preferenceFromSearch(
      search({ propertyType: 'Studio', minPrice: 150000, maxPrice: 250000, listingKind: 'rent', subCounty: 'Kololo', radius: 5 }),
    );

    expect(pref.listingType).toBe('rent');
    expect(pref.currency).toBe('UGX');
    expect(pref.propertyTypes).toEqual(['Studio']);
    expect(pref.budgetMin).toBe(150000);
    expect(pref.budgetMax).toBe(250000);
    expect(pref.location?.areas).toEqual(['Kololo']);
    expect(pref.location?.radiusKm).toBe(5);
  });

  it('does not floor candidates by price so the audit sees the whole pool', () => {
    const pref = preferenceFromSearch(search({ minPrice: 200000 }));
    expect(pref.candidateMinPrice).toBeUndefined();
    expect(pref.candidatePropertyTypes).toBeUndefined();
  });
});
