const hints = {
  cat: '抽到时须拆除，否则出局',
  hole: '第一次抽到时正面插回，再次抽到时出局',
  defuse: '抽到炸弹猫时使用',
  oracle: '私下查看牌库顶三张',
  nope: '在响应窗口阻止动作或抵消上一次否决',
  attack: '本回合免抽，把额外回合交给下家',
  skip: '免抽并结束当前的一回合',
  favor: '请指定玩家选择一张牌给你',
  shuffle: '洗混牌库',
  future: '私下查看牌库顶三张',
  target: '本回合免抽，把额外回合交给指定玩家',
  bottom: '从牌库底部抽一张，结算后结束当前回合',
  reverse: '改变方向，免抽并结束当前的一回合',
};

const drafts = new WeakMap();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, callback) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', callback);
  return node;
}

function playerName(view, id) {
  return view.players.find(({ userId }) => userId === id)?.name ?? '';
}

function playerOptions(view, ids) {
  return ids.map((id) => [id, playerName(view, id)]);
}

function showFields(container, fields, onSubmit) {
  const pickers = fields.map(([name, label, choices]) => {
    const picker = element('select');
    picker.setAttribute('aria-label', label);
    for (const [value, text] of [['', label], ...choices]) {
      const option = element('option', text);
      option.value = String(value);
      picker.appendChild(option);
    }
    return [name, picker];
  });
  const submit = button('确认', () => onSubmit(Object.fromEntries(pickers.map(([name, picker]) => [name, picker.value]))));
  submit.disabled = true;
  const inputs = pickers.map(([, picker]) => picker);
  for (const picker of inputs) {
    picker.addEventListener('change', () => { submit.disabled = inputs.some((input) => input.value === ''); });
  }
  container.replaceChildren(...inputs, submit);
  inputs[0].focus();
}

function positions(count) {
  return Array.from({ length: count + 1 }, (_, index) => [
    index, index === 0 ? '牌库顶部' : index === count ? '牌库底部' : `从顶部数第 ${index + 1} 张`,
  ]);
}

function renderResponse(container, view, onAction) {
  const { title, actorId, vetoed, deadline } = view.response;
  const status = element('p', undefined, 'muted');
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    status.textContent = `${playerName(view, actorId)} ${title} · ${vetoed ? '已否决' : '待结算'} · ${seconds} 秒`;
    return seconds;
  };
  container.appendChild(status);
  tick();
  const timer = setInterval(() => {
    if (!status.isConnected || !tick()) clearInterval(timer);
  }, 250);
  if (view.options.pass) container.appendChild(button('放弃响应', () => onAction({ type: 'pass' })));
}

