import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import configuration from './config/configuration';
import { DatabaseModule } from './database/database.module';
import { ChannelsModule } from './channels/channels.module';
import { TokensModule } from './tokens/tokens.module';
import { MentionsModule } from './mentions/mentions.module';
import { ScraperModule } from './scraper/scraper.module';
import { ChartsModule } from './charts/charts.module';
import { EventsModule } from './events/events.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    ScheduleModule.forRoot(),
    // 공개 노출을 염두에 둔 읽기 전용 API라 IP당 상한을 둔다
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    DatabaseModule,
    ChannelsModule,
    TokensModule,
    MentionsModule,
    ScraperModule,
    ChartsModule,
    EventsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
