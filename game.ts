import { z } from 'zod';
import type { GameToPlatform, PlatformToGame, Seat } from '../../protocol/protocol.js';
import { CARD_NAMES, deal, shuffle, type Card, type CardKind, type DeckCard } from './cards.js';
import { BLACK_HOLE_GAME } from './metadata.js';

const id = z.number().int().positive();
const targetId = z.string().min(1);
const cardKind = z.custom<CardKind>((value) => typeof value === 'string' && Object.hasOwn(CARD_NAMES, value));
const position = z.number().int().nonnegative();
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('direction'), direction: z.union([z.literal(1), z.literal(-1)]) }),
  z.object({ type: z.literal('draw') }),
  z.object({ type: z.literal('finish-attack') }),
  z.object({ type: z.literal('play'), cardId: id, targetId: targetId.optional() }),
  z.object({
    type: z.literal('combo'), cardIds: z.array(id).max(5), targetId: targetId.optional(),
    wanted: cardKind.optional(), discardId: id.optional(),
  }),
  z.object({ type: z.literal('give'), cardId: id }),
  z.object({ type: z.literal('insert-hole'), position }),
  z.object({ type: z.literal('defuse'), position }),
  z.object({ type: z.literal('explode') }),
  z.object({ type: z.literal('nope'), cardId: id }),
  z.object({ type: z.literal('pass') }),
  z.object({ type: z.literal('ask-order') }),
]);

type Action = z.infer<typeof actionSchema>;
type Proposal = Extract<Action, { type: 'direction' | 'draw' | 'finish-attack' | 'play' | 'combo' | 'give' | 'insert-hole' }>;
type Choice =
  | { type: 'direction' }
  | { type: 'give'; giver: string; receiver: string }
  | { type: 'insert-hole' | 'defuse'; card: Card };

interface Player extends Seat {
  hand: Card[];
  alive: boolean;
  peek: CardKind[];
}

interface Response {
  title: string;
  actorId: string;
  apply: () => void;
  vetoed: boolean;
  passed: Set<string>;
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface Match {
  id: string;
  seq: number;
  status: 'waiting' | 'playing' | 'finished';
  players: Player[];
  deck: DeckCard[];
  discard: Card[];
  newCard: (kind: CardKind) => Card;
  ready: Set<string>;
  turn: number;
  direction: 1 | -1;
  remaining: number;
  attacks: number;
  attackTarget: string | null;
  choice?: Choice;
  response?: Response;
  collar: string | null;
  log: string[];
  winners: string[];
}

interface PlayOption {
  cardId: number;
  targetIds?: string[];
}

function take(player: Player, cardId: number): Card {
  return player.hand.splice(player.hand.findIndex((card) => card.id === cardId), 1)[0]!;
}

export class BlackHoleMatch {
  private match?: Match;

  constructor(
    private readonly send: (message: GameToPlatform) => void,
    private readonly random: () => number = Math.random,
    private readonly responseMs = 6000,
  ) {}

  handle(message: PlatformToGame): void {
    if (message.t === 'match.create') {
      if (!this.match && message.gameId === BLACK_HOLE_GAME.id) this.create(message.matchId, message.seats);
      return;
    }
    const match = this.match;
    if (message.t === 'register.ack' || !match || message.matchId !== match.id) return;
    if (message.t === 'match.abort') {
      clearTimeout(match.response?.timer);
      this.match = undefined;
      return;
    }
    const player = match.players.find(({ userId }) => userId === message.playerId);
    if (!player) return;
    switch (message.t) {
      case 'player.ready':
        if (match.status !== 'waiting') break;
        match.ready.add(player.userId);
        if (match.ready.size === match.players.length) {
          match.status = 'playing';
          match.choice = { type: 'direction' };
          this.send({ v: 1, t: 'match.started', matchId: match.id });
          this.update(match);
        }
        break;
      case 'player.connection':
        if (message.connected) this.sendView(match, player);
        break;
      case 'action':
        if (message.seq !== match.seq) {
          this.error(match, player, 'E_STALE', '牌桌已更新，请重试。');
          break;
        }
        this.action(match, player, message.action);
        break;
    }
  }

