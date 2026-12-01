/* eslint-disable max-classes-per-file */
import { AddressInfo, Server } from 'net';
import express from 'express';
import GracefulShutdown from 'http-graceful-shutdown';
import { BrowserWindow, app, shell } from 'electron';
import Store from 'electron-store';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { createReadStream, mkdirSync } from 'fs';
import DatabaseContstructor, { Database } from 'better-sqlite3';
import path from 'path';
import { lstat, mkdir, rm, writeFile } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { request } from 'https';
import AsyncLock from 'async-lock';
import Bottleneck from 'bottleneck';
import patchOfflineContext from './offlineUploadZip';
import {
  CallbackServerStatus,
  LuckyFile,
  LuckyFileState,
  LuckyStatsStatus,
  LuckyStatsUser,
  LuckyStatusStatusCurrent,
  Context,
  RendererLuckyStatsTournamentUpload,
} from '../common/types';

const LOCK = new AsyncLock();
const LOCK_KEY = 'key';
const LOGIN_SCOPES = ['game-data:upload', 'game-data:status'];

class LuckyError extends Error {
  status: number;

  retryAfterMs = 0;

  statusText: string;

  data: any | undefined;

  constructor(
    status: number,
    statusText: string,
    data: any | undefined = undefined,
  ) {
    super(`${status}: ${statusText}`);
    this.status = status;
    this.statusText = statusText;
    this.data = data;
  }
}

type TournamentRow = {
  id: string;
  luckyStatsUserId: string;
  name: string;
  summary: string | null;
  checkedAt: number;
};

const luckyFetchLimiter = new Bottleneck({
  reservoir: 120,
  reservoirRefreshInterval: 60000,
  reservoirRefreshAmount: 120,
});

