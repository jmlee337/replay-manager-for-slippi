import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogTitle,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { Check, Close, Refresh } from '@mui/icons-material';
import {
  CallbackServerStatus,
  LuckyStatsUser,
  StartggUser,
} from '../common/types';

export default function LuckyStatsSettings({
  startggUser,
}: {
  startggUser: StartggUser | null;
}) {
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
      <Stack direction="row" alignItems="center" gap="8px">
        <Typography variant="caption">
          {error && `LuckyStats error: ${error}`}
          {!error && user && `Uploading to LuckyStats as: ${user.displayName}`}
          {!error && !user && 'Upload to LuckyStats'}
        </Typography>
        {startggUser &&
          user?.startgg &&
          (startggUser.userId === Number.parseInt(user.startgg.userId, 10) ? (
            <Check color="success" />
          ) : (
            <Tooltip
              title={`LuckyStats start.gg link: ${user.startgg.handle} doesn't match`}
            >
              <Close color="error" />
            </Tooltip>
          ))}
        {startggUser && user && !user.startgg && (
          <Tooltip title="No LuckyStats start.gg link">
            <Close color="error" />
          </Tooltip>
        )}
      </Stack>
      <Stack direction="row" alignItems="center">
        <Stack
          alignItems="center"
          justifyContent="center"
          height="40px"
          width="40px"
          flexShrink={0}
        >
          {getting ? (
            <CircularProgress size="24px" />
          ) : (
            <IconButton onClick={getUser}>
              <Refresh />
            </IconButton>
          )}
        </Stack>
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
