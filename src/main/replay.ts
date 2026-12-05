import { decode } from '@shelacek/ubjson';
import {
  mkdir,
  open,
  readdir,
  writeFile,
  access,
  stat,
  readFile,
  FileHandle,
} from 'fs/promises';
import path from 'path';
import iconv from 'iconv-lite';
import sanitize from 'sanitize-filename';
import { ZipFile } from 'yazl';
import { parse } from 'date-fns';
import { buffer as bufferConsumer, text } from 'stream/consumers';
import yauzl from 'yauzl-promise';
import { Dirent } from 'fs';
import {
  Context,
  CopyHostOrClient,
  InvalidReplay,
  Output,
  Player,
  Replay,
  Subdir,
} from '../common/types';
import { isValidCharacter } from '../common/constants';
import { writeZip } from './host';

// https://github.com/project-slippi/slippi-launcher/blob/ae8bb69e235b6e46b24bc966aeaa80f45030c6f9/src/replays/file_system_replay_provider/load_file.ts#L91-L101
// ty vince
function filenameToDateAndTime(fileName: string, birthtimeMs: number) {
  const timeReg = /\d{8}T\d{6}/g;
  const filenameTime = fileName.match(timeReg);

  if (filenameTime == null) {
    return new Date(birthtimeMs);
  }

  return parse(filenameTime[0], "yyyyMMdd'T'HHmmss", new Date());
}

const RAW_HEADER_START = Buffer.from([
  0x7b, 0x55, 0x03, 0x72, 0x61, 0x77, 0x5b, 0x24, 0x55, 0x23, 0x6c,
]);

function maybeFixWinner(
  players: Player[],
  isValidTeams: boolean,
  isTimeout: boolean,
) {
  const realPlayers = players.filter(
    (player) => player.playerType === 0 || player.playerType === 1,
  );
  if (realPlayers.length !== 2 && !isValidTeams) {
    return;
  }
  if (
    realPlayers.some(
      (player) => player.stocksRemaining === -1 || player.finalPercent === -1,
    )
  ) {
    return;
  }

  const teamIdToFinal = new Map<
    number,
    { finalPercent: number; stocksRemaining: number }
  >();
  if (isValidTeams) {
    realPlayers.forEach((player) => {
      if (player.teamId === undefined) {
        throw new Error('unreachable');
      }

      let final = teamIdToFinal.get(player.teamId);
      if (!final) {
        final = { finalPercent: 0, stocksRemaining: 0 };
        teamIdToFinal.set(player.teamId, final);
      }

      if (player.finalPercent !== -1) {
        final.finalPercent += Math.trunc(player.finalPercent);
      }
      if (player.stocksRemaining !== -1) {
        final.stocksRemaining += player.stocksRemaining;
      }
    });
  }
  const teamEntries = Array.from(teamIdToFinal).sort(([, a], [, b]) => {
    if (a.stocksRemaining !== b.stocksRemaining) {
      return b.stocksRemaining - a.stocksRemaining;
    }
    return a.finalPercent - b.finalPercent;
  });

  // unset winner in case of true tie
  if (isValidTeams) {
    if (teamEntries.length !== 2) {
      throw new Error('unreachable');
    }

    if (
      teamEntries[0][1].stocksRemaining === teamEntries[1][1].stocksRemaining &&
      teamEntries[0][1].finalPercent === teamEntries[1][1].finalPercent
    ) {
      players.forEach((player) => {
        player.isWinner = false;
      });
      return;
    }
  } else {
    if (realPlayers.length !== 2) {
      throw new Error('unreachable');
    }

    if (
      realPlayers[0].stocksRemaining === realPlayers[1].stocksRemaining &&
      Math.trunc(realPlayers[0].finalPercent) ===
        Math.trunc(realPlayers[1].finalPercent)
    ) {
      players.forEach((player) => {
        player.isWinner = false;
      });
      return;
    }
  }

  // set correct winner in case of timeout
  if (isTimeout) {
    players.forEach((player) => {
      player.isWinner = false;
    });
    if (isValidTeams) {
      realPlayers
        .filter((player) => player.teamId === teamEntries[0][0])
        .sort((a, b) => {
          if (a.stocksRemaining !== b.stocksRemaining) {
            return b.stocksRemaining - a.stocksRemaining;
          }
          return a.finalPercent - b.finalPercent;
        })[0].isWinner = true;
    } else {
      realPlayers.sort((a, b) => {
        if (a.stocksRemaining !== b.stocksRemaining) {
          return b.stocksRemaining - a.stocksRemaining;
        }
        return a.finalPercent - b.finalPercent;
      })[0].isWinner = true;
    }
  }
}

const HANDWARMER_SAMPLE_COUNT = 10;
const HANDWARMER_SAMPLE_CHUNK_BYTES = 2048;
const HANDWARMER_SPARSE_DAMAGE_THRESHOLD = 120;
const HANDWARMER_SPARSE_PLAYER_DAMAGE_MIN = 20;
const HANDWARMER_EXACT_DAMAGE_THRESHOLD = 80;
const HANDWARMER_SD_PERCENT_MAX = 15;
const HANDWARMER_SD_COUNT_THRESHOLD = 3;
const HANDWARMER_SD_DAMAGE_THRESHOLD = 150;

