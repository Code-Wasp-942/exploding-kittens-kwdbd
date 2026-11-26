const hints = {
  cat: '抽到时须拆除，否则出局',
  hole: '第一次抽到时正面插回，再次抽到时出局',
  defuse: '抽到爆炸猫时使用',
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

function select(label, values) {
  const node = element('select');
  node.setAttribute('aria-label', label);
  node.appendChild(element('option', label));
  node.options[0].value = '';
  for (const [value, title] of values) {
    const option = element('option', title);
    option.value = String(value);
    node.appendChild(option);
  }
  return node;
}

function playerName(view, id) {
  return view.players.find(({ userId }) => userId === id)?.name ?? '';
}

function playerOptions(view, ids) {
  return ids.map((id) => [id, playerName(view, id)]);
}

function withSelection(container, label, values, action) {
  const picker = select(label, values);
  const submit = button('确认', () => action(picker.value));
  submit.disabled = true;
  picker.addEventListener('change', () => { submit.disabled = picker.value === ''; });
  container.append(picker, submit);
}

function positions(count) {
  return Array.from({ length: count + 1 }, (_, index) => [
    index, index === 0 ? '牌库顶部' : index === count ? '牌库底部' : `从顶部数第 ${index + 1} 张`,
  ]);
}

function renderActions(container, view, onAction) {
  const { options, cardNames, you } = view;
  const controls = element('div', undefined, 'row');
  container.appendChild(controls);
  if (view.response) {
    const { title, actorId, vetoed, deadline } = view.response;
    const status = element('p', undefined, 'muted');
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      status.textContent = `${playerName(view, actorId)} ${title} · ${vetoed ? '已否决' : '待结算'} · ${seconds} 秒`;
      return seconds;
    };
    controls.appendChild(status);
    tick();
    const timer = setInterval(() => {
      if (!status.isConnected || !tick()) clearInterval(timer);
    }, 250);
    if (options.nope?.length) controls.appendChild(button('打出否决', () => onAction({ type: 'nope', cardId: options.nope[0] })));
    if (options.pass) controls.appendChild(button('放弃响应', () => onAction({ type: 'pass' })));
    return;
  }
  if (options.direction) {
    controls.append(
      button('按座位正序', () => onAction({ type: 'direction', direction: 1 })),
      button('按座位倒序', () => onAction({ type: 'direction', direction: -1 })),
    );
    return;
  }
  if (options.defuse || options.insertHole) {
    const type = options.defuse ? 'defuse' : 'insert-hole';
    withSelection(controls, options.defuse ? '选择拆除后插回位置' : '选择黑洞插回位置', positions(view.deckCount),
      (index) => onAction({ type, position: Number(index) }));
    if (options.defuse) controls.appendChild(button('放弃拆除并出局', () => onAction({ type: 'explode' })));
    return;
  }
  if (options.give) {
    const choices = you.hand.filter(({ id }) => options.give.includes(id)).map(({ id, kind }) => [id, cardNames[kind]]);
    withSelection(controls, '选择交给对方的牌', choices, (id) => onAction({ type: 'give', cardId: Number(id) }));
    return;
  }
  if (view.choice) {
    const labels = { direction: '选择方向', give: '交出一张牌', defuse: '处理爆炸猫', 'insert-hole': '插回黑洞' };
    controls.appendChild(element('p', `等待 ${playerName(view, view.choice.actorId)} ${labels[view.choice.type]}。`, 'muted'));
    return;
  }
  if (options.draw) controls.appendChild(button('摸一张牌，结束回合', () => onAction({ type: 'draw' })));
  if (options.finishAttack) controls.appendChild(button('免抽，转交攻击', () => onAction({ type: 'finish-attack' })));
  if (!options.plays) return;

  const hand = new Map(you.hand.map((card) => [card.id, card]));
  const playChoices = options.plays.map(({ cardId }) => [cardId, cardNames[hand.get(cardId).kind]]);
  if (playChoices.length) {
    const playRow = element('div', undefined, 'row');
    const picker = select('选择要打出的道具', playChoices);
    const targetControls = element('span');
    picker.addEventListener('change', () => {
      targetControls.replaceChildren();
      const cardId = Number(picker.value);
      const option = options.plays.find((play) => play.cardId === cardId);
      if (!option) return;
      const note = element('span', `${hints[hand.get(cardId).kind]}。 `, 'muted');
      targetControls.appendChild(note);
      if (option.targetIds) {
        withSelection(targetControls, '选择目标', playerOptions(view, option.targetIds),
          (id) => onAction({ type: 'play', cardId, targetId: id }));
      } else {
        targetControls.appendChild(button('出牌', () => onAction({ type: 'play', cardId })));
      }
    });
    playRow.append(picker, targetControls);
    container.appendChild(playRow);
  }
  renderCombo(container, view, onAction);
}

