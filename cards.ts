export const CARD_NAMES = {
  cat: '炸弹猫',
  hole: '黑洞',
  defuse: '拆除',
  oracle: '先知',
  nope: '否决',
  attack: '攻击',
  skip: '跳过',
  favor: '帮助',
  shuffle: '切洗',
  future: '预见未来',
  target: '指向攻击',
  bottom: '下翻牌',
  reverse: '反转',
} as const;

export type CardKind = keyof typeof CARD_NAMES;

export interface Card {
  id: number;
  kind: CardKind;
}

export interface DeckCard extends Card {
  faceUp?: true;
}

const TOOL_COUNTS = {
  oracle: 4, nope: 6, attack: 5, skip: 5, favor: 4, shuffle: 4,
  future: 4, target: 4, bottom: 4, reverse: 4,
} satisfies Partial<Record<CardKind, number>>;

export function shuffle<T>(cards: T[], random: () => number): void {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
}

export function deal(playerCount: number, random: () => number) {
  let cardId = 0;
  const newCard = (kind: CardKind): Card => ({ id: ++cardId, kind });
  const deck: DeckCard[] = [];
  for (const [kind, count] of Object.entries(TOOL_COUNTS)) {
    for (let i = 0; i < count; i++) deck.push(newCard(kind as CardKind));
  }
  shuffle(deck, random);
  const hands = Array.from({ length: playerCount }, () => [newCard('defuse'), ...deck.splice(0, 5)]);
  deck.push(newCard('hole'), newCard('defuse'), newCard('defuse'));
  for (let i = 1; i < playerCount; i++) deck.push(newCard('cat'));
  shuffle(deck, random);
  return { hands, deck, newCard };
}
