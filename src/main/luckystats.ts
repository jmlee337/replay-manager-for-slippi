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
import { lstat } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { request } from 'https';
import AsyncLock from 'async-lock';
import Bottleneck from 'bottleneck';
import {
  CallbackServerStatus,
  LuckyFile,
  LuckyFileState,
  LuckyStatsStatus,
  LuckyStatsUser,
  LuckyStatusStatusCurrent,
  RendererLuckyStatsTournamentUpload,
} from '../common/types';

const LOCK = new AsyncLock();
const LOCK_KEY = 'key';
const LOGIN_SCOPES = ['game-data:upload', 'game-data:status'];

class LuckyError extends Error {
  status: number;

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

type DbLuckyStatsTournamentUpload = Omit<
  RendererLuckyStatsTournamentUpload,
  'importRunIds' | 'liveUrl'
>;

type DbCompleted = {
  tournament: string;
  luckyStatsUserId: string;
  completed: number;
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
  const data = await response.json();
  if (!response.ok) {
    let statusText =
      data.error && typeof data.error === 'string'
        ? data.error
        : response.statusText;
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      if (retryAfter) {
        statusText += ` Retry-After: ${retryAfter} seconds`;
      }
    }
    throw new LuckyError(response.status, statusText, data);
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

function wait(timeoutMs: number) {
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, timeoutMs);
  });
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
function parseLinks(data: any) {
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
  return { uploadId, method, url, headers };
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

  private cachedUser: LuckyStatsUser | null;

  private db: Database | null;

  private current: LuckyStatusStatusCurrent | undefined;

  private error: { message: string; file: LuckyFile } | undefined;

  private progressLimiter: Bottleneck;

  private idToCompletedTournamentUpload: Map<
    string,
    RendererLuckyStatsTournamentUpload
  >;

  private lastTournament: string;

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
    this.cachedUser = null;
    this.db = null;
    this.current = undefined;
    this.progressLimiter = new Bottleneck({
      minTime: 250,
      highWater: 0,
      strategy: Bottleneck.strategy.OVERFLOW,
    });
    this.idToCompletedTournamentUpload = new Map();
    this.lastTournament = '';

    this.drainQueue();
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

    if (this.cachedUser) {
      return this.cachedUser;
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
      this.cachedUser = user;
      return user;
    } catch {
      return null;
    }
  }

  getStatus(): LuckyStatsStatus {
    let completed = 0;
    if (this.userId) {
      const tournament = this.current
        ? this.current.file.tournament
        : this.lastTournament;
      if (tournament) {
        const dbCompleted = this.getDb()
          .prepare(
            'SELECT * FROM completed WHERE tournament = @tournament AND luckyStatsUserId = @userId',
          )
          .get({
            tournament,
            userId: this.userId,
          }) as DbCompleted | undefined;
        if (dbCompleted) {
          ({ completed } = dbCompleted);
        }
      }
    }
    return {
      connected: Boolean(this.userId),
      queue: this.getQueue(),
      current: this.current,
      error: this.error,
      completed,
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
    this.accessToken = accessToken;
    this.store.set('luckyStatsAccessToken', this.accessToken);
    this.userId = user?.userId ?? '';
    this.store.set('luckyStatsUserId', this.userId);

    this.mainWindow.webContents.send('luckyStatsUser', user);
    this.cachedUser = user;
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

          this.updateAccessTokenAndUser(accessToken, newUser);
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
    LOCK.acquire(LOCK_KEY, () => {
      if (this.getQueue().length > 0) {
        throw new Error('Please complete pending uploads before logging out');
      }

      this.updateAccessTokenAndUser('', null);
      this.idToCompletedTournamentUpload.clear();
      this.lastTournament = '';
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
            uploadId TEXT,
            idempotencyKey TEXT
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
      this.db
        .prepare(
          `CREATE TABLE IF NOT EXISTS completed (
            tournament TEXT,
            luckyStatsUserId TEXT,
            completed INTEGER,
            PRIMARY KEY (tournament, luckyStatsUserId)
          )`,
        )
        .run();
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
      .prepare('SELECT * FROM files WHERE luckyStatsUserId = @userId')
      .all({ userId: this.userId }) as LuckyFile[];
    return luckyFiles;
  }

  drainQueue() {
    return LOCK.acquire(LOCK_KEY, async () => {
      let timeoutMs = 0;

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const files = this.getQueue();
        if (files.length === 0) {
          this.error = undefined;
          return;
        }

        const [file] = files;
        try {
          // eslint-disable-next-line no-await-in-loop
          await this.upload(file);
          timeoutMs = 0;
        } catch (e: unknown) {
          if (
            e instanceof LuckyError &&
            ((e.status === 409 && e.statusText === 'tournament_finalized') ||
              e.status === 410 ||
              (e.status >= 500 && e.status < 600))
          ) {
            if (timeoutMs === 0) {
              timeoutMs = 1000;
            } else if (timeoutMs < 32000) {
              timeoutMs *= 2;
            }
            // eslint-disable-next-line no-await-in-loop
            await wait(timeoutMs);
            // eslint-disable-next-line no-continue
            continue;
          }

          this.current = undefined;
          this.error = {
            message: e instanceof Error ? e.message : 'unknown',
            file,
          };
          this.updateStatus();
          return;
        }
      }
    });
  }

  enqueue(
    files: Omit<
      LuckyFile,
      'id' | 'luckyStatsUserId' | 'state' | 'uploadId' | 'idempotencyKey'
    >[],
  ) {
    if (!this.accessToken) {
      return;
    }

    if (!this.userId) {
      return;
    }

    const db = this.getDb();
    db.transaction(() => {
      files.forEach((file) => {
        const luckyFile: Omit<LuckyFile, 'id'> = {
          ...file,
          luckyStatsUserId: this.userId,
          state: LuckyFileState.APPROVE,
          uploadId: '',
          idempotencyKey: randomUUID(),
        };
        db.prepare(
          `INSERT INTO files (
            luckyStatsUserId,
            tournament,
            tournamentName,
            setId,
            dirname,
            basename,
            state,
            uploadId,
            idempotencyKey
          ) values (
            @luckyStatsUserId,
            @tournament,
            @tournamentName,
            @setId,
            @dirname,
            @basename,
            @state,
            @uploadId,
            @idempotencyKey
          )`,
        ).run(luckyFile);
      });
    })();
    this.updateStatus();
    this.drainQueue();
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
          reject(new LuckyError(statusCode, res.statusMessage ?? ''));
        }
      });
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

    const dbTournamentUploads = this.getDb()
      .prepare(
        'SELECT * FROM tournamentUploads WHERE luckyStatsUserId = @userId',
      )
      .all({ userId: this.userId }) as DbLuckyStatsTournamentUpload[];
    const rendererTournamentUploads = await Promise.all(
      dbTournamentUploads.map(
        async (
          dbTournamentUpload,
        ): Promise<RendererLuckyStatsTournamentUpload> => {
          const { imports, status, liveUrl } = await this.getTournamentUpload(
            dbTournamentUpload.id,
          );
          const importRunIds =
            Array.isArray(imports) &&
            imports.every(
              ({ importRunId }) =>
                importRunId && typeof importRunId === 'string',
            )
              ? imports.map(({ importRunId }) => importRunId)
              : [];
          return {
            ...dbTournamentUpload,
            importRunIds,
            liveUrl: liveUrl ?? '',
            status: status && typeof status === 'string' ? status : 'unknown',
          };
        },
      ),
    );
    const tournamentUploadsToDelete = rendererTournamentUploads.filter(
      (tournamentUpload) => tournamentUpload.status === 'submitted',
    );
    rendererTournamentUploads.push(
      ...Array.from(this.idToCompletedTournamentUpload.values()),
    );

    tournamentUploadsToDelete.forEach((tournamentUpload) => {
      this.idToCompletedTournamentUpload.set(
        tournamentUpload.id,
        tournamentUpload,
      );
      this.getDb()
        .prepare('DELETE FROM tournamentUploads WHERE id = @id')
        .run({ id: tournamentUpload.id });
    });
    return rendererTournamentUploads;
  }

  private async updateTournamentUploads() {
    this.mainWindow.webContents.send(
      'luckyStatsTournamentUploads',
      await this.getTournamentUploads(),
    );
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

    const { collectionVersion } = await this.getTournamentUpload(
      tournamentUpload.id,
    );
    if (!Number.isInteger(collectionVersion)) {
      throw new Error(`Invalid collectionVersion: ${collectionVersion}`);
    }

    const { importRunIds } = await luckyFetch(
      this.accessToken,
      this.parryggApiKey,
      `tournaments/${tournamentUpload.id}/complete`,
      'POST',
      {
        collectionVersion,
        uploadName: tournamentUpload.name,
      },
    );
    if (Array.isArray(importRunIds)) {
      importRunIds.forEach((importRunId) => {
        if (importRunId && typeof importRunId === 'string') {
          shell.openExternal(
            `https://luckystats.gg/replays/import/${importRunId}`,
          );
        }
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

  private resetLuckyFileState(luckyFile: LuckyFile) {
    this.getDb()
      .prepare(
        `UPDATE files
          SET
            state = @state,
            uploadId = @uploadId,
            idempotencyKey = @idempotencyKey
          WHERE id = @id`,
      )
      .run({
        state: LuckyFileState.APPROVE,
        uploadId: '',
        idempotencyKey: randomUUID(),
        id: luckyFile.id,
      });
  }

  private async maybeHandle409(e: unknown, luckyFile: LuckyFile) {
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
        this.resetLuckyFileState(luckyFile);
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
          ({
            uploadId: luckyFile.uploadId,
            method,
            url,
            headers,
          } = parseLinks(data));
        } catch (e: unknown) {
          await this.maybeHandle409(e, luckyFile);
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
          ({ method, url, headers } = parseLinks(data));
        } catch (e: unknown) {
          await this.maybeHandle409(e, luckyFile);
          this.maybeHandle410(e, luckyFile);
          throw e;
        }
      }
      this.updateCurrentSuccess({
        file: luckyFile,
        progress: 0,
        size,
      });

      // we don't need to catch S3 403 cuz we will always use a fresh link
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
      await this.maybeHandle409(e, luckyFile);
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

    // finished upload
    this.getDb()
      .prepare('DELETE FROM files WHERE id = @id')
      .run({ id: luckyFile.id });
    this.getDb()
      .prepare(
        `INSERT INTO completed (
          tournament, luckyStatsUserId, completed
        ) VALUES (
          @tournament, @userId, 1
        ) ON CONFLICT DO UPDATE SET
          completed = completed.completed + 1`,
      )
      .run({
        tournament: luckyFile.tournament,
        userId: this.userId,
      });
    this.lastTournament = luckyFile.tournament;
    this.updateCurrentSuccess(undefined);

    // update tournamentUploads list
    this.getDb()
      .prepare(
        `INSERT INTO tournamentUploads (
          id, luckyStatsUserId, name
        ) VALUES (
          @id, @userId, @name
        ) ON CONFLICT DO NOTHING`,
      )
      .run({
        id: tournamentUploadId,
        userId: this.userId,
        name: luckyFile.tournamentName,
      });
    this.idToCompletedTournamentUpload.delete(tournamentUploadId);
    await this.updateTournamentUploads();
  }

  private async deleteUpload(uploadId: string) {
    if (!uploadId) {
      return;
    }
    await luckyFetch(
      this.accessToken,
      this.parryggApiKey,
      `uploads/${uploadId}`,
      'DELETE',
    );
  }

  async removeUpload(luckyFile: LuckyFile) {
    await this.deleteUpload(luckyFile.uploadId);
    this.getDb()
      .prepare('DELETE FROM files WHERE id = @id')
      .run({ id: luckyFile.id });
    this.updateStatus();
    this.drainQueue();
  }

  async removeUploads(tournament: string) {
    const tournamentUploads = this.getDb()
      .prepare(
        'SELECT * FROM files WHERE tournament = @tournament AND luckyStatsUserId = @userId',
      )
      .all({ tournament, userId: this.userId }) as LuckyFile[];
    await Promise.all(
      tournamentUploads.map(async ({ uploadId }) =>
        this.deleteUpload(uploadId),
      ),
    );

    this.getDb()
      .prepare(
        'DELETE FROM files WHERE tournament = @tournament AND luckyStatsUserId = @userId',
      )
      .run({ tournament, userId: this.userId });
    this.updateStatus();
    this.drainQueue();
  }
}
