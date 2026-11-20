import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { CallbackServerStatus, LuckyStatsUser } from '../common/types';

export default function LuckyStatsSettings() {
  const [open, setOpen] = useState(false);

  const [user, setUser] = useState<LuckyStatsUser | null>(null);
  const [callbackServerStatus, setCallbackServerStatus] = useState(
    CallbackServerStatus.STOPPED,
  );

  useEffect(() => {
    (async () => {
      const userPromise = window.electron.getLuckyStatsUser();
      const callbackServerStatusPromise =
        window.electron.getCallbackServerStatus();
      setUser(await userPromise);
      setCallbackServerStatus(await callbackServerStatusPromise);
    })();
  }, []);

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
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography variant="caption">
        {user
          ? `Uploading to LuckyStats as: ${user.displayName}`
          : 'Upload to LuckyStats'}
      </Typography>
      {user ? (
        <Button
          variant="contained"
          onClick={() => {
            window.electron.luckyStatsLogout();
          }}
        >
          Disconnect
        </Button>
      ) : (
        <Button
          variant="contained"
          onClick={() => {
            setOpen(true);
            window.electron.startCallbackServer();
          }}
        >
          Connect
        </Button>
      )}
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
