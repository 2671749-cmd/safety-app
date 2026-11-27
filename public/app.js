const main = document.querySelector('#main');
const params = new URLSearchParams(location.search);
const labels = ['전혀 그렇지 않다', '그렇지 않다', '보통이다', '그렇다', '매우 그렇다', '경험 없음·판단 어려움'];
let session = sessionStorage.getItem('safety-admin') || '';

function node(tag, content, cls) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (cls) element.className = cls;
  return element;
}
function link(label, href) {
  const element = node('a', label);
  element.href = href;
  return element;
}
function button(label, fn, cls) {
  const element = node('button', label, cls);
  element.type = 'button';
  element.onclick = fn;
  return element;
}
function notice() {
  const element = node('p', '', 'notice');
  element.setAttribute('role', 'status');
  return element;
}
async function api(path, data) {
  const headers = {};
  if (session && params.has('admin')) headers.Authorization = 'Bearer ' + session;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message), {status: response.status});
  return result;
}
async function run(trigger, message, work) {
  if (trigger) trigger.disabled = true;
  message.textContent = '';
  try {
    await work();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

async function survey(id, demoDimensions) {
  main.classList.add('narrow', 'survey-view');
  const demo = Boolean(demoDimensions);
  const {title, organization, dimensions} = demo
    ? {title: '안전문화 진단 체험', organization: '가상 조직', dimensions: demoDimensions}
    : await api('survey/' + id);
  const answers = Array(dimensions.length * 3).fill(undefined);
  let step = 0;
  let code = '';
  function render() {
    const area = dimensions[step];
    const heading = node('h2', area.name);
    heading.tabIndex = -1;
    heading.id = 'survey-area';
    heading.append(node('span', ' · ' + dimensions.length + '개 영역 중 ' + (step + 1) + '번째', 'sr-only'));
    const progress = node('progress');
    progress.max = dimensions.length;
    progress.value = step + 1;
    progress.setAttribute('aria-label', '설문 진행');
    const form = node('form', null, 'card survey-form');
    form.setAttribute('aria-labelledby', heading.id);
    const message = notice();
    const stepInfo = node('div', null, 'survey-step row');
    stepInfo.append(node('p', (step + 1) + ' / ' + dimensions.length + ' 영역'),
      node('p', '문항 ' + (step * 3 + 1) + '–' + (step * 3 + 3)));
    form.append(stepInfo, progress, heading);
    if (step === 0) form.append(node('p', '최근에 직접 경험한 일을 기준으로 선택하세요. 사례가 없거나 판단할 정보가 부족하면 “경험 없음·판단 어려움”을 선택하세요.', 'survey-tip'));
    area.questions.forEach((question, index) => {
      const position = step * 3 + index;
      const fieldset = node('fieldset', null, 'survey-question');
      const choices = node('div', null, 'choices');
      const legend = node('legend');
      const number = node('span', String(position + 1), 'question-number');
      number.setAttribute('aria-hidden', 'true');
      legend.append(number, question);
      fieldset.append(legend, choices);
      labels.forEach((label, choice) => {
        const value = choice < 5 ? choice + 1 : null;
        const wrapper = node('label', null, 'choice');
        const radio = node('input');
        radio.type = 'radio';
        radio.name = 'answer' + position;
        radio.required = true;
        radio.checked = answers[position] === value;
        radio.onchange = () => { answers[position] = value; };
        wrapper.append(radio, node('span', label));
        choices.append(wrapper);
      });
      form.append(fieldset);
    });
    const last = step === dimensions.length - 1;
    if (last && !demo) {
      const label = node('label', '일회용 참여 코드');
      const input = node('input');
      input.required = true;
      input.maxLength = 64;
      input.autocomplete = 'off';
      input.value = code;
      input.oninput = () => { code = input.value; };
      label.append(input);
      form.append(label);
    }
    const controls = node('div', null, 'row survey-controls');
    if (step > 0) controls.append(button('이전', () => { step--; render(); }, 'secondary'));
    const next = node('button', last ? (demo ? '체험 결과 보기' : '응답 제출') : '다음');
    controls.append(next);
    form.append(message, controls);
    form.onsubmit = event => {
      event.preventDefault();
      if (!last) { step++; render(); return; }
      if (demo) { showDemoReport(dimensions, answers); return; }
      void run(next, message, async () => {
        await api('survey/' + id, {code, answers});
        const confirmation = node('h1', '응답을 제출했습니다');
        confirmation.tabIndex = -1;
        main.replaceChildren(confirmation, node('p', '참여해 주셔서 감사합니다.'), link('홈으로', '/'));
        confirmation.focus();
      });
    };
    const intro = node('section', null, 'survey-intro');
    intro.append(node('p', organization, 'survey-organization'), node('h1', title),
      node('p', demo ? '가상 조직의 구성원이라고 생각하고 응답하세요. 답변은 서버로 전송되지 않습니다.'
        : '최근 3개월 동안 경험한 업무를 기준으로 선택하세요. 개인 식별 정보는 입력하지 않습니다.'));
    main.replaceChildren(intro, form);
    heading.focus();
  }
  render();
}

function show(template) {
  main.replaceChildren(document.querySelector('#' + template).content.cloneNode(true));
}
function login() {
  show('login');
  main.classList.add('narrow');
  const form = main.querySelector('form');
  const message = notice();
  form.append(message);
  form.onsubmit = event => {
    event.preventDefault();
    void run(event.submitter, message, async () => {
      const result = await api('login', Object.fromEntries(new FormData(form)));
      session = result.token;
      sessionStorage.setItem('safety-admin', session);
      await admin();
    });
  };
}
async function admin() {
  if (!session) return login();
  let campaigns;
  try {
    campaigns = await api('campaigns');
  } catch (error) {
    if (error.status !== 401) throw error;
    session = '';
    sessionStorage.removeItem('safety-admin');
    return login();
  }
  main.classList.remove('narrow');
  show('admin');
  const detail = document.querySelector('#detail');
  const list = document.querySelector('#campaigns');
  const form = document.querySelector('#create');
  const message = notice();
  form.append(message);
  document.querySelector('#logout').onclick = async () => {
    try { await api('logout', {}); } finally {
      sessionStorage.removeItem('safety-admin');
      session = '';
      login();
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    void run(event.submitter, message, async () => {
      const input = Object.fromEntries(new FormData(form));
      input.endsAt = new Date(input.endsAt).toISOString();
      const row = await api('campaigns', input);
      campaigns.unshift({...row, open: true});
      form.reset();
      select(campaigns[0]);
    });
  };
  function select(row) {
    list.replaceChildren(...campaigns.map(item => {
      const itemButton = button(item.title + ' · ' + (item.open ? '응답 중' : '마감'), () => select(item), 'secondary listButton');
      if (item.id === row.id) itemButton.setAttribute('aria-current', 'true');
      return itemButton;
    }));
    renderCampaign(detail, row, campaigns, () => select(row));
  }
  if (campaigns.length) select(campaigns[0]);
  else list.append(node('p', '개설된 회차가 없습니다.'));
}

function renderCampaign(detail, row, campaigns, refresh) {
  const panel = node('section', null, 'card');
  const message = notice();
  const controls = node('div', null, 'row');
  const links = node('div', null, 'links');
  const content = node('div');
  const endpoint = 'campaigns/' + row.id;
  panel.append(node('span', row.open ? '응답 중' : row.published ? '결과 공개' : '마감', 'pill'),
    node('h2', row.title), node('p', row.organization + ' · 마감 ' + new Date(row.ends_at).toLocaleString('ko-KR')), links, controls, message);
  detail.replaceChildren(panel, content);
  if (row.open) {
    links.append(link('직원 설문 링크', '/?survey=' + row.id));
    const form = node('form');
    const label = node('label', '발급할 코드 수');
    const quantity = node('input');
    Object.assign(quantity, { type: 'number', min: 1, max: 500, value: 10, required: true });
    label.append(quantity);
    const output = node('div');
    form.append(label, node('button', '참여 코드 발급'), output);
    form.onsubmit = event => {
      event.preventDefault();
      void run(event.submitter, message, async () => {
        const codes = await api(endpoint + '/codes', {count: quantity.valueAsNumber});
        const codeLabel = node('label', '발급된 코드 · 한 줄에 한 사람에게 배부');
        const text = node('textarea');
        Object.assign(text, { readOnly: true, value: codes.join('\n'), rows: Math.min(10, codes.length) });
        codeLabel.append(text);
        output.replaceChildren(codeLabel);
        text.select();
      });
    };
    const close = button('회차 마감', () => {
      if (!confirm('마감하면 더 이상 응답을 받을 수 없습니다. 마감할까요?')) return;
      void run(close, message, async () => { await api(endpoint + '/close', {}); row.open = false; refresh(); });
    }, 'secondary');
    controls.append(close);
    panel.append(form);
    return;
  }
  if (row.published) links.append(link('직원용 결과 링크', '/?results=' + row.id));
  else {
    const publish = button('결과 공개', () => void run(publish, message, async () => {
      await api(endpoint + '/publish', {});
      row.published = 1;
      refresh();
    }));
    controls.append(publish);
  }
  void run(null, message, async () => {
    const report = await api(endpoint + '/results');
    const previous = campaigns.find(item => !item.open && item.ends_at < row.ends_at && item.organization === row.organization && item.version === row.version && item.id !== row.id);
    const comparison = previous ? await api('campaigns/' + previous.id + '/results') : null;
    const actions = actionCard(report, endpoint, refresh);
    content.append(reportCard(report, comparison, (index, guidance) => {
      const form = actions.querySelector('form');
      form.elements.area.value = index;
      form.elements.namedItem('title').value = guidance.action;
      form.elements.metric.value = guidance.metric;
      form.elements.owner.focus();
    }), actions);
  });
}

function reportCard(report, comparison, prepareAction) {
  const panel = node('section', null, 'card');
  panel.append(node('h2', '영역별 진단 결과'));
  const ranked = report.results.map((area, index) => ({...area, index}))
    .filter(area => area.score !== null)
    .sort((left, right) => left.score - right.score);
  if (ranked.length) {
    const summary = node('section', null, 'review');
    summary.append(node('h3', '먼저 살펴볼 영역'),
      node('p', '공개 기준을 충족한 영역 중 점수가 낮은 순서입니다. 개선 과제로 확정하기 전에 현장 기록을 확인하세요.'));
    const priorities = node('ul');
    ranked.slice(0, 2).forEach(area => {
      const item = node('li');
      item.append(link(area.name + ' · ' + area.score.toFixed(1) + '점', '#area-' + area.index));
      priorities.append(item);
    });
    summary.append(priorities);
    panel.append(summary);
  }
  panel.append(node('p', '응답 점수를 100점으로 환산했습니다. 영역은 3문항 중 2문항 이상에 숫자로 응답한 사람이 10명 이상일 때 표시합니다. 점수는 구성원의 경험을 바탕으로 한 비교 지표입니다.'));
  if (comparison) panel.append(node('p', '비교 회차 · ' + comparison.campaign.title + ' / 회차별 응답자는 다를 수 있습니다.'));
  report.results.forEach((area, i) => {
    const group = node('div', null, 'score');
    group.id = 'area-' + i;
    const heading = node('div', null, 'row');
    heading.append(node('h3', area.name), node('strong', area.score === null ? '표본 기준 미충족' : area.score.toFixed(1) + '점'));
    group.append(heading);
    if (area.source) group.append(node('small', '강의 근거 · ' + area.source));
    const guidance = areaGuidance.get(area.name);
    if (guidance) group.append(node('p', guidance.interpretation));
    if (area.score !== null) {
      const meter = node('meter');
      Object.assign(meter, {min: 0, max: 100, value: area.score});
      meter.setAttribute('aria-label', area.name + ' 점수');
      const previous = comparison?.results[i];
      let caption = '유효 응답 ' + area.count + '명';
      if (previous?.score != null) {
        const delta = area.score - previous.score;
        caption += ' · 이전 ' + previous.score.toFixed(1) + '점 (' + previous.count + '명) · 변화 ' + (delta > 0 ? '+' : '') + delta.toFixed(1) + '점';
      }
      const details = node('details');
      details.append(node('summary', '문항별 응답 분포'));
      area.items.forEach(item => {
        details.append(node('h3', item.question),
          node('p', item.distribution ? item.distribution.map((n, j) => labels[j] + ' ' + n + '명').join(' · ') : '표본 기준 미충족'));
      });
      group.append(meter, node('p', caption), details);
      if (guidance) {
        const guide = node('details', null, 'guide');
        guide.append(node('summary', '현장 확인과 개선 방법'),
          node('h3', '확인할 현장 근거'), node('p', guidance.evidence),
          node('h3', '개선 과제 예시'), node('p', guidance.action),
          node('h3', '재측정 지표'), node('p', guidance.metric));
        if (prepareAction) guide.append(button('이 내용으로 과제 작성', () => prepareAction(i, guidance), 'secondary'));
        group.append(guide);
      }
    }
    panel.append(group);
  });
  return panel;
}
function actionCard(report, endpoint, refresh) {
  const panel = node('section', null, 'card');
  const message = notice();
  panel.append(node('h2', '개선 과제'));
  const actions = node('ul', null, 'actions');
  report.actions.forEach(action => {
    const item = node('li');
    item.append(node('strong', action.title + (action.done ? ' · 완료' : ' · 진행 중')),
      node('p', report.results[action.area].name + ' · ' + action.due + (action.owner ? ' · ' + action.owner : '')),
      node('p', action.metric));
    if (endpoint) {
      const toggle = button(action.done ? '진행 중으로 변경' : '완료 처리', () => void run(toggle, message, async () => {
        await api(endpoint + '/actions/' + action.id, {done: !action.done});
        refresh();
      }), 'secondary');
      item.append(toggle);
    }
    actions.append(item);
  });
  panel.append(report.actions.length ? actions : node('p', '등록된 개선 과제가 없습니다.'), message);
  if (!endpoint) return panel;
  const form = node('form');
  const areaLabel = node('label', '진단 영역');
  const select = node('select');
  select.name = 'area';
  report.results.forEach(({name}, index) => { const option = node('option', name); option.value = index; select.append(option); });
  areaLabel.append(select);
  form.append(areaLabel);
  for (const [name, label, type, max] of [['title', '과제명', 'text', 120], ['owner', '담당자', 'text', 120],
    ['due', '완료 기한', 'date', 10], ['metric', '확인 지표', 'text', 240]]) {
    const wrapper = node('label', label);
    const input = node('input');
    Object.assign(input, {name, type, maxLength: max, required: true});
    wrapper.append(input);
    form.append(wrapper);
  }
  form.append(node('button', '개선 과제 추가'));
  form.onsubmit = event => {
    event.preventDefault();
    void run(event.submitter, message, async () => {
      const input = Object.fromEntries(new FormData(form));
      await api(endpoint + '/actions', {...input, area: Number(input.area)});
      refresh();
    });
  };
  panel.append(form);
  return panel;
}

async function start() {
  if (params.has('demo')) {
    const response = await fetch('/demo-survey.json');
    if (!response.ok) throw new Error('체험용 설문을 불러오지 못했습니다.');
    const dimensions = await response.json();
    if (params.get('demo') === 'survey') return survey(null, dimensions);
    return showDemoReport(dimensions);
  }
  if (params.has('survey')) return survey(encodeURIComponent(params.get('survey')));
  if (params.has('results')) {
    const report = await api('results/' + encodeURIComponent(params.get('results')));
    main.classList.add('narrow');
    main.replaceChildren(node('p', report.campaign.organization), node('h1', report.campaign.title), reportCard(report), actionCard(report));
    return;
  }
  if (params.has('admin')) await admin();
}

function showDemoReport(dimensions, answers) {
  const sample = Array.from({length: answers ? 9 : 10}, (_, person) =>
    dimensions.flatMap((_, area) => Array.from({length: 3}, (_, item) => {
      const baseline = [4, 3, 3, 2, 4, 4, 3, 3][area];
      return Math.max(1, Math.min(5, baseline + (person * 2 + area + item) % 3 - 1));
    })));
  if (answers) sample.push(answers);
  const results = dimensions.map((dimension, area) => {
    const rows = sample.map(row => row.slice(area * 3, area * 3 + 3));
    const means = rows.map(row => row.filter(value => value !== null))
      .filter(values => values.length >= 2)
      .map(values => values.reduce((sum, value) => sum + value, 0) / values.length);
    const count = means.length;
    const score = count >= 10 ? (means.reduce((sum, value) => sum + value, 0) / count - 1) * 25 : null;
    const items = dimension.questions.map((question, index) => {
      const values = rows.map(row => row[index]);
      return {question, distribution: values.filter(value => value !== null).length >= 10
        ? [1, 2, 3, 4, 5, null].map(value => values.filter(answer => answer === value).length) : null};
    });
    return {name: dimension.name, source: dimension.source, score, count, items};
  });
  const report = {results, actions: [{
    area: 3, title: '아차사고 보고 후 처리 결과 공유', due: '예시 기한 30일', done: 0,
    metric: '접수 후 7일 내 보고자에게 처리 현황을 안내한 비율',
  }]};
  main.classList.add('narrow');
  const heading = node('h1', '가상 조직 진단 결과');
  heading.tabIndex = -1;
  main.replaceChildren(heading,
    node('p', answers ? '가상 응답 9건에 이번 체험 응답 1건을 합산한 예시입니다.' : '가상 응답 10건으로 구성한 예시입니다.'),
    reportCard(report), actionCard(report),
    link(answers ? '다시 체험하기' : '진단 체험하기', '/?demo=survey'));
  heading.focus();
}
void api('mode').then(({demo}) => { document.querySelector('#demo').hidden = !demo; }).catch(() => {});
void start().catch(error => main.replaceChildren(node('h1', '화면을 열 수 없습니다'), node('p', error.message), link('홈으로', '/')));