  private create(id: string, seats: Seat[]): void {
    if (seats.length < BLACK_HOLE_GAME.minPlayers || seats.length > BLACK_HOLE_GAME.maxPlayers ||
        new Set(seats.map(({ userId }) => userId)).size !== seats.length) {
      this.send({ v: 1, t: 'error', matchId: id, code: 'E_PLAYERS', message: '需要 2–5 位玩家。' });
      return;
    }
    const { hands, deck, newCard } = deal(seats.length, this.random);
    const players = [...seats].sort((a, b) => a.seat - b.seat).map((seat, index) => ({
      ...seat, hand: hands[index]!, alive: true, peek: [],
    }));
    this.match = {
      id, seq: 0, status: 'waiting', players, deck, newCard, discard: [], ready: new Set(),
      turn: 0, direction: 1, remaining: 1, attacks: 0, attackTarget: null, collar: null, log: [], winners: [],
    };
    this.update(this.match);
  }

  private action(match: Match, player: Player, input: unknown): void {
    if (match.status !== 'playing' || !player.alive) return;
    const parsed = actionSchema.safeParse(input);
    if (!parsed.success) return this.error(match, player, 'E_ACTION', '无法识别这个动作。');
    const action = parsed.data;
    const current = match.players[match.turn]!;
    const playedOutOfTurn = player !== current && (action.type === 'play' || action.type === 'combo');
    if (action.type === 'ask-order' || playedOutOfTurn) {
      if (!match.collar) {
        match.collar = player.userId;
        this.log(match, `${player.name} 戴上了指示顺序的项圈。`);
        this.update(match, false);
      }
      if (action.type !== 'ask-order') this.error(match, player, 'E_TURN', '还没轮到你出牌。');
      return;
    }

    if (match.response) {
      return this.respond(match, player, match.response, action);
    }
    const choice = match.choice;
    if (choice?.type === 'give' && player.userId === choice.giver && action.type === 'give') {
      const card = player.hand.find(({ id: cardId }) => cardId === action.cardId);
      if (card) {
        const receiver = match.players.find(({ userId }) => userId === choice.receiver)!;
        return this.propose(match, player, '交出一张手牌', () => {
          if (player.hand.includes(card)) {
            receiver.hand.push(take(player, card.id));
            match.choice = undefined;
            this.log(match, `${player.name} 给了 ${receiver.name} 一张牌。`);
          } else if (!player.hand.length) {
            match.choice = undefined;
            this.log(match, `${player.name} 没有可交出的牌。`);
          }
        });
      }
    } else if (player === current) {
      if (choice?.type === 'defuse') {
        if (action.type === 'explode') {
          match.choice = undefined;
          this.eliminate(match, player, choice.card);
          return this.update(match);
        }
        const defuse = player.hand.find(({ kind }) => kind === 'defuse');
        if (action.type === 'defuse' && defuse && action.position <= match.deck.length) {
          match.discard.push(take(player, defuse.id));
          match.deck.splice(action.position, 0, choice.card);
          match.choice = undefined;
          this.log(match, `${player.name} 拆除了爆炸猫。`);
          this.finishTurn(match);
          return this.update(match);
        }
      } else if (choice?.type === 'insert-hole' && action.type === 'insert-hole' && action.position <= match.deck.length) {
        return this.propose(match, player, '插回黑洞', () => {
          match.deck.splice(action.position, 0, { ...choice.card, faceUp: true });
          match.choice = undefined;
          this.log(match, `${player.name} 把黑洞正面插回牌库。`);
          this.finishTurn(match);
        });
      } else if (choice?.type === 'direction' && action.type === 'direction') {
        const direction = action.direction === 1 ? '正序' : '倒序';
        return this.propose(match, player, `选择座位${direction}`, () => {
          match.direction = action.direction;
          match.choice = undefined;
          this.log(match, `游戏按座位${direction}进行。`);
        });
      } else if (!choice && this.takeTurn(match, player, action)) {
        return;
      }
    }
    this.error(match, player, 'E_ACTION', '当前无法执行这个动作。');
  }

