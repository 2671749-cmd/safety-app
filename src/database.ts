import { ServiceUnavailableException } from '@nestjs/common';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dimensions, version } from './questions';

type Value = string | number;
type Row = Record<string, unknown>;
export interface Store {
  all<T = Row>(sql: string, ...values: Value[]): Promise<T[]>;
  run(sql: string, ...values: Value[]): Promise<number>;
  transaction<T>(work: (tx: Store) => Promise<T>): Promise<T>;
}

const schema = `
  CREATE TABLE IF NOT EXISTS campaign (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, organization TEXT NOT NULL,
    ends_at TEXT NOT NULL, version TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS code (
    digest TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id),
    used INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS survey_version (id TEXT PRIMARY KEY, dimensions TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS response (
    campaign_id TEXT NOT NULL REFERENCES campaign(id), answers TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS action (
    id INTEGER PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id),
    area INTEGER NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL,
    due TEXT NOT NULL, metric TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS admin_session (digest TEXT PRIMARY KEY, expires_at BIGINT NOT NULL);
`;

function sqliteStore(): Store {
  const configured = process.env.VERCEL ? ':memory:' : process.env.SAFETY_DB || 'data/safety.sqlite';
  const filename = configured === ':memory:' ? configured : resolve(configured);
  if (filename !== ':memory:') mkdirSync(dirname(filename), {recursive: true});
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(schema);

  const query = {
    async all<T>(sql: string, ...values: Value[]): Promise<T[]> {
      return db.prepare(sql).all(...values) as T[];
    },
    async run(sql: string, ...values: Value[]) {
      return Number(db.prepare(sql).run(...values).changes);
    },
  };
  let outstanding = Promise.resolve();
  const store: Store = {
    all: (sql, ...values) => enqueue(() => query.all(sql, ...values)),
    run: (sql, ...values) => enqueue(() => query.run(sql, ...values)),
    transaction: work => enqueue(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await work({...query, transaction: () => { throw new Error('Nested transaction'); }});
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }),
  };
  function enqueue<T>(work: () => Promise<T>) {
    const result = outstanding.then(work);
    outstanding = result.then(() => undefined, () => undefined);
    return result;
  }
  return store;
}

async function initialize() {
  const store = sqliteStore();
  await store.run('INSERT INTO survey_version VALUES (?, ?) ON CONFLICT (id) DO NOTHING', version, JSON.stringify(dimensions));
  return store;
}

let connection: Promise<Store> | undefined;
export function database() {
  return connection ??= initialize().catch(error => {
    connection = undefined;
    console.error('Safety culture database initialization failed:', error instanceof Error ? error.message : 'unknown error');
    throw new ServiceUnavailableException('진단 저장소에 연결할 수 없습니다. 서버 설정을 확인하세요.');
  });
}
