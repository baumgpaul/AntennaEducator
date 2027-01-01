/**
 * Tests for the ParameterStudyDialog component.
 *
 * The dialog lets users configure a parameter sweep of 1–2 variables
 * with min/max/numPoints/spacing for each, plus reference impedance.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import variablesReducer from '@/store/variablesSlice';
import { ParameterStudyDialog } from '../ParameterStudyDialog';

// ============================================================================
// Helpers
// ============================================================================

function createTestStore(
  elements: Array<{ name: string; expressions?: Record<string, string> }> = [],
  variables = [
    { name: 'freq', expression: '300e6', unit: 'Hz', description: 'Frequency' },
    { name: 'wavelength', expression: 'C_0 / freq', unit: 'm', description: 'Wavelength' },
    { name: 'dipole_length', expression: 'wavelength / 2', unit: 'm', description: 'Dipole length' },
  ],
) {
  return configureStore({
    reducer: { variables: variablesReducer, design: (state: unknown = { elements }) => state },
    preloadedState: { variables: { variables } },
  });
}

function renderDialog(
  props: Partial<Parameters<typeof ParameterStudyDialog>[0]> = {},
  elements: Array<{ name: string; expressions?: Record<string, string> }> = [],
) {
  const store = createTestStore(elements);
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    onSubmit: vi.fn(),
    isLoading: false,
  };
  const merged = { ...defaultProps, ...props };
  return {
    ...render(
      <Provider store={store}>
        <ParameterStudyDialog {...merged} />
      </Provider>,
    ),
    store,
    onClose: merged.onClose,
    onSubmit: merged.onSubmit,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('ParameterStudyDialog', () => {
  describe('Dialog Structure', () => {
    it('renders when open', () => {
      renderDialog();
      expect(screen.getByText('Parameter Study')).toBeInTheDocument();
    });

    it('does not render when closed', () => {
      renderDialog({ open: false });
      expect(screen.queryByText('Parameter Study')).not.toBeInTheDocument();
    });

    it('shows variable selector for first sweep variable', () => {
      renderDialog();
      // Should have at least one variable dropdown
      expect(screen.getByLabelText(/Variable 1/i)).toBeInTheDocument();
    });

    it('shows min, max, points fields for first variable', () => {
      renderDialog();
      // Min, Max, Points fields
      expect(screen.getByLabelText(/Min/)).toBeInTheDocument();
      expect(screen.getByLabelText(/Max/)).toBeInTheDocument();
      expect(screen.getByLabelText(/Points/)).toBeInTheDocument();
    });

    it('does not show reference impedance field (z0 comes from port)', () => {
      renderDialog();
      expect(screen.queryByLabelText(/Reference Impedance|Z₀/i)).not.toBeInTheDocument();
    });

    it('shows Run button', () => {
      renderDialog();
      expect(screen.getByRole('button', { name: /Run/i })).toBeInTheDocument();
    });

    it('shows Cancel button', () => {
      renderDialog();
      expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
    });
  });

  describe('Variable Selection', () => {
    it('lists available variables in dropdown', async () => {
      const user = userEvent.setup();
      renderDialog();
      // Open the Variable 1 dropdown (MUI Select)
      const select = screen.getByLabelText(/Variable 1/i);
      await user.click(select);
      // Should see freq, wavelength, dipole_length in the listbox
      await waitFor(() => {
        expect(screen.getByRole('option', { name: /freq/i })).toBeInTheDocument();
      });
    });
  });

  describe('Actions', () => {
    it('calls onClose when Cancel is clicked', async () => {
      const user = userEvent.setup();
      const { onClose } = renderDialog();
      await user.click(screen.getByRole('button', { name: /Cancel/i }));
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('Grid Preview', () => {
    it('shows total points count in the alert', () => {
      renderDialog();
      // With default freq variable selected, fallback min/max make config valid → 11 points
      expect(screen.getByText(/11 simulation points/i)).toBeInTheDocument();
    });
  });

  describe('Checks', () => {
    const fill = async (label: RegExp, value: string) => {
      const user = userEvent.setup();
      const field = screen.getByLabelText(label);
      await user.clear(field);
      if (value) await user.type(field, value);
    };
    const run = () => screen.getByRole('button', { name: /Run/i });

    it('suggests ±50 % around the current value', () => {
      renderDialog();
      expect(screen.getByLabelText(/Min/)).toHaveValue(150e6);
      expect(screen.getByLabelText(/Max/)).toHaveValue(450e6);
    });

    it('explains a logarithmic sweep from 0 instead of crashing', async () => {
      const onSubmit = vi.fn();
      renderDialog({
        onSubmit,
        initialConfig: {
          sweepVariables: [
            { variableName: 'dipole_length', min: 0, max: 1, numPoints: 4, spacing: 'linear' },
          ],
        },
      });
      await userEvent.click(screen.getByLabelText('Logarithmic'));
      expect(screen.getByText(/needs a minimum above 0/i)).toBeInTheDocument();
      expect(run()).toBeDisabled();
    });

    it.each([
      [/Min/, '900000000', /smaller than the maximum/i],
      [/Min/, '', /enter a minimum/i],
      [/Min/, '0', /frequency must be above 0/i],
      [/Points/, '1', /at least 2/i],
      [/Points/, '2.5', /at least 2/i],
      [/Points/, '6000', /too many/i],
    ])('%s = "%s" is refused', async (label, value, message) => {
      renderDialog();
      await fill(label, value);
      expect(screen.getByText(message)).toBeInTheDocument();
      expect(run()).toBeDisabled();
    });

    it('warns about a large sweep but allows it', async () => {
      renderDialog();
      await fill(/Points/, '2000');
      expect(screen.getByText(/large sweep/i)).toBeInTheDocument();
      expect(run()).toBeEnabled();
    });
  });

  describe('Frequency-dependent geometry', () => {
    it('warns that a frequency sweep resizes a wavelength-scaled antenna', () => {
      renderDialog({}, [{ name: 'Dipole', expressions: { length: 'wavelength / 2' } }]);
      expect(screen.getByText(/resizes the antenna/i)).toBeInTheDocument();
      expect(screen.getByText(/Dipole/)).toBeInTheDocument();
    });

    it('does not warn for a fixed antenna', () => {
      renderDialog({}, [{ name: 'Dipole', expressions: { length: '0.5' } }]);
      expect(screen.queryByText(/resizes the antenna/i)).not.toBeInTheDocument();
    });
  });
});