/**
 * Two-stage raw-Buffer handwarmer check (e.g. pause-off 4-SD handwarmers > 1 min):
 *  1. Sparse sampling: reads up to 10 tiny 2 KB chunks across the event stream and
 *     short-circuits as a real game as soon as sampled combat exceeds threshold.
 *  2. Exact byte-jump fallback: only runs on the ~3% of files that don't short-circuit
 *     in Stage 1, computing exact total damage and low-percent (< 15%) SD count.
 */
async function isLikelyHandwarmer(
  fileHandle: FileHandle,
  rawEventsStart: number,
  gameEndOffset: number,
  payloadSizes: Map<number, number>,
  postFrameUpdateSize: number,
): Promise<boolean> {
  const span = gameEndOffset - rawEventsStart;
  if (span <= 0 || postFrameUpdateSize <= 0x22) {
    return false;
  }

  // Stage 1: sparse random-access sampling
  const chunk = Buffer.allocUnsafe(HANDWARMER_SAMPLE_CHUNK_BYTES);
  const maxPct = [0, 0, 0, 0];
  const minStocks = [4, 4, 4, 4];

  for (let s = 0; s < HANDWARMER_SAMPLE_COUNT; s += 1) {
    const frac = 0.15 + (s / (HANDWARMER_SAMPLE_COUNT - 1)) * 0.77;
    const offset = rawEventsStart + Math.floor(span * frac);
    const len = Math.min(HANDWARMER_SAMPLE_CHUNK_BYTES, gameEndOffset - offset);
    if (len >= postFrameUpdateSize * 2) {
      // eslint-disable-next-line no-await-in-loop
      const res = await fileHandle.read(chunk, 0, len, offset);
      const limit = res.bytesRead - postFrameUpdateSize;
      for (let i = 0; i <= limit; i += 1) {
        if (chunk[i] === 0x38) {
          const frame = chunk.readInt32BE(i + 1);
          const pIdx = chunk[i + 5];
          const isFollower = chunk[i + 6];
          const stocks = chunk[i + 0x21];
          const pct = chunk.readFloatBE(i + 0x16);
          const nextPos = i + postFrameUpdateSize;
          const aligned =
            frame >= -123 &&
            frame <= 28800 &&
            pIdx <= 3 &&
            (isFollower === 0 || isFollower === 1) &&
            stocks <= 4 &&
            Number.isFinite(pct) &&
            pct >= 0 &&
            pct <= 999 &&
            nextPos + 5 <= res.bytesRead &&
            (chunk[nextPos] === 0x38 || chunk[nextPos] === 0x3c) &&
            chunk.readInt32BE(nextPos + 1) === frame;
          if (aligned) {
            if (isFollower === 0) {
              if (pct > maxPct[pIdx]) {
                maxPct[pIdx] = pct;
              }
              if (stocks < minStocks[pIdx]) {
                minStocks[pIdx] = stocks;
              }
            }
            i += postFrameUpdateSize - 1;
          }
        }
      }

      const totalSampledMax = maxPct[0] + maxPct[1] + maxPct[2] + maxPct[3];
      const playersDamaged = maxPct.filter(
        (v) => v >= HANDWARMER_SPARSE_PLAYER_DAMAGE_MIN,
      ).length;
      const minStocksSeen = Math.min(...minStocks);
      if (
        totalSampledMax >= HANDWARMER_SPARSE_DAMAGE_THRESHOLD &&
        (playersDamaged >= 2 || minStocksSeen <= 2)
      ) {
        return false;
      }
    }
  }

  // Stage 2: exact byte-jump scan on the raw event stream
  const buf = Buffer.allocUnsafe(span);
  let bytesRead = 0;
  while (bytesRead < span) {
    // eslint-disable-next-line no-await-in-loop
    const r = await fileHandle.read(
      buf,
      bytesRead,
      span - bytesRead,
      rawEventsStart + bytesRead,
    );
    if (r.bytesRead === 0) {
      break;
    }
    bytesRead += r.bytesRead;
  }

  const prevPct = new Float64Array([-1, -1, -1, -1]);
  const prevStocks = new Int8Array([-1, -1, -1, -1]);
  const lowPctSDs = new Int16Array(4);
  let totalDamage = 0;

  let pos = 0;
  while (pos < bytesRead) {
    const op = buf[pos];
    const sz = payloadSizes.get(op);
    if (!sz) {
      break;
    }
    if (op === 0x38 && pos + 0x22 <= bytesRead && buf[pos + 6] === 0) {
      const p = buf[pos + 5];
      if (p < 4) {
        const pct = buf.readFloatBE(pos + 0x16);
        const stocks = buf[pos + 0x21];
        if (prevStocks[p] !== -1) {
          if (stocks < prevStocks[p]) {
            if (prevPct[p] >= 0 && prevPct[p] < HANDWARMER_SD_PERCENT_MAX) {
              lowPctSDs[p] += 1;
            }
          } else if (pct > prevPct[p] && pct - prevPct[p] < 200) {
            totalDamage += pct - prevPct[p];
          }
        }
        prevPct[p] = pct;
        prevStocks[p] = stocks;
      }
    }
    pos += sz + 1;
  }

  const maxLowPctSDs = Math.max(
    lowPctSDs[0],
    lowPctSDs[1],
    lowPctSDs[2],
    lowPctSDs[3],
  );
  return (
    totalDamage < HANDWARMER_EXACT_DAMAGE_THRESHOLD ||
    (maxLowPctSDs >= HANDWARMER_SD_COUNT_THRESHOLD &&
      totalDamage < HANDWARMER_SD_DAMAGE_THRESHOLD)
  );
}

