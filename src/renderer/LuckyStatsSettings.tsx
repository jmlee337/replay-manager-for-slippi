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
import { Check, Close, Refresh, Warning } from '@mui/icons-material';
import {
  CallbackServerStatus,
  LuckyStatsUser,
  Mode,
  StartggUser,
} from '../common/types';

export default function LuckyStatsSettings({
  mode,
  startggUser,
  parryggApiKey,
}: {
  mode: Mode;
  startggUser: StartggUser | null;
  parryggApiKey: string;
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

  const [loggingIn, setLoggingIn] = useState(false);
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
    window.electron.onLuckyStatsLoggingIn((event, newLoggingIn) => {
      setLoggingIn(newLoggingIn);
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
          {!error && !user && 'Connect to LuckyStats for automatic uploads'}
        </Typography>
        {user && (
          <>
            {(mode === Mode.STARTGG || mode === Mode.OFFLINE_MODE) &&
              !user.startgg && (
                <Tooltip title="No start.gg link">
                  <Close color="error" />
                </Tooltip>
              )}
            {mode === Mode.STARTGG &&
              startggUser &&
              user.startgg &&
              (startggUser.userId ===
              Number.parseInt(user.startgg.userId, 10) ? (
                <Check color="success" />
              ) : (
                <Tooltip
                  title={`start.gg link (${user.startgg.handle}) doesn't match`}
                >
                  <Close color="error" />
                </Tooltip>
              ))}
            {mode === Mode.PARRYGG && parryggApiKey && (
              <Check color="success" />
            )}
            {mode === Mode.OFFLINE_MODE && user.startgg && (
              <Tooltip
                title={`Make sure start.gg link (${user.startgg.handle}) has reporter permissions for the tournament`}
              >
                <Warning color="warning" />
              </Tooltip>
            )}
          </>
        )}
      </Stack>
      <Stack direction="row" alignItems="center">
        {(getting || error) && (
          <Stack
            alignItems="center"
            justifyContent="center"
            height="40px"
            width="40px"
            flexShrink={0}
          >
            {getting && <CircularProgress size="24px" />}
            {!getting && (
              <IconButton onClick={getUser}>
                <Refresh />
              </IconButton>
            )}
          </Stack>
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
            disabled={
              callbackServerStatus !== CallbackServerStatus.STARTED || loggingIn
            }
            endIcon={
              callbackServerStatus === CallbackServerStatus.STARTING ||
              loggingIn ? (
                <CircularProgress size="24px" />
              ) : undefined
            }
            variant="contained"
            onClick={() => {
              window.electron.luckyStatsLogin();
            }}
          >
            Retry
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
