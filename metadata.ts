import { PROTOCOL_VERSION, type GameMetadata } from '../../protocol/protocol.js';

export const EXPLODING_KITTENS_GAME: GameMetadata = {
  id: 'exploding-kittens',
  name: '炸弹猫',
  version: '0.1.0',
  protocol: PROTOCOL_VERSION,
  minPlayers: 2,
  maxPlayers: 5,
  description: '用道具和组合牌改变回合，躲过牌堆里的炸弹猫和黑洞，成为最后存活的玩家。',
  spectatorChat: false,
};
