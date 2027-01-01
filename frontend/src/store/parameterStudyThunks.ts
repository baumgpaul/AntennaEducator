/**
 * Parameter study engine — orchestrates multi-point solve loops.
 *
 * For each grid point the engine:
 *   1. Overrides sweep-variable values in the variable context
 *   2. Re-evaluates element geometry expressions
 *   3. Re-meshes elements whose geometry changed (skips if only `freq` changed)
 *   4. Queues the point for the solver at its frequency
 *   5. Solves queued points in batches: consecutive points with the same
 *      geometry share one /solve/multi/sweep request (see sweepBatches.ts)
 *   6. Collects the results in point order
 *
 * The engine lives outside the solver slice so it can be tested and
 * composed independently.
 */

import { createAsyncThunk } from '@reduxjs/toolkit';
import type { RootState } from '@/store/store';
import type {
  ParameterStudyConfig,
  ParameterStudyResult,
  ParameterPointResult,
  MeshSnapshot,
} from '@/types/parameterStudy';
import { buildSweepGrid, geometryChanged } from '@/types/parameterStudy';
import { notifySolverWarnings } from './solverWarnings';
import { BatchedSweep, type SweepGeometry } from './sweepBatches';
import { convertElementToAntennaInput } from '@/utils/multiAntennaBuilder';
import { remeshElementExpressions } from '@/store/designSlice';
import { evaluateExpression } from '@/utils/expressionEvaluator';
import type { VariableDefinition } from '@/utils/expressionEvaluator';
import { setProgress, setSweepProgress, runMultiAntennaSimulation, withGroundPlane } from '@/store/solverSlice';
import { errorMessage } from '@/utils/errors'

// ============================================================================
// Helpers
// ============================================================================

/**
 * Build a numeric variable context by evaluating all variable definitions
 * with specific sweep-variable overrides applied.
 */
export function buildOverriddenContext(
  variables: VariableDefinition[],
  overrides: Record<string, number>,
): Record<string, number> {
  const ctx: Record<string, number> = {};
  for (const v of variables) {
    if (v.name in overrides) {
      ctx[v.name] = overrides[v.name];
    } else {
      try {
        ctx[v.name] = evaluateExpression(v.expression, ctx);
      } catch {
        // skip variables that fail to evaluate
      }
    }
  }
  return ctx;
}

/**
 * For an element with stored expressions, evaluate them against the
 * overridden variable context and return `{exprKey: numericValue}`.
 */
export function resolveElementExpressions(
  expressions: Record<string, string>,
  ctx: Record<string, number>,
): Record<string, number> {
  const resolved: Record<string, number> = {};
  for (const [key, expr] of Object.entries(expressions)) {
    try {
      resolved[key] = evaluateExpression(expr, ctx);
    } catch {
      // leave unresolved keys out — the remesh will use the previous value
    }
  }
  return resolved;
}

/**
 * Names of elements whose geometry changes when only `variableName` changes.
 *
 * Typical case: a dipole with `length = wavelength / 2` under a frequency
 * sweep is resized at every point, so the sweep never shows its resonance.
 */
export function elementsAffectedBy(
  variableName: string,
  variables: VariableDefinition[],
  elements: ReadonlyArray<{ name: string; expressions?: Record<string, string> }>,
): string[] {
  const nominal = buildOverriddenContext(variables, {});
  const base = nominal[variableName];
  if (base === undefined) return [];
  const shifted = buildOverriddenContext(variables, { [variableName]: base === 0 ? 1 : base * 1.37 });
  return elements
    .filter((el) => el.expressions && Object.keys(el.expressions).length > 0)
    .filter((el) =>
      geometryChanged(
        resolveElementExpressions(el.expressions!, nominal),
        resolveElementExpressions(el.expressions!, shifted),
      ),
    )
    .map((el) => el.name);
}

/**
 * Resolve the solver frequency for a sweep point.
 * Supports both `freq` and `frequency` variable naming.
 */
function resolveSweepFrequency(
  pointValues: Record<string, number>,
  ctx: Record<string, number>,
): number | null {
  const fromPoint = pointValues.freq ?? pointValues.frequency;
  if (typeof fromPoint === 'number' && fromPoint > 0) return fromPoint;

  const fromContext = ctx.freq ?? ctx.frequency;
  if (typeof fromContext === 'number' && fromContext > 0) return fromContext;

  return null;
}

// ============================================================================
// Async Thunk
// ============================================================================

export const runParameterStudy = createAsyncThunk<
  ParameterStudyResult,
  ParameterStudyConfig,
  { state: RootState }
