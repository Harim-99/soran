import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.enableCors({ origin: config.get<string[]>('corsOrigin'), credentials: false });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const doc = new DocumentBuilder()
    .setTitle('소란 밈코 API')
    .setDescription('공개 텔레그램 채널의 밈코 CA 언급 실시간 색인')
    .setVersion('0.1')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));

  const port = config.get<number>('port');
  // 공개 노출은 Cloudflare Tunnel로만 (서버 IP를 직접 드러내지 않음)
  const host = process.env.BIND_HOST ?? '127.0.0.1';
  await app.listen(port, host);
  new Logger('bootstrap').log(`http://${host}:${port}  (docs: /docs, ws: /live)`);
}

bootstrap();