export async function getReplaysInDir(dir: string): Promise<{
  exists: boolean;
  replays: Replay[];
  invalidReplays: InvalidReplay[];
}> {
  let dirents: Dirent<string>[] = [];
  try {
    dirents = await await readdir(dir, { withFileTypes: true });
  } catch (e: unknown) {
    if (e instanceof Error) {
      if ((e as any).code === 'ENOENT') {
        return { exists: false, replays: [], invalidReplays: [] };
      }
    }
    throw e;
  }

  const objs = dirents
    .filter((dirent) => dirent.isFile() && dirent.name.endsWith('.slp'))
    .map(async (dirent): Promise<Replay | InvalidReplay> => {
      const fileName = dirent.name;
      const filePath = path.join(dir, fileName);

      let fileHandle;
      try {
        fileHandle = await open(filePath);
      } catch (e: any) {
        const invalidReason = e instanceof Error ? e.message : e;
        return { fileName, invalidReason };
      }

      try {
        // raw header
        const rawHeader = Buffer.alloc(15);
        const rawHeaderRes = await fileHandle.read(rawHeader, 0, 15, 0);
        if (rawHeaderRes.bytesRead !== 15) {
          return { fileName, invalidReason: 'File corrupted.' };
        }
        if (!rawHeader.subarray(0, 11).equals(RAW_HEADER_START)) {
          return { fileName, invalidReason: 'File corrupted.' };
        }
        const replayLength = rawHeader.subarray(11, 15).readUInt32BE();
        const metadataOffset = replayLength + 15;

        // event payloads header
        const payloadsHeader = Buffer.alloc(2);
        const payloadsHeaderRes = await fileHandle.read(
          payloadsHeader,
          0,
          2,
          15,
        );
        if (payloadsHeaderRes.bytesRead !== 2) {
          return { fileName, invalidReason: 'File corrupted.' };
        }
        if (payloadsHeader[0] !== 0x35) {
          return { fileName, invalidReason: 'File corrupted.' };
        }

        // event payloads
        const payloadsSize = payloadsHeader[1] - 1;
        const payloads = Buffer.alloc(payloadsSize);
        const payloadsRes = await fileHandle.read(
          payloads,
          0,
          payloadsSize,
          17,
        );
        if (payloadsRes.bytesRead !== payloadsSize) {
          return { fileName, invalidReason: 'File corrupted.' };
        }
        const payloadSizes = new Map<number, number>();
        let gameStartSize = 0;
        let postFrameUpdateSize = 0;
        let frameBookendSize = 0;
        let gameEndSize = 0;
        for (let i = 0; i < payloadsSize; i += 3) {
          const payloadSize = payloads.subarray(i + 1, i + 3).readUInt16BE();
          if (payloadSize === 0) {
            return { fileName, invalidReason: 'File corrupted.' };
          }
          payloadSizes.set(payloads[i], payloadSize);
          if (payloads[i] === 0x36) {
            gameStartSize = payloadSize + 1;
          } else if (payloads[i] === 0x38) {
            postFrameUpdateSize = payloadSize + 1;
          } else if (payloads[i] === 0x39) {
            gameEndSize = payloadSize + 1;
          } else if (payloads[i] === 0x3c) {
            frameBookendSize = payloadSize + 1;
          }
        }

        // game start
        const gameStart = Buffer.alloc(gameStartSize);
        const gameStartRes = await fileHandle.read(
          gameStart,
          0,
          gameStartSize,
          17 + payloadsSize,
        );
        if (gameStartRes.bytesRead !== gameStartSize) {
          return { fileName, invalidReason: 'File corrupted.' };
        }
        if (gameStart[0] !== 0x36) {
          return { fileName, invalidReason: 'File corrupted.' };
        }

        const version = gameStart.readUint32BE(1);
        if (version < 0x030d0000) {
          // Display Names/Connect Codes added in 3.9.0
          // Player Placements added in 3.13.0
          return {
            fileName,
            invalidReason: 'Replay version too old. Update Slippi Nintendont.',
          };
        }

        const isTeams = gameStart[13] === 1;
        const stageId = gameStart.subarray(19, 21).readUint16BE();
        const gameTimerSeconds = gameStart.subarray(21, 25).readUint32BE();

        const teamSizes = new Map<number, number>();
        let numPlayers = 0;
        let hasCPUPlayers = false;
        let hasIllegalCharacters = false;
        const players = new Array<Player>(4) as [
          Player,
          Player,
          Player,
          Player,
        ];
        for (let i = 0; i < 4; i += 1) {
          const offset = i * 36 + 101;
          const teamId = isTeams ? gameStart[offset + 9] : -1;
          players[i] = {
            isWinner: false,
            playerOverrides: {
              displayName: '',
              entrantId: 0,
              participantId: 0,
              prefix: '',
              pronouns: '',
            },
            playerType: gameStart[offset + 1],
            port: i + 1,
            stocksRemaining: -1,
            finalPercent: -1,
            teamId,
          } as Player;
          if (players[i].playerType === 0 || players[i].playerType === 1) {
            numPlayers += 1;
            players[i].costumeIndex = gameStart[offset + 3];
            players[i].externalCharacterId = gameStart[offset];
            if (isTeams) {
              const currTeamSize = teamSizes.get(teamId) || 0;
              teamSizes.set(teamId, currTeamSize + 1);
            }
            if (players[i].playerType === 1) {
              hasCPUPlayers = true;
            }
            if (!isValidCharacter(players[i].externalCharacterId)) {
              hasIllegalCharacters = true;
            }
          }
        }

        const invalidReasons: string[] = [];
        if (hasCPUPlayers) {
          invalidReasons.push('Has CPU Player(s).');
        }
        if (hasIllegalCharacters) {
          invalidReasons.push('Has illegal character(s).');
        }
        let isValidTeams = false;
        if (numPlayers !== 2 && numPlayers !== 4) {
          invalidReasons.push('Not singles or doubles.');
        } else if (numPlayers === 4) {
          if (isTeams) {
            const teamSizesArr = Array.from(teamSizes.values());
            if (
              teamSizesArr.length !== 2 ||
              teamSizesArr[0] !== teamSizesArr[1]
            ) {
              invalidReasons.push('Not singles or doubles.');
            } else {
              isValidTeams = true;
            }
          } else {
            invalidReasons.push('Not singles or doubles.');
          }
        }

        for (let i = 0; i < 4; i += 1) {
          const offset = i * 16 + 353;
          const nametag = iconv
            .decode(gameStart.subarray(offset, offset + 16), 'Shift_JIS')
            .split('\0')
            .shift();
          if (nametag) {
            players[i].nametag = nametag;
          }
        }

        for (let i = 0; i < 4; i += 1) {
          const offset = i * 31 + 421;
          const displayName = iconv
            .decode(gameStart.subarray(offset, offset + 31), 'Shift_JIS')
            .split('\0')
            .shift();
          if (displayName) {
            players[i].displayName = displayName;
          }
        }

        for (let i = 0; i < 4; i += 1) {
          const offset = i * 10 + 545;
          const connectCode = iconv
            .decode(gameStart.subarray(offset, offset + 10), 'Shift_JIS')
            .split('\0')
            .shift();
          if (connectCode) {
            players[i].connectCode = connectCode;
          }
        }

        const stats = await fileHandle.stat();
        const fileSize = stats.size;
        let lastFrame = -124;
        if (replayLength > 0) {
          const gameEndOffset = metadataOffset - gameEndSize;
          const frameBookendOffset = gameEndOffset - frameBookendSize;

          // last frame bookend
          const frameBookend = Buffer.alloc(frameBookendSize);
          const frameBookendRes = await fileHandle.read(
            frameBookend,
            0,
            frameBookendSize,
            frameBookendOffset,
          );
          if (
            frameBookendRes.bytesRead === frameBookendSize &&
            frameBookend[0] === 0x3c
          ) {
            lastFrame = frameBookend.readInt32BE(0x1);

            // last post frame update
            let postFrameUpdatesSeen = 0;
            let currentPostFrameUpdateOffset =
              frameBookendOffset - postFrameUpdateSize;
            while (postFrameUpdatesSeen < numPlayers) {
              const postFrameUpdate = Buffer.alloc(postFrameUpdateSize);
              // eslint-disable-next-line no-await-in-loop
              const postFrameUpdateRes = await fileHandle.read(
                postFrameUpdate,
                0,
                postFrameUpdateSize,
                currentPostFrameUpdateOffset,
              );
              if (
                postFrameUpdateRes.bytesRead !== postFrameUpdateSize ||
                postFrameUpdate[0] !== 0x38 ||
                postFrameUpdate.readInt32BE(0x1) !== lastFrame
              ) {
                break;
              }
              if (postFrameUpdate[0x6] === 0) {
                // eslint-disable-next-line prefer-destructuring
                players[postFrameUpdate[0x5]].stocksRemaining =
                  postFrameUpdate[0x21];
                players[postFrameUpdate[0x5]].finalPercent =
                  postFrameUpdate.readFloatBE(0x16);
                postFrameUpdatesSeen += 1;
              }
              currentPostFrameUpdateOffset -= postFrameUpdateSize;
            }
          }

          // game end
          const gameEnd = Buffer.alloc(gameEndSize);
          const gameEndRes = await fileHandle.read(
            gameEnd,
            0,
            gameEndSize,
            gameEndOffset,
          );
          if (gameEndRes.bytesRead !== gameEndSize || gameEnd[0] !== 0x39) {
            invalidReasons.push('Game end event not found.');
            return {
              fileName,
              filePath,
              invalidReasons,
              isTeams,
              lastFrame,
              players,
              selected: false,
              stageId,
              startAt: filenameToDateAndTime(fileName, stats.birthtimeMs),
              timeout: false,
            };
          }
          if (gameEnd[1] !== 1 && gameEnd[1] !== 2 && gameEnd[1] !== 3) {
            let winnerI = -1;
            const realPlayers = players.filter(
              (player) => player.playerType === 0 || player.playerType === 1,
            );
            if (realPlayers.length === 2) {
              let numPlayersWithOneStock = 0;
              let moreThanOneStockPlayerI = -1;
              realPlayers.forEach((player) => {
                if (player.stocksRemaining === 1) {
                  numPlayersWithOneStock += 1;
                } else if (player.stocksRemaining > 1) {
                  moreThanOneStockPlayerI = player.port - 1;
                }
              });
              if (
                numPlayersWithOneStock === 1 &&
                moreThanOneStockPlayerI !== -1
              ) {
                winnerI = moreThanOneStockPlayerI;
              }
            }
            if (winnerI !== -1) {
              players[winnerI].isWinner = true;
            } else {
              invalidReasons.push('No contest.');
            }
          } else {
            for (let i = 0; i < 4; i += 1) {
              players[i].isWinner = gameEnd[i + 3] === 0;
            }
            maybeFixWinner(players, isValidTeams, gameEnd[1] === 1);
          }

          // metadata
          const metadataLength = fileSize - metadataOffset;
          if (metadataLength <= 0) {
            invalidReasons.push('Metadata not present.');
            return {
              fileName,
              filePath,
              invalidReasons,
              isTeams,
              lastFrame,
              players,
              selected: false,
              stageId,
              startAt: filenameToDateAndTime(fileName, stats.birthtimeMs),
              timeout: lastFrame === gameTimerSeconds * 60 && gameEnd[1] === 1,
            };
          }

          const metadata = Buffer.alloc(metadataLength);
          const metadataReadRes = await fileHandle.read(
            metadata,
            0,
            metadataLength,
            metadataOffset,
          );
          if (metadataReadRes.bytesRead !== metadataLength) {
            invalidReasons.push('Metadata corrupted.');
            return {
              fileName,
              filePath,
              invalidReasons,
              isTeams,
              lastFrame,
              players,
              selected: false,
              stageId,
              startAt: filenameToDateAndTime(fileName, stats.birthtimeMs),
              timeout: lastFrame === gameTimerSeconds * 60 && gameEnd[1] === 1,
            };
          }

          const concatBuffer = Buffer.from(new Uint8Array([0x7b]));
          const metadataUbjson = Buffer.concat([concatBuffer, metadata]);
          const obj = decode(metadataUbjson);
          if (lastFrame === -124) {
            ({ lastFrame } = obj.metadata);
          }
          if (!Number.isInteger(lastFrame)) {
            lastFrame = -124;
          }
          if (lastFrame === -124) {
            invalidReasons.push('Unknown game duration.');
          } else if (lastFrame <= 3476 /* 3600 - 124 */) {
            invalidReasons.push('Game duration less than 1 minute.');
          } else if (lastFrame === 3600 && gameEnd[1] === 1) {
            invalidReasons.push('1 minute timed game.');
          } else if (
            invalidReasons.length === 0 &&
            (await isLikelyHandwarmer(
              fileHandle,
              17 + payloadsSize + gameStartSize,
              gameEndOffset,
              payloadSizes,
              postFrameUpdateSize,
            ))
          ) {
            invalidReasons.push('Likely handwarmer (minimal damage).');
          }
          let startAt: Date | undefined = new Date(obj.metadata.startAt);
          if (!startAt || Number.isNaN(startAt.getTime())) {
            startAt = filenameToDateAndTime(fileName, stats.birthtimeMs);
          }
          return {
            fileName,
            filePath,
            invalidReasons,
            isTeams,
            lastFrame,
            players,
            selected: false,
            stageId,
            startAt,
            timeout: lastFrame === gameTimerSeconds * 60 && gameEnd[1] === 1,
          };
        }

        // if we reach this point, the file is incomplete.
        // try to derive startAt
        invalidReasons.push('Incomplete file (may freeze playback).');
        return {
          fileName,
          filePath,
          invalidReasons,
          isTeams,
          lastFrame,
          players,
          selected: false,
          stageId,
          startAt: filenameToDateAndTime(fileName, stats.birthtimeMs),
          timeout: false,
        };
      } catch (e: any) {
        const invalidReason = e instanceof Error ? e.message : e;
        return { fileName, invalidReason };
      } finally {
        fileHandle.close();
      }
    });

  const replays = (
    (await Promise.all(objs)).filter(
      (replayOrInvalidReplay) =>
        !(<InvalidReplay>replayOrInvalidReplay).invalidReason,
    ) as Replay[]
  ).sort((replayA, replayB) => {
    const diff = replayA.startAt.getTime() - replayB.startAt.getTime();
    if (diff) {
      return diff;
    }
    return replayA.fileName.localeCompare(replayB.fileName);
  });

  const invalidReplays = (
    (await Promise.all(objs)).filter(
      (replayOrInvalidReplay) =>
        (<InvalidReplay>replayOrInvalidReplay).invalidReason,
    ) as InvalidReplay[]
  ).sort((invalidReplayA, invalidReplayB) =>
    invalidReplayA.fileName.localeCompare(invalidReplayB.fileName),
  );
  return { exists: true, replays, invalidReplays };
}

