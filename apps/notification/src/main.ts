/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AppModule } from './app/app.module';
import * as express from 'express';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const configService = app.get(ConfigService);
  const port = configService.get<number>('PORT') || 3001;

  app.use('/api/webhooks/inbound', express.raw({ type: '*/*' }));
  app.use('/api/webhooks/ugatext', express.raw({ type: 'application/json' }));

  // Redis transport: receives OTP delivery events emitted by other services.
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.REDIS,
    options: {
      host: configService.get<string>('REDIS_HOST') || 'localhost',
      port: Number(configService.get<string>('REDIS_PORT') || '6379'),
      password: configService.get<string>('REDIS_PASSWORD') || undefined,
      // Must match the publisher side: ClientsModule and the raw ioredis
      // clients use REDIS_DB, so omitting it here silently puts the
      // listener on a different keyspace and nothing is ever received.
      db: Number(configService.get<string>('REDIS_DB') || process.env.REDIS_DB || 0),
      retryStrategy: (times: number) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
    },
  });

  await app.startAllMicroservices();
  await app.listen(port);
  Logger.log(
    `🚀 Notification service is running on: http://localhost:${port}/${globalPrefix} (listening for OTP events over Redis)`,
  );
}

bootstrap();