async function luckyFetch(
  accessToken: string,
  parryggApiKey: string,
  route: string,
  method: string,
  body?: any,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'X-App-Id': 'replay-reporter',
    'Content-Type': 'application/json',
  };
  if (parryggApiKey) {
    headers['X-Parry-API-Key'] = parryggApiKey;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  const response = await luckyFetchLimiter.schedule(() =>
    fetch(`https://luckystats.gg/api/integrations/v1/${route}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null,
    }),
  );
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const statusText =
      data?.error && typeof data.error === 'string'
        ? data.error
        : response.statusText;
    const error = new LuckyError(response.status, statusText, data);
    error.retryAfterMs =
      Number(response.headers.get('Retry-After')) * 1000 || 0;
    throw error;
  }
  return data;
}

async function computeSha256(filePath: string) {
  const input = createReadStream(filePath);
  const hash = createHash('sha256');

  // Connect the output of the `input` stream to the input of `hash`
  // and let Node.js do the streaming
  await pipeline(input, hash);

  return hash.digest('hex');
}

export default class LuckyStats {
  private mainWindow: BrowserWindow;

  private parryggApiKey: string;

  private store: Store<{
    luckyStatsAccessToken: string;
    luckyStatsUserId: string;
  }>;

  private accessToken: string;

  private userId: string;

  private server: Server | null;

  private callbackServerStatus: CallbackServerStatus;

  private challenge: string;

  private state: string;

  private accessTokenToUser: Map<string, LuckyStatsUser>;

  private db: Database | null;

  private current: LuckyStatusStatusCurrent | undefined;

  private error: { message: string; file: LuckyFile } | undefined;

  private progressLimiter: Bottleneck;

  private retryTimer?: ReturnType<typeof setTimeout>;

  private retryDelay = 1000;

  private startDrain() {
    this.drainQueue().catch((error) =>
      process.emitWarning(error instanceof Error ? error : String(error)),
    );
  }

  private retryLater(minDelay = 0) {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined;
        this.startDrain();
      },
      Math.max(minDelay, this.retryDelay),
    );
    this.retryDelay = Math.min(32000, this.retryDelay * 2);
  }

  constructor(mainWindow: BrowserWindow, parryggApiKey: string) {
    this.mainWindow = mainWindow;
    this.parryggApiKey = parryggApiKey;
    this.store = new Store<{
      luckyStatsAccessToken: string;
      luckyStatsUserId: string;
    }>();
    this.accessToken = this.store.get('luckyStatsAccessToken', '');
    this.userId = this.store.get('luckyStatsUserId', '');
    this.server = null;
    this.callbackServerStatus = CallbackServerStatus.STOPPED;
    this.challenge = '';
    this.state = '';
    this.accessTokenToUser = new Map();
    this.db = null;
    this.current = undefined;
    this.progressLimiter = new Bottleneck({
      minTime: 250,
      highWater: 0,
      strategy: Bottleneck.strategy.OVERFLOW,
    });

    this.startDrain();
  }

  updateParryggApiKey(parryggApiKey: string) {
    this.parryggApiKey = parryggApiKey;
  }

  async getUser(
    accessToken: string = this.accessToken,
  ): Promise<LuckyStatsUser | null> {
    if (!accessToken) {
      return null;
    }

    const cachedUser = this.accessTokenToUser.get(accessToken);
    if (cachedUser) {
      return cachedUser;
    }

    try {
      /*
        {
          user: { id: '21153', displayName: 'Nicolet' },
          startgg: {
            available: true,
            connected: true,
            linked: true,
            userId: '3775',
            handle: 'Nicolet'
          },
          parrygg: {
            linked: true,
            accounts: [
              {
                userId: "01965ba9-b131-7c7d-8c91-124c336e5ceb",
                gamerTag: "Nicolet",
                playerId: "792"
              }
            ]
          },
          profile: {
            id: '792',
            url: 'https://luckystats.gg/player/792',
            displayName: 'Nicolet',
            elo: 1482,
            eloRank: 50941,
            totalSets: 780,
            luckyRank: null,
            playerClass: null,
            mainCharacter: {
              id: 14,
              name: 'Marth',
              colorIndex: null,
              iconUrl: 'https://luckystats.gg/stockicons/9.png'
            },
            secondaryCharacter: null,
            dualMain: false,
            avatarUrl: 'https://luckystats.gg/stockicons/9.png'
          },
          appId: 'replay-reporter',
          workflow: 'per_set_until_tournament_finished',
          scopes: [ 'game-data:upload', 'game-data:status' ],
          limits: { maxFiles: 2000, maxBytes: 4294967296, dailyBytes: 21474836480 }
        }
      */
      let data: any;
      try {
        data = await luckyFetch(accessToken, this.parryggApiKey, 'me', 'GET');
      } catch (e: unknown) {
        if (e instanceof LuckyError) {
          if (e.status === 429 || (e.status >= 500 && e.status < 600)) {
            throw new Error(e.statusText);
          }
          return null;
        }
        throw e;
      }

      const displayName = data?.user?.displayName;
      const userId = data?.user?.id;
      if (
        !displayName ||
        typeof displayName !== 'string' ||
        !userId ||
        typeof userId !== 'string'
      ) {
        return null;
      }

      const startggUserId = data?.startgg?.userId;
      const startggHandle = data?.startgg?.handle;
      const parryggAccounts = data?.parrygg?.accounts;
      const user: LuckyStatsUser = {
        userId,
        displayName,
        startgg:
          startggUserId &&
          typeof startggUserId === 'string' &&
          startggHandle &&
          typeof startggHandle === 'string'
            ? {
                userId: startggUserId,
                handle: startggHandle,
              }
            : undefined,
        parrygg: Array.isArray(parryggAccounts) ? parryggAccounts : [],
      };
      if (accessToken === this.accessToken && !this.userId) {
        this.getDb()
          .prepare(
            'UPDATE files SET luckyStatsUserId = ? WHERE luckyStatsUserId = ?',
          )
          .run(userId, LuckyStats.pendingOwner(accessToken));
        this.store.set('luckyStatsUserId', userId);
        this.userId = userId;
        this.updateStatus();
        this.startDrain();
      }
      this.accessTokenToUser.set(accessToken, user);
      return user;
    } catch {
      return null;
    }
  }

  private static pendingOwner(token: string) {
    return `pending-${createHash('sha256').update(token).digest('hex')}`;
  }

  get connected() {
    return Boolean(this.accessToken);
  }

  getStatus(): LuckyStatsStatus {
    return {
      connected: Boolean(this.userId),
      queue: this.getQueue(),
      current: this.current,
      error: this.error,
    };
  }

  private updateStatus() {
    const status = this.getStatus();
    this.mainWindow.webContents.send('luckyStatsStatus', status);
  }

  private updateAccessTokenAndUser(
    accessToken: string,
    user: LuckyStatsUser | null,
  ) {
    this.retryDelay = 1000;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.current = undefined;
    this.error = undefined;
    this.accessToken = accessToken;
    this.store.set('luckyStatsAccessToken', this.accessToken);
    this.userId = user?.userId ?? '';
    this.store.set('luckyStatsUserId', this.userId);

    this.mainWindow.webContents.send('luckyStatsTournamentUploads', []);
    this.mainWindow.webContents.send('luckyStatsUser', user);
    if (user) {
      this.accessTokenToUser.set(accessToken, user);
    }
    this.updateStatus();
  }

  getCallbackServerStatus() {
    return this.callbackServerStatus;
  }

  private updateCallbackServerStatus(
    callbackServerStatus: CallbackServerStatus,
  ) {
    this.callbackServerStatus = callbackServerStatus;
    this.mainWindow.webContents.send(
      'callbackServerStatus',
      this.callbackServerStatus,
    );
  }

  private getRedirectUri() {
    if (
      !this.server ||
      this.callbackServerStatus !== CallbackServerStatus.STARTED
    ) {
      throw new Error('Must start callback server');
    }

    return `http://127.0.0.1:${
      (this.server.address() as AddressInfo).port
    }/lucky-stats/callback`;
  }

  async stopCallbackServer() {
    if (!this.server) {
      return;
    }

    await GracefulShutdown(this.server, {
      finally: () => {
        this.server = null;
        this.updateCallbackServerStatus(CallbackServerStatus.STOPPED);
        this.challenge = '';
        this.state = '';
      },
    })();
  }

  startCallbackServer() {
    if (this.server) {
      return;
    }

    this.updateCallbackServerStatus(CallbackServerStatus.STARTING);
    const expressApp = express();
    this.server = expressApp.listen(() => {
      if (!this.server) {
        throw new Error('unreachable');
      }

      this.updateCallbackServerStatus(CallbackServerStatus.STARTED);
      this.login();
    });

    this.state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    this.challenge = createHash('sha256').update(verifier).digest('base64url');
    expressApp.get('/lucky-stats/callback', async (req, res) => {
      const { code, error, state } = req.query;
      if (
        error ||
        typeof code !== 'string' ||
        !/^[a-f0-9]{64}$/.test(code) ||
        typeof state !== 'string' ||
        state !== this.state
      ) {
        res.status(400).send('Invalid login callback');
        return;
      }

      try {
        const response = await fetch(
          'https://luckystats.gg/api/integrations/desktop/token',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: new URLSearchParams({
              grant_type: 'authorization_code',
              client_id: 'replay-reporter',
              redirect_uri: this.getRedirectUri(),
              code,
              code_verifier: verifier,
            }).toString(),
            redirect: 'error',
          },
        );

        if (response.headers.get('x-vercel-mitigated') === 'challenge') {
          res
            .status(400)
            .send(
              'Lucky Stats is blocking desktop login. Contact Lucky Stats support',
            );
          return;
        }

        if (!response.ok) {
          let message = '';
          try {
            const data = await response.json();
            if (data.error === 'key_limit_reached') {
              message =
                'Revoke an unused key in Lucky Stats Account → API keys, then try again';
            } else if (data.error === 'invalid_grant') {
              message = 'Login expired. Start a new login';
            } else if (data.error === 'invalid_client') {
              message = 'Lucky Stats has disabled this app connection';
            } else {
              message = `Unexpected LuckyStats error: ${data.error}`;
            }
          } catch {
            message = 'Login could not be completed. Please try again';
          }
          res.status(400).send(message);
          return;
        }

        try {
          const data = await response.json();
          const accessToken = data.access_token;
          const { scope } = data;
          const tokenType = data.token_type;
          if (
            tokenType !== 'Bearer' ||
            typeof accessToken !== 'string' ||
            !/^l7u_[a-f0-9]{64}$/.test(accessToken) ||
            typeof scope !== 'string'
          ) {
            res.status(400).send('Invalid token response. Please try again');
            return;
          }
          const scopes = new Set(scope.split(' '));
          if (LOGIN_SCOPES.some((loginScope) => !scopes.has(loginScope))) {
            res.status(400).send('Invalid scopes response. Please try again');
            return;
          }

          const newUser = await this.getUser(accessToken);
          if (newUser === null) {
            res
              .status(400)
              .send('Login could not be completed. Please try again');
            return;
          }

          await LOCK.acquire(LOCK_KEY, async () =>
            this.updateAccessTokenAndUser(accessToken, newUser),
          );
          this.startDrain();
          res
            .status(200)
            .send(
              'Success! You can close this tab and return to Replay Reporter for Slippi.',
            );
          this.stopCallbackServer();
        } catch {
          res
            .status(400)
            .send(
              'Lucky Stats returned an invalid connection. Please try again',
            );
        }
      } catch (e: unknown) {
        res.status(503).send(e instanceof Error ? e.message : e);
      }
    });
  }

  private updateLoggingIn(loggingIn: boolean) {
    this.mainWindow.webContents.send('luckyStatsLoggingIn', loggingIn);
  }

  async login() {
    this.updateLoggingIn(true);
    const params = new URLSearchParams({
      client_id: 'replay-reporter',
      response_type: 'code',
      scope: LOGIN_SCOPES.join(' '),
      redirect_uri: this.getRedirectUri(),
      state: this.state,
      code_challenge: this.challenge,
      code_challenge_method: 'S256',
    });
    await shell.openExternal(`https://luckystats.gg/account/connect?${params}`);
    this.updateLoggingIn(false);
  }

  logout() {
    return LOCK.acquire(LOCK_KEY, async () => {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.current = undefined;
      this.error = undefined;
      this.updateAccessTokenAndUser('', null);
    });
  }

  private getDb() {
    if (!this.db) {
      const userDataPath = app.getPath('userData');
      mkdirSync(userDataPath, { recursive: true });
      this.db = new DatabaseContstructor(
        path.join(userDataPath, 'replayreporter.sqlite3'),
      );
      this.db.pragma('journal_mode = WAL');
      this.db
        .prepare(
          `CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY,
            luckyStatsUserId TEXT,
            tournament TEXT,
            tournamentName TEXT,
            setId TEXT,
            dirname TEXT,
            basename TEXT,
            state INTEGER,
            uploadId TEXT
          )`,
        )
        .run();
      this.db
        .prepare(
          `CREATE TABLE IF NOT EXISTS tournamentUploads (
            id TEXT PRIMARY KEY,
            luckyStatsUserId TEXT,
            name TEXT
          )`,
        )
        .run();
      const columns = this.db.pragma('table_info(files)') as { name: string }[];
      this.db.transaction(() => {
        ['idempotencyKey', 'offlineId', 'privateDir'].forEach((column) => {
          if (!columns.some((c) => c.name === column))
            this.db!.exec(`ALTER TABLE files ADD COLUMN ${column} TEXT`);
        });
        this.db!.exec(
          'UPDATE files SET idempotencyKey = lower(hex(randomblob(16))) WHERE idempotencyKey IS NULL',
        );
        // A shared tournament can appear in multiple local accounts.
        const batchColumns = this.db!.pragma(
          'table_info(tournamentUploads)',
        ) as { name: string; pk: number }[];
        if (!batchColumns.find((c) => c.name === 'luckyStatsUserId')?.pk) {
          this.db!
            .exec(`ALTER TABLE tournamentUploads RENAME TO oldTournamentUploads;
            CREATE TABLE tournamentUploads (id TEXT, luckyStatsUserId TEXT, name TEXT, summary TEXT, checkedAt INTEGER DEFAULT 0, PRIMARY KEY (id, luckyStatsUserId));
            INSERT INTO tournamentUploads (id, luckyStatsUserId, name) SELECT id, luckyStatsUserId, name FROM oldTournamentUploads;
            DROP TABLE oldTournamentUploads`);
        }
      })();
    }
    return this.db;
  }

  getQueue() {
    if (!this.accessToken) {
      return [];
    }

    if (!this.userId) {
      return [];
    }

    const luckyFiles = this.getDb()
      .prepare(
        'SELECT * FROM files WHERE luckyStatsUserId = @userId ORDER BY id',
      )
      .all({ userId: this.userId }) as LuckyFile[];
    return luckyFiles;
  }

  async drainQueue() {
    // Release the lock between files so queued cancellation and logout can run.
    // eslint-disable-next-line no-await-in-loop
    while (await LOCK.acquire(LOCK_KEY, () => this.drainOne())) {
      // The next iteration reads the persisted row again.
    }
  }

  private async drainOne() {
    if (this.retryTimer || !this.accessToken) return false;
    if (!this.userId && !(await this.getUser())) {
      this.retryLater(30000);
      return false;
    }
    const file = this.getQueue().find(
      (f) => f.setId || f.state === LuckyFileState.CANCEL,
    );
    if (!file) {
      this.updateCurrentSuccess(undefined);
      return false;
    }
    try {
      if (file.state === LuckyFileState.CANCEL) await this.cancelFile(file);
      else await this.upload(file);
      this.retryDelay = 1000;
      return true;
    } catch (e) {
      this.current = undefined;
      this.error = {
        message: e instanceof Error ? e.message : 'Upload failed',
        file,
      };
      this.updateStatus();
      if (
        e instanceof LuckyError &&
        (e.status === 429 ||
          e.status >= 500 ||
          e.status === 410 ||
          e.statusText === 'tournament_finalized' ||
          e.statusText === 'collection_changed' ||
          e.statusText === 's3_link_expired')
      ) {
        this.retryLater(e.retryAfterMs);
      } else if (e instanceof TypeError && e.message === 'fetch failed') {
        this.retryLater();
      }
      return false;
    }
  }

  async enqueueZip(
    zip: Buffer,
    basename: string,
    tournament: string,
    context: NonNullable<Context['startgg']>,
    offline: boolean,
  ) {
    const token = this.accessToken;
    if (!token) throw new Error('Connect to Lucky Stats and copy again');
    const originalOwner = this.userId;
    const offlineId =
      offline && !context.set.id ? String(context.set.internalId) : null;
    const setId = tournament.startsWith('parry:')
      ? String(context.set.internalId)
      : String(context.set.id ?? '');
    const dirname = path.join(
      app.getPath('userData'),
      'lucky-uploads',
      randomUUID(),
    );
    const db = this.getDb();
    await mkdir(dirname, { recursive: true, mode: 0o700 });
    try {
      await writeFile(path.join(dirname, basename), zip, {
        flag: 'wx',
        mode: 0o600,
      });
      const owner =
        this.userId && this.accessToken === token
          ? this.userId
          : originalOwner ||
            this.accessTokenToUser.get(token)?.userId ||
            LuckyStats.pendingOwner(token);
      db.prepare(
        `INSERT INTO files (luckyStatsUserId, tournament, tournamentName, setId, dirname, basename,
        state, uploadId, idempotencyKey, privateDir, offlineId) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`,
      ).run(
        owner,
        tournament,
        context.tournament.name,
        setId,
        dirname,
        basename,
        LuckyFileState.APPROVE,
        randomUUID(),
        dirname,
        offlineId,
      );
    } catch (error) {
      await rm(dirname, { recursive: true, force: true });
      throw error;
    }
    this.updateStatus();
    this.startDrain();
  }

  resolveOfflineSets(tournament: string, ids: Map<number, number>) {
    if (!ids.size) return;
    const db = this.getDb();
    const pending = db
      .prepare(
        "SELECT id, offlineId FROM files WHERE tournament = ? AND setId = '' AND offlineId IS NOT NULL",
      )
      .all(tournament) as { id: number; offlineId: string }[];
    const update = db.prepare('UPDATE files SET setId = ? WHERE id = ?');
    let changed = false;
    db.transaction(() => {
      pending.forEach((file) => {
        const id = ids.get(Number(file.offlineId));
        if (id) {
          update.run(String(id), file.id);
          changed = true;
        }
      });
    })();
    if (changed) {
      this.updateStatus();
      this.startDrain();
    }
  }

  private async discardFile(file: LuckyFile) {
    this.getDb().prepare('DELETE FROM files WHERE id = ?').run(file.id);
    if (file.privateDir)
      await rm(file.privateDir, { recursive: true, force: true });
  }

  private updateCurrentSuccess(current: LuckyStatusStatusCurrent | undefined) {
    this.current = current;
    this.error = undefined;
    this.updateStatus();
  }

  private updateCurrentProgress(progress: number) {
    if (!this.current) {
      return;
    }

    this.current.progress = progress;
    this.progressLimiter
      .schedule(() => {
        this.updateStatus();
        return Promise.resolve();
      })
      .catch(() => {});
  }

  private putS3(file: LuckyFile, url: string, method: string, headers: any) {
    return new Promise<void>((resolve, reject) => {
      let progress = 0;
      const input = createReadStream(path.join(file.dirname, file.basename));
      const req = request(url, { method, headers }, (res) => {
        res.resume();
        const statusCode = res.statusCode ?? 0;
        if ((statusCode >= 200 && statusCode < 300) || statusCode === 412) {
          resolve();
        } else {
          reject(
            new LuckyError(
              statusCode,
              statusCode === 403 ? 's3_link_expired' : res.statusMessage ?? '',
            ),
          );
        }
      });
      req.on('error', () =>
        reject(new LuckyError(503, 'Upload connection interrupted')),
      );
      req.on('close', () => {
        input.destroy();
      });
      input.on('error', () => {
        req.destroy();
        reject(new Error('Queued game data could not be read'));
      });
      input.on('data', (chunk) => {
        progress += chunk.length;
        this.updateCurrentProgress(progress);
      });
      input.pipe(req);
    });
  }

  /*
    {
      "tournamentUploadId": "874bb6a9-32ad-4e08-b0a8-73658329ca07",
      "tournament": "tournament/test-tournament-sorry",
      "collectionVersion": 1,
      "totalUploadedSets": 2,
      "inFlightUploads": 0,
      "contributions": [
        {
          "keyPrefix": "l7u_1f325a99",
          "uploadedSets": 2
        }
      ],
      "autoFinishIdleHours": 6,
      "lastActivityAt": "2026-11-24T23:24:25.581Z",
      "finalizedBy": null,
      "status": "collecting",
      "finalizedAt": null,
      "sets": [
        {
          "setId": "108932230",
          "uploadId": "ff8d61ed-1df0-4697-8ec1-db89be225570",
          "revision": "40",
          "status": "staged"
        },
        {
          "setId": "108932232",
          "uploadId": "9b26e6f4-2bda-4200-b121-76cad95887f1",
          "revision": "39",
          "status": "staged"
        }
      ],
      "imports": [],
      "pollAfterSeconds": 15
    }
  */
  private async getTournamentUpload(id: string) {
    const data = await luckyFetch(
      this.accessToken,
      this.parryggApiKey,
      `tournaments/${id}`,
      'GET',
    );
    return data;
  }

  async getTournamentUploads(): Promise<RendererLuckyStatsTournamentUpload[]> {
    if (!this.accessToken) {
      return [];
    }

    if (!this.userId) {
      return [];
    }

    const token = this.accessToken;
    const { userId } = this;
    const db = this.getDb();
    const rows = db
      .prepare(
        'SELECT * FROM tournamentUploads WHERE luckyStatsUserId = ? ORDER BY checkedAt, id',
      )
      .all(userId) as TournamentRow[];
    // Bound status traffic even on stations with years of tournament history.
    await Promise.all(
      rows
        .filter((row) => Date.now() - row.checkedAt >= 15000)
        .slice(0, 4)
        .map(async (row) => {
          const checked = Date.now();
          db.prepare(
            'UPDATE tournamentUploads SET checkedAt = ? WHERE id = ? AND luckyStatsUserId = ?',
          ).run(checked, row.id, userId);
          try {
            const { imports, status, totalUploadedSets } =
              await this.getTournamentUpload(row.id);
            const importRunIds = Array.isArray(imports)
              ? imports
                  .map((run) => run.importRunId)
                  .filter((id) => typeof id === 'string')
              : [];
            const summary = JSON.stringify({
              status,
              totalUploadedSets,
              importRunIds,
            });
            db.prepare(
              'UPDATE tournamentUploads SET summary = ? WHERE id = ? AND luckyStatsUserId = ? AND checkedAt = ?',
            ).run(summary, row.id, userId, checked);
          } catch {
            // Keep the last known status available while disconnected.
          }
        }),
    );
    if (this.accessToken !== token) return [];
    return (
      db
        .prepare(
          'SELECT * FROM tournamentUploads WHERE luckyStatsUserId = ? ORDER BY rowid DESC',
        )
        .all(userId) as TournamentRow[]
    ).map((row) => ({
      id: row.id,
      luckyStatsUserId: userId,
      name: row.name,
      status: 'unknown',
      importRunIds: [],
      ...(row.summary ? JSON.parse(row.summary) : {}),
    }));
  }

  private async updateTournamentUploads() {
    this.mainWindow.webContents.send(
      'luckyStatsTournamentUploads',
      await this.getTournamentUploads(),
    );
  }

  private addTournamentUpload(id: string, name: string) {
    if (!this.accessToken) {
      return;
    }

    this.getDb()
      .prepare(
        `INSERT INTO tournamentUploads (
          id, luckyStatsUserId, name
        ) VALUES (
          @id, @userId, @name
        ) ON CONFLICT (id, luckyStatsUserId) DO UPDATE SET name = excluded.name, checkedAt = 0`,
      )
      .run({ id, userId: this.userId, name });
  }

  /*
    {
      tournamentUploadId: '874bb6a9-32ad-4e08-b0a8-73658329ca07',
      status: 'submitted',
      collectionVersion: 1,
      importRunIds: [ '1181' ],
      statusUrl: '/api/integrations/v1/tournaments/874bb6a9-32ad-4e08-b0a8-73658329ca07',
      pollAfterSeconds: 15
    }
  */
  async completeTournamentUpload(
    tournamentUpload: RendererLuckyStatsTournamentUpload,
  ) {
    if (!this.accessToken) {
      throw new Error('Must connect to LuckyStats');
    }

    const owner = this.userId;
    if (owner !== tournamentUpload.luckyStatsUserId)
      throw new Error('Account changed');
    const token = this.accessToken;
    const { collectionVersion } = await this.getTournamentUpload(
      tournamentUpload.id,
    );
    if (!Number.isInteger(collectionVersion)) {
      throw new Error(`Invalid collectionVersion: ${collectionVersion}`);
    }

    const { importRunIds } = await luckyFetch(
      token,
      this.parryggApiKey,
      `tournaments/${tournamentUpload.id}/complete`,
      'POST',
      {
        collectionVersion,
        uploadName: tournamentUpload.name,
      },
    );

    this.getDb()
      .prepare(
        'UPDATE tournamentUploads SET summary = ?, checkedAt = 0 WHERE id = ? AND luckyStatsUserId = ?',
      )
      .run(
        JSON.stringify({
          status: 'submitted',
          importRunIds: importRunIds ?? [],
        }),
        tournamentUpload.id,
        owner,
      );
    if (token !== this.accessToken) return;
    if (Array.isArray(importRunIds)) {
      await LuckyStats.openImports({
        ...tournamentUpload,
        importRunIds: importRunIds.filter((id) => typeof id === 'string'),
      });
    }
    await this.updateTournamentUploads();
  }

  static openImports(tournamentUpload: RendererLuckyStatsTournamentUpload) {
    return Promise.all(
      tournamentUpload.importRunIds.map((importRunId) =>
        shell.openExternal(
          `https://luckystats.gg/replays/import/${importRunId}`,
        ),
      ),
    );
  }

  /*
    {
      "uploadId": "9b26e6f4-2bda-4200-b121-76cad95887f1",
      "tournamentUploadId": "874bb6a9-32ad-4e08-b0a8-73658329ca07",
      "setId": "108932232",
      "revision": "39",
      "status": "awaiting_upload",
      "sessionExpiresAt": "2026-11-25T01:28:16.838Z",
      "linksExpireAt": "2026-11-24T01:43:17.770Z",
      "files": [
        {
          "path": "Bracket WR1 - Seed 6 (Marth) vs Seed 13 (Luigi).zip",
          "method": "PUT",
          "url": "https://lucky-stats-slps.s3.us-west-2.amazonaws.com/replay-direct-uploads/21153/integrations/9b26e6f4-2bda-4200-b121-76cad95887f1/0?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIA4HYMSVN2QUCBWUWH%2F20261124%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=20261124T012817Z&X-Amz-Expires=900&X-Amz-Signature=8faeb3dd36afe74352c7abda32b7084f7c86a78250abfa1cd1353c8b4e73a88a&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match%3Bx-amz-checksum-sha256&x-id=PutObject",
          "headers": {
            "Content-Type": "application/zip",
            "Content-Length": "812199",
            "x-amz-checksum-sha256": "Lecn+umJpLAEpkx9ca48+GMJ/A4YatEwQ2X7EBsrYHI=",
            "If-None-Match": "*"
          }
        }
      ]
    }
  */
  private parseLinks(data: any, tournamentName: string) {
    const { uploadId, tournamentUploadId, files } = data;
    if (
      !uploadId ||
      typeof uploadId !== 'string' ||
      !tournamentUploadId ||
      typeof tournamentUploadId !== 'string' ||
      !Array.isArray(files) ||
      files.length !== 1
    ) {
      throw new Error(`bad links response: ${JSON.stringify(data)}`);
    }
    const { method, url, headers } = files[0];
    if (
      !method ||
      typeof method !== 'string' ||
      !url ||
      typeof url !== 'string' ||
      !headers ||
      typeof headers !== 'object' ||
      Array.isArray(headers) ||
      Object.getOwnPropertySymbols(headers).length > 0 ||
      Object.getOwnPropertyNames(headers).some(
        (prop) => typeof headers[prop] !== 'string',
      )
    ) {
      throw new Error(`bad links response: ${JSON.stringify(data)}`);
    }
    this.addTournamentUpload(tournamentUploadId, tournamentName);
    return { uploadId, method, url, headers };
  }

  private resetLuckyFileState(luckyFile: LuckyFile) {
    this.getDb()
      .prepare(
        'UPDATE files SET state = @state, uploadId = @uploadId, idempotencyKey = lower(hex(randomblob(16))) WHERE id = @id',
      )
      .run({
        state: LuckyFileState.APPROVE,
        uploadId: '',
        id: luckyFile.id,
      });
  }

  private async maybeHandle409(e: unknown) {
    if (
      e instanceof LuckyError &&
      e.status === 409 &&
      e.statusText === 'tournament_finalized'
    ) {
      const tournamentUploadId = e.data?.tournamentUploadId;
      const collectionVersion = e.data?.collectionVersion;
      if (
        tournamentUploadId &&
        typeof tournamentUploadId === 'string' &&
        Number.isInteger(collectionVersion)
      ) {
        await luckyFetch(
          this.accessToken,
          this.parryggApiKey,
          `tournaments/${tournamentUploadId}/reopen`,
          'POST',
          {
            collectionVersion,
          },
        );
      }
    }
  }

  private maybeHandle410(e: unknown, luckyFile: LuckyFile) {
    if (e instanceof LuckyError && e.status === 410) {
      this.resetLuckyFileState(luckyFile);
    }
  }

  private async upload(luckyFile: LuckyFile) {
    if (!this.accessToken) {
      throw new Error('Must connect to LuckyStats');
    }

    this.updateCurrentSuccess({
      file: luckyFile,
      progress: 0,
      size: 0,
    });

    if (
      luckyFile.state === LuckyFileState.APPROVE ||
      luckyFile.state === LuckyFileState.UPLOAD
    ) {
      const filePath = path.join(luckyFile.dirname, luckyFile.basename);
      if (luckyFile.offlineId) {
        await patchOfflineContext(
          filePath,
          luckyFile.offlineId,
          Number(luckyFile.setId),
        );
        this.getDb()
          .prepare('UPDATE files SET offlineId = NULL WHERE id = ?')
          .run(luckyFile.id);
      }
      const { size } = await lstat(filePath);
      let method: string = '';
      let url: string = '';
      let headers: any = {};
      if (luckyFile.state === LuckyFileState.APPROVE) {
        const sha256 = await computeSha256(filePath);
        try {
          const data = await luckyFetch(
            this.accessToken,
            this.parryggApiKey,
            'uploads',
            'POST',
            {
              tournament: luckyFile.tournament,
              setId: luckyFile.setId,
              files: [
                {
                  path: luckyFile.basename,
                  size,
                  sha256,
                },
              ],
            },
            luckyFile.idempotencyKey,
          );
          if (data.handoffAccepted === true || data.status === 'superseded') {
            this.addTournamentUpload(
              data.tournamentUploadId,
              luckyFile.tournamentName,
            );
            await this.discardFile(luckyFile);
            return;
          }
          ({
            uploadId: luckyFile.uploadId,
            method,
            url,
            headers,
          } = this.parseLinks(data, luckyFile.tournamentName));
        } catch (e: unknown) {
          await this.maybeHandle409(e);
          this.maybeHandle410(e, luckyFile);
          throw e;
        }

        this.getDb()
          .prepare(
            'UPDATE files SET state = @state, uploadId = @uploadId WHERE id = @id',
          )
          .run({
            state: LuckyFileState.UPLOAD,
            uploadId: luckyFile.uploadId,
            id: luckyFile.id,
          });
      } else {
        // LuckyFileState.UPLOAD
        try {
          const data = await luckyFetch(
            this.accessToken,
            this.parryggApiKey,
            `uploads/${luckyFile.uploadId}/links`,
            'POST',
          );
          ({ method, url, headers } = this.parseLinks(
            data,
            luckyFile.tournamentName,
          ));
        } catch (e: unknown) {
          await this.maybeHandle409(e);
          this.maybeHandle410(e, luckyFile);
          throw e;
        }
      }
      this.updateCurrentSuccess({
        file: luckyFile,
        progress: 0,
        size,
      });

      await this.putS3(luckyFile, url, method, headers);
      this.getDb()
        .prepare('UPDATE files SET state = @state WHERE id = @id')
        .run({ state: LuckyFileState.HANDOFF, id: luckyFile.id });
      this.updateCurrentSuccess({
        file: luckyFile,
        progress: 0,
        size: 0,
      });
    }

    let completeData: any | undefined;
    try {
      completeData = await luckyFetch(
        this.accessToken,
        this.parryggApiKey,
        `uploads/${luckyFile.uploadId}/complete`,
        'POST',
      );
    } catch (e: unknown) {
      await this.maybeHandle409(e);
      this.maybeHandle410(e, luckyFile);
      throw e;
    }

    const { handoffAccepted, tournamentUploadId } = completeData;
    if (
      handoffAccepted !== true ||
      !tournamentUploadId ||
      typeof tournamentUploadId !== 'string'
    ) {
      throw new Error(
        `invalid complete response: ${JSON.stringify(completeData)}`,
      );
    }

    this.addTournamentUpload(tournamentUploadId, luckyFile.tournamentName);
    await this.discardFile(luckyFile);
    this.updateCurrentSuccess(undefined);
    this.updateTournamentUploads().catch(() => {});
  }

  private async cancelFile(file: LuckyFile) {
    if (file.uploadId) {
      try {
        await luckyFetch(
          this.accessToken,
          this.parryggApiKey,
          `uploads/${file.uploadId}`,
          'DELETE',
        );
      } catch (e) {
        if (!(e instanceof LuckyError && [404, 410].includes(e.status)))
          throw e;
      }
    }
    await this.discardFile(file);
  }

  private async removeMatching(matches: (file: LuckyFile) => boolean) {
    await LOCK.acquire(LOCK_KEY, async () => {
      const files = this.getQueue().filter(matches);
      const db = this.getDb();
      const mark = db.prepare('UPDATE files SET state = ? WHERE id = ?');
      db.transaction(() =>
        files.forEach((file) => mark.run(LuckyFileState.CANCEL, file.id)),
      )();
      // Cancel and checkpoint each row before moving to the next.
      /* eslint-disable no-restricted-syntax, no-await-in-loop */
      for (const file of files) {
        await this.cancelFile(file);
      }
      /* eslint-enable no-restricted-syntax, no-await-in-loop */
    });
    this.updateCurrentSuccess(undefined);
    this.startDrain();
  }

  removeUpload(id: number) {
    return this.removeMatching((file) => file.id === id);
  }

  removeUploads(tournament: string) {
    return this.removeMatching((file) => file.tournament === tournament);
  }
}