const narrowSpecialChars = new Map([
  [0x21, [0x81, 0x49]], // !
  [0x22, [0x81, 0x68]], // "
  [0x23, [0x81, 0x94]], // #
  [0x24, [0x81, 0x90]], // $
  [0x25, [0x81, 0x93]], // %
  [0x26, [0x81, 0x95]], // &
  [0x27, [0x81, 0x66]], // '
  [0x28, [0x81, 0x69]], // (
  [0x29, [0x81, 0x6a]], // )
  [0x2a, [0x81, 0x96]], // *
  [0x2b, [0x81, 0x7b]], // +
  [0x2c, [0x81, 0x43]], // ,
  [0x2d, [0x81, 0x7c]], // -
  [0x2e, [0x81, 0x44]], // .
  [0x2f, [0x81, 0x5e]], // /
  [0x3a, [0x81, 0x46]], // :
  [0x3b, [0x81, 0x47]], // ;
  [0x3c, [0x81, 0x83]], // <
  [0x3d, [0x81, 0x81]], // =
  [0x3e, [0x81, 0x84]], // >
  [0x3f, [0x81, 0x48]], // ?
  [0x40, [0x81, 0x97]], // @
  [0x5b, [0x81, 0x6d]], // [
  [0x5c, [0x81, 0x5f]], // \
  [0x5d, [0x81, 0x6e]], // ]
  [0x5e, [0x81, 0x4f]], // ^
  [0x5f, [0x81, 0x51]], // _
  [0x60, [0x81, 0x4d]], // `
  [0x7b, [0x81, 0x6f]], // {
  [0x7c, [0x81, 0x62]], // |
  [0x7d, [0x81, 0x70]], // }
  [0x7e, [0x81, 0x60]], // ~
]);

