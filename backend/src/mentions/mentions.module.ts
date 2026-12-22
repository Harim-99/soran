import { Module } from '@nestjs/common';
import { MentionsService } from './mentions.service';
import { MentionsController } from './mentions.controller';
import { TokensModule } from '../tokens/tokens.module';

@Module({
  imports: [TokensModule],
  providers: [MentionsService],
  controllers: [MentionsController],
  exports: [MentionsService],
})
export class MentionsModule {}
