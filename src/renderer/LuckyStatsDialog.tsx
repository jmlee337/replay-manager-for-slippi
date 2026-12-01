import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  Link,
  List,
  ListItem,
  ListItemText,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { Delete, FileUpload, FileUploadOff } from '@mui/icons-material';
import {
  LuckyStatsStatus,
  RendererLuckyStatsTournamentUpload,
  Output,
  LuckyFile,
} from '../common/types';

function TournamentUploadListItem({
  tournamentUpload,
  showError,
}: {
  tournamentUpload: RendererLuckyStatsTournamentUpload;
  showError: (error: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [completing, setCompleting] = useState(false);

  const count = tournamentUpload.totalUploadedSets;
  const setCount =
    count === undefined
      ? undefined
      : `${count} ${count === 1 ? 'set' : 'sets'} uploaded`;

  return (
    <ListItem disablePadding>
      {tournamentUpload.importRunIds.length > 0 ? (
        <ListItemText
          secondary={setCount}
          style={{ cursor: 'pointer', textDecoration: 'underline' }}
          sx={{ color: (theme) => theme.palette.primary.main }}
          onClick={() => {
            window.electron
              .openLuckyStatsImports(tournamentUpload)
              .catch(() => {});
          }}
        >
          {tournamentUpload.name}
        </ListItemText>
      ) : (
        <ListItemText secondary={setCount}>
          {tournamentUpload.name}
        </ListItemText>
      )}
      {tournamentUpload.status === 'collecting' && (
        <>
          <Button
            size="small"
            variant="contained"
            style={{ marginLeft: '8px' }}
            onClick={() => {
              setOpen(true);
            }}
          >
            Finalize
          </Button>
          <Dialog
            open={open}
            onClose={() => {
              setOpen(false);
            }}
          >
            <DialogTitle>
              Manually finalize {tournamentUpload.name} upload?
            </DialogTitle>
            <DialogContent>
              <DialogContentText>
                Replays will appear on the tournament page automatically after
                LuckyStats ingests your sets. Manually finalize if you&rsquo;d
                like to share replays via import link before then. Import links
                will redirect to the tournament page once LuckyStats ingests
                your sets.
              </DialogContentText>
              <DialogContentText marginTop="16px">
                Don&rsquo;t manually finalize until you&rsquo;ve collected all
                replays! If you upload more replays after manually finalizing,
                they will only be accessible after manually finalizing again via
                a second import link.
              </DialogContentText>
            </DialogContent>
            <DialogActions>
              <Button
                disabled={completing}
                variant="contained"
                onClick={() => {
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                disabled={completing}
                color="error"
                variant="contained"
                onClick={async () => {
                  try {
                    setCompleting(true);
                    await window.electron.completeLuckyStatsTournamentUpload(
                      tournamentUpload,
                    );
                  } catch (e: unknown) {
                    if (e instanceof Error) {
                      showError(e.message);
                    }
                  } finally {
                    setCompleting(false);
                  }
                }}
              >
                Finalize
              </Button>
            </DialogActions>
          </Dialog>
        </>
      )}
    </ListItem>
  );
}

export default function LuckyStatsDialog({
  output,
  showError,
}: {
  output: Output;
  showError: (error: string) => void;
}) {
  const [status, setStatus] = useState<LuckyStatsStatus>({
    connected: false,
    queue: [],
  });
  const [tournamentUploads, setTournamentUploads] = useState<
    RendererLuckyStatsTournamentUpload[]
  >([]);
  useEffect(() => {
    (async () => {
      const luckyStatsStatusPromise = window.electron.getLuckyStatsStatus();
      const luckyStatsTournamentUploadsPromise =
        window.electron.getLuckyStatsTournamentUploads();
      setStatus(await luckyStatsStatusPromise);
      try {
        setTournamentUploads(await luckyStatsTournamentUploadsPromise);
      } catch {
        // just catch
      }
    })();
  }, []);
  useEffect(() => {
    window.electron.onLuckyStatsStatus((event, newStatus) => {
      setStatus(newStatus);
    });
    window.electron.onLuckyStatsTournamentUploads(
      (event, newTournamentUploads) => {
        setTournamentUploads(newTournamentUploads);
      },
    );
  }, []);

  const enabled = useMemo(
    () => status.connected && output === Output.ZIP,
    [output, status.connected],
  );
  const disabledReason = useMemo(() => {
    if (!status.connected) {
      return 'Connect to LuckyStats for automatic uploads';
    }
    if (output !== Output.ZIP) {
      return 'Set output to ZIP folder to upload to LuckyStats';
    }
    return '';
  }, [output, status.connected]);
  const filteredQueue = useMemo(
    () =>
      status.queue.filter(
        (file) =>
          file.id !== status.current?.file.id &&
          file.id !== status.error?.file.id,
      ),
    [status],
  );

  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || !status.connected) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const uploads = await window.electron.getLuckyStatsTournamentUploads();
        if (!cancelled) setTournamentUploads(uploads);
      } catch {
        // Retain the last successful status while the station is offline.
      } finally {
        if (!cancelled) timer = setTimeout(refresh, 15000);
      }
    };
    refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, status.connected]);
  const [fileToDelete, setFileToDelete] = useState<LuckyFile | null>(null);
  const [removing, setRemoving] = useState(false);

  return (
    <>
      <Stack
        direction="row"
        alignItems="center"
        style={{ position: 'relative' }}
      >
        {status.queue.length > 0 && (
          <>
            {status.current &&
              (status.current.progress === status.current.size ? (
                <CircularProgress
                  enableTrackSlot
                  size="24px"
                  style={{ position: 'absolute', left: 0 }}
                />
              ) : (
                <CircularProgress
                  enableTrackSlot
                  size="24px"
                  style={{ position: 'absolute', left: 0 }}
                  value={100 * (status.current.progress / status.current.size)}
                  variant="determinate"
                />
              ))}

            <Typography
              variant="caption"
              style={{
                width: '24px',
                lineHeight: '24px',
                textAlign: 'center',
              }}
            >
              {status.queue.length}
            </Typography>
          </>
        )}
        <Stack
          alignItems="center"
          justifyContent="center"
          height="40px"
          width="40px"
          flexShrink={0}
        >
          {enabled ? (
            <Tooltip
              title={
                status.error
                  ? `LuckyStats error: ${status.error.message}`
                  : 'Uploading to LuckyStats'
              }
            >
              <IconButton
                onClick={() => {
                  setOpen(true);
                }}
              >
                {status.error ? (
                  <FileUploadOff
                    sx={{ color: (theme) => theme.palette.error.main }}
                  />
                ) : (
                  <FileUpload />
                )}
              </IconButton>
            </Tooltip>
          ) : (
            <Tooltip title={disabledReason}>
              <FileUploadOff
                sx={{ color: (theme) => theme.palette.text.disabled }}
              />
            </Tooltip>
          )}
        </Stack>
      </Stack>
      <Dialog
        fullWidth
        open={open}
        onClose={() => {
          setOpen(false);
        }}
      >
        <DialogTitle>LuckyStatus Upload Queue</DialogTitle>
        <DialogContent>
          {status.error && (
            <>
              <ListItem
                style={{ padding: '4px 0' }}
                secondaryAction={
                  <IconButton
                    edge="end"
                    onClick={() => {
                      setFileToDelete(status.error?.file ?? null);
                    }}
                  >
                    <Delete />
                  </IconButton>
                }
              >
                <ListItemText style={{ marginRight: '44px' }}>
                  {status.error.file.basename}
                </ListItemText>
              </ListItem>
              <Alert
                severity="error"
                style={{ marginBottom: '8px' }}
                action={
                  <Button
                    variant="contained"
                    onClick={() => {
                      window.electron.drainLuckyStatsQueue();
                    }}
                  >
                    Retry
                  </Button>
                }
              >
                Error: {status.error.message}
              </Alert>
            </>
          )}
          {status.current && (
            <>
              <ListItem style={{ padding: '4px 0' }}>
                <ListItemText>{status.current.file.basename}</ListItemText>
              </ListItem>
              {status.current.progress === status.current.size ? (
                <LinearProgress style={{ marginBottom: '8px' }} />
              ) : (
                <LinearProgress
                  style={{ marginBottom: '8px' }}
                  value={(100 * status.current.progress) / status.current.size}
                  variant="determinate"
                />
              )}
            </>
          )}
          {filteredQueue.length > 0 && (
            <List disablePadding>
              {filteredQueue.map((file) => (
                <ListItem
                  key={file.id}
                  style={{ padding: '4px 0' }}
                  secondaryAction={
                    <IconButton
                      edge="end"
                      onClick={() => {
                        setFileToDelete(file);
                      }}
                    >
                      <Delete />
                    </IconButton>
                  }
                >
                  <ListItemText
                    secondary={
                      !file.setId ? 'Waiting for start.gg set ID' : undefined
                    }
                    style={{ marginRight: '44px' }}
                  >
                    {file.basename}
                  </ListItemText>
                </ListItem>
              ))}
            </List>
          )}
          {status.queue.length === 0 && (
            <DialogContentText>No replays left to upload!</DialogContentText>
          )}
          {tournamentUploads.length > 0 && (
            <div style={{ marginTop: '16px' }}>
              <Typography variant="caption">Tournament Uploads</Typography>
              <List disablePadding>
                {tournamentUploads.map((tournamentUpload) => (
                  <TournamentUploadListItem
                    key={tournamentUpload.id}
                    tournamentUpload={tournamentUpload}
                    showError={showError}
                  />
                ))}
              </List>
            </div>
          )}
          <div style={{ marginTop: '16px' }}>
            <Typography variant="caption">
              <Link target="_blank" href="https://luckystats.gg/?tab=gamedata">
                See past replay uploads on LuckyStats
              </Link>
            </Typography>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(fileToDelete)}
        onClose={() => {
          setFileToDelete(null);
        }}
      >
        <DialogTitle>Remove upload? {fileToDelete?.basename}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Removing the upload will not delete the replay. Replays can also be{' '}
            <Link target="_blank" href="https://luckystats.gg/?tab=gamedata">
              manually uploaded
            </Link>{' '}
            to LuckyStats.
          </DialogContentText>
          <DialogContentText marginTop="16px">
            You can also remove all uploads for {fileToDelete?.tournamentName}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            variant="contained"
            onClick={() => {
              setFileToDelete(null);
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={removing}
            variant="contained"
            color="error"
            onClick={async () => {
              try {
                setRemoving(true);
                await window.electron.removeLuckyStatsUploads(
                  fileToDelete!.tournament,
                );
                setFileToDelete(null);
              } catch (e: unknown) {
                if (e instanceof Error) {
                  showError(e.message);
                }
              } finally {
                setRemoving(false);
              }
            }}
          >
            Remove All
          </Button>
          <Button
            disabled={removing}
            variant="contained"
            color="warning"
            onClick={async () => {
              try {
                setRemoving(true);
                await window.electron.removeLuckyStatsUpload(fileToDelete!.id);
                setFileToDelete(null);
              } catch (e: unknown) {
                if (e instanceof Error) {
                  showError(e.message);
                }
              } finally {
                setRemoving(false);
              }
            }}
          >
            Remove
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
