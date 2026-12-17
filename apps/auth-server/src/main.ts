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
  app.enableCors({
    origin: configService.get<string>('FRONTEND_URL') || 'http://localhost:3000',
    credentials: true,
  });
  const configuredPort = Number(configService.get<number>('PORT')) || 3002;
  const grpcPort = Number(configService.get<number>('GRPC_PORT')) || 3002;
  // HTTP and gRPC cannot share the same port, so move the HTTP listener when
  // PORT collides with the gRPC port (which defaults to 3002).
  const port = configuredPort === grpcPort ? configuredPort + 10 : configuredPort;

  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      host: `0.0.0.0`,
      url: `0.0.0.0:${grpcPort}`,
      package: 'auth.v1',
      protoPath: join(__dirname, './proto/auth.proto'),
    },
  });

  await app.startAllMicroservices();
  await app.listen(port);
  Logger.log(
    `🚀 Auth service is running on: http://localhost:${port}/${globalPrefix} (gRPC on ${grpcPort})`,
  );
}

bootstrap();