function renderCombo(container, view, onAction) {
  const { cardNames, discard, options, you } = view;
  if (you.hand.length < 2) return;
  const combo = element('details');
  combo.appendChild(element('summary', '组合出牌'));
  combo.appendChild(element('p', '选两张同名牌随机取牌，三张同名牌点名索牌，或五张异名牌取回一张弃牌。', 'muted'));
  const chosen = new Set();
  const cards = element('div', undefined, 'row');
  const params = element('div', undefined, 'row');
  const submit = button('打出组合', () => onAction({ type: 'combo', cardIds: [...chosen], ...selection }));
  let selection;
  let inputs = [];
  function check() {
    selection = Object.fromEntries(inputs.map(([key, picker]) => [key, key === 'discardId' ? Number(picker.value) : picker.value]));
    submit.disabled = !inputs.length || inputs.some(([, picker]) => picker.value === '');
  }
  function refresh() {
    inputs = [];
    params.replaceChildren();
    const kinds = new Set(you.hand.filter(({ id }) => chosen.has(id)).map(({ kind }) => kind));
    if ((chosen.size === 2 || chosen.size === 3) && kinds.size === 1 && options.comboTargets.length) {
      inputs.push(['targetId', select('选择目标', playerOptions(view, options.comboTargets))]);
      if (chosen.size === 3) inputs.push(['wanted', select('点名牌种', Object.entries(cardNames))]);
    } else if (chosen.size === 5 && kinds.size === 5 && discard.length) {
      inputs.push(['discardId', select('选择弃牌', discard.map(({ id, kind }) => [id, cardNames[kind]]))]);
    }
    for (const [, picker] of inputs) {
      picker.addEventListener('change', check);
      params.appendChild(picker);
    }
    check();
  }
  for (const { id, kind } of you.hand) {
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => {
      if (input.checked && chosen.size === 5) input.checked = false;
      if (input.checked) chosen.add(id);
      else chosen.delete(id);
      refresh();
    });
    label.append(input, element('span', cardNames[kind]));
    cards.appendChild(label);
  }
  refresh();
  combo.append(cards, params, submit);
  container.appendChild(combo);
}

export function render(container, { view, onAction }) {
  container.replaceChildren();
  if (view?.schema !== 'black-hole-table-v1') return;
  const root = element('section', undefined, 'stack');
  const status = element('section', undefined, 'panel');
  const heading = view.status === 'finished' ? `${playerName(view, view.winners[0])} 获胜`
    : view.turn ? `轮到 ${playerName(view, view.turn)}` : '等待玩家就绪';
  status.appendChild(element('h2', heading));
  const direction = view.direction === 1 ? '座位正序' : view.direction === -1 ? '座位倒序' : '等待先手选方向';
  const remaining = view.turn ? ` · 当前玩家还需 ${view.remaining} 回合` : '';
  status.appendChild(element('p', `${direction}${remaining} · 牌库 ${view.deckCount} 张 · 已翻面黑洞 ${view.faceUpHoles} 张`));
  if (view.attacks) {
    const recipient = view.attackTarget ? playerName(view, view.attackTarget) : '下家';
    status.appendChild(element('p', `将转交 ${view.remaining + view.attacks} 回合给 ${recipient}。`, 'muted'));
  }
  const order = element('ul');
  for (const player of view.players) {
    const marker = `${player.userId === view.turn ? ' · 当前回合' : ''}${player.userId === view.collar ? ' · 顺序项圈' : ''}`;
    order.appendChild(element('li', `${player.name} · ${player.alive ? `${player.handCount} 张手牌` : '已出局'}${marker}`));
  }
  status.appendChild(order);
  if (view.you?.alive && view.status === 'playing' && !view.collar) {
    status.appendChild(button('询问轮到谁', () => onAction({ type: 'ask-order' })));
  }
  root.appendChild(status);

  const actions = element('section', undefined, 'panel');
  if (view.you) {
    actions.appendChild(element('h2', '你的手牌'));
    const hand = element('div', undefined, 'row');
    for (const { kind } of view.you.hand) {
      const card = element('span', view.cardNames[kind], 'panel');
      card.title = hints[kind];
      hand.appendChild(card);
    }
    actions.appendChild(hand);
    if (!view.you.hand.length) actions.appendChild(element('p', '没有手牌。', 'muted'));
    if (view.you.peek.length) {
      actions.appendChild(element('p', `刚才看到的牌（从顶向下） · ${view.you.peek.map((kind) => view.cardNames[kind]).join('、')}`));
    }
  }
  if (view.status === 'playing') renderActions(actions, view, onAction);
  if (actions.childElementCount) root.appendChild(actions);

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
  container.appendChild(root);
}
