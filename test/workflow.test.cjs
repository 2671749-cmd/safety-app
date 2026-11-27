const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');

async function startApp(t, env) {
  const child = fork('dist/main.js', [], {
    env: {...process.env, PORT: '0', HOST: '127.0.0.1', ...env},
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  t.after(() => child.kill());
  return Promise.race([
    once(child, 'message').then(([url]) => url),
    once(child, 'exit').then(([code]) => { throw new Error('Server exited: ' + code); }),
  ]);
}

test('Vercel starts with an in-memory demonstration store', {timeout: 15000}, async t => {
  const password = randomBytes(24).toString('hex');
  const base = await startApp(t, {VERCEL: '1', SAFETY_ADMIN_PASSWORD: password});
  const homepage = await fetch(base);
  assert.equal(homepage.status, 200);
  const html = await homepage.text();
  assert.match(html, /app\.js/);
  assert.match(html, /\?demo=survey/);
  assert.match(html, /\?demo=results/);
  assert.deepEqual(await (await fetch(base + '/demo-survey.json')).json(), require('../dist/questions').dimensions);
  assert.deepEqual(await (await fetch(base + '/api/mode')).json(), {demo: true});
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({password}),
  });
  assert.equal(login.status, 201);
  const {token} = await login.json();
  const response = await fetch(base + '/api/campaigns', {headers: {Authorization: 'Bearer ' + token}});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
});

test('anonymous response, suppression, publication and improvement action', {timeout: 15000}, async t => {
  const password = randomBytes(24).toString('hex');
  const base = await startApp(t, {VERCEL: '', SAFETY_DB: ':memory:', SAFETY_ADMIN_PASSWORD: password});
  let token;
  async function request(path, body, status = body === undefined ? 200 : 201) {
    const response = await fetch(base + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }

  assert.match(await (await fetch(base)).text(), /app\.js/);
  for (const asset of ['style.css', 'app.js']) assert.equal((await fetch(base + '/' + asset)).status, 200);
  await request('campaigns', undefined, 401);
  token = (await request('login', {password})).token;
  const {id} = await request('campaigns', {
    title: 'Pilot', organization: 'Org', endsAt: new Date(Date.now() + 600000).toISOString(),
  });
  const root = 'campaigns/' + id;
  const survey = 'survey/' + id;
  const publicReport = 'results/' + id;
  assert.equal((await request(survey)).dimensions.flatMap(area => area.questions).length, 24);
  await request(root + '/results', undefined, 409);
  await request(publicReport, undefined, 404);
  const codes = await request(root + '/codes', {count: 10});
  const answers = Array(24).fill(4);
  answers[0] = answers[3] = answers[4] = null;
  const duplicates = await Promise.allSettled([
    request(survey, {code: codes[0], answers}),
    request(survey, {code: codes[0], answers}),
  ]);
  assert.equal(duplicates.filter(outcome => outcome.status === 'fulfilled').length, 1);
  await request(survey, {code: codes[0], answers}, 400);
  await request(survey, {code: codes[1], answers: [1]}, 400);
  for (const code of codes.slice(1)) await request(survey, {code, answers});
  await request(root + '/close', {});
  await request(survey, {code: codes[0], answers}, 409);

  const report = await request(root + '/results');
  assert.equal(report.results[0].score, 75);
  assert.equal(report.results[0].count, 10);
  assert.equal(report.results[0].items[0].distribution, null);
  assert.equal(report.results[1].score, null);
  await request(root + '/actions', {area: 0, title: 'Feedback', owner: 'Internal owner', due: '2027-01-01', metric: '7 days'});
  const action = (await request(root + '/results')).actions[0];
  await request(root + '/actions/' + action.id, {done: true});
  await request(root + '/publish', {});
  await request('logout', {});
  await request('campaigns', undefined, 401);
  token = undefined;
  const published = await request(publicReport);
  assert.equal(published.actions[0].done, 1);
  assert.equal(published.actions[0].owner, undefined);
});
