import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ChartsService } from './charts.service';
import { MentionsService } from '../mentions/mentions.service';
import { TokensService } from '../tokens/tokens.service';

@ApiTags('charts')
@Controller('charts')
export class ChartsController {
  constructor(
    private readonly charts: ChartsService,
    private readonly mentions: MentionsService,
    private readonly tokens: TokensService,
  ) {}

  @Get(':chain/:address')
  @ApiOperation({ summary: '캔들 + 채널별 최초 언급 핑 (밈코 탭 메인 응답)' })
  async chart(
    @Param('chain') chain: string,
    @Param('address') address: string,
    @Query('tf') tf = '5m',
    @Query('limit') limit = '500',
  ) {
    const pings = this.mentions.pings(chain, address);
    // 최초 언급의 한 시간 전부터 보여줘야 "외치기 직전"이 화면에 남는다
    const earliest = pings.length ? Math.floor(Date.parse(pings[0].ts) / 1000) - 3600 : undefined;
    const chart = await this.charts.candles(chain, address, tf, parseInt(limit, 10), earliest);
    return {
      token: this.tokens.meta(chain, address),
      ...chart,
      pings: this.charts.snapPings(pings, tf),
    };
  }
}