function renderHand(container, view, onAction, draft) {
  const { you, options, cardNames } = view;
  const byId = new Map(you.hand.map((card) => [card.id, card]));
  const canPlay = !!options.plays;
  const selectable = new Set(
    canPlay ? byId.keys() : options.nope ?? options.give ??
      (options.defuse ? you.hand.filter(({ kind }) => kind === 'defuse').map(({ id }) => id) : []),
  );
  for (const id of draft.selected) if (!selectable.has(id)) draft.selected.delete(id);

  const hand = element('div', undefined, 'row');
  const staged = element('div', undefined, 'row');
  const controls = element('div', undefined, 'row');
  const error = element('p', undefined, 'error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const parameters = element('div', undefined, 'row');

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function renderCards(focusId) {
    hand.replaceChildren();
    staged.replaceChildren();
    for (const card of you.hand) {
      const selected = draft.selected.has(card.id);
      const name = cardNames[card.kind];
      const tile = selectable.has(card.id) ? button(name, () => {
        if (selected) draft.selected.delete(card.id);
        else draft.selected.add(card.id);
        parameters.replaceChildren();
        showError('');
        renderCards(card.id);
      }) : element('span', name, 'panel');
      tile.title = hints[card.kind];
      if (tile.tagName === 'BUTTON') {
        tile.className = selected ? '' : 'secondary';
        tile.setAttribute('aria-label', selected ? `收回${name}` : `选中${name}`);
        tile.setAttribute('aria-pressed', String(selected));
      }
      (selected ? staged : hand).appendChild(tile);
      if (card.id === focusId) tile.focus();
    }
    if (!hand.childElementCount) hand.appendChild(element('span', '没有未选中的手牌', 'muted'));
    if (!staged.childElementCount) staged.appendChild(element('span', selectable.size ? '点击上方手牌选中' : '暂无待发牌', 'muted'));
  }

  function clearSelection() {
    draft.selected.clear();
    parameters.replaceChildren();
    showError('');
    renderCards();
  }

  function submit(action) {
    clearSelection();
    onAction(action);
  }

  function selectedOne() {
    parameters.replaceChildren();
    showError('');
    if (draft.selected.size === 1) return draft.selected.values().next().value;
    showError('请在待发牌中选一张牌。');
  }

  function useSkill() {
    const cardId = selectedOne();
    if (cardId === undefined) return;
    if (options.nope?.includes(cardId)) return submit({ type: 'nope', cardId });
    if (options.defuse) {
      return showFields(parameters, [['position', '选择拆除后插回位置', positions(view.deckCount)]],
        ({ position }) => submit({ type: 'defuse', position: Number(position) }));
    }
    const play = options.plays?.find((choice) => choice.cardId === cardId);
    if (!play) return showError(`${cardNames[byId.get(cardId).kind]}当前不能作为技能打出。`);
    if (!play.targetIds) return submit({ type: 'play', cardId });
    showFields(parameters, [['targetId', '选择技能目标', playerOptions(view, play.targetIds)]],
      ({ targetId }) => submit({ type: 'play', cardId, targetId }));
  }

  function requestCards() {
    parameters.replaceChildren();
    showError('');
    const cardIds = [...draft.selected];
    const count = cardIds.length;
    const kinds = new Set(cardIds.map((cardId) => byId.get(cardId).kind));
    const same = (count === 2 || count === 3) && kinds.size === 1;
    if (same && options.comboTargets.length) {
      const fields = [['targetId', '选择索牌目标', playerOptions(view, options.comboTargets)]];
      if (count === 3) fields.push(['wanted', '选择点名牌种', Object.entries(cardNames)]);
      return showFields(parameters, fields, (chosen) => submit({ type: 'combo', cardIds, ...chosen }));
    }
    const distinct = count === 5 && kinds.size === 5;
    if (distinct && view.discard.length) {
      const choices = view.discard.map(({ id, kind }) => [id, cardNames[kind]]);
      return showFields(parameters, [['discardId', '选择一张弃牌', choices]],
        ({ discardId }) => submit({ type: 'combo', cardIds, discardId: Number(discardId) }));
    }
    clearSelection();
    showError(same ? '没有可索牌的玩家。' : distinct ? '弃牌堆里没有可取回的牌。'
      : '索牌需要两张或三张同名牌，或五张异名牌。');
  }

  const skill = button('卡牌技能', useSkill);
  skill.disabled = !canPlay && !options.defuse && !options.nope?.length;
  const combo = button('索牌', requestCards);
  combo.disabled = !canPlay;
  const draw = button(options.finishAttack ? '免摸转交回合' : '摸牌结束回合',
    () => submit({ type: options.finishAttack ? 'finish-attack' : 'draw' }));
  draw.disabled = !options.draw && !options.finishAttack;
  controls.append(skill, combo, draw);

  container.append(element('h2', '手牌'), hand, element('h2', '待发牌'), staged, controls, error, parameters);
  renderCards();
  if (you.peek.length) {
    container.appendChild(element('p', `刚才看到的牌（从顶向下） · ${you.peek.map((kind) => cardNames[kind]).join('、')}`));
  }

  const special = element('div', undefined, 'row');
  if (options.defuse) {
    special.append(element('p', '抽到了炸弹猫。选择拆除牌，再点「卡牌技能」。'),
      button('放弃拆除并出局', () => submit({ type: 'explode' })));
  } else if (options.insertHole) {
    showFields(parameters, [['position', '选择黑洞插回位置', positions(view.deckCount)]],
      ({ position }) => submit({ type: 'insert-hole', position: Number(position) }));
  } else if (options.give) {
    special.append(element('p', '选一张手牌交给对方。'), button('交出所选牌', () => {
      const cardId = selectedOne();
      if (cardId !== undefined) submit({ type: 'give', cardId });
    }));
  }
  if (special.childElementCount) container.appendChild(special);
}

function renderStatus(view, onAction) {
  const status = element('section', undefined, 'panel');
  if (view.status === 'finished') status.appendChild(element('h2', `${playerName(view, view.winners[0])} 获胜`));
  else if (view.status === 'waiting') status.appendChild(element('h2', '等待玩家就绪'));

  const direction = view.direction === 1 ? '正序' : view.direction === -1 ? '反序' : '';
  const summary = [`牌库 ${view.deckCount} 张`, `已翻面黑洞 ${view.faceUpHoles} 张`];
  if (direction) summary.unshift(direction);
  status.appendChild(element('p', summary.join(' · ')));
  if (view.response) renderResponse(status, view, onAction);
  else if (view.options.plays) status.appendChild(element('p', view.remaining > 1 ? `轮到你，还需 ${view.remaining} 回合。` : '轮到你。'));
  else if (view.choice && !view.options.defuse && !view.options.give && !view.options.insertHole) {
    const labels = { give: '选择要交出的牌', defuse: '处理炸弹猫', 'insert-hole': '插回黑洞' };
    status.appendChild(element('p', `等待玩家${labels[view.choice.type]}。`, 'muted'));
  }
  if (view.attacks) {
    const recipient = view.attackTarget ? playerName(view, view.attackTarget) : '下家';
    status.appendChild(element('p', `将转交 ${view.remaining + view.attacks} 回合给 ${recipient}。`, 'muted'));
  }
  const order = element('ul');
  for (const player of view.players) {
    const collar = player.userId === view.collar ? ' · 顺序项圈' : '';
    order.appendChild(element('li', `${player.name} · ${player.alive ? `${player.handCount} 张手牌` : '已出局'}${collar}`));
  }
  status.appendChild(order);
  if (view.you?.alive && view.status === 'playing' && !view.collar) {
    status.appendChild(button('询问轮到谁', () => onAction({ type: 'ask-order' })));
  }
  return status;
}

export function render(container, { view, onAction }) {
  container.replaceChildren();
  if (view?.schema !== 'exploding-kittens-v1') return;
  const root = element('section', undefined, 'stack');
  container.appendChild(root);
  if (view.you) {
    const mode = view.response ? 'response' : view.choice?.type ?? 'turn';
    let draft = drafts.get(container);
    if (draft?.matchId !== view.matchId || draft?.mode !== mode || draft?.userId !== view.you.userId) {
      draft = { matchId: view.matchId, mode, userId: view.you.userId, selected: new Set() };
      drafts.set(container, draft);
    }
    const hand = element('section', undefined, 'panel');
    root.appendChild(hand);
    renderHand(hand, view, onAction, draft);
  }
  root.appendChild(renderStatus(view, onAction));

  const history = element('section', undefined, 'panel');
  const discard = element('details');
  discard.appendChild(element('summary', `弃牌堆 · ${view.discard.length} 张`));
  discard.appendChild(element('p', view.discard.map(({ kind }) => view.cardNames[kind]).join('、') || '暂无弃牌。'));
  history.appendChild(discard);
  const recent = element('details');
  recent.open = true;
  recent.appendChild(element('summary', '牌局记录'));
  const log = element('ol');
  for (const event of view.log) log.appendChild(element('li', event));
  recent.appendChild(log);
  history.appendChild(recent);
  root.appendChild(history);
}
