/** @jest-environment node */
/* eslint-disable max-classes-per-file, class-methods-use-this -- test doubles for Electron modules */
import { mkdtemp, rm, readFile } from 'fs/promises';
import path from 'path';
import { tmpdir } from 'os';
import { buffer, text } from 'stream/consumers';
import { ZipFile } from 'yazl';
import yauzl from 'yauzl-promise';
import LuckyStats from './luckystats';
import { writeReplays } from './replay';
import { writeZip } from './host';
import { Output } from '../common/types';

let mockDir;
let mockSettings;
jest.mock('electron', () => ({
  app: { getPath: () => mockDir },
  shell: { openExternal: jest.fn() },
}));
jest.mock(
  'electron-store',
  () =>
    class {
      get(key, fallback) {
        return mockSettings[key] ?? fallback;
      }

      set(key, value) {
        mockSettings[key] = value;
      }
    },
);
jest.mock('./host', () => ({ writeZip: jest.fn() }));
jest.mock(
  'bottleneck',
  () =>
    class {
      static strategy = { OVERFLOW: 0 };

      schedule(fn) {
        return fn();
      }
    },
);
// CI builds the native binding for Electron. Exercise the same SQL in Node's SQLite.
jest.mock(
  'better-sqlite3',
  () =>
    class extends process.getBuiltinModule('node:sqlite').DatabaseSync {
      pragma(sql) {
        return this.prepare(`PRAGMA ${sql}`).all();
      }

      transaction(fn) {
        return () => {
          this.exec('BEGIN');
          try {
            const result = fn();
            this.exec('COMMIT');
            return result;
          } catch (error) {
            this.exec('ROLLBACK');
            throw error;
          }
        };
      }
    },
);
const reply = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers });
const approval = {
  uploadId: 'u',
  tournamentUploadId: 't',
  files: [{ method: 'PUT', url: 'https://invalid.example/u', headers: {} }],
};
const receipt = {
  uploadId: 'u',
  tournamentUploadId: 't',
  handoffAccepted: true,
  status: 'staged',
};
const context = {
  tournament: { name: 'Weekly' },
  set: { internalId: 7, id: 42 },
};
const api = jest.fn();
const originalFetch = global.fetch;
let queue;
let put;
let schedule;

function station() {
  return new LuckyStats({ webContents: { send: jest.fn() } }, '');
}
function enqueue(bracket = context) {
  return queue.enqueueZip(
    Buffer.from('test zip'),
    'Finals.zip',
    'tournament/weekly',
    bracket,
    false,
  );
}
beforeEach(async () => {
  mockDir = await mkdtemp(path.join(tmpdir(), 'reporter-queue-'));
  mockSettings = { luckyStatsAccessToken: 'token', luckyStatsUserId: '1' };
  global.fetch = api.mockReset();
  // Drive one attempt at a time without sleeping through exponential backoff.
  jest.spyOn(LuckyStats.prototype, 'startDrain').mockImplementation(() => {});
  schedule = jest
    .spyOn(LuckyStats.prototype, 'retryLater')
    .mockImplementation(() => {});
  put = jest.spyOn(LuckyStats.prototype, 'putS3').mockResolvedValue();
  jest
    .spyOn(LuckyStats.prototype, 'updateTournamentUploads')
    .mockResolvedValue();
  queue = station();
});
afterEach(async () => {
  queue.db?.close();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  await rm(mockDir, { recursive: true, force: true });
});