const START_AT_TAG = Buffer.from([
  0x55, 0x07, 0x73, 0x74, 0x61, 0x72, 0x74, 0x41, 0x74, 0x53, 0x55,
]);

const METADATA = Buffer.from([
  0x55, 0x08, 0x6d, 0x65, 0x74, 0x61, 0x64, 0x61, 0x74, 0x61, 0x7b,
]);

const START_AT_PREFIX = Buffer.from([
  0x55, 0x07, 0x73, 0x74, 0x61, 0x72, 0x74, 0x41, 0x74, 0x53, 0x55,
]);

const LAST_FRAME_PREFIX = Buffer.from([
  0x55, 0x09, 0x6c, 0x61, 0x73, 0x74, 0x46, 0x72, 0x61, 0x6d, 0x65, 0x6c,
]);

const PLAYED_ON = Buffer.from([
  0x55, 0x08, 0x70, 0x6c, 0x61, 0x79, 0x65, 0x64, 0x4f, 0x6e, 0x53, 0x55, 0x0a,
  0x6e, 0x69, 0x6e, 0x74, 0x65, 0x6e, 0x64, 0x6f, 0x6e, 0x74, 0x7d, 0x7d,
]);

type ReplayBuffer = {
  buffer: Buffer;
  fileName: string;
};

