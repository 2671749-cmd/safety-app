import 'reflect-metadata';
import { BadRequestException, Body, ConflictException, Controller, Get, Headers, Module, NotFoundException, Param, Post, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { database, Store } from './database';
import { aggregate, Answer, Dimension, dimensions, version } from './questions';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function surveyFor(id: string): Promise<Dimension[]> {
  const [record] = await (await database()).all('SELECT dimensions FROM survey_version WHERE id = ?', id);
  if (!record) throw new Error('Unknown survey version: ' + id);
  return JSON.parse(String(record.dimensions));
}

type Campaign = {id: string; title: string; organization: string; ends_at: string; version: string; closed: number; published: number};
type Input = Record<string, unknown>;
const isOpen = (row: Campaign) => !row.closed && Date.parse(row.ends_at) > Date.now();
const field = (input: unknown, label: string, max = 120) => {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max) throw new BadRequestException(label + ' 항목을 확인해 주세요.');
  return input.trim();
};
async function campaign(id: string, tx?: Store) {
  const [row] = await (tx ?? await database()).all<Campaign>('SELECT * FROM campaign WHERE id = ?', id);
  if (!row) throw new NotFoundException('진단 회차를 찾을 수 없습니다.');
  return row;
}
async function results(row: Campaign) {
  const db = await database();
  const responses = (await db.all('SELECT answers FROM response WHERE campaign_id = ?', row.id))
    .map(record => JSON.parse(String(record.answers)) as Answer[]);
  return {
    campaign: row,
    results: aggregate(responses, await surveyFor(row.version)),
    actions: await db.all('SELECT * FROM action WHERE campaign_id = ? ORDER BY id', row.id),
  };
}
async function authorize(header?: string) {
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const [session] = /^[a-f0-9]{64}$/.test(token)
    ? await (await database()).all('SELECT digest FROM admin_session WHERE digest = ? AND expires_at > ?', hash(token), Date.now()) : [];
  if (!session) {
    throw new UnauthorizedException('관리자 로그인이 필요합니다.');
  }
  return token;
}

@Controller('api')
class Api {
  @Get('mode')
  mode() {
    return { demo: Boolean(process.env.VERCEL) };
  }

  @Get('survey/:id')
  async survey(@Param('id') id: string) {
    const row = await campaign(id);
    if (!isOpen(row)) throw new ConflictException('종료된 진단입니다.');
    return { title: row.title, organization: row.organization, dimensions: await surveyFor(row.version) };
  }

  @Post('survey/:id')
  async submit(@Param('id') id: string, @Body() body: Input) {
    const code = field(body?.code, '참여 코드', 64);
    const answers = body?.answers;
    if (!Array.isArray(answers) || answers.length !== 24 || answers.some(v => v !== null && (!Number.isInteger(v) || v < 1 || v > 5))) {
      throw new BadRequestException('24개 문항의 응답을 확인해 주세요.');
    }
    return (await database()).transaction(async tx => {
      if (!isOpen(await campaign(id, tx))) throw new ConflictException('종료된 진단입니다.');
      const used = await tx.run('UPDATE code SET used = 1 WHERE digest = ? AND campaign_id = ? AND used = 0', hash(code.toLowerCase()), id);
      if (!used) throw new BadRequestException('참여 코드가 올바르지 않거나 이미 사용되었습니다.');
      await tx.run('INSERT INTO response VALUES (?, ?)', id, JSON.stringify(answers));
      return { submitted: true };
    });
  }

  @Get('results/:id')
  async published(@Param('id') id: string) {
    const row = await campaign(id);
    if (!row.published) throw new NotFoundException('아직 공개된 결과가 없습니다.');
    const report = await results(row);
    return { ...report, actions: report.actions.map(({area, title, due, metric, done}) => ({area, title, due, metric, done})) };
  }