it('resumes handoff after a 503 and a restart without another approval or PUT', async () => {
  await enqueue();
  api
    .mockResolvedValueOnce(reply(approval))
    .mockResolvedValueOnce(reply({ error: 'unavailable' }, 503));
  await queue.drainQueue();
  const [{ dirname, basename }] = queue.getQueue();
  expect(await readFile(path.join(dirname, basename), 'utf8')).toBe('test zip');
  queue.db.close();
  queue = station();
  api.mockResolvedValueOnce(reply(receipt));
  await queue.drainQueue();
  expect(api.mock.calls.map(([url]) => url.split('/v1/')[1])).toEqual([
    'uploads',
    'uploads/u/complete',
    'uploads/u/complete',
  ]);
  expect(put).toHaveBeenCalledTimes(1);
  expect(queue.getQueue()).toHaveLength(0);
  await expect(readFile(path.join(dirname, basename))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

it('keeps the approval key on ambiguous failure and rotates it after expiry', async () => {
  await enqueue();
  api.mockRejectedValueOnce(new TypeError('fetch failed'));
  await queue.drainQueue();
  api.mockResolvedValueOnce(reply(approval));
  put.mockRejectedValueOnce(new Error('interrupted'));
  await queue.drainQueue();
  api.mockResolvedValueOnce(reply({ error: 'upload_expired' }, 410));
  await queue.drainQueue();
  api.mockResolvedValueOnce(reply(receipt));
  await queue.drainQueue();
  const approvals = api.mock.calls.filter(([url]) => url.endsWith('/uploads'));
  const keys = approvals.map(([, init]) => init.headers['Idempotency-Key']);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[1]);
  expect(api.mock.calls[2][0]).toMatch(/uploads\/u\/links$/);
  expect(queue.getQueue()).toHaveLength(0);
});

it('honors Retry-After and cancels the approved session before deleting the local copy', async () => {
  await enqueue();
  api.mockResolvedValueOnce(
    reply({ error: 'rate_limited' }, 429, { 'Retry-After': '60' }),
  );
  await queue.drainQueue();
  expect(schedule).toHaveBeenCalledWith(60000);
  api.mockResolvedValueOnce(reply(approval));
  put.mockRejectedValueOnce(new Error('interrupted'));
  await queue.drainQueue();
  const [file] = queue.getQueue();
  api.mockResolvedValueOnce(reply({ error: 'unavailable' }, 503));
  await expect(queue.removeUpload(file.id)).rejects.toThrow();
  expect(queue.getQueue()).toHaveLength(1);
  api.mockResolvedValueOnce(reply({ status: 'cancelled' }));
  queue.db.close();
  queue = station();
  await queue.drainQueue();
  expect(api.mock.calls.at(-1)[1].method).toBe('DELETE');
  expect(queue.getQueue()).toHaveLength(0);
});

it('retains a cold offline copy until a legacy token resolves to its owner', async () => {
  delete mockSettings.luckyStatsUserId;
  queue = station();
  await enqueue();
  expect(api).not.toHaveBeenCalled();
  api.mockRejectedValueOnce(new TypeError('fetch failed'));
  await queue.drainQueue();
  api.mockResolvedValueOnce(reply({ user: { id: '1', displayName: 'Test' } }));
  await queue.getUser();
  expect(mockSettings.luckyStatsUserId).toBe('1');
  expect(queue.getQueue()).toHaveLength(1);
});

it('keeps finalized history across restarts and isolates accounts', async () => {
  queue.addTournamentUpload('t', 'Weekly');
  const [submitted] = await (async () => {
    api
      .mockResolvedValueOnce(reply({ collectionVersion: 1 }))
      .mockResolvedValueOnce(
        reply({ status: 'submitted', importRunIds: ['12'] }),
      );
    await queue.completeTournamentUpload({
      id: 't',
      name: 'Weekly',
      luckyStatsUserId: '1',
    });
    queue.db.close();
    queue = station();
    api.mockRejectedValueOnce(new Error('offline'));
    return queue.getTournamentUploads();
  })();
  expect(submitted).toMatchObject({
    status: 'submitted',
    importRunIds: ['12'],
  });
  queue.db.close();
  mockSettings.luckyStatsUserId = '2';
  queue = station();
  expect(await queue.getTournamentUploads()).toEqual([]);
});

it('queues the identical ZIP from a LAN-only copy on the sender', async () => {
  const callback = jest.fn();
  await writeReplays(
    '',
    { address: 'station' },
    [],
    Output.ZIP,
    [],
    [],
    'Finals',
    false,
    { startgg: context },
    callback,
  );
  expect(callback).toHaveBeenCalledWith(
    'Finals.zip',
    writeZip.mock.calls[0][1],
  );
});

it('patches the private ZIP when the offline ID resolves and leaves unrelated tournaments pending', async () => {
  const bracket = { ...context, set: { internalId: 7, id: null } };
  const zip = new ZipFile();
  zip.addBuffer(
    Buffer.from(JSON.stringify({ startgg: bracket })),
    'context.json',
  );
  zip.addBuffer(Buffer.from('game bytes'), 'game.slp');
  zip.end();
  await queue.enqueueZip(
    await buffer(zip.outputStream),
    'Finals.zip',
    'tournament/weekly',
    bracket,
    true,
  );
  queue.resolveOfflineSets('tournament/other', new Map([[7, 42]]));
  await queue.drainQueue();
  expect(api).not.toHaveBeenCalled();
  queue.resolveOfflineSets('tournament/weekly', new Map([[7, 42]]));
  api.mockResolvedValueOnce(reply({ error: 'rate_limited' }, 429));
  await queue.drainQueue();
  const [file] = queue.getQueue();
  expect(JSON.parse(api.mock.calls[0][1].body).setId).toBe('42');
  const archived = await yauzl.open(path.join(file.dirname, file.basename));
  try {
    const members = {};
    // eslint-disable-next-line no-restricted-syntax
    for await (const entry of archived)
      members[entry.filename] = await text(await entry.openReadStream());
    expect(JSON.parse(members['context.json']).startgg.set.id).toBe(42);
    expect(members['game.slp']).toBe('game bytes');
  } finally {
    await archived.close();
  }
});

it('turns an S3 socket failure into a retryable upload and requests fresh links', async () => {
  put.mockRestore();
  const https = jest.requireActual('https');
  const { PassThrough } = jest.requireActual('stream');
  jest.spyOn(https, 'request').mockImplementation(() => {
    const socket = new PassThrough();
    process.nextTick(() => socket.destroy(new Error('socket reset')));
    return socket;
  });
  await enqueue();
  api.mockResolvedValueOnce(reply(approval));
  await queue.drainQueue();
  expect(schedule).toHaveBeenCalled();
  expect(queue.getStatus().error.message).toContain(
    'Upload connection interrupted',
  );
  jest.spyOn(queue, 'putS3').mockResolvedValue();
  api
    .mockResolvedValueOnce(reply(approval))
    .mockResolvedValueOnce(reply(receipt));
  await queue.drainQueue();
  expect(api.mock.calls[1][0]).toMatch(/uploads\/u\/links$/);
  expect(queue.getQueue()).toHaveLength(0);
});

it('migrates existing queue and tournament rows without changing their owner or upload ID', async () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path.join(mockDir, 'replayreporter.sqlite3'));
  db.exec(`CREATE TABLE files(id INTEGER PRIMARY KEY, luckyStatsUserId TEXT, tournament TEXT, tournamentName TEXT, setId TEXT, dirname TEXT, basename TEXT, state INTEGER, uploadId TEXT);
    INSERT INTO files VALUES(1,'1','tournament/weekly','Weekly','42','/existing','Finals.zip',3,'original');
    CREATE TABLE tournamentUploads(id TEXT PRIMARY KEY,luckyStatsUserId TEXT,name TEXT);
    INSERT INTO tournamentUploads VALUES('t','1','Weekly')`);
  db.close();
  expect(queue.getQueue()[0]).toMatchObject({
    uploadId: 'original',
    idempotencyKey: expect.stringMatching(/^[0-9a-f]{32}$/),
    privateDir: null,
  });
  api.mockResolvedValueOnce(
    reply({ status: 'collecting', totalUploadedSets: 3, imports: [] }),
  );
  expect(await queue.getTournamentUploads()).toEqual([
    expect.objectContaining({
      id: 't',
      luckyStatsUserId: '1',
      totalUploadedSets: 3,
    }),
  ]);
  api.mockResolvedValueOnce(reply(receipt));
  await queue.drainQueue();
  expect(api.mock.calls.at(-1)[0]).toMatch(/uploads\/original\/complete$/);
});