  private takeTurn(match: Match, player: Player, action: Action): boolean {
    if (action.type === 'draw' && match.attacks === 0) {
      this.propose(match, player, '从牌库顶部摸牌', () => this.draw(match, player, false));
      return true;
    }
    if (action.type === 'finish-attack' && match.attacks > 0) {
      this.propose(match, player, '结束回合并转交攻击', () => this.finishTurn(match));
      return true;
    }
    if (action.type === 'play') return this.play(match, player, action);
    if (action.type === 'combo') return this.combo(match, player, action);
    return false;
  }

  private playOptions(match: Match, player: Player): PlayOption[] {
    const others = match.players.filter((seat) => seat.alive && seat !== player);
    return player.hand.flatMap((card): PlayOption[] => {
      switch (card.kind) {
        case 'cat': case 'hole': case 'defuse': case 'nope':
          return [];
        case 'target':
          return [{ cardId: card.id, targetIds: match.players.filter(({ alive }) => alive).map(({ userId }) => userId) }];
        case 'favor': {
          const targetIds = others.filter(({ hand }) => hand.length > 0).map(({ userId }) => userId);
          return targetIds.length ? [{ cardId: card.id, targetIds }] : [];
        }
        default:
          return [{ cardId: card.id }];
      }
    });
  }

  private play(match: Match, player: Player, action: Extract<Proposal, { type: 'play' }>): boolean {
    const option = this.playOptions(match, player).find(({ cardId }) => cardId === action.cardId);
    if (!option || (option.targetIds ? !action.targetId || !option.targetIds.includes(action.targetId) : action.targetId !== undefined)) return false;
    const card = take(player, action.cardId);
    const target = match.players.find(({ userId }) => userId === action.targetId);
    const title = `打出「${CARD_NAMES[card.kind]}」${target ? `，目标是 ${target.name}` : ''}`;
    match.discard.push(card);
    this.propose(match, player, title, () => {
      switch (card.kind) {
        case 'oracle': case 'future':
          player.peek = match.deck.slice(0, 3).map(({ kind }) => kind);
          break;
        case 'shuffle':
          shuffle(match.deck, this.random);
          break;
        case 'attack': case 'target':
          match.attacks++;
          match.attackTarget = action.targetId ?? null;
          break;
        case 'favor': {
          const giver = target!;
          if (giver.hand.length) match.choice = { type: 'give', giver: giver.userId, receiver: player.userId };
          else this.log(match, `${giver.name} 没有可交出的牌。`);
          break;
        }
        case 'skip':
          this.finishTurn(match);
          break;
        case 'bottom':
          this.draw(match, player, true);
          break;
        case 'reverse':
          match.direction = match.direction === 1 ? -1 : 1;
          this.finishTurn(match);
          break;
      }
    });
    return true;
  }

