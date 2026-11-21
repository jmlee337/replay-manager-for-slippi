import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { Refresh } from '@mui/icons-material';
import { CallbackServerStatus, LuckyStatsUser } from '../common/types';

export default function LuckyStatsSettings() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');

  const [getting, setGetting] = useState(true);
  const [user, setUser] = useState<LuckyStatsUser | null>(null);
  const [callbackServerStatus, setCallbackServerStatus] = useState(
    CallbackServerStatus.STOPPED,
  );

  const getUser = useCallback(async () => {
    try {
      setGetting(true);
      setUser(await window.electron.getLuckyStatsUser());
      setError('');
    } catch (e: unknown) {
      if (e instanceof Error) {
        setError(e.message);
      }
    } finally {
      setGetting(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const callbackServerStatusPromise =
        window.electron.getCallbackServerStatus();
      setCallbackServerStatus(await callbackServerStatusPromise);
      getUser();
    })();
  }, [getUser]);

  useEffect(() => {
    window.electron.onCallbackServerStatus((event, newCallbackServerStatus) => {
      setCallbackServerStatus((oldCallbackServerStatus) => {
        if (
          oldCallbackServerStatus !== newCallbackServerStatus &&
          newCallbackServerStatus === CallbackServerStatus.STOPPED
        ) {
          setOpen(false);
        }
        return newCallbackServerStatus;
      });
    });
    window.electron.onLuckyStatsUser((event, newUser) => {
      setUser(newUser);
    });
  }, []);

  return (
    <Stack
      direction="row"
      alignItems="center"
      justifyContent="space-between"
      height="40px"
    >
      <Typography variant="caption">
        {error && `LuckyStats error: ${error}`}
        {!error && user && `Uploading to LuckyStats as: ${user.displayName}`}
        {!error && !user && 'Upload to LuckyStats'}
      </Typography>
      <Stack direction="row" alignItems="center">
        {getting ? (
          <CircularProgress size="24px" />
        ) : (
          <IconButton onClick={getUser}>
            <Refresh />
          </IconButton>
        )}
        {user ? (
          <Button
            disabled={getting || Boolean(error)}
            variant="contained"
            onClick={() => {
              window.electron.luckyStatsLogout();
            }}
          >
            Disconnect
          </Button>
        ) : (
          <Button
            disabled={getting || Boolean(error)}
            variant="contained"
            onClick={() => {
              setOpen(true);
              window.electron.startCallbackServer();
            }}
          >
            Connect
          </Button>
        )}
      </Stack>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
          window.electron.stopCallbackServer();
        }}
      >
        <DialogTitle>Connect to LuckyStats</DialogTitle>
        <DialogActions>
          <Button
            disabled={callbackServerStatus !== CallbackServerStatus.STARTED}
            endIcon={
              callbackServerStatus === CallbackServerStatus.STARTING ? (
                <CircularProgress />
              ) : undefined
            }
            variant="contained"
            onClick={() => {
              window.electron.luckyStatsLogin();
            }}
          >
            Login!
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
