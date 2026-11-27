import 'reflect-metadata';
import { BadRequestException, Body, ConflictException, Controller, Get, Headers, Module, NotFoundException, Param, Post, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { aggregate, Answer, Dimension, dimensions, version } from './questions';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const configuredDb = process.env.SAFETY_DB || 'data/safety.sqlite';
const dataFile = configuredDb === ':memory:' ? configuredDb : resolve(configuredDb);
if (dataFile !== ':memory:') mkdirSync(dirname(dataFile), { recursive: true });
const db = new DatabaseSync(dataFile);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS campaign (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, organization TEXT NOT NULL,
    ends_at TEXT NOT NULL, version TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS code (
    digest TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id),
    used INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS survey_version (
    id TEXT PRIMARY KEY, dimensions TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS response (
    campaign_id TEXT NOT NULL REFERENCES campaign(id), answers TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS action (
    id INTEGER PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id),
    area INTEGER NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL,
    due TEXT NOT NULL, metric TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
  );
`);
db.prepare('INSERT OR IGNORE INTO survey_version VALUES (?, ?)').run(version, JSON.stringify(dimensions));
function surveyFor(id: string): Dimension[] {
  const record = db.prepare('SELECT dimensions FROM survey_version WHERE id = ?').get(id);
  if (!record) throw new Error('Unknown survey version: ' + id);
  return JSON.parse(String(record.dimensions));
}

type Campaign = {id: string; title: string; organization: string; ends_at: string; version: string; closed: number; published: number};
type Input = Record<string, unknown>;
const sessions = new Map<string, number>();
const isOpen = (row: Campaign) => !row.closed && Date.parse(row.ends_at) > Date.now();
const field = (input: unknown, label: string, max = 120) => {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max) throw new BadRequestException(label + ' 항목을 확인해 주세요.');
  return input.trim();
};
function campaign(id: string) {
  const row = db.prepare('SELECT * FROM campaign WHERE id = ?').get(id) as Campaign | undefined;
  if (!row) throw new NotFoundException('진단 회차를 찾을 수 없습니다.');
  return row;
}
function transaction<T>(run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function results(row: Campaign) {
  const responses = db.prepare('SELECT answers FROM response WHERE campaign_id = ?').all(row.id)
    .map(record => JSON.parse(String(record.answers)) as Answer[]);
  return {
    campaign: row,
    results: aggregate(responses, surveyFor(row.version)),
    actions: db.prepare('SELECT * FROM action WHERE campaign_id = ? ORDER BY id').all(row.id),
  };
}
function authorize(header?: string) {
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const expiry = sessions.get(token);
  if (!expiry || expiry <= Date.now()) {
    sessions.delete(token);
    throw new UnauthorizedException('관리자 로그인이 필요합니다.');
  }
  return token;
}

@Controller('api')
class Api {
  @Get('survey/:id')
  survey(@Param('id') id: string) {
    const row = campaign(id);
    if (!isOpen(row)) throw new ConflictException('종료된 진단입니다.');
    return { title: row.title, organization: row.organization, dimensions: surveyFor(row.version) };
  }

  @Post('survey/:id')
  submit(@Param('id') id: string, @Body() body: Input) {
    const code = field(body?.code, '참여 코드', 64);
    const answers = body?.answers;
    if (!Array.isArray(answers) || answers.length !== 24 || answers.some(v => v !== null && (!Number.isInteger(v) || v < 1 || v > 5))) {
      throw new BadRequestException('24개 문항의 응답을 확인해 주세요.');
    }
    return transaction(() => {
      if (!isOpen(campaign(id))) throw new ConflictException('종료된 진단입니다.');
      const used = db.prepare('UPDATE code SET used = 1 WHERE digest = ? AND campaign_id = ? AND used = 0').run(hash(code.toLowerCase()), id);
      if (!used.changes) throw new BadRequestException('참여 코드가 올바르지 않거나 이미 사용되었습니다.');
      db.prepare('INSERT INTO response VALUES (?, ?)').run(id, JSON.stringify(answers));
      return { submitted: true };
    });
  }

  @Get('results/:id')
  published(@Param('id') id: string) {
    const row = campaign(id);
    if (!row.published) throw new NotFoundException('아직 공개된 결과가 없습니다.');
    const report = results(row);
    return { ...report, actions: report.actions.map(({area, title, due, metric, done}) => ({area, title, due, metric, done})) };
  }

  @Post('login')
  login(@Body() body: Input) {
    const secret = process.env.SAFETY_ADMIN_PASSWORD;
    if (!secret || typeof body?.password !== 'string' || body.password.length > 256 ||
      !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(hash(body.password)))) {
      throw new UnauthorizedException('관리자 비밀번호를 확인해 주세요.');
    }
    const now = Date.now();
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    const token = randomBytes(32).toString('hex');
    sessions.set(token, now + 8 * 60 * 60 * 1000);
    return { token };
  }

  @Post('logout')
  logout(@Headers('authorization') auth?: string) {
    sessions.delete(authorize(auth));
    return { ok: true };
  }

  @Get('campaigns')
  list(@Headers('authorization') auth?: string) {
    authorize(auth);
    return (db.prepare('SELECT * FROM campaign ORDER BY rowid DESC').all() as Campaign[]).map(row => ({ ...row, open: isOpen(row) }));
  }

  @Post('campaigns')
  create(@Headers('authorization') auth: string, @Body() body: Input) {
    authorize(auth);
    const title = field(body?.title, '회차명');
    const organization = field(body?.organization, '조직명');
    const endsAt = Date.parse(field(body?.endsAt, '마감 일시'));
    if (!Number.isFinite(endsAt) || endsAt <= Date.now()) throw new BadRequestException('마감 일시는 현재 이후여야 합니다.');
    const id = randomBytes(12).toString('hex');
    db.prepare('INSERT INTO campaign (id, title, organization, ends_at, version) VALUES (?, ?, ?, ?, ?)').run(id, title, organization, new Date(endsAt).toISOString(), version);
    return campaign(id);
  }

  @Post('campaigns/:id/codes')
  codes(@Headers('authorization') auth: string, @Param('id') id: string, @Body() body: Input) {
    authorize(auth);
    const count = body?.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 500) throw new BadRequestException('1~500개의 코드를 발급할 수 있습니다.');
    return transaction(() => {
      if (!isOpen(campaign(id))) throw new ConflictException('종료된 진단입니다.');
      const insert = db.prepare('INSERT INTO code (digest, campaign_id) VALUES (?, ?)');
      return Array.from({ length: count }, () => {
        const code = randomBytes(12).toString('hex');
        insert.run(hash(code), id);
        return code;
      });
    });
  }

  @Post('campaigns/:id/close')
  close(@Headers('authorization') auth: string, @Param('id') id: string) {
    authorize(auth);
    campaign(id);
    db.prepare('UPDATE campaign SET closed = 1 WHERE id = ?').run(id);
    return campaign(id);
  }

  @Post('campaigns/:id/publish')
  publish(@Headers('authorization') auth: string, @Param('id') id: string) {
    authorize(auth);
    const row = campaign(id);
    if (isOpen(row)) throw new ConflictException('진단을 먼저 마감하세요.');
    if (!results(row).results.some(area => area.score !== null)) throw new ConflictException('공개 기준을 충족한 영역이 없습니다.');
    db.prepare('UPDATE campaign SET published = 1 WHERE id = ?').run(id);
    return campaign(id);
  }

  @Get('campaigns/:id/results')
  report(@Headers('authorization') auth: string, @Param('id') id: string) {
    authorize(auth);
    const row = campaign(id);
    if (isOpen(row)) throw new ConflictException('마감 후 결과를 확인할 수 있습니다.');
    return results(row);
  }

  @Post('campaigns/:id/actions')
  addAction(@Headers('authorization') auth: string, @Param('id') id: string, @Body() body: Input) {
    authorize(auth);
    if (isOpen(campaign(id))) throw new ConflictException('진단을 먼저 마감하세요.');
    const area = body?.area;
    if (typeof area !== 'number' || !Number.isInteger(area) || area < 0 || area >= dimensions.length) throw new BadRequestException('진단 영역을 선택하세요.');
    const due = field(body?.due, '완료 기한', 10);
    const parsed = new Date(due);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== due) throw new BadRequestException('완료 기한을 확인하세요.');
    db.prepare('INSERT INTO action (campaign_id, area, title, owner, due, metric) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, area, field(body?.title, '과제명'), field(body?.owner, '담당자'), due, field(body?.metric, '확인 지표', 240));
    return { ok: true };
  }

  @Post('campaigns/:id/actions/:actionId')
  complete(@Headers('authorization') auth: string, @Param('id') id: string, @Param('actionId') actionId: string, @Body() body: Input) {
    authorize(auth);
    if (typeof body?.done !== 'boolean') throw new BadRequestException('완료 상태를 확인하세요.');
    const changed = db.prepare('UPDATE action SET done = ? WHERE id = ? AND campaign_id = ?').run(Number(body.done), actionId, id);
    if (!changed.changes) throw new NotFoundException('개선 과제를 찾을 수 없습니다.');
    return { ok: true };
  }
}

@Module({ controllers: [Api] })
class AppModule {}

async function bootstrap() {
  if ((process.env.SAFETY_ADMIN_PASSWORD?.length ?? 0) < 12) throw new Error('SAFETY_ADMIN_PASSWORD를 12자 이상으로 설정하세요.');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.use('/api', (_req: unknown, res: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useStaticAssets(resolve('public'));
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST || '127.0.0.1');
  if (process.send) process.send(await app.getUrl());
}

void bootstrap().catch(error => { console.error(error); process.exitCode = 1; });
