/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AppModule } from './app/app.module';
import { join } from 'path';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const configService = app.get(ConfigService);
  const port = configService.get<number>('PORT') || 3006;

  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      host: `0.0.0.0`,
      url: `0.0.0.0:${port}`,
      package: 'admin.v1',
      protoPath: join(__dirname, './proto/admin.proto'),
    },
  });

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
    },
  });

  const httpPort=306;

  await app.startAllMicroservices();
  await app.listen(httpPort);
  Logger.log(
    `🚀 Admin service is running on: http://localhost:${httpPort}/${globalPrefix} (gRPC + Redis)`,
  );
}

bootstrap();
