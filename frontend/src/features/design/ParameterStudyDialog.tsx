/**
 * ParameterStudyDialog — configures a 1D or 2D parameter sweep.
 *
 * The user selects up to 2 variables from the variable system,
 * configures min/max/points/spacing for each, and sets the reference
 * impedance.  The dialog emits a ParameterStudyConfig on submit.
 */
import React, { useState, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Box,
  Typography,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormControlLabel,
  Radio,
  RadioGroup,
  FormLabel,
  IconButton,
  Chip,
  Divider,
  Alert,
} from '@mui/material';
import { AddCircleOutlined as AddCircleOutlineIcon, DeleteOutlined as DeleteOutlineIcon } from '@mui/icons-material';
import { useAppSelector } from '@/store/hooks';
import { selectVariables, selectVariableContextNumeric } from '@/store/variablesSlice';
import type {
  ParameterStudyConfig,
  SweepVariable,
  SweepSpacing,
} from '@/types/parameterStudy';
import { elementsAffectedBy } from '@/store/parameterStudyThunks';

const FREQUENCY_VARIABLES = new Set(['freq', 'frequency']);
const NO_ELEMENTS: ReadonlyArray<{ name: string; expressions?: Record<string, string> }> = [];

// ============================================================================
// Props
// ============================================================================

export interface ParameterStudyDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (config: ParameterStudyConfig) => void;
  isLoading?: boolean;
  /** Pre-populate from a previous parameter study config (e.g. last sweep). */
  initialConfig?: ParameterStudyConfig | null;
}

// ============================================================================
// Internal state per sweep variable
// ============================================================================

interface SweepVarState {
  variableName: string;
  min: string;
  max: string;
  numPoints: string;
  spacing: SweepSpacing;
}

const DEFAULT_VAR_STATE: SweepVarState = {
  variableName: '',
  min: '',
  max: '',
  numPoints: '11',
  spacing: 'linear',
};

const MAX_SWEEP_POINTS = 5000;
/** From here on a sweep takes noticeably long and its results get large. */
const LARGE_SWEEP_POINTS = 500;

/** Suggested range: ±50 % around the variable's current value. */
function suggestedRange(current: number | undefined): Pick<SweepVarState, 'min' | 'max'> {
  if (current === undefined || !Number.isFinite(current) || current === 0) return { min: '', max: '' };
  const [low, high] = [current * 0.5, current * 1.5].sort((a, b) => a - b);
  return { min: String(Number(low.toPrecision(6))), max: String(Number(high.toPrecision(6))) };
}

/** What is wrong with one variable's sweep settings, or null. */
function sweepVarError(v: SweepVarState): string | null {
  const min = v.min.trim() === '' ? NaN : Number(v.min);
  const max = v.max.trim() === '' ? NaN : Number(v.max);
  const points = Number(v.numPoints);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 'Enter a minimum and a maximum.';
  if (min >= max) return 'The minimum must be smaller than the maximum.';
  if (FREQUENCY_VARIABLES.has(v.variableName) && min <= 0) return 'The frequency must be above 0.';
  if (v.spacing === 'logarithmic' && min <= 0) return 'Logarithmic spacing needs a minimum above 0.';
  if (!Number.isInteger(points) || points < 2) return 'Points must be a whole number of at least 2.';
  return null;
}

// ============================================================================
// Component
// ============================================================================