  private combo(match: Match, player: Player, action: Extract<Proposal, { type: 'combo' }>): boolean {
    const count = action.cardIds.length;
    if (new Set(action.cardIds).size !== count) return false;
    const cards = action.cardIds.map((cardId) => player.hand.find((card) => card.id === cardId));
    if (cards.some((card) => !card)) return false;
    const kinds = new Set(cards.map((card) => card!.kind));

    let apply: () => void;
    let title: string;
    if ((count === 2 || count === 3) && kinds.size === 1) {
      const target = match.players.find((seat) => seat.userId === action.targetId && seat !== player && seat.alive);
      if (!target?.hand.length || (count === 3 && !action.wanted)) return false;
      title = count === 2 ? `打出两张同名牌，目标是 ${target.name}`
        : `打出三张同名牌，向 ${target.name} 索要「${CARD_NAMES[action.wanted!]}」`;
      apply = () => {
        const card = count === 2 ? target.hand[Math.floor(this.random() * target.hand.length)]
          : target.hand.find(({ kind }) => kind === action.wanted);
        if (card) player.hand.push(take(target, card.id));
        this.log(match, card ? `${player.name} 从 ${target.name} 得到一张牌。` : `${target.name} 没有被点名的牌。`);
      };
    } else if (count === 5 && kinds.size === 5) {
      const card = match.discard.find(({ id: cardId }) => cardId === action.discardId);
      if (!card) return false;
      title = `打出五张异名牌，选择拿回「${CARD_NAMES[card.kind]}」`;
      apply = () => {
        const index = match.discard.indexOf(card);
        player.hand.push(match.discard.splice(index, 1)[0]!);
        this.log(match, `${player.name} 从弃牌堆拿回一张牌。`);
      };
    } else {
      return false;
    }
    match.discard.push(...action.cardIds.map((cardId) => take(player, cardId)));
    this.propose(match, player, title, apply);
    return true;
  }

  private propose(match: Match, player: Player, title: string, apply: () => void): void {
    const response: Response = {
      actorId: player.userId, title, apply, vetoed: false, passed: new Set(), deadline: 0,
    };
    match.response = response;
    this.log(match, `${player.name} ${title}。`);
    this.startResponseTimer(match, response);
    this.update(match);
  }

  private respond(match: Match, player: Player, response: Response, action: Action): void {
    if (action.type === 'pass') {
      if (response.passed.has(player.userId)) return;
      response.passed.add(player.userId);
      if (match.players.every((seat) => !seat.alive || response.passed.has(seat.userId))) {
        this.resolve(match, response);
      } else {
        this.sendView(match, player);
      }
      return;
    }
    if (action.type === 'nope' && player.hand.some(({ id: cardId, kind }) => cardId === action.cardId && kind === 'nope')) {
      match.discard.push(take(player, action.cardId));
      response.vetoed = !response.vetoed;
      response.passed.clear();
      this.log(match, `${player.name} 打出「否决」，行动${response.vetoed ? '被阻止' : '恢复'}。`);
      this.startResponseTimer(match, response);
      this.update(match);
      return;
    }
    this.error(match, player, 'E_RESPONSE', '请先处理当前的否决窗口。');
  }

  private startResponseTimer(match: Match, response: Response): void {
    clearTimeout(response.timer);
    response.deadline = Date.now() + this.responseMs;
    response.timer = setTimeout(() => this.resolve(match, response), this.responseMs);
    response.timer.unref();
  }

  private resolve(match: Match, response: Response): void {
    if (match.response !== response || this.match !== match) return;
    clearTimeout(response.timer);
    match.response = undefined;
    if (!response.vetoed) response.apply();
    else {
      this.log(match, '行动被否决。');
      const choice = match.choice;
      if (choice?.type === 'give') {
        const giver = match.players.find(({ userId }) => userId === choice.giver);
        if (!giver?.hand.length) match.choice = undefined;
      }
    }
    this.update(match);
  }

  private draw(match: Match, player: Player, bottom: boolean): void {
    const card: DeckCard = (bottom ? match.deck.pop() : match.deck.shift()) ?? match.newCard('cat');
    if (card.kind === 'cat') {
      this.log(match, `${player.name} 抽到了爆炸猫。`);
      if (player.hand.some(({ kind }) => kind === 'defuse')) match.choice = { type: 'defuse', card };
      else this.eliminate(match, player, card);
    } else if (card.kind === 'hole') {
      if (card.faceUp) this.eliminate(match, player, card);
      else {
        this.log(match, `${player.name} 公开了一张黑洞。`);
        match.choice = { type: 'insert-hole', card };
      }
    } else {
      player.hand.push(card);
      this.finishTurn(match);
    }
  }

