import { Module } from '@nestjs/common';
import { ChartsService } from './charts.service';
import { ChartsController } from './charts.controller';
import { TokensModule } from '../tokens/tokens.module';
import { MentionsModule } from '../mentions/mentions.module';

@Module({
  imports: [TokensModule, MentionsModule],
  providers: [ChartsService],
  controllers: [ChartsController],
  exports: [ChartsService],
})
export class ChartsModule {}
