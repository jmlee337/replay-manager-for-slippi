import {
  CloudDownload,
  ContentCopy,
  Refresh,
  Settings as SettingsIcon,
} from '@mui/icons-material';
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Fab,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  InputLabel,
  Link,
  MenuItem,
  Radio,
  RadioGroup,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ChangeEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { lt, valid } from 'semver';
import LabeledCheckbox from './LabeledCheckbox';
import {
  AdminedTournament,
  EnforcerSetting,
  LockableSettings,
  LuckyStatsUser,
  Mode,
  ParryggUser,
  StartggUser,
} from '../common/types';
import LuckyStatsSettings from './LuckyStatsSettings';

function LabeledRadioButton({ label, value }: { label: string; value: Mode }) {
  return (
    <FormControlLabel
      disableTypography
      label={label}
      labelPlacement="end"
      value={value}
      control={<Radio />}
      sx={{ typography: 'caption' }}
    />
  );
}

export default function Settings({
  appVersion,
  latestAppVersion,
  gotSettings,
  startggApiKey,
  setStartggApiKey,
  parryggApiKey,
  setParryggApiKey,
  mode,
  setMode,
  fileNameFormat,
  setFileNameFormat,
  folderNameFormat,
  setFolderNameFormat,
  lockableSettings,
  setEnforcerSetting,
  setSmuggleCostumeIndex,
  vlerkMode,
  setVlerkMode,
  guidedMode,
  setGuidedMode,
  useLAN,
  setUseLAN,
  hideCopyButton,
  setHideCopyButton,
  luckyStatsUser,
  getLuckyStatsUser,
  gettingLuckyStatsUser,
  luckyStatsUserError,
  setAdminedTournaments,
  setGettingAdminedTournaments,
  showErrorDialog,
  enforcerVersion,
}: {
  appVersion: string;
  latestAppVersion: string;
  gotSettings: boolean;
  startggApiKey: string;
  setStartggApiKey: (startggApiKey: string) => void;
  parryggApiKey: string;
  setParryggApiKey: (parryggApiKey: string) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  fileNameFormat: string;
  setFileNameFormat: (fileNameFormat: string) => void;
  folderNameFormat: string;
  setFolderNameFormat: (folderNameFormat: string) => void;
  lockableSettings: LockableSettings;
  setEnforcerSetting: (enforcerSetting: EnforcerSetting) => void;
  setSmuggleCostumeIndex: (smuggleCostumeIndex: boolean) => void;
  vlerkMode: boolean;
  setVlerkMode: (vlerkMode: boolean) => void;
  guidedMode: boolean;
  setGuidedMode: (guidedMode: boolean) => void;
  useLAN: boolean;
  setUseLAN: (useLAN: boolean) => void;
  hideCopyButton: boolean;
  setHideCopyButton: (hideCopyButton: boolean) => void;
  luckyStatsUser: LuckyStatsUser | null;
  getLuckyStatsUser: () => Promise<void>;
  gettingLuckyStatsUser: boolean;
  luckyStatsUserError: string;
  setAdminedTournaments: (tournaments: AdminedTournament[]) => void;
  setGettingAdminedTournaments: (gettingAdminedTournaments: boolean) => void;
  showErrorDialog: (errors: string[]) => void;
  enforcerVersion: string;
}) {
  const [getttingStartggUser, setGettingStartggUser] = useState(true);
  const [startggUser, setStartggUser] = useState<StartggUser | null>(null);
  const [startggUserError, setStartggUserError] = useState('');
  const getStartggUser = useCallback(async () => {
    try {
      setGettingStartggUser(true);
      setStartggUser(await window.electron.getCurrentUser());
      setStartggUserError('');
    } catch (e: unknown) {
      setStartggUser(null);
      if (e instanceof Error) {
        setStartggUserError(e.message);
      }
    } finally {
      setGettingStartggUser(false);
    }
  }, []);

  const [gettingParryggUser, setGettingParryggUser] = useState(true);
  const [parryggUser, setParryggUser] = useState<ParryggUser | null>(null);
  const [parryggUserError, setParryggUserError] = useState('');
  const getParryggUser = useCallback(async () => {
    try {
      setGettingParryggUser(true);
      setParryggUser(await window.electron.getCurrentParryggUser());
      setParryggUserError('');
    } catch (e: unknown) {
      setParryggUser(null);
      if (e instanceof Error) {
        setParryggUserError(e.message);
      }
    } finally {
      setGettingParryggUser(false);
    }
  }, []);

  useEffect(() => {
    getStartggUser();
    getParryggUser();
  }, [getStartggUser, getParryggUser]);

  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hasAutoOpened, setHasAutoOpened] = useState(false);
  const [shouldGetTournaments, setShouldGetTournaments] = useState(false);

  const needUpdate = useMemo(
    () =>
      valid(appVersion) &&
      valid(latestAppVersion) &&
      lt(appVersion, latestAppVersion),
    [appVersion, latestAppVersion],
  );
  if (
    gotSettings &&
    !hasAutoOpened &&
    ((mode === Mode.STARTGG && !startggApiKey) ||
      (mode === Mode.PARRYGG && !parryggApiKey) ||
      needUpdate)
  ) {
    setOpen(true);
    setHasAutoOpened(true);
  }

  const [trashDir, setTrashDir] = useState('');
  useEffect(() => {
    (async () => {
      const trashDirPromise = window.electron.getTrashDir();
      setTrashDir(await trashDirPromise);
    })();
  }, []);

  const [choosingTrashDir, setChoosingTrashDir] = useState(false);

  return (
    <>
      <Tooltip arrow title="Settings">
        <Fab
          onClick={() => setOpen(true)}
          size="small"
          style={{ position: 'absolute', bottom: 8, left: 8 }}
          sx={{
            zIndex: (theme) => theme.zIndex.modal + 1,
          }}
        >
          <SettingsIcon />
        </Fab>
      </Tooltip>
      <Dialog
        fullWidth
        open={open}
        onClose={async () => {
          try {
            await Promise.all([
              window.electron.setParryggKey(parryggApiKey),
              window.electron.setFileNameFormat(fileNameFormat),
              window.electron.setFolderNameFormat(folderNameFormat),
            ]);
          } catch (e: any) {
            showErrorDialog([e instanceof Error ? e.message : e]);
          }
          setOpen(false);
          if (shouldGetTournaments) {
            setAdminedTournaments([]);
            if (
              (mode === Mode.STARTGG && startggApiKey) ||
              (mode === Mode.PARRYGG && parryggApiKey)
            ) {
              try {
                setGettingAdminedTournaments(true);
                setAdminedTournaments(await window.electron.getTournaments());
              } catch (e: any) {
                showErrorDialog([e instanceof Error ? e.message : e]);
              } finally {
                setGettingAdminedTournaments(false);
                setShouldGetTournaments(false);
              }
            } else {
              setShouldGetTournaments(false);
            }
          }
        }}
      >
        <Stack
          alignItems="center"
          direction="row"
          justifyContent="space-between"
          marginRight="24px"
        >
          <DialogTitle>Settings</DialogTitle>
          <Typography variant="caption">
            Replay Reporter for Slippi version {appVersion}
          </Typography>
        </Stack>
        <DialogContent sx={{ pt: 0 }}>
          {needUpdate && (
            <Alert
              severity="warning"
              style={{ marginBottom: '8px' }}
              action={
                <Button
                  endIcon={<CloudDownload />}
                  variant="contained"
                  onClick={() => {
                    window.electron.update();
                  }}
                >
                  Quit and download
                </Button>
              }
            >
              Update available! Version {latestAppVersion}
            </Alert>
          )}
          <Stack>
            <FormControl>
              <FormLabel id="mode-radio-group-label">Mode</FormLabel>
              <RadioGroup
                aria-labelledby="mode-radio-group-label"
                name="mode-radio-group"
                row
                value={mode}
                onChange={async (event: ChangeEvent<HTMLInputElement>) => {
                  const newMode = event.target.value as Mode;
                  await window.electron.setMode(newMode);
                  setMode(newMode);
                  setShouldGetTournaments(true);
                }}
              >
                <LabeledRadioButton label="start.gg" value={Mode.STARTGG} />
                <LabeledRadioButton label="parry.gg" value={Mode.PARRYGG} />
                <LabeledRadioButton
                  label="Offline Mode"
                  value={Mode.OFFLINE_MODE}
                />
                <LabeledRadioButton label="Manual" value={Mode.MANUAL} />
              </RadioGroup>
            </FormControl>
          </Stack>
          {mode === Mode.STARTGG && (
            <>
              <Typography variant="caption">
                Get your start.gg API key by clicking “Create new token” on{' '}
                <Link
                  href="https://start.gg/admin/profile/developer"
                  target="_blank"
                  rel="noreferrer"
                >
                  this page
                </Link>
                . Keep it private!
              </Typography>
              <Stack alignItems="center" direction="row">
                <TextField
                  fullWidth
                  label="start.gg API key"
                  onChange={async (event) => {
                    setStartggApiKey(event.target.value);
                    await window.electron.setStartggKey(event.target.value);
                    getStartggUser();
                    setShouldGetTournaments(true);
                  }}
                  size="small"
                  type="password"
                  value={startggApiKey}
                  variant="standard"
                />
                {startggUserError || getttingStartggUser ? (
                  <Stack
                    alignItems="center"
                    justifyContent="center"
                    height="40px"
                    width="40px"
                    flexShrink={0}
                  >
                    {getttingStartggUser && <CircularProgress size="24px" />}
                    {!getttingStartggUser && (
                      <IconButton onClick={getStartggUser}>
                        <Refresh />
                      </IconButton>
                    )}
                  </Stack>
                ) : (
                  <Stack marginRight="8px" />
                )}
                <Button
                  disabled={copied}
                  endIcon={copied ? undefined : <ContentCopy />}
                  onClick={async () => {
                    await window.electron.copyToClipboard(startggApiKey);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 5000);
                  }}
                  variant="contained"
                >
                  {copied ? 'Copied!' : 'Copy'}
                </Button>
              </Stack>
              {(startggUserError || startggUser) && (
                <Typography variant="caption">
                  {startggUserError && `start.gg error: ${startggUserError}`}
                  {startggUser && `start.gg: ${startggUser.gamerTag}`}
                </Typography>
              )}
            </>
          )}
          {mode === Mode.PARRYGG && (
            <>
              <Typography variant="caption">
                Get your parry.gg API key by clicking “Create API Key” on{' '}
                <Link
                  href="https://parry.gg/api-keys"
                  target="_blank"
                  rel="noreferrer"
                >
                  this page
                </Link>
                . Keep it private!
              </Typography>
              <Stack alignItems="center" direction="row" gap="8px">
                <TextField
                  fullWidth
                  label="parry.gg API key"
                  onChange={(event) => {
                    setParryggApiKey(event.target.value);
                    setShouldGetTournaments(true);
                  }}
                  size="small"
                  type="password"
                  value={parryggApiKey}
                  variant="standard"
                />
                {parryggUserError || gettingParryggUser ? (
                  <Stack
                    alignItems="center"
                    justifyContent="center"
                    height="40px"
                    width="40px"
                    flexShrink={0}
                  >
                    {gettingParryggUser && <CircularProgress size="24px" />}
                    {!gettingParryggUser && (
                      <IconButton onClick={getParryggUser}>
                        <Refresh />
                      </IconButton>
                    )}
                  </Stack>
                ) : (
                  <Stack marginRight="8px" />
                )}
                <Button
                  disabled={copied}
                  endIcon={copied ? undefined : <ContentCopy />}
                  onClick={async () => {
                    await window.electron.copyToClipboard(parryggApiKey);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 5000);
                  }}
                  variant="contained"
                >
                  {copied ? 'Copied!' : 'Copy'}
                </Button>
              </Stack>
              {(parryggUserError || parryggUser) && (
                <Typography variant="caption">
                  {parryggUserError && `parry.gg error: ${parryggUserError}`}
                  {parryggUser && `parry.gg: ${parryggUser.gamerTag}`}
                </Typography>
              )}
            </>
          )}
          <Stack marginTop="8px">
            {(mode === Mode.STARTGG ||
              mode === Mode.PARRYGG ||
              mode === Mode.OFFLINE_MODE) && (
              <LuckyStatsSettings
                user={luckyStatsUser}
                getUser={getLuckyStatsUser}
                gettingUser={gettingLuckyStatsUser}
                error={luckyStatsUserError}
                mode={mode}
                startggUser={startggUser}
                parryggApiKey={parryggApiKey}
              />
            )}
            <LabeledCheckbox
              checked={guidedMode}
              label="Use walkthrough mode"
              labelPlacement="end"
              set={async (checked) => {
                await window.electron.setGuidedMode(checked);
                setGuidedMode(checked);
              }}
            />
            <Stack
              direction="row"
              justifyContent="space-between"
              alignItems="center"
            >
              <LabeledCheckbox
                checked={trashDir.length > 0}
                disabled={!trashDir}
                label={
                  trashDir
                    ? 'Using trash folder:'
                    : 'Deleting replays permanently'
                }
                labelPlacement="end"
                set={async (checked) => {
                  if (!checked) {
                    await window.electron.clearTrashDir();
                    setTrashDir('');
                  }
                }}
                style={{ flexShrink: 0 }}
              />
              {trashDir ? (
                <Typography
                  overflow="hidden"
                  textAlign="left"
                  textOverflow="ellipsis"
                  style={{ direction: 'rtl', opacity: '0.5' }}
                  variant="caption"
                  whiteSpace="nowrap"
                >
                  {trashDir}
                </Typography>
              ) : (
                <Button
                  disabled={choosingTrashDir}
                  endIcon={
                    choosingTrashDir ? (
                      <CircularProgress size="24px" />
                    ) : undefined
                  }
                  onClick={async () => {
                    setChoosingTrashDir(true);
                    try {
                      setTrashDir(await window.electron.chooseTrashDir());
                    } catch {
                      // just catch
                    } finally {
                      setChoosingTrashDir(false);
                    }
                  }}
                  variant="contained"
                >
                  Set trash folder
                </Button>
              )}
            </Stack>
            <LabeledCheckbox
              checked={vlerkMode}
              label={
                <span>
                  Use &quot;Vlerk mode&quot; for post tournament supplemental
                  reporting,{' '}
                  <Link
                    href={`https://github.com/jmlee337/replay-manager-for-slippi/blob/${appVersion}/src/docs/vlerk.md`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    see more details
                  </Link>
                </span>
              }
              labelPlacement="end"
              set={async (checked) => {
                await window.electron.setVlerkMode(checked);
                setVlerkMode(checked);
              }}
            />
            <LabeledCheckbox
              checked={useLAN}
              label="Use LAN"
              labelPlacement="end"
              set={async (checked) => {
                await window.electron.setUseLAN(checked);
                setUseLAN(checked);
              }}
            />
            {(mode === Mode.STARTGG || mode === Mode.OFFLINE_MODE) && (
              <LabeledCheckbox
                disabled={lockableSettings.locked}
                checked={lockableSettings.smuggleCostumeIndex}
                label={
                  <span>
                    Report character color,{' '}
                    <Link
                      href={`https://github.com/jmlee337/replay-manager-for-slippi/blob/${appVersion}/src/docs/color.md`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      see more details
                    </Link>
                  </span>
                }
                labelPlacement="end"
                set={async (checked) => {
                  await window.electron.setSmuggleCostumeIndex(checked);
                  setSmuggleCostumeIndex(checked);
                }}
              />
            )}
            <LabeledCheckbox
              checked={hideCopyButton}
              label="Hide Copy Button"
              labelPlacement="end"
              set={async (checked) => {
                await window.electron.setHideCopyButton(checked);
                setHideCopyButton(checked);
              }}
            />
            <FormControl variant="standard" style={{ marginBottom: '8px' }}>
              <InputLabel id="enforcer-setting-select-label">
                SLP Enforcer {enforcerVersion} (logged to copy folder
                enforcer.csv)
              </InputLabel>
              <Select
                labelId="enforcer-setting-select-label"
                disabled={lockableSettings.locked}
                value={lockableSettings.enforcerSetting}
                onChange={async (event) => {
                  const newEnforcerSetting = event.target
                    .value as EnforcerSetting;
                  await window.electron.setEnforcerSetting(newEnforcerSetting);
                  setEnforcerSetting(newEnforcerSetting);
                }}
              >
                <MenuItem value={EnforcerSetting.NONE}>Off</MenuItem>
                <MenuItem value={EnforcerSetting.LOG_ONLY}>Log Only</MenuItem>
                <MenuItem value={EnforcerSetting.POP_UP_GOOMWAVE}>
                  Alert on Goomwave
                </MenuItem>
                <MenuItem value={EnforcerSetting.POP_UP_ALL}>
                  Alert on All Violations
                </MenuItem>
              </Select>
            </FormControl>
            <Typography variant="caption">
              File/Folder name format placeholders documented{' '}
              <Link
                href={`https://github.com/jmlee337/replay-manager-for-slippi/blob/${appVersion}/src/docs/format.md`}
                target="_blank"
                rel="noreferrer"
              >
                here
              </Link>
              .
            </Typography>
            <Stack alignItems="end" direction="row" gap="8px">
              <TextField
                fullWidth
                disabled={lockableSettings.locked}
                label="File name format"
                onChange={(event) => {
                  const newFileNameFormat = event.target.value;
                  if (newFileNameFormat) {
                    setFileNameFormat(newFileNameFormat.slice(9));
                  }
                }}
                size="small"
                value={`{ordinal}${lockableSettings.fileNameFormat}`}
                variant="standard"
              />
              <DialogContentText paddingBottom="5px">.slp</DialogContentText>
              <Button
                disabled={lockableSettings.locked}
                onClick={async () => {
                  setFileNameFormat(
                    await window.electron.resetFileNameFormat(),
                  );
                }}
                variant="contained"
              >
                Reset
              </Button>
            </Stack>
            <Stack alignItems="end" direction="row" gap="8px">
              <TextField
                fullWidth
                disabled={lockableSettings.locked}
                label="Folder name format"
                onChange={(event) => {
                  const newFolderNameFormat = event.target.value;
                  if (newFolderNameFormat) {
                    setFolderNameFormat(newFolderNameFormat);
                  }
                }}
                size="small"
                value={lockableSettings.folderNameFormat}
                variant="standard"
              />
              <Button
                disabled={lockableSettings.locked}
                onClick={async () => {
                  setFolderNameFormat(
                    await window.electron.resetFolderNameFormat(),
                  );
                }}
                variant="contained"
              >
                Reset
              </Button>
            </Stack>
          </Stack>
        </DialogContent>
      </Dialog>
    </>
  );
}