  private eliminate(match: Match, player: Player, card: Card): void {
    match.discard.push(...player.hand, { id: card.id, kind: card.kind });
    player.hand = [];
    player.alive = false;
    this.log(match, `${player.name} 因「${CARD_NAMES[card.kind]}」出局。`);
    const survivors = match.players.filter(({ alive }) => alive);
    if (survivors.length === 1) {
      match.status = 'finished';
      match.winners = [survivors[0]!.userId];
    } else {
      if (!match.attacks) match.remaining = 1;
      this.finishTurn(match);
    }
  }

  private finishTurn(match: Match): void {
    match.players[match.turn]!.peek = [];
    if (!match.attacks && match.remaining > 1) {
      match.remaining--;
      return;
    }
    const target = match.players.findIndex(({ userId, alive }) => alive && userId === match.attackTarget);
    if (match.attacks && target >= 0) match.turn = target;
    else {
      do {
        match.turn = (match.turn + match.direction + match.players.length) % match.players.length;
      } while (!match.players[match.turn]!.alive);
    }
    match.remaining = match.attacks ? match.remaining + match.attacks : 1;
    match.attacks = 0;
    match.attackTarget = null;
  }

  private log(match: Match, text: string): void {
    match.log.push(text);
    if (match.log.length > 30) match.log.shift();
  }

  private error(match: Match, player: Player, code: string, message: string): void {
    this.send({ v: 1, t: 'error', matchId: match.id, playerId: player.userId, code, message });
  }

  private update(match: Match, advance = true): void {
    if (advance) match.seq++;
    for (const player of match.players) this.sendView(match, player);
    this.sendView(match, null);
    if (match.status === 'finished') {
      this.send({ v: 1, t: 'result', matchId: match.id, result: { winners: match.winners, reason: 'last-player' } });
    }
  }

  private options(match: Match, player: Player | null) {
    if (match.status !== 'playing' || !player?.alive) return {};
    if (match.response) {
      return {
        pass: !match.response.passed.has(player.userId),
        nope: player.hand.filter(({ kind }) => kind === 'nope').map(({ id: cardId }) => cardId),
      };
    }
    if (match.choice?.type === 'give') {
      return match.choice.giver === player.userId ? { give: player.hand.map(({ id: cardId }) => cardId) } : {};
    }
    if (match.players[match.turn] !== player) return {};
    switch (match.choice?.type) {
      case 'direction': return { direction: true };
      case 'defuse': return { defuse: true };
      case 'insert-hole': return { insertHole: true };
      default:
        return {
          draw: match.attacks === 0,
          finishAttack: match.attacks > 0,
          plays: this.playOptions(match, player),
          comboTargets: match.players.filter((seat) => seat !== player && seat.alive && seat.hand.length > 0)
            .map(({ userId }) => userId),
        };
    }
  }

  private sendView(match: Match, player: Player | null): void {
    const current = match.players[match.turn]!;
    const { choice, response } = match;
    const view = {
      schema: 'black-hole-table-v1',
      cardNames: CARD_NAMES,
      status: match.status,
      turn: match.status === 'playing' ? current.userId : null,
      direction: match.status === 'waiting' || choice?.type === 'direction' ? null : match.direction,
      remaining: match.remaining,
      attacks: match.attacks,
      attackTarget: match.attackTarget,
      choice: choice && { type: choice.type, actorId: choice.type === 'give' ? choice.giver : current.userId },
      response: response && {
        title: response.title, actorId: response.actorId, vetoed: response.vetoed, deadline: response.deadline,
      },
      collar: match.collar,
      players: match.players.map(({ userId, name, seat, alive, hand }) => ({ userId, name, seat, alive, handCount: hand.length })),
      you: player ? { userId: player.userId, alive: player.alive, hand: [...player.hand], peek: [...player.peek] } : null,
      deckCount: match.deck.length,
      faceUpHoles: match.deck.filter((card) => card.faceUp).length,
      discard: [...match.discard],
      log: [...match.log],
      winners: [...match.winners],
      options: this.options(match, player),
    };
    this.send({ v: 1, t: 'view', matchId: match.id, to: player ? `player:${player.userId}` : 'spectator', seq: match.seq, view });
  }
}