export async function writeReplays(
  dir: string,
  host: CopyHostOrClient,
  fileNames: string[],
  output: Output,
  replays: Replay[],
  startTimes: string[],
  subdir: string,
  writeDisplayNames: boolean,
  context: Context | undefined,
) {
  if (fileNames.length > 0 && fileNames.length !== replays.length) {
    throw new Error(
      `${fileNames.length} file names, ${replays.length} replays`,
    );
  }
  if (startTimes.length > 0 && startTimes.length !== replays.length) {
    throw new Error(
      `${startTimes.length} start times, ${replays.length} replays`,
    );
  }
  if (replays.some((replay) => replay.lastFrame < -123)) {
    throw new Error(`cannot copy incomplete replays`);
  }

  const replayBuffers: ReplayBuffer[] = [];
  const isRemote = Boolean(host.address);
  const sanitizedFileNames = fileNames.map((fileName) => sanitize(fileName));
  const sanitizedSubdir = sanitize(subdir);

  let writeDir = path.join(dir, sanitizedSubdir);
  if (!sanitizedSubdir && (output === Output.FOLDER || output === Output.ZIP)) {
    throw new Error('subdir');
  }
  try {
    const ext = output === Output.FOLDER ? '' : '.zip';
    await access(`${writeDir}${ext}`);
    for (let i = 2; ; i += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await access(`${writeDir} ${i}${ext}`);
      } catch {
        writeDir = `${writeDir} ${i}`;
        break;
      }
    }
  } catch {
    // folder doesn't already exist, we can carry on
  }
  if (sanitizedSubdir) {
    if (output === Output.FOLDER) {
      await mkdir(writeDir);
    }
    if (context) {
      if (output === Output.ZIP) {
        replayBuffers.push({
          buffer: Buffer.from(JSON.stringify(context)),
          fileName: 'context.json',
        });
      } else {
        await writeFile(
          path.join(writeDir, 'context.json'),
          JSON.stringify(context),
        );
      }
    }
  }

  let retBasenames: string[] = [];
  const replayFilePromises = replays.map(async (replay, i) => {
    const readReplay = await open(replay.filePath);

    let replayBuffer = Buffer.from([]);
    const fileName = sanitizedFileNames[i] ?? replay.fileName;
    const replayFileFullPath = path.join(writeDir, fileName);
    const replayFile =
      output !== Output.ZIP ? await open(replayFileFullPath, 'w') : null;
    retBasenames.push(path.relative(dir, replayFileFullPath));

    try {
      // raw element
      const rawHeader = Buffer.alloc(15);
      const rawHeaderRes = await readReplay.read(rawHeader, 0, 15, 0);
      if (rawHeaderRes.bytesRead !== 15) {
        throw new Error('raw element header read');
      }

      const fileSize = (await readReplay.stat()).size;
      const rawElementLength = rawHeader.subarray(11, 15).readUInt32BE();
      const rawElementReadLength =
        rawElementLength > 0 ? rawElementLength : fileSize - 15;
      if (rawElementLength === 0) {
        const actualRawElementLength = Buffer.alloc(4);
        actualRawElementLength.writeUint32BE(rawElementReadLength);
        actualRawElementLength.copy(rawHeader, 11);
      }

      if (output === Output.ZIP) {
        replayBuffer = Buffer.concat([replayBuffer, rawHeader]);
      } else {
        const { bytesWritten } = await replayFile!.write(rawHeader);
        if (bytesWritten !== 15) {
          throw new Error('raw element header write');
        }
      }

      const rawElement = Buffer.alloc(rawElementReadLength);
      const rawElementRes = await readReplay.read(
        rawElement,
        0,
        rawElementReadLength,
        15,
      );
      if (rawElementRes.bytesRead !== rawElementReadLength) {
        throw new Error('raw element read');
      }

      if (writeDisplayNames) {
        const payloadsSize = rawElement[1] - 1;
        const gameStartOffset = payloadsSize + 2;

        replay.players.forEach((player, j) => {
          const { displayName } = player.playerOverrides;
          if (!displayName) {
            return;
          }

          const offset = j * 31 + 421 + gameStartOffset;
          const newDisplayNameBuffer = iconv.encode(
            displayName.slice(0, 15),
            'Shift_JIS',
          );
          const fixedDisplayNameArr: number[] = [];
          newDisplayNameBuffer.forEach((byte) => {
            const fixedByte = narrowSpecialChars.get(byte);
            if (fixedByte) {
              fixedDisplayNameArr.push(...fixedByte);
            } else {
              fixedDisplayNameArr.push(byte);
            }
          });
          if (fixedDisplayNameArr.length < 31) {
            const oldLength = fixedDisplayNameArr.length;
            fixedDisplayNameArr.length = 31;
            fixedDisplayNameArr.fill(0, oldLength);
          }
          Buffer.from(fixedDisplayNameArr).copy(rawElement, offset);
        });
      }
      if (output === Output.ZIP) {
        replayBuffer = Buffer.concat([replayBuffer, rawElement]);
      } else {
        const { bytesWritten } = await replayFile!.write(rawElement);
        if (bytesWritten !== rawElementReadLength) {
          throw new Error('raw element write');
        }
      }

      // metadata
      if (rawElementLength > 0) {
        const metadataOffset = rawElementLength + 15;
        const metadataLength = fileSize - metadataOffset;
        const metadata = Buffer.alloc(metadataLength);
        const metadataRes = await readReplay.read(
          metadata,
          0,
          metadataLength,
          metadataOffset,
        );
        if (metadataRes.bytesRead !== metadataLength) {
          throw new Error('metadata read');
        }

        // startTimes?
        if (startTimes.length) {
          const startAtTagOffset = metadata.indexOf(START_AT_TAG);
          const startAtLengthOffset = startAtTagOffset + START_AT_TAG.length;
          const startAtLength = metadata[startAtLengthOffset];
          const newStartAtLength = startTimes[i].length;
          const diff = newStartAtLength - startAtLength;
          const newMetadata = Buffer.alloc(metadataLength + diff);
          metadata.copy(newMetadata, 0, 0, startAtLengthOffset);
          newMetadata[startAtLengthOffset] = newStartAtLength;
          Buffer.from(startTimes[i]).copy(newMetadata, startAtLengthOffset + 1);
          metadata.copy(
            newMetadata,
            startAtLengthOffset + newStartAtLength + 1,
            startAtLengthOffset + startAtLength + 1,
          );
          if (output === Output.ZIP) {
            replayBuffer = Buffer.concat([replayBuffer, newMetadata]);
          } else {
            const { bytesWritten } = await replayFile!.write(newMetadata);
            if (bytesWritten !== newMetadata.length) {
              throw new Error('metadata write (with start time override)');
            }
          }
        } else if (output === Output.ZIP) {
          replayBuffer = Buffer.concat([replayBuffer, metadata]);
        } else {
          const { bytesWritten } = await replayFile!.write(metadata);
          if (bytesWritten !== metadataLength) {
            throw new Error('metadata write');
          }
        }
      } else {
        // create the metadata element
        const bufs = [METADATA];
        let startAt = replay.startAt.toISOString();
        if (startTimes.length && startTimes[i]) {
          startAt = startTimes[i];
        }
        if (startAt) {
          const startAtBuf = Buffer.alloc(startAt.length + 1);
          startAtBuf.writeUint8(startAt.length, 0);
          startAtBuf.write(startAt, 1);
          bufs.push(START_AT_PREFIX);
          bufs.push(startAtBuf);
        }

        // last frame
        const lastFrameBuf = Buffer.alloc(4);
        lastFrameBuf.writeUint32BE(replay.lastFrame);
        bufs.push(LAST_FRAME_PREFIX);
        bufs.push(lastFrameBuf);

        // played on
        bufs.push(PLAYED_ON);

        const bufsLength = bufs.reduce((acc, buf) => acc + buf.length, 0);
        const metadata = Buffer.concat(bufs, bufsLength);
        if (output === Output.ZIP) {
          replayBuffer = Buffer.concat([replayBuffer, metadata]);
        } else {
          const { bytesWritten } = await replayFile!.write(metadata);
          if (bytesWritten !== metadata.length) {
            throw new Error(
              startTimes.length
                ? 'metadata creation (with start time override)'
                : 'metadata creation',
            );
          }
        }
      }
      if (output === Output.ZIP) {
        replayBuffers.push({ buffer: replayBuffer, fileName });
      }
    } finally {
      const promises = [readReplay.close()];
      if (replayFile) {
        promises.push(replayFile.close());
      }
      await Promise.all(promises);
    }
  });
  await Promise.all(replayFilePromises);

  if (output === Output.ZIP) {
    const zipFile = new ZipFile();
    replayBuffers.forEach(({ buffer, fileName }) => {
      zipFile.addBuffer(buffer, fileName);
    });
    zipFile.end();
    const zipBuffer = await bufferConsumer(zipFile.outputStream);
    const promises = [];
    if (isRemote) {
      promises.push(writeZip(sanitizedSubdir, zipBuffer));
    }
    retBasenames = [];
    if (dir) {
      const zipFullPath = `${writeDir}.zip`;
      promises.push(writeFile(zipFullPath, zipBuffer));
      retBasenames.push(path.basename(zipFullPath));
    }
    const rejections = (await Promise.allSettled(promises)).filter(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult[];
    if (rejections.length > 0) {
      throw new Error(
        rejections.map((rejection) => rejection.reason).join(', '),
      );
    }
    return retBasenames;
  }
  return retBasenames;
}

