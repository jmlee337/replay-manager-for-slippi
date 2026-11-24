import { AddressInfo, Server } from 'net';
import express from 'express';
import GracefulShutdown from 'http-graceful-shutdown';
import { BrowserWindow, app, shell } from 'electron';
import Store from 'electron-store';
import { createHash, randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import DatabaseContstructor, { Database } from 'better-sqlite3';
import path from 'path';
import {
  CallbackServerStatus,
  LuckyFile,
  LuckyFileState,
  LuckyStatsStatus,
  LuckyStatsUser,
} from '../common/types';

const LOGIN_SCOPES = ['game-data:upload', 'game-data:status'];

export default class LuckyStats {
  private mainWindow: BrowserWindow;

  private store: Store<{ luckyStatsAccessToken: string }>;

  private accessToken: string;

  private server: Server | null;

  private callbackServerStatus: CallbackServerStatus;

  private challenge: string;

  private state: string;

  private accessTokenToUser: Map<string, LuckyStatsUser>;

  private db: Database | null;

  constructor(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
    this.store = new Store<{ luckyStatsAccessToken: string }>();
    this.accessToken = this.store.get('luckyStatsAccessToken', '');
    this.server = null;
    this.callbackServerStatus = CallbackServerStatus.STOPPED;
    this.challenge = '';
    this.state = '';
    this.accessTokenToUser = new Map();
    this.db = null;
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
      const response = await fetch(
        'https://luckystats.gg/api/integrations/v1/me',
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'X-App-Id': 'replay-reporter',
            'Content-Type': 'application/json',
          },
        },
      );
      if (!response.ok) {
        if (Math.floor(response.status / 100) === 5) {
          throw new Error(response.statusText);
        }
        return null;
      }

      const data = await response.json();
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
      this.accessTokenToUser.set(accessToken, user);
      return user;
    } catch {
      return null;
    }
  }

  async getStatus(): Promise<LuckyStatsStatus> {
    return {
      connected: Boolean(await this.getUser()),
      queue: await this.getQueue(),
    };
  }

  private async updateStatus() {
    this.mainWindow.webContents.send(
      'luckyStatsStatus',
      await this.getStatus(),
    );
  }

  private updateAccessTokenAndUser(
    accessToken: string,
    user: LuckyStatsUser | null,
  ) {
    this.accessToken = accessToken;
    this.store.set('luckyStatsAccessToken', this.accessToken);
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

  async startCallbackServer() {
    if (this.server) {
      return;
    }

    this.updateCallbackServerStatus(CallbackServerStatus.STARTING);
    const expressApp = express();
    this.server = expressApp.listen(async () => {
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
              throw new Error();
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
            throw new Error();
          }
          const scopes = new Set(scope.split(' '));
          if (LOGIN_SCOPES.some((loginScope) => !scopes.has(loginScope))) {
            throw new Error();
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
    this.updateAccessTokenAndUser('', null);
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
            tournamentId TEXT,
            setId TEXT,
            dirname TEXT,
            basename TEXT,
            state INTEGER,
            uploadId TEXT
          )`,
        )
        .run();
    }
    return this.db;
  }

  async getQueue() {
    if (!this.accessToken) {
      return [];
    }

    const user = await this.getUser();
    if (!user) {
      return [];
    }

    const luckyFiles = this.getDb()
      .prepare('SELECT * FROM files WHERE luckyStatsUserId = @userId')
      .all({ userId: user.userId }) as LuckyFile[];
    return luckyFiles;
  }

  async enqueue(
    files: Omit<LuckyFile, 'id' | 'luckyStatsUserId' | 'state' | 'uploadId'>[],
  ) {
    if (!this.accessToken) {
      return;
    }

    const user = await this.getUser();
    if (!user) {
      return;
    }

    const luckyStatsUserId = user.userId;
    const db = this.getDb();
    db.transaction(() => {
      files.forEach((file) => {
        const luckyFile: Omit<LuckyFile, 'id'> = {
          ...file,
          luckyStatsUserId,
          state: LuckyFileState.APPROVE,
          uploadId: '',
        };
        db.prepare(
          `INSERT INTO files (
            luckyStatsUserId,
            tournamentId,
            setId,
            dirname,
            basename,
            state,
            uploadId
          ) values (
            @luckyStatsUserId,
            @tournamentId,
            @setId,
            @dirname,
            @basename,
            @state,
            @uploadId
          )`,
        ).run(luckyFile);
      });
    })();
    await this.updateStatus();
  }
}
