import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ScraperService } from './scraper.service';
import { MentionsService } from '../mentions/mentions.service';

@ApiTags('scraper')
@Controller('scraper')
export class ScraperController {
  constructor(
    private readonly scraper: ScraperService,
    private readonly mentions: MentionsService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: '폴링 상태와 마지막 순회 결과' })
  status() {
    return this.scraper.status();
  }

  @Post('sweep')
  @ApiOperation({ summary: '전 채널 즉시 1회 순회' })
  sweep() {
    return this.scraper.sweep();
  }

  @Post('backfill/:username')
  @ApiOperation({ summary: '채널 과거 백필 (페이지당 20건)' })
  backfill(@Param('username') username: string, @Query('pages') pages = '20') {
    return this.scraper.backfill(username, parseInt(pages, 10));
  }

  @Post('reindex')
  @ApiOperation({ summary: '색인 안 된 메시지 재처리' })
  reindex(@Query('limit') limit = '500') {
    return this.mentions.indexPending(parseInt(limit, 10));
  }
}