export async function getReportedSubdirs(copyDir: string) {
  const dirents = await readdir(copyDir, { withFileTypes: true });
  const checkableDirents = dirents.filter(
    (dirent) =>
      (dirent.isFile() && dirent.name.endsWith('.zip')) || dirent.isDirectory(),
  );
  const sortedDirents = (
    await Promise.all(
      checkableDirents.map(async (dirent) => ({
        dirent,
        stats: await stat(path.join(copyDir, dirent.name)),
      })),
    )
  )
    .sort((a, b) => b.stats.birthtimeMs - a.stats.birthtimeMs)
    .map((direntAndStats) => direntAndStats.dirent);

  const subdirs: string[] = [];
  for (let i = 0; i < sortedDirents.length; i += 1) {
    const dirent = sortedDirents[i];
    const fullPath = path.join(copyDir, dirent.name);
    if (dirent.isFile()) {
      // eslint-disable-next-line no-await-in-loop
      const zip = await yauzl.open(fullPath);
      try {
        // eslint-disable-next-line no-restricted-syntax, no-await-in-loop
        for await (const entry of zip) {
          if (entry.filename === 'context.json') {
            const readStream = await entry.openReadStream();
            const context = JSON.parse(await text(readStream)) as Context;
            if (context.startgg) {
              subdirs.push(dirent.name);
              break;
            }
          }
        }
      } catch {
        // just catch
      } finally {
        zip.close();
      }
    } else if (dirent.isDirectory()) {
      try {
        if (
          // eslint-disable-next-line no-await-in-loop
          (await readdir(fullPath, { withFileTypes: true })).find(
            (subDirent) =>
              subDirent.isFile() && subDirent.name === 'context.json',
          )
        ) {
          const context = JSON.parse(
            // eslint-disable-next-line no-await-in-loop
            await readFile(path.join(copyDir, dirent.name, 'context.json'), {
              encoding: 'utf8',
            }),
          ) as Context;
          if (context.startgg) {
            subdirs.push(dirent.name);
          }
        }
      } catch {
        // just catch
      }
    }
  }

  return subdirs;
}

export async function getSubdirs(dir: string): Promise<Subdir[]> {
  let subdirDirents: Dirent<string>[] = [];
  try {
    subdirDirents = (await readdir(dir, { withFileTypes: true })).filter(
      (dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'),
    );
  } catch (e: unknown) {
    if (e instanceof Error) {
      if ((e as any).code === 'ENOENT') {
        return [];
      }
    }
    throw e;
  }
  const subdirs = await Promise.all(
    subdirDirents.map(async (dirent): Promise<Subdir> => {
      let label = '';
      let hidden = false;
      try {
        const context = JSON.parse(
          await readFile(path.join(dir, dirent.name, 'subdir.json'), {
            encoding: 'utf8',
          }),
        );
        if (typeof context.label === 'string') {
          label = context.label;
        }
        hidden = context.hidden === true;
      } catch {
        // no worries, we can just use the folder name
      }
      return { name: dirent.name, label, hidden };
    }),
  );
  return subdirs.sort((a, b) =>
    (a.label || a.name).localeCompare(b.label || b.name, undefined, {
      numeric: true,
    }),
  );
}
