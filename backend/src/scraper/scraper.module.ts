import { Module } from '@nestjs/common';
import { ScraperService } from './scraper.service';
import { ScraperController } from './scraper.controller';
import { ChannelsModule } from '../channels/channels.module';
import { MentionsModule } from '../mentions/mentions.module';
import { EventsModule } from '../events/events.module';

@Module({
  imports: [ChannelsModule, MentionsModule, EventsModule],
  providers: [ScraperService],
  controllers: [ScraperController],
  exports: [ScraperService],
})
export class ScraperModule {}