  @Post('login')
  async login(@Body() body: Input) {
    const secret = process.env.SAFETY_ADMIN_PASSWORD;
    if (!secret || secret.length < 12) throw new ServiceUnavailableException('서버에 관리자 비밀번호를 12자 이상으로 설정하세요.');
    if (typeof body?.password !== 'string' || body.password.length > 256 ||
      !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(hash(body.password)))) {
      throw new UnauthorizedException('관리자 비밀번호를 확인해 주세요.');
    }
    const now = Date.now();
    const db = await database();
    await db.run('DELETE FROM admin_session WHERE expires_at <= ?', now);
    const token = randomBytes(32).toString('hex');
    await db.run('INSERT INTO admin_session VALUES (?, ?)', hash(token), now + 8 * 60 * 60 * 1000);
    return { token };
  }

  @Post('logout')
  async logout(@Headers('authorization') auth?: string) {
    const token = await authorize(auth);
    await (await database()).run('DELETE FROM admin_session WHERE digest = ?', hash(token));
    return { ok: true };
  }

  @Get('campaigns')
  async list(@Headers('authorization') auth?: string) {
    await authorize(auth);
    return (await (await database()).all<Campaign>('SELECT * FROM campaign ORDER BY ends_at DESC, id DESC')).map(row => ({ ...row, open: isOpen(row) }));
  }

  @Post('campaigns')
  async create(@Headers('authorization') auth: string, @Body() body: Input) {
    await authorize(auth);
    const title = field(body?.title, '회차명');
    const organization = field(body?.organization, '조직명');
    const endsAt = Date.parse(field(body?.endsAt, '마감 일시'));
    if (!Number.isFinite(endsAt) || endsAt <= Date.now()) throw new BadRequestException('마감 일시는 현재 이후여야 합니다.');
    const id = randomBytes(12).toString('hex');
    await (await database()).run('INSERT INTO campaign (id, title, organization, ends_at, version) VALUES (?, ?, ?, ?, ?)', id, title, organization, new Date(endsAt).toISOString(), version);
    return campaign(id);
  }

  @Post('campaigns/:id/codes')
  async codes(@Headers('authorization') auth: string, @Param('id') id: string, @Body() body: Input) {
    await authorize(auth);
    const count = body?.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 500) throw new BadRequestException('1~500개의 코드를 발급할 수 있습니다.');
    return (await database()).transaction(async tx => {
      if (!isOpen(await campaign(id, tx))) throw new ConflictException('종료된 진단입니다.');
      const codes = Array.from({length: count}, () => randomBytes(12).toString('hex'));
      const placeholders = codes.map(() => '(?, ?)').join(', ');
      await tx.run('INSERT INTO code (digest, campaign_id) VALUES ' + placeholders, ...codes.flatMap(code => [hash(code), id]));
      return codes;
    });
  }

  @Post('campaigns/:id/close')
  async close(@Headers('authorization') auth: string, @Param('id') id: string) {
    await authorize(auth);
    await campaign(id);
    await (await database()).run('UPDATE campaign SET closed = 1 WHERE id = ?', id);
    return campaign(id);
  }

  @Post('campaigns/:id/publish')
  async publish(@Headers('authorization') auth: string, @Param('id') id: string) {
    await authorize(auth);
    const row = await campaign(id);
    if (isOpen(row)) throw new ConflictException('진단을 먼저 마감하세요.');
    if (!(await results(row)).results.some(area => area.score !== null)) throw new ConflictException('공개 기준을 충족한 영역이 없습니다.');
    await (await database()).run('UPDATE campaign SET published = 1 WHERE id = ?', id);
    return campaign(id);
  }

  @Get('campaigns/:id/results')
  async report(@Headers('authorization') auth: string, @Param('id') id: string) {
    await authorize(auth);
    const row = await campaign(id);
    if (isOpen(row)) throw new ConflictException('마감 후 결과를 확인할 수 있습니다.');
    return results(row);
  }

  @Post('campaigns/:id/actions')
  async addAction(@Headers('authorization') auth: string, @Param('id') id: string, @Body() body: Input) {
    await authorize(auth);
    if (isOpen(await campaign(id))) throw new ConflictException('진단을 먼저 마감하세요.');
    const area = body?.area;
    if (typeof area !== 'number' || !Number.isInteger(area) || area < 0 || area >= dimensions.length) throw new BadRequestException('진단 영역을 선택하세요.');
    const due = field(body?.due, '완료 기한', 10);
    const parsed = new Date(due);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== due) throw new BadRequestException('완료 기한을 확인하세요.');
    await (await database()).run('INSERT INTO action (campaign_id, area, title, owner, due, metric) VALUES (?, ?, ?, ?, ?, ?)',
      id, area, field(body?.title, '과제명'), field(body?.owner, '담당자'), due, field(body?.metric, '확인 지표', 240));
    return { ok: true };
  }

  @Post('campaigns/:id/actions/:actionId')
  async complete(@Headers('authorization') auth: string, @Param('id') id: string, @Param('actionId') actionId: string, @Body() body: Input) {
    await authorize(auth);
    if (typeof body?.done !== 'boolean') throw new BadRequestException('완료 상태를 확인하세요.');
    const key = Number(actionId);
    if (!/^\d+$/.test(actionId) || !Number.isSafeInteger(key) || key > 2147483647) throw new NotFoundException('개선 과제를 찾을 수 없습니다.');
    const changed = await (await database()).run('UPDATE action SET done = ? WHERE id = ? AND campaign_id = ?', Number(body.done), key, id);
    if (!changed) throw new NotFoundException('개선 과제를 찾을 수 없습니다.');
    return { ok: true };
  }
}

@Module({ controllers: [Api] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.use('/api', (_req: unknown, res: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useStaticAssets(resolve('public'));
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST || (process.env.VERCEL ? '0.0.0.0' : '127.0.0.1'));
  if (process.send) process.send(await app.getUrl());
}

void bootstrap().catch(error => { console.error(error); process.exitCode = 1; });
