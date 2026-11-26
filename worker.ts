import { WebSocket } from 'ws';
import type { GameToPlatform, PlatformToGame } from '../../protocol/protocol.js';
import { BlackHoleMatch } from './game.js';
import { BLACK_HOLE_GAME } from './metadata.js';

const { MATCH_ID: matchId, PLATFORM_WS_URL: platformUrl, GAME_SECRET: secret } = process.env;
if (!matchId || !platformUrl || !secret) {
  console.error('[black-hole-worker] MATCH_ID, PLATFORM_WS_URL and GAME_SECRET are required');
  process.exit(2);
}

const socket = new WebSocket(platformUrl);
const send = (message: GameToPlatform) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};
const game = new BlackHoleMatch(send);
let registered = false;

socket.on('open', () => send({ v: 1, t: 'register', matchId, secret, game: BLACK_HOLE_GAME }));
socket.on('message', (raw) => {
  let message: PlatformToGame;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    return;
  }
  if (message.t === 'register.ack') {
    if (!message.ok) {
      console.error('[black-hole-worker] registration rejected:', message.error);
      socket.close();
      process.exitCode = 3;
      return;
    }
    registered = true;
  } else if (registered) {
    game.handle(message);
  }
});
socket.on('error', (error) => console.error('[black-hole-worker]', error.message));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => socket.close());