>(
  'solver/runParameterStudy',
  async (config, { getState, dispatch, rejectWithValue }) => {
    const startTime = performance.now();

    // Bring expression-linked elements back to the user's own variable values.
    // Runs after a successful sweep and (best effort) after a failed one, which
    // used to leave the 3D view at the last swept geometry (B31).
    const restoreNominalGeometry = async () => {
      const postSweepState = getState();
      const nominalCtx = buildOverriddenContext(postSweepState.variables.variables, {});
      for (const element of postSweepState.design.elements) {
        if (!element.visible || element.locked) continue;
        if (element.expressions && Object.keys(element.expressions).length > 0) {
          const resolved = resolveElementExpressions(element.expressions, nominalCtx);
          if (Object.keys(resolved).length > 0) {
            await dispatch(
              remeshElementExpressions({ elementId: element.id, resolvedValues: resolved }),
            ).unwrap();
          }
        }
      }
      return nominalCtx;
    };

    try {
      // 1. Build the grid
      const gridPoints = buildSweepGrid(config);
      if (gridPoints.length === 0) {
        return rejectWithValue('No grid points generated');
      }

      const total = gridPoints.length;
      const shownWarnings = new Set<string>();
      // Resolved geometry per element at the previous point (B30)
      const lastResolved = new Map<string, Record<string, number>>();

      // 2. Progress: points solved so far, updated after each batch
      dispatch(setProgress(0));
      dispatch(setSweepProgress({ current: 0, total }));
      const sweep = new BatchedSweep(total, (done) => {
        dispatch(setProgress(Math.round((done / total) * 100)));
        dispatch(setSweepProgress({ current: done, total }));
      });
      const meshSnapshotsByPoint: MeshSnapshot[][] = [];
      let geometry: SweepGeometry | null = null;

      for (let i = 0; i < gridPoints.length; i++) {
        const point = gridPoints[i];
        if (sweep.failure !== undefined) throw sweep.failure;

        // 3. Build overridden variable context
        const state = getState();
        const variables = state.variables.variables;
        const ctx = buildOverriddenContext(variables, point.values);

        // 4. Remesh elements whose resolved geometry changed at this point
        let remeshed = false;
        for (const element of state.design.elements) {
          if (!element.visible || element.locked) continue;
          if (!element.expressions || Object.keys(element.expressions).length === 0) continue;
          const resolved = resolveElementExpressions(element.expressions, ctx);
          if (Object.keys(resolved).length === 0) continue;
          if (!geometryChanged(lastResolved.get(element.id), resolved)) continue;
          await dispatch(
            remeshElementExpressions({ elementId: element.id, resolvedValues: resolved }),
          ).unwrap();
          lastResolved.set(element.id, resolved);
          remeshed = true;
        }
        if (remeshed) {
          // Yield to the event loop so React can repaint the updated geometry
          await new Promise((r) => setTimeout(r, 0));
        }

        // 5. Build the solver input (kept while the geometry stays the same)
        const freshState = getState();
        const elements = freshState.design.elements;
        const visibleElements = elements.filter(
          (el) =>
            el.visible &&
            !el.locked &&
            el.mesh &&
            el.mesh.nodes.length > 0 &&
            el.mesh.edges.length > 0,
        );
        const antennaInputs = visibleElements.map(convertElementToAntennaInput);

        // Throw (not return) so the catch below restores the nominal geometry
        if (antennaInputs.length === 0) {
          throw new Error('No valid antenna elements for simulation');
        }

        // 5b. Capture mesh snapshot for postprocessing
        const meshSnapshots: MeshSnapshot[] = visibleElements.map((el) => ({
          elementId: el.id,
          nodes: el.mesh!.nodes.map((n) => [...n]),
          edges: el.mesh!.edges.map((e) => [...e] as [number, number]),
          radii: el.mesh!.radii ? [...el.mesh!.radii] : el.mesh!.edges.map(() => 0.001),
          sources: (el.sources ?? []).map((s) => ({
            type: s.type as string | undefined,
            node_start: s.node_start,
            node_end: s.node_end,
            amplitude: s.amplitude,
          })),
          position: el.position ? [...el.position] as [number, number, number] : [0, 0, 0],
        }));

        // Frequency may come from `freq` or `frequency` variables.
        const frequency = resolveSweepFrequency(point.values, ctx);
        if (!frequency) {
          throw new Error(
            `Invalid frequency at grid point ${i}. Define a positive freq/frequency variable.`,
          );
        }

        if (remeshed || geometry === null) {
          const { config } = withGroundPlane({ frequency, antennas: antennaInputs }, freshState);
          geometry = { antennas: antennaInputs, config };
        }

        // 6. Queue the point; batches are solved while the loop goes on
        meshSnapshotsByPoint.push(meshSnapshots);
        sweep.push(geometry, i, frequency);
      }

      const responses = await sweep.results();
      const results: ParameterPointResult[] = responses.map((solverResponse, i) => {
        notifySolverWarnings(dispatch, solverResponse, shownWarnings, getState().design.elements);
        return {
          point: gridPoints[i],
          solverResponse,
          converged: solverResponse.converged,
          meshSnapshots: meshSnapshotsByPoint[i],
        };
      });

      // Restore all expression-linked elements to the nominal variable context.
      const nominalCtx = await restoreNominalGeometry();

      // 7. Final nominal solve — populate state.results / state.multiAntennaResults
      //    so that postprocessing (field computation, directivity) can work after a sweep.
      const nominalFrequency = resolveSweepFrequency({}, nominalCtx);
      if (nominalFrequency && nominalFrequency > 0) {
        const finalState = getState();
        const nominalInputs = finalState.design.elements
          .filter(
            (el) =>
              el.visible &&
              !el.locked &&
              el.mesh &&
              el.mesh.nodes.length > 0 &&
              el.mesh.edges.length > 0,
          )
          .map(convertElementToAntennaInput);

        if (nominalInputs.length > 0) {
          await dispatch(
            runMultiAntennaSimulation({ frequency: nominalFrequency, antennas: nominalInputs }),
          ).unwrap();
        }
      }

      // 8. Final progress
      dispatch(setProgress(100));

      return {
        config,
        gridPoints,
        results,
        totalTimeMs: performance.now() - startTime,
      };
    } catch (error) {
      try {
        await restoreNominalGeometry();
      } catch {
        // Best effort: keep reporting the original failure
      }
      return rejectWithValue(
        errorMessage(error, 'Parameter study failed'),
      );
    }
  },
);
