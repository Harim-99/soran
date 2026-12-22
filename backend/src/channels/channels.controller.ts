import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ChannelsService, Tier } from './channels.service';

@ApiTags('channels')
@Controller('channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  @Get()
  @ApiOperation({ summary: '감시 중인 공개 채널 목록' })
  list(@Query('enabled') enabled?: string) {
    return this.channels.list(enabled === '1');
  }

  @Get('stale')
  @ApiOperation({ summary: '프리뷰가 멈춘 채널 (조용한 채널과 구분)' })
  stale(@Query('days') days = '7') {
    return this.channels.stale(parseInt(days, 10));
  }

  @Post()
  @ApiOperation({ summary: '채널 추가 (공개 방송 채널의 username)' })
  async add(@Body() body: { username: string; tier?: Tier }) {
    const c = this.channels.upsert({ username: body.username, tier: body.tier ?? 'unknown' });
    await this.channels.hydrate(body.username);
    return this.channels.get(c.username);
  }

  @Patch(':username')
  @ApiOperation({ summary: '티어 변경·on/off' })
  patch(@Param('username') username: string, @Body() body: { tier?: Tier; enabled?: boolean }) {
    if (body.tier) this.channels.upsert({ username, tier: body.tier });
    if (body.enabled !== undefined) this.channels.setEnabled(username, body.enabled);
    return this.channels.get(username);
  }
}
