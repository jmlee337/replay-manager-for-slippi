import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Stack,
} from '@mui/material';
import { FolderOpen } from '@mui/icons-material';
import {
  AdminedTournament,
  GuideState,
  Mode,
  OfflineModeStatus,
} from '../common/types';
import ManualNamesForm from './ManualNamesForm';
import StartggTournamentForm from './StartggTournamentForm';
import ParryggTournamentForm from './ParryggTournamentForm';
import { OfflineModeConnectionDialogContent } from './OfflineModeConnection';

export default function GuidedDialog({
  open,
  mode,
  gettingAdminedTournaments,
  adminedTournaments,
  getAdminedTournaments,
  gettingTournament,
  tournamentSet,
  copyDirSet,
  getStartggTournament,
  getParryggTournament,
  offlineModeStatus,
  manualNames,
  setManualNames,
  setCopyDir,
  confirmedCopySettings,
  state,
  setState,
  backdropOpen,
  setBackdropOpen,
  setGuidedMode,
}: {
  open: boolean;
  mode: Mode;
  gettingAdminedTournaments: boolean;
  adminedTournaments: AdminedTournament[];
  getAdminedTournaments: () => Promise<void>;
  gettingTournament: boolean;
  tournamentSet: boolean;
  copyDirSet: boolean;
  getStartggTournament: (maybeSlug: string, initial?: boolean) => Promise<void>;
  getParryggTournament: (maybeSlug: string) => Promise<void>;
  offlineModeStatus: OfflineModeStatus;
  manualNames: string[];
  setManualNames: (manualNames: string[]) => Promise<void>;
  setCopyDir: (copyDir: string) => void;
  confirmedCopySettings: boolean;
  state: GuideState;
  setState: (state: GuideState) => void;
  backdropOpen: boolean;
  setBackdropOpen: (backdropOpen: boolean) => void;
  setGuidedMode: (guidedMode: boolean) => void;
}) {
  return (
    <>
      <Stack
        alignItems="center"
        direction="row"
        justifyContent="end"
        marginTop="8px"
        spacing="8px"
        sx={{
          zIndex: (theme) => {
            if (open || !confirmedCopySettings) {
              return theme.zIndex.modal + 1;
            }
            if (backdropOpen) {
              return theme.zIndex.drawer + 2;
            }
            return undefined;
          },
        }}
      >
        {(!tournamentSet || !copyDirSet) && (
          <Alert
            severity="error"
            action={
              <Button
                variant="contained"
                onClick={() => {
                  window.electron.setGuidedMode(false);
                  setGuidedMode(false);
                }}
              >
                Disable
              </Button>
            }
          >
            Walkthrough mode not ready
          </Alert>
        )}
        {tournamentSet && copyDirSet && !confirmedCopySettings && (
          <Alert
            severity="warning"
            action={
              <Button
                variant="contained"
                onClick={() => {
                  window.electron.setGuidedMode(false);
                  setGuidedMode(false);
                }}
              >
                Disable
              </Button>
            }
          >
            Confirm copy settings
          </Alert>
        )}
        {tournamentSet &&
          copyDirSet &&
          confirmedCopySettings &&
          state === GuideState.NONE && (
            <Alert severity="success">
              Walkthrough mode ready, insert USB drive...
            </Alert>
          )}
        {tournamentSet &&
          copyDirSet &&
          confirmedCopySettings &&
          state !== GuideState.NONE && (
            <>
              <Alert severity="warning">
                {state === GuideState.SET && 'Select set'}
                {state === GuideState.REPLAYS && (
                  <>
                    Deselect handwarmers
                    <br />
                    (and select real games)
                  </>
                )}
                {state === GuideState.PLAYERS && 'Assign players and report'}
              </Alert>
              {state === GuideState.REPLAYS && (
                <Button
                  onClick={() => {
                    setState(GuideState.PLAYERS);
                  }}
                  variant="contained"
                >
                  Done!
                </Button>
              )}
              <Button
                disabled={backdropOpen}
                onClick={() => {
                  setBackdropOpen(true);
                }}
                variant="contained"
              >
                Highlight Step
              </Button>
            </>
          )}
      </Stack>
      <Dialog open={open} style={{ marginBottom: '55px' }}>
        {!tournamentSet && mode === Mode.STARTGG && (
          <StartggTournamentForm
            gettingAdminedTournaments={gettingAdminedTournaments}
            adminedTournaments={adminedTournaments}
            gettingTournament={gettingTournament}
            getAdminedTournaments={getAdminedTournaments}
            getTournament={getStartggTournament}
            close={() => {}}
          />
        )}
        {!tournamentSet && mode === Mode.PARRYGG && (
          <ParryggTournamentForm
            gettingAdminedTournaments={gettingAdminedTournaments}
            adminedTournaments={adminedTournaments}
            gettingTournament={gettingTournament}
            getAdminedTournaments={getAdminedTournaments}
            getTournament={getParryggTournament}
            close={() => {}}
          />
        )}
        {!tournamentSet && mode === Mode.OFFLINE_MODE && (
          <OfflineModeConnectionDialogContent
            offlineModeStatus={offlineModeStatus}
          />
        )}
        {!tournamentSet && mode === Mode.MANUAL && (
          <ManualNamesForm
            close={() => {}}
            manualNames={manualNames}
            setManualNames={setManualNames}
          />
        )}
        {tournamentSet && !copyDirSet && (
          <>
            <DialogTitle>Set copy folder</DialogTitle>
            <DialogContent>
              <Stack direction="row" justifyContent="end">
                <Button
                  endIcon={<FolderOpen />}
                  onClick={async () => {
                    const newCopyDir = await window.electron.chooseCopyDir();
                    if (newCopyDir) {
                      setCopyDir(newCopyDir);
                    }
                  }}
                  variant="contained"
                >
                  Set
                </Button>
              </Stack>
            </DialogContent>
          </>
        )}
      </Dialog>
    </>
  );
}
