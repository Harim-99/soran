import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { MentionsService } from './mentions.service';

@ApiTags('mentions')
@Controller()
export class MentionsController {
  constructor(private readonly mentions: MentionsService) {}

  @Get('stats')
  @ApiOperation({ summary: '색인 현황' })
  stats() {
    return this.mentions.stats();
  }

  @Get('mentions/first')
  @ApiOperation({ summary: '토큰별·채널별 최초 언급 (밈코 탭 목록)' })
  first(
    @Query('chain') chain?: string,
    @Query('channel') channel?: string,
    @Query('hours') hours?: string,
    @Query('limit') limit?: string,
  ) {
    return this.mentions.firstMentions({
      chain,
      channel,
      hours: hours ? parseInt(hours, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get('mentions/recent')
  @ApiOperation({ summary: '최근 언급 피드' })
  recent(@Query('limit') limit = '50') {
    return this.mentions.recent(parseInt(limit, 10));
  }

  @Get('tokens/:chain/:address/pings')
  @ApiOperation({ summary: '토큰 하나의 채널별 최초 언급 (차트 위 핑)' })
  pings(@Param('chain') chain: string, @Param('address') address: string) {
    return this.mentions.pings(chain, address);
  }

  @Get('leaderboard')
  @ApiOperation({ summary: '채널 선행성 리더보드. 뉴스봇을 기준선으로 둔다' })
  leaderboard(@Query('hours') hours = '168') {
    return this.mentions.leaderboard(parseInt(hours, 10));
  }
}
