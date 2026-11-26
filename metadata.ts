import { PROTOCOL_VERSION, type GameMetadata } from '../../protocol/protocol.js';

export const BLACK_HOLE_GAME: GameMetadata = {
  id: 'black-hole-table',
  name: '黑洞牌局',
  version: '0.1.0',
  protocol: PROTOCOL_VERSION,
  minPlayers: 2,
  maxPlayers: 5,
  description: '用道具和组合牌改变回合，躲过牌堆里的爆炸猫和黑洞，成为最后存活的玩家。',
  spectatorChat: false,
};
