import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import type { NewMention } from '../mentions/mentions.service';

/** 새 언급이 잡히면 곧바로 밀어준다. 밈코 탭이 새로고침 없이 핑을 추가할 수 있게. */
@WebSocketGateway({ cors: { origin: true }, namespace: '/live' })
export class EventsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly log = new Logger(EventsGateway.name);
  @WebSocketServer() server: Server;
  private clients = 0;

  handleConnection(_: Socket) {
    this.clients++;
  }
  handleDisconnect(_: Socket) {
    this.clients--;
  }

  emitMention(m: NewMention) {
    this.server?.emit('mention', m);
  }

  emitSweep(s: any) {
    this.server?.emit('sweep', s);
  }

  get connected() {
    return this.clients;
  }
}
