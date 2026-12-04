import { of } from 'rxjs';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BrokerService } from './broker.service';

function repoMock() {
  return {
    find: jest.fn().mockResolvedValue([]),
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    findOne: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    exists: jest.fn().mockResolvedValue(false),
    create: jest.fn((x: any) => x),
    save: jest.fn(async (x: any) => x),
    update: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  } as any;
}

function client() {
  return { send: jest.fn(() => of({})), emit: jest.fn() } as any;
}

describe('BrokerService', () => {
  let service: BrokerService;
  let brokerRepo: any;
  let payoutsRepo: any;
  let walletTxRepo: any;
  let clients: any;
  let otpStore: any;

  beforeEach(() => {
    brokerRepo = repoMock();
    payoutsRepo = repoMock();
    walletTxRepo = repoMock();
    const feedbackRepo = repoMock();
    const fcmTokenRepo = repoMock();
    const landlordVerificationRepo = repoMock();
    const landlordRegistryRepo = repoMock();
    const landlordRegistryPhoneRepo = repoMock();
    clients = { redis: client(), property: client(), payment: client(), admin: client() };
    otpStore = {
      generateAndStore: jest.fn().mockResolvedValue('123456'),
      store: jest.fn().mockResolvedValue(undefined),
      checkAndSetCooldown: jest.fn().mockResolvedValue(0),
      matches: jest.fn(),
      verify: jest.fn(),
      consume: jest.fn().mockResolvedValue(undefined),
      ttlSeconds: 300,
    } as any;
    service = new BrokerService(
      brokerRepo,
      payoutsRepo,
      walletTxRepo,
      feedbackRepo,
      fcmTokenRepo,
      landlordVerificationRepo,
      landlordRegistryRepo,
      landlordRegistryPhoneRepo,
      clients.redis,
      clients.property,
      clients.payment,
      clients.admin,
      otpStore,
    );
  });

  describe('getTierPrice', () => {
    it('falls back to default tier prices when the admin lookup fails', async () => {
      expect(await (service as any).getTierPrice('fibrous')).toBe(25000);
      expect(await (service as any).getTierPrice('buttress')).toBe(50000);
      expect(await (service as any).getTierPrice('prop')).toBe(0);
      expect(await (service as any).getTierPrice('unknown')).toBe(0);
    });
  });

  describe('getSubscriptionLimits', () => {
    it('returns per-tier limits and a safe default', () => {
      expect(service.getSubscriptionLimits('fibrous')).toMatchObject({
        maxProperties: 8,
        maxPhotosPerProperty: 25,
        maxVideosPerProperty: 2,
      });
      expect(service.getSubscriptionLimits('buttress')).toMatchObject({ maxProperties: 12 });
      expect(service.getSubscriptionLimits('nope')).toMatchObject({
        maxProperties: 3,
        maxPhotosPerProperty: 15,
        maxVideosPerProperty: 1,
      });
    });
  });

  describe('generateUniqueBrokerCode', () => {
    it('returns an 8-digit code and checks for collisions', async () => {
      const code = await service.generateUniqueBrokerCode();
      expect(code).toMatch(/^\d{8}$/);
      expect(brokerRepo.exists).toHaveBeenCalled();
    });

    it('retries until a unique code is found', async () => {
      brokerRepo.exists.mockResolvedValueOnce(true).mockResolvedValue(false);
      const code = await service.generateUniqueBrokerCode();
      expect(code).toMatch(/^\d{8}$/);
      expect(brokerRepo.exists).toHaveBeenCalledTimes(2);
    });
  });

  describe('creditWallet', () => {
    it('increases the broker wallet balance and persists it', async () => {
      brokerRepo.findOne.mockResolvedValue({ id: 'b1', walletBalance: 1000 });
      const res = await service.creditWallet({ brokerId: 'b1', amount: 500, reason: 'topup', createdBy: 'admin' });
      expect(res.newBalance).toBe(1500);
      expect(brokerRepo.update).toHaveBeenCalledWith('b1', {
        walletBalance: 1500,
        updatedAt: expect.any(Date),
      });
    });

    it('returns a failure result when the broker is missing', async () => {
      brokerRepo.findOne.mockResolvedValue(undefined);
      await expect(
        service.creditWallet({ brokerId: 'x', amount: 1, reason: 'r', createdBy: 'a' }),
      ).resolves.toEqual({
        success: false,
        message: 'Broker with id x not found',
        newBalance: 0,
      });
    });
  });

  describe('debitWallet', () => {
    it('decreases the balance when funds are sufficient', async () => {
      brokerRepo.findOne.mockResolvedValue({ id: 'b1', walletBalance: 1000 });
      const res = await service.debitWallet({ brokerId: 'b1', amount: 400, reason: 'r', createdBy: 'a' });
      expect(res.newBalance).toBe(600);
    });

    it('returns a failure result when funds are insufficient', async () => {
      brokerRepo.findOne.mockResolvedValue({ id: 'b1', walletBalance: 100 });
      await expect(
        service.debitWallet({ brokerId: 'b1', amount: 400, reason: 'r', createdBy: 'a' }),
      ).resolves.toEqual({
        success: false,
        message: 'Insufficient wallet balance',
        newBalance: 100,
      });
    });
  });

  describe('GetWallet', () => {
    it('returns the broker wallet from the broker record', async () => {
      brokerRepo.findOne.mockResolvedValue({
        id: 'b1',
        brokerCode: 'BROKER1',
        username: 'Broker One',
        walletBalance: 50,
        heldBalance: 10,
      });
      const res = await service.getWallet({ walletId: 'BROKER1' });
      expect(res).toMatchObject({
        balance: 50,
        heldBalance: 10,
        currency: 'UGX',
        walletId: 'BROKER1',
        name: 'Broker One',
      });
    });
  });

  describe('getBrokerById', () => {
    it('returns the sanitized broker and a null broker when missing', async () => {
      brokerRepo.findOne.mockResolvedValue({ id: 'b1' });
      const res: any = await service.getBrokerById({ id: 'b1' });
      expect(res.broker).toMatchObject({ id: 'b1' });

      brokerRepo.findOne.mockResolvedValue(undefined);
      await expect(service.getBrokerById({ id: 'missing' })).resolves.toEqual({ broker: null });
    });
  });

  describe('customer broker upgrade OTP', () => {
    it('does not send a code when the customer is already a broker', async () => {
      brokerRepo.findOne.mockResolvedValue({ id: 'b1', customerId: 'c1' });
      const res: any = await service.sendCustomerUpgradeOtp({
        customerId: 'c1',
        email: 'user@example.com',
        phoneNumber: '+256700000000',
      });

      expect(res).toMatchObject({ success: true, channel: 'none' });
      expect(otpStore.generateAndStore).not.toHaveBeenCalled();
      expect(clients.redis.emit).not.toHaveBeenCalled();
    });

    it('sends the same code to the email and phone channels', async () => {
      brokerRepo.findOne.mockResolvedValue(undefined);
      const res: any = await service.sendCustomerUpgradeOtp({
        customerId: 'c1',
        email: 'User@Example.com',
        phoneNumber: '+256700000000',
      });

      expect(res).toMatchObject({ success: true, channel: 'email+sms' });
      expect(otpStore.generateAndStore).toHaveBeenCalledWith('email', 'user@example.com');
      expect(otpStore.store).toHaveBeenCalledWith('phone', '+256700000000', '123456');
      expect(clients.redis.emit).toHaveBeenCalledWith(
        'send_email_otp',
        expect.objectContaining({ otp: '123456', email: 'user@example.com', purpose: 'broker-upgrade' }),
      );
      expect(clients.redis.emit).toHaveBeenCalledWith(
        'send_sms_otp',
        expect.objectContaining({ otp: '123456', phoneNumber: '+256700000000', purpose: 'broker-upgrade' }),
      );
    });

    it('verifies either channel and stores the verified marker', async () => {
      (service as any).redis = {
        get: jest.fn(),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn(),
      };
      otpStore.matches.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

      const res = await service.verifyCustomerUpgradeOtp({
        customerId: 'c1',
        email: 'User@Example.com',
        phoneNumber: '+256700000000',
        otp: '123456',
      });

      expect(res).toEqual({ success: true, message: 'Verification code confirmed' });
      expect(otpStore.consume).toHaveBeenCalledWith('email', 'user@example.com');
      expect(otpStore.consume).toHaveBeenCalledWith('phone', '+256700000000');
      expect((service as any).redis.set).toHaveBeenCalledWith(
        'broker:upgrade:verified:c1',
        expect.any(String),
        'EX',
        1800,
      );
    });

    it('rejects an upgrade without a verified marker or submitted OTP', async () => {
      (service as any).redis = {
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn(),
        del: jest.fn(),
      };
      brokerRepo.findOne.mockResolvedValue(undefined);

      await expect(
        service.upgradeCustomerToBroker({
          customerId: 'c1',
          fullName: 'Customer One',
          email: 'user@example.com',
          phoneNumber: '+256700000000',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('finds a sanitized broker by customer id', async () => {
      brokerRepo.findOne.mockResolvedValue({
        id: 'b1',
        customerId: 'c1',
        brokerCode: 'BROKER1',
        email: 'user@example.com',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res: any = await service.getBrokerByCustomerId({ customerId: 'c1' });
      expect(res).toMatchObject({
        success: true,
        broker: { id: 'b1', customerId: 'c1', brokerCode: 'BROKER1' },
      });
    });
  });
});
