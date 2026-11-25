import {
  CircularProgress,
  Dialog,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Link,
  List,
  ListItem,
  ListItemText,
  Stack,
  Table,
  TableCell,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { FileUpload, FileUploadOff } from '@mui/icons-material';
import {
  LuckyStatsStatus,
  RendererLuckyStatsTournamentUpload,
  Output,
} from '../common/types';

export default function LuckyStatsDialog({ output }: { output: Output }) {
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
      setTournamentUploads(await luckyStatsTournamentUploadsPromise);
    })();
  }, []);
  useEffect(() => {
    window.electron.onLuckyStatsStatus((event, newLuckyStatsStatus) => {
      setStatus(newLuckyStatsStatus);
    });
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

  const [open, setOpen] = useState(false);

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
            <Tooltip title="Uploading to LuckyStats">
              <IconButton
                onClick={() => {
                  setOpen(true);
                }}
              >
                <FileUpload />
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
        open={open}
        onClose={() => {
          setOpen(false);
        }}
      >
        <DialogTitle>LuckyStatus Upload Queue</DialogTitle>
        <DialogContent>
          {status.queue.length > 0 && (
            <List disablePadding>
              {status.queue.map((file) => (
                <ListItem key={file.id} disablePadding>
                  <ListItemText>{file.basename}</ListItemText>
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
              <Table>
                {tournamentUploads.map((tournamentUpload) => (
                  <TableRow key={tournamentUpload.id}>
                    <TableCell
                      style={{ padding: '4px 4px 4px 0', border: 'none' }}
                    >
                      <Typography variant="body1">
                        {tournamentUpload.name}
                      </Typography>
                    </TableCell>
                    <TableCell
                      style={{ padding: '4px 0 4px 4px', border: 'none' }}
                    >
                      <Typography variant="body1">
                        {tournamentUpload.importRunIds.length > 0
                          ? tournamentUpload.importRunIds
                              .map((importRunId) => (
                                <Link
                                  key={importRunId}
                                  target="_black"
                                  href={`https://luckystats.gg/replays/import/${importRunId}`}
                                >
                                  {importRunId}
                                </Link>
                              ))
                              .reduce((prev, curr) => (
                                <>
                                  {prev}, {curr}
                                </>
                              ))
                          : 'Collecting...'}
                      </Typography>
                    </TableCell>
                  </TableRow>
                ))}
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