export const ParameterStudyDialog: React.FC<ParameterStudyDialogProps> = ({
  open,
  onClose,
  onSubmit,
  isLoading = false,
  initialConfig,
}) => {
  const variables = useAppSelector(selectVariables);
  const numericContext = useAppSelector(selectVariableContextNumeric);
  const elements = useAppSelector((state) => state.design?.elements ?? NO_ELEMENTS);

  const defaultFrequencyVariable = useMemo(() => {
    if (variables.some((v) => v.name === 'freq')) return 'freq';
    if (variables.some((v) => v.name === 'frequency')) return 'frequency';
    return variables[0]?.name || '';
  }, [variables]);

  // Derive initial sweep-var state from initialConfig (or fresh default)
  const buildInitialState = (): SweepVarState[] => {
    if (initialConfig && initialConfig.sweepVariables.length > 0) {
      return initialConfig.sweepVariables.map((sv) => ({
        variableName: sv.variableName,
        min: String(sv.min),
        max: String(sv.max),
        numPoints: String(sv.numPoints),
        spacing: sv.spacing,
      }));
    }
    return [
      {
        ...DEFAULT_VAR_STATE,
        variableName: defaultFrequencyVariable,
        ...suggestedRange(numericContext[defaultFrequencyVariable]),
      },
    ];
  };

  // Per-variable sweep configuration (1 or 2)
  const [sweepVars, setSweepVars] = useState<SweepVarState[]>(buildInitialState);

  // Re-initialize when the dialog opens with a (possibly new) initialConfig
  const resetFor = open ? defaultFrequencyVariable : null;
  const [syncedFor, setSyncedFor] = useState<string | null>(resetFor);
  if (resetFor !== syncedFor) {
    setSyncedFor(resetFor);
    if (resetFor !== null) setSweepVars(buildInitialState());
  }

  // ========================================================================
  // Handlers
  // ========================================================================

  const updateSweepVar = (index: number, patch: Partial<SweepVarState>) => {
    setSweepVars((prev) =>
      prev.map((v, i) => (i === index ? { ...v, ...patch } : v)),
    );
  };

  const addSecondVariable = () => {
    if (sweepVars.length < 2) {
      const available = variables.filter(
        (v) => v.name !== sweepVars[0]?.variableName,
      );
      setSweepVars((prev) => [
        ...prev,
        {
          ...DEFAULT_VAR_STATE,
          variableName: available[0]?.name || '',
          ...suggestedRange(numericContext[available[0]?.name ?? '']),
        },
      ]);
    }
  };

  const removeSecondVariable = () => {
    setSweepVars((prev) => prev.slice(0, 1));
  };

  const { config, totalPoints, problem } = useMemo(() => {
    const chosen = sweepVars.filter((v) => v.variableName !== '');
    const invalid = (text: string | null) => ({ config: null, totalPoints: 0, problem: text });
    if (chosen.length === 0) return invalid(null);
    for (const v of chosen) {
      const error = sweepVarError(v);
      if (error) return invalid(chosen.length > 1 ? `${v.variableName}: ${error}` : error);
    }
    const sweepVariables: SweepVariable[] = chosen.map((v) => ({
      variableName: v.variableName,
      min: Number(v.min),
      max: Number(v.max),
      numPoints: Number(v.numPoints),
      spacing: v.spacing,
    }));
    const total = sweepVariables.reduce((n, v) => n * v.numPoints, 1);
    if (total > MAX_SWEEP_POINTS) {
      return invalid(`${total} points are too many: at most ${MAX_SWEEP_POINTS} per sweep.`);
    }
    return { config: { sweepVariables }, totalPoints: total, problem: null };
  }, [sweepVars]);

  const scaledByFrequency = useMemo(() => {
    const swept = sweepVars.map((v) => v.variableName).filter((n) => FREQUENCY_VARIABLES.has(n));
    return [...new Set(swept.flatMap((name) => elementsAffectedBy(name, variables, elements)))];
  }, [sweepVars, variables, elements]);

  const handleSubmit = () => {
    if (config) onSubmit(config);
  };

  // ========================================================================
  // Render
  // ========================================================================

  const renderSweepVarRow = (sv: SweepVarState, index: number) => {
    const currentVal = numericContext[sv.variableName];
    const varDef = variables.find((v) => v.name === sv.variableName);
    const unit = varDef?.unit || '';

    // Determine available options (exclude the other sweep variable)
    const otherNames = sweepVars
      .filter((_, i) => i !== index)
      .map((v) => v.variableName);
    const availableVars = variables.filter(
      (v) => !otherNames.includes(v.name),
    );

    return (
      <Box key={index} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <FormControl size="small" sx={{ minWidth: 160, flex: 1 }}>
            <InputLabel id={`sweep-var-${index}-label`}>Variable {index + 1}</InputLabel>
            <Select
              labelId={`sweep-var-${index}-label`}
              label={`Variable ${index + 1}`}
              value={sv.variableName}
              onChange={(e) =>
                updateSweepVar(index, {
                  variableName: e.target.value,
                  ...suggestedRange(numericContext[e.target.value]),
                })
              }
            >
              {availableVars.map((v) => (
                <MenuItem key={v.name} value={v.name}>
                  {v.name} {v.unit ? `(${v.unit})` : ''}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          {currentVal !== undefined && (
            <Chip
              size="small"
              label={`= ${currentVal.toPrecision(4)}`}
              sx={{ fontFamily: 'monospace' }}
            />
          )}
          {index === 1 && (
            <IconButton
              size="small"
              color="error"
              onClick={removeSecondVariable}
              title="Remove variable"
            >
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          )}
        </Box>

        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <TextField
            label={`Min${unit ? ` (${unit})` : ''}`}
            size="small"
            type="number"
            value={sv.min}
            onChange={(e) => updateSweepVar(index, { min: e.target.value })}
            sx={{ flex: 1 }}
          />
          <TextField
            label={`Max${unit ? ` (${unit})` : ''}`}
            size="small"
            type="number"
            value={sv.max}
            onChange={(e) => updateSweepVar(index, { max: e.target.value })}
            sx={{ flex: 1 }}
          />
          <TextField
            label="Points"
            size="small"
            type="number"
            value={sv.numPoints}
            onChange={(e) =>
              updateSweepVar(index, {
                numPoints: e.target.value,
              })
            }
            sx={{ width: 80 }}
            slotProps={{
              htmlInput: { min: 2, max: MAX_SWEEP_POINTS }
            }}
          />
        </Box>

        <FormControl component="fieldset" size="small">
          <FormLabel component="legend" sx={{ fontSize: '0.75rem' }}>
            Spacing
          </FormLabel>
          <RadioGroup
            row
            value={sv.spacing}
            onChange={(e) =>
              updateSweepVar(index, {
                spacing: e.target.value as SweepSpacing,
              })
            }
          >
            <FormControlLabel
              value="linear"
              control={<Radio size="small" />}
              label="Linear"
            />
            <FormControlLabel
              value="logarithmic"
              control={<Radio size="small" />}
              label="Logarithmic"
            />
          </RadioGroup>
        </FormControl>
      </Box>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={isLoading ? undefined : onClose}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle>Parameter Study</DialogTitle>
      <DialogContent>
        <Box sx={{ pt: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {/* Sweep Variables */}
          {sweepVars.map((sv, i) => (
            <React.Fragment key={i}>
              {i > 0 && <Divider />}
              {renderSweepVarRow(sv, i)}
            </React.Fragment>
          ))}

          {/* Add Second Variable */}
          {sweepVars.length < 2 && (
            <Button
              startIcon={<AddCircleOutlineIcon />}
              onClick={addSecondVariable}
              size="small"
              sx={{ alignSelf: 'flex-start', textTransform: 'none' }}
            >
              Add second variable
            </Button>
          )}

          {/* A frequency sweep that also resizes the antenna hides its resonance */}
          {scaledByFrequency.length > 0 && (
            <Alert severity="warning" sx={{ py: 0.5 }}>
              <Typography variant="body2">
                This frequency sweep also resizes the antenna: the geometry of{' '}
                <strong>{scaledByFrequency.join(', ')}</strong> depends on the frequency (e.g. length =
                wavelength / 2). Every point is then a different antenna and its impedance hardly
                changes. To see how one fixed antenna behaves over frequency, give its dimensions
                fixed values.
              </Typography>
            </Alert>
          )}

          <Divider />

          {/* Grid Summary */}
          <Alert
            severity={problem ? 'error' : totalPoints >= LARGE_SWEEP_POINTS ? 'warning' : 'info'}
            sx={{ py: 0.5 }}
          >
            <Typography variant="body2">
              {totalPoints > 0
                ? `${totalPoints} simulation points in the sweep grid`
                : problem ?? 'Choose a variable to sweep.'}
              {!problem && totalPoints >= LARGE_SWEEP_POINTS &&
                '. This is a large sweep: it can take minutes, and with many segments the results may be too large to save.'}
            </Typography>
          </Alert>
        </Box>
      </DialogContent>

      <DialogActions>
        <Button onClick={onClose} disabled={isLoading}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={handleSubmit}
          disabled={isLoading || !config || totalPoints === 0}
        >
          {isLoading ? 'Running...' : `Run (${totalPoints} points)`}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
