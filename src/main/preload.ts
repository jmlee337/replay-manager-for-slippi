import { IpcRendererEvent, contextBridge, ipcRenderer } from 'electron';
import { Tournament as ParryggTournament, MatchResult } from '@parry-gg/client';
import {
  AdminedTournament,
  Context,
  CopySettings,
  Id,
  InvalidReplay,
  Mode,
  Output,
  ParryggGame,
  Replay,
  ReportSettings,
  Set,
  SlpDownloadStatus,
  StartggSet,
  Tournament,
  WebSocketServerStatus,
  CopyHostOrClient,
  EnforceState,
  EnforcerSetting,
  CopyHostFormat,
  EnforcePlayerFailure,
  RendererWave,
  RendererOfflineModeTournament,
  SelectedSetChain,
  OfflineModeStatus,
  StartggGame,
  Subdir,
  CallbackServerStatus,
  LuckyStatsUser,
  StartggUser,
  LuckyStatsStatus,
  RendererLuckyStatsTournamentUpload,
  LuckyFile,
  ParryggUser,
} from '../common/types';

const electronHandler = {
  getOfflineModePassword: (): Promise<string> =>
    ipcRenderer.invoke('getOfflineModePassword'),
  setOfflineModePassword: (offlineModePassword: string): Promise<void> =>
    ipcRenderer.invoke('setOfflineModePassword', offlineModePassword),
  onSlpDownloadStatus: (
    callback: (event: IpcRendererEvent, status: SlpDownloadStatus) => void,
  ) => {
    ipcRenderer.removeAllListeners('slp-download-status');
    ipcRenderer.on('slp-download-status', callback);
  },
  getReplaysDir: (): Promise<{ replaysDir: string; isUsb: boolean }> =>
    ipcRenderer.invoke('getReplaysDir'),
  chooseReplaysDir: (): Promise<string> =>
    ipcRenderer.invoke('chooseReplaysDir'),
  getTrashDir: (): Promise<string> => ipcRenderer.invoke('getTrashDir'),
  chooseTrashDir: (): Promise<string> => ipcRenderer.invoke('chooseTrashDir'),
  clearTrashDir: (): Promise<void> => ipcRenderer.invoke('clearTrashDir'),
  deleteReplaysDir: (usedFilenames: string[]): Promise<boolean> =>
    ipcRenderer.invoke('deleteReplaysDir', usedFilenames),
  deleteSelectedReplays: (
    replayPaths: string[],
    used: boolean,
  ): Promise<void> =>
    ipcRenderer.invoke('deleteSelectedReplays', replayPaths, used),
  maybeEject: (): Promise<boolean> => ipcRenderer.invoke('maybeEject'),
  closeReplayDir: (): Promise<void> => ipcRenderer.invoke('closeReplayDir'),
  getReplaysInDir: (): Promise<{
    exists: boolean;
    replays: Replay[];
    invalidReplays: InvalidReplay[];
    replayLoadCount: number;
  }> => ipcRenderer.invoke('getReplaysInDir'),
  getSubdirs: (): Promise<{
    dir: string;
    subdirs: Subdir[];
    currentSubdirInvalid: boolean;
  }> => ipcRenderer.invoke('getSubdirs'),
  getSubdir: (): Promise<{ dir: string; subdir: string }> =>
    ipcRenderer.invoke('getSubdir'),
  setSubdir: (subdir: string): Promise<{ dir: string; subdir: string }> =>
    ipcRenderer.invoke('setSubdir', subdir),
  writeReplays: (
    fileNames: string[],
    output: Output,
    replays: Replay[],
    startTimes: string[],
    subdir: string,
    writeDisplayNames: boolean,
    context: Context | undefined,
  ): Promise<void> =>
    ipcRenderer.invoke(
      'writeReplays',
      fileNames,
      output,
      replays,
      startTimes,
      subdir,
      writeDisplayNames,
      context,
    ),
  appendEnforcerResult: (str: String): Promise<void> =>
    ipcRenderer.invoke('appendEnforcerResult', str),
  getReportedSubdirs: (): Promise<string[]> =>
    ipcRenderer.invoke('getReportedSubdirs'),
  getUndoSubdir: (): Promise<string> => ipcRenderer.invoke('getUndoSubdir'),
  setUndoSubdir: (
    undoSubdir: string,
  ): Promise<{ dir: string; isUsb: boolean }> =>
    ipcRenderer.invoke('setUndoSubdir', undoSubdir),
  deleteUndoSrcDst: (): Promise<string> =>
    ipcRenderer.invoke('deleteUndoSrcDst'),
  getCopyDir: (): Promise<string> => ipcRenderer.invoke('getCopyDir'),
  chooseCopyDir: (): Promise<string> => ipcRenderer.invoke('chooseCopyDir'),
  getCopyHost: (): Promise<CopyHostOrClient> =>
    ipcRenderer.invoke('getCopyHost'),
  getCopyHostFormat: (): Promise<CopyHostFormat> =>
    ipcRenderer.invoke('getCopyHostFormat'),
  startListeningForHosts: (): Promise<string> =>
    ipcRenderer.invoke('startListeningForHosts'),
  stopListeningForHosts: (): Promise<void> =>
    ipcRenderer.invoke('stopListeningForHosts'),
  onCopyHosts: (
    callback: (event: IpcRendererEvent, copyHosts: string[]) => void,
  ) => {
    ipcRenderer.removeAllListeners('copyHosts');
    ipcRenderer.on('copyHosts', callback);
  },
  connectToHost: (address: string): Promise<void> =>
    ipcRenderer.invoke('connectToHost', address),
  disconnectFromHost: (): Promise<void> =>
    ipcRenderer.invoke('disconnectFromHost'),
  onCopyHost: (
    callback: (event: IpcRendererEvent, host: CopyHostOrClient) => void,
  ) => {
    ipcRenderer.removeAllListeners('copyHost');
    ipcRenderer.on('copyHost', callback);
  },
  onCopyHostFormat: (
    callback: (event: IpcRendererEvent, hostFormat: CopyHostFormat) => void,
  ) => {
    ipcRenderer.removeAllListeners('copyHostFormat');
    ipcRenderer.on('copyHostFormat', callback);
  },
  getCopyClients: (): Promise<CopyHostOrClient[]> =>
    ipcRenderer.invoke('getCopyClients'),
  kickCopyClient: (address: string): Promise<void> =>
    ipcRenderer.invoke('kickCopyClient', address),
  startHostServer: (): Promise<string> => ipcRenderer.invoke('startHostServer'),
  stopHostServer: (): Promise<void> => ipcRenderer.invoke('stopHostServer'),
  startBroadcastingHost: (): Promise<{
    v4Address: string;
    v6Address: string;
    port: number;
  }> => ipcRenderer.invoke('startBroadcastingHost'),
  stopBroadcastingHost: (): Promise<void> =>
    ipcRenderer.invoke('stopBroadcastingHost'),
  onCopyClients: (
    callback: (event: IpcRendererEvent, clients: CopyHostOrClient[]) => void,
  ) => {
    ipcRenderer.removeAllListeners('copyClients');
    ipcRenderer.on('copyClients', callback);
  },
  onHostServerStatus: (
    callback: (event: IpcRendererEvent, status: WebSocketServerStatus) => void,
  ) => {
    ipcRenderer.removeAllListeners('hostServerStatus');
    ipcRenderer.on('hostServerStatus', callback);
  },
  getMode: (): Promise<Mode> => ipcRenderer.invoke('getMode'),
  setMode: (mode: Mode): Promise<void> => ipcRenderer.invoke('setMode', mode),
  getSelectedSet: (): Promise<Set | undefined> =>
    ipcRenderer.invoke('getSelectedSet'),

  getStartggKey: (): Promise<string> => ipcRenderer.invoke('getStartggKey'),
  setStartggKey: (startggKey: string): Promise<void> =>
    ipcRenderer.invoke('setStartggKey', startggKey),
  getCurrentTournament: (): Promise<Tournament | undefined> =>
    ipcRenderer.invoke('getCurrentTournament'),
  getSelectedSetChain: (): Promise<SelectedSetChain> =>
    ipcRenderer.invoke('getSelectedSetChain'),
  setSelectedSetChain: (
    eventId: Id,
    phaseId: Id,
    phaseGroupId: Id,
  ): Promise<void> =>
    ipcRenderer.invoke('setSelectedSetChain', eventId, phaseId, phaseGroupId),
  getStartggTournament: (
    slugOrShort: string,
    recursive: boolean,
  ): Promise<void> =>
    ipcRenderer.invoke('getStartggTournament', slugOrShort, recursive),
  getEvent: (id: number): Promise<void> => ipcRenderer.invoke('getEvent', id),
  getPhase: (id: number): Promise<void> => ipcRenderer.invoke('getPhase', id),
  getPhaseGroup: (id: number): Promise<void> =>
    ipcRenderer.invoke('getPhaseGroup', id),
  assignStream: (originalSet: Set, streamId: number): Promise<void> =>
    ipcRenderer.invoke('assignStream', originalSet, streamId),
  unassignStream: (originalSet: Set): Promise<void> =>
    ipcRenderer.invoke('unassignStream', originalSet),
  assignStation: (originalSet: Set, stationId: number): Promise<void> =>
    ipcRenderer.invoke('assignStation', originalSet, stationId),
  unassignStation: (originalSet: Set): Promise<void> =>
    ipcRenderer.invoke('unassignStation', originalSet),
  resetSet: (id: number): Promise<void> => ipcRenderer.invoke('resetSet', id),
  callSet: (originalSet: Set): Promise<void> =>
    ipcRenderer.invoke('callSet', originalSet),
  startSet: (originalSet: Set): Promise<void> =>
    ipcRenderer.invoke('startSet', originalSet),
  reportSet: (set: StartggSet, originalSet: Set): Promise<Set | undefined> =>
    ipcRenderer.invoke('reportSet', set, originalSet),
  updateSet: (set: StartggSet): Promise<Set | undefined> =>
    ipcRenderer.invoke('updateSet', set),
  getPoolsByWave: (): Promise<RendererWave[]> =>
    ipcRenderer.invoke('getPoolsByWave'),

  getParryggKey: (): Promise<string> => ipcRenderer.invoke('getParryggKey'),
  setParryggKey: (parryggKey: string): Promise<void> =>
    ipcRenderer.invoke('setParryggKey', parryggKey),
  getAdminedParryggTournaments: (): Promise<
    Map<string, ParryggTournament.AsObject>
  > => ipcRenderer.invoke('getAdminedParryggTournaments'),
  getCurrentParryggTournament: (): Promise<
    ParryggTournament.AsObject | undefined
  > => ipcRenderer.invoke('getCurrentParryggTournament'),
  setSelectedParryggTournament: (slug: string): Promise<void> =>
    ipcRenderer.invoke('setSelectedParryggTournament', slug),
  setSelectedParryggSetId: (setId: string): Promise<void> =>
    ipcRenderer.invoke('setSelectedParryggSetId', setId),
  getParryggTournament: (slug: string, recursive?: boolean): Promise<void> =>
    ipcRenderer.invoke('getParryggTournament', slug, recursive),
  getParryggEvent: (id: string): Promise<void> =>
    ipcRenderer.invoke('getParryggEvent', id),
  getParryggPhase: (id: string): Promise<void> =>
    ipcRenderer.invoke('getParryggPhase', id),
  getParryggBracket: (id: string): Promise<void> =>
    ipcRenderer.invoke('getParryggBracket', id),
  callParryggSet: (setId: string): Promise<void> =>
    ipcRenderer.invoke('callParryggSet', setId),
  startParryggSet: (setId: string): Promise<void> =>
    ipcRenderer.invoke('startParryggSet', setId),
  reportParryggSet: (
    setId: string,
    result: MatchResult.AsObject,
    games?: ParryggGame[],
  ): Promise<Set> =>
    ipcRenderer.invoke('reportParryggSet', setId, result, games),
  getOfflineModeStatus: (): Promise<OfflineModeStatus> =>
    ipcRenderer.invoke('getOfflineModeStatus'),
  getOfflineModeHosts: (): Promise<string[]> =>
    ipcRenderer.invoke('getOfflineModeHosts'),
  getCurrentOfflineModeTournament: (): Promise<RendererOfflineModeTournament> =>
    ipcRenderer.invoke('getCurrentOfflineModeTournament'),
  listenForOfflineMode: (): Promise<void> =>
    ipcRenderer.invoke('listenForOfflineMode'),
  connectToOfflineMode: (addressOrHost: string): Promise<void> =>
    ipcRenderer.invoke('connectToOfflineMode', addressOrHost),
  resetOfflineModeSet: (id: number): Promise<Set> =>
    ipcRenderer.invoke('resetOfflineModeSet', id),
  callOfflineModeSet: (id: number): Promise<Set> =>
    ipcRenderer.invoke('callOfflineModeSet', id),
  startOfflineModeSet: (id: number): Promise<Set> =>
    ipcRenderer.invoke('startOfflineModeSet', id),
  assignOfflineModeSetStation: (id: number, stationId: number): Promise<Set> =>
    ipcRenderer.invoke('assignOfflineModeSetStation', id, stationId),
  assignOfflineModeSetStream: (id: number, streamId: number): Promise<Set> =>
    ipcRenderer.invoke('assignOfflineModeSetStream', id, streamId),
  reportOfflineModeSet: (
    id: number,
    winnerId: number,
    isDQ: boolean,
    gameData: StartggGame[],
  ): Promise<Set> =>
    ipcRenderer.invoke('reportOfflineModeSet', id, winnerId, isDQ, gameData),
  getCurrentUser: (): Promise<StartggUser | null> =>
    ipcRenderer.invoke('getCurrentUser'),
  getCurrentParryggUser: (): Promise<ParryggUser | null> =>
    ipcRenderer.invoke('getCurrentParryggUser'),
  getTournaments: (): Promise<AdminedTournament[]> =>
    ipcRenderer.invoke('getTournaments'),
  getManualNames: (): Promise<string[]> => ipcRenderer.invoke('getManualNames'),
  setManualNames: (names: string[]): Promise<void> =>
    ipcRenderer.invoke('setManualNames', names),
  getUseLAN: (): Promise<boolean> => ipcRenderer.invoke('getUseLAN'),
  setUseLAN: (useLAN: boolean): Promise<void> =>
    ipcRenderer.invoke('setUseLAN', useLAN),
  getEnforcerSetting: (): Promise<EnforcerSetting> =>
    ipcRenderer.invoke('getEnforcerSetting'),
  setEnforcerSetting: (enforcerSetting: EnforcerSetting): Promise<void> =>
    ipcRenderer.invoke('setEnforcerSetting', enforcerSetting),
  getFileNameFormat: (): Promise<string> =>
    ipcRenderer.invoke('getFileNameFormat'),
  setFileNameFormat: (fileNameFormat: string): Promise<void> =>
    ipcRenderer.invoke('setFileNameFormat', fileNameFormat),
  resetFileNameFormat: (): Promise<string> =>
    ipcRenderer.invoke('resetFileNameFormat'),
  getFolderNameFormat: (): Promise<string> =>
    ipcRenderer.invoke('getFolderNameFormat'),
  setFolderNameFormat: (folderNameFormat: string): Promise<void> =>
    ipcRenderer.invoke('setFolderNameFormat', folderNameFormat),
  resetFolderNameFormat: (): Promise<string> =>
    ipcRenderer.invoke('resetFolderNameFormat'),
  getHideCopyButton: (): Promise<boolean> =>
    ipcRenderer.invoke('getHideCopyButton'),
  setHideCopyButton: (hideCopyButton: boolean): Promise<void> =>
    ipcRenderer.invoke('setHideCopyButton', hideCopyButton),
  getCopySettings: (): Promise<CopySettings> =>
    ipcRenderer.invoke('getCopySettings'),
  setCopySettings: (copySettings: CopySettings): Promise<void> =>
    ipcRenderer.invoke('setCopySettings', copySettings),
  getReportSettings: (): Promise<ReportSettings> =>
    ipcRenderer.invoke('getReportSettings'),
  setReportSettings: (reportSettings: ReportSettings): Promise<void> =>
    ipcRenderer.invoke('setReportSettings', reportSettings),
  getVlerkMode: (): Promise<boolean> => ipcRenderer.invoke('getVlerkMode'),
  setVlerkMode: (vlerkMode: boolean): Promise<void> =>
    ipcRenderer.invoke('setVlerkMode', vlerkMode),
  getGuidedMode: (): Promise<boolean> => ipcRenderer.invoke('getGuidedMode'),
  setGuidedMode: (guidedMode: boolean): Promise<void> =>
    ipcRenderer.invoke('setGuidedMode', guidedMode),
  getSmuggleCostumeIndex: (): Promise<boolean> =>
    ipcRenderer.invoke('getSmuggleCostumeIndex'),
  setSmuggleCostumeIndex: (smuggleCostumeIndex: boolean) =>
    ipcRenderer.invoke('setSmuggleCostumeIndex', smuggleCostumeIndex),
  getCallbackServerStatus: (): Promise<CallbackServerStatus> =>
    ipcRenderer.invoke('getCallbackServerStatus'),
  stopCallbackServer: (): Promise<void> =>
    ipcRenderer.invoke('stopCallbackServer'),
  startCallbackServer: (): Promise<void> =>
    ipcRenderer.invoke('startCallbackServer'),
  luckyStatsLogin: (): Promise<void> => ipcRenderer.invoke('luckyStatsLogin'),
  luckyStatsLogout: (): Promise<void> => ipcRenderer.invoke('luckyStatsLogout'),
  getLuckyStatsStatus: (): Promise<LuckyStatsStatus> =>
    ipcRenderer.invoke('getLuckyStatsStatus'),
  getLuckyStatsUser: (): Promise<LuckyStatsUser | null> =>
    ipcRenderer.invoke('getLuckyStatsUser'),
  drainLuckyStatsQueue: (): Promise<void> =>
    ipcRenderer.invoke('drainLuckyStatsQueue'),
  removeLuckyStatsUpload: (file: LuckyFile): Promise<void> =>
    ipcRenderer.invoke('removeLuckyStatsUpload', file),
  removeLuckyStatsUploads: (tournament: string): Promise<void> =>
    ipcRenderer.invoke('removeLuckyStatsUploads', tournament),
  getLuckyStatsTournamentUploads: (): Promise<
    RendererLuckyStatsTournamentUpload[]
  > => ipcRenderer.invoke('getLuckyStatsTournamentUploads'),
  completeLuckyStatsTournamentUpload: (
    tournamentUpload: RendererLuckyStatsTournamentUpload,
  ): Promise<void> =>
    ipcRenderer.invoke('completeLuckyStatsTournamentUpload', tournamentUpload),
  openLuckyStatsImports: (
    tournamentUpload: RendererLuckyStatsTournamentUpload,
  ): Promise<void[]> =>
    ipcRenderer.invoke('openLuckyStatsImports', tournamentUpload),
  copyToClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke('copyToClipboard', text),
  getVersion: (): Promise<string> => ipcRenderer.invoke('getVersion'),
  getLatestVersion: (): Promise<string> =>
    ipcRenderer.invoke('getLatestVersion'),
  onEnforceState: (
    callback: (
      event: IpcRendererEvent,
      enforceState: EnforceState,
      replayLoadCount: number,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('enforceState');
    ipcRenderer.on('enforceState', callback);
  },
  onOfflineModeStatus: (
    callback: (
      event: IpcRendererEvent,
      offlineModeStatus: OfflineModeStatus,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('offlineModeStatus');
    ipcRenderer.on('offlineModeStatus', callback);
  },
  onOfflineModeHosts: (
    callback: (event: IpcRendererEvent, offlineModeHosts: string[]) => void,
  ) => {
    ipcRenderer.removeAllListeners('offlineModeHosts');
    ipcRenderer.on('offlineModeHosts', callback);
  },
  onTournament: (
    callback: (
      event: IpcRendererEvent,
      data: {
        selectedSet?: Set;
        startggTournament?: Tournament;
        parryggTournament?: ParryggTournament.AsObject;
        offlineModeTournament?: RendererOfflineModeTournament;
      },
    ) => void,
    selectedSetId: Id,
  ) => {
    ipcRenderer.removeAllListeners('tournament');
    ipcRenderer.on('tournament', callback);
    ipcRenderer.invoke('setSelectedSetId', selectedSetId);
  },
  onUsb: (
    callback: (
      event: IpcRendererEvent,
      newDir: string,
      newIsUsb: boolean,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('usbstorage');
    ipcRenderer.on('usbstorage', callback);
  },
  onCallbackServerStatus: (
    callback: (
      event: IpcRendererEvent,
      callbackServerStatus: CallbackServerStatus,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('callbackServerStatus');
    ipcRenderer.on('callbackServerStatus', callback);
  },
  onLuckyStatsStatus: (
    callback: (
      event: IpcRendererEvent,
      luckyStatsStatus: LuckyStatsStatus,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('luckyStatsStatus');
    ipcRenderer.on('luckyStatsStatus', callback);
  },
  onLuckyStatsUser: (
    callback: (
      event: IpcRendererEvent,
      luckyStatsUser: LuckyStatsUser | null,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('luckyStatsUser');
    ipcRenderer.on('luckyStatsUser', callback);
  },
  onLuckyStatsLoggingIn: (
    callback: (event: IpcRendererEvent, loggingIn: boolean) => void,
  ) => {
    ipcRenderer.removeAllListeners('luckyStatsLoggingIn');
    ipcRenderer.on('luckyStatsLoggingIn', callback);
  },
  onLuckyStatsTournamentUploads: (
    callback: (
      event: IpcRendererEvent,
      tournamentUploads: RendererLuckyStatsTournamentUpload[],
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('luckyStatsTournamentUploads');
    ipcRenderer.on('luckyStatsTournamentUploads', callback);
  },
  update: (): Promise<void> => ipcRenderer.invoke('update'),
  isMac: process.platform === 'darwin',

  // enforcer
  sendEnforcerResults: (
    results: {
      fileName: string;
      playerFailures: EnforcePlayerFailure[];
    }[],
    enforcerReplayLoadCount: number,
  ): void =>
    ipcRenderer.send('sendEnforcerResults', results, enforcerReplayLoadCount),
  sendEnforcerError: (e: any, enforcerReplayLoadCount: number): void =>
    ipcRenderer.send('sendEnforcerError', e, enforcerReplayLoadCount),
  onEnforcer: (
    callback: (
      event: IpcRendererEvent,
      replays: { fileName: string; array: Uint8Array }[],
      replayLoadCount: number,
    ) => void,
  ) => {
    ipcRenderer.removeAllListeners('enforcer');
    ipcRenderer.on('enforcer', callback);
  },

  // entrants
  openEntrantsWindow: (): void => ipcRenderer.send('openEntrantsWindow'),
};

contextBridge.exposeInMainWorld('electron', electronHandler);

export type ElectronHandler = typeof electronHandler;
