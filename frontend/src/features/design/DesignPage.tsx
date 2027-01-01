import { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react';
import { Box, Snackbar, Alert, Button, Typography } from '@mui/material';
import { Lock as LockIcon, ArrowBack as BackIcon } from '@mui/icons-material';
import { debounce } from 'lodash';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { errorMessage, formatErrorMessage, parseApiError } from '@/utils/errors';
import {
  generateDipole,
  generateLoop,
  generateRod,
  generateCustom,
  remeshElementOrientation,
  remeshElementExpressions,
  setSourceExcitation,
  addLumpedElement,
  addLumpedElementToElement,
  addSource,
  addSourceToElement,
  updateElementSource,
  setSelectedElement,
  setElementCircuit,
  setElementColor,
  setElementPosition,
  setElementRotation,
  updateElement,
  removeElement,
  duplicateElement,
  setElementVisibility,
  setElementLocked,
  loadDesign,
  markAsSolved,
  selectGroundPlane,
} from '@/store/designSlice';
import { updateProject, fetchProject } from '@/store/projectsSlice';
import { addNotification, showError, showSuccess, showWarning } from '@/store/uiSlice';
import { selectRequestedFields, selectDirectivityRequested, selectSolverState, setFieldDefinitions, loadSolverState, resetSolver } from '@/store/solverSlice';
import { loadViewConfigurations, clearViewConfigurations } from '@/store/postprocessingSlice';
import type { CustomConfig, LumpedElement, Port, Source } from '@/types/models';
import type { LumpedElementFormInput, SourceFormInput } from '@/api/preprocessor';
import { validateGeometry } from '@/utils/multiAntennaBuilder';
import { sourceExcitationChanged } from '@/utils/sourceExpressions';
import DesignCanvas from './DesignCanvas';
import TreeViewPanel from './TreeViewPanel';
import PropertiesPanel from './PropertiesPanel';
import RibbonMenu from './RibbonMenu';
import type { Scene3DHandle, ViewPreset } from './Scene3D';
import { DipoleDialog } from './DipoleDialog';
import { LoopDialog } from './LoopDialog';
import { RodDialog } from './RodDialog';
import { CustomAntennaDialog } from './CustomAntennaDialog';
import { LumpedElementDialog } from './LumpedElementDialog';
import { SourceDialog } from './SourceDialog';
import CircuitTab from './CircuitTab';
import { PEEC_STEPS, peecProgress, type PeecStepId } from './peecSteps';
import WorkflowBar from '@/features/workflow/WorkflowBar';
import SidePanel, { type SidePanelTab } from '@/features/workflow/SidePanel';
import LockedStep from '@/features/workflow/LockedStep';
import { nextStep, stepStatuses } from '@/features/workflow/steps';
import ResultsPanel from './ResultsPanel';
import { SolverTab } from './SolverTab';
import PostprocessingTab from './PostprocessingTab';
import AddViewDialog from './dialogs/AddViewDialog';
import AddAntennaElementDialog from './dialogs/AddAntennaElementDialog';
import AddFieldVisualizationDialog from './dialogs/AddFieldVisualizationDialog';
import AddScalarPlotDialog from './dialogs/AddScalarPlotDialog';
import SubmitDialog from './dialogs/SubmitDialog';

// Optimizer entry (preview): only in builds with the flag; the literal check drops it otherwise
const OptimizeButton =
  import.meta.env.VITE_FEATURE_OPTIMIZER === 'true'
    ? lazy(() => import('@/features/optimizer/OptimizeButton'))
    : null;
import { togglePanel as toggleDocPanel, closePanel as closeDocPanel, clearDocumentation } from '@/store/documentationSlice';
import { selectVariables, setVariables, resetVariables } from '@/store/variablesSlice';
import { fetchFolders } from '@/store/foldersSlice';
import { submitProject as submitProjectThunk, selectSubmitLoading, selectSubmissionsError } from '@/store/submissionsSlice';
import type { VariableDefinition } from '@/utils/expressionEvaluator';
import {
  BUILTIN_CONSTANTS,
  parseNumericOrExpression,
  evaluateVariableContextNumeric,
} from '@/utils/expressionEvaluator';
import { addLumpedElementToMesh, addSourceToMesh } from '@/api/preprocessor';


/**
 * DesignPage - 3D antenna design interface
 * Main workspace for creating and editing antenna geometries
 */
function DesignPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isReadOnly = searchParams.get('readOnly') === 'true' || searchParams.get('readOnly') === '1';
  const readOnlyBackUrl = searchParams.get('back') ?? null;
  const dispatch = useAppDispatch();
  const {
    elements,
    selectedElementId,
    mesh,
    sources,
    lumpedElements,
    antennaType,
    meshGenerating
  } = useAppSelector(
    (state) => state.design
  );

  const {
    status: solverStatus,
    progress: solverProgress,
    currentDistribution,
    results,
    radiationPattern,
  } = useAppSelector(
    (state) => state.solver
  );

  const requestedFields = useAppSelector(selectRequestedFields);
  const directivityRequested = useAppSelector(selectDirectivityRequested);
  const solverWorkflowState = useAppSelector(selectSolverState);
  const fieldResults = useAppSelector((state) => state.solver.fieldResults);
  const currentFrequency = useAppSelector((state) => state.solver.currentFrequency);
  const frequencySweep = useAppSelector((state) => state.solver.frequencySweep);
  const fieldData = useAppSelector((state) => state.solver.fieldData);
  const viewConfigurations = useAppSelector((state) => state.postprocessing.viewConfigurations);
  const solverState = useAppSelector((state) => state.solver); // Full solver state for persistence
  const docPanelOpen = useAppSelector((state) => state.documentation.panelOpen);
  const variables = useAppSelector(selectVariables);
  const groundPlane = useAppSelector(selectGroundPlane);

  // Helper: extract persistable solver state for auto-save
  // fieldData is included — the backend stores it in S3 (not DynamoDB)
  const getPersistableSolverState = () => ({
    results: solverState.results,
    currentDistribution: solverState.currentDistribution,
    radiationPattern: solverState.radiationPattern,
    radiationPatterns: solverState.radiationPatterns,
    multiAntennaResults: solverState.multiAntennaResults,
    frequencySweep: solverState.frequencySweep,
    resultsHistory: solverState.resultsHistory,
    requestedFields: solverState.requestedFields,
    directivityRequested: solverState.directivityRequested,
    directivitySettings: solverState.directivitySettings,
    solverState: solverState.solverState,
    currentFrequency: solverState.currentFrequency,
    fieldResults: solverState.fieldResults,
    fieldData: solverState.fieldData,
    selectedFrequencyHz: solverState.selectedFrequencyHz,
    // Sweep-specific state
    solveMode: solverState.solveMode,
    parameterStudy: solverState.parameterStudy,
    parameterStudyConfig: solverState.parameterStudyConfig,
    selectedSweepPointIndex: solverState.selectedSweepPointIndex,
    resultsStale: solverState.resultsStale,
  });

  // Map solver status to SolverTab-compatible type
  const solvableStatus: 'idle' | 'preparing' | 'running' | 'completed' | 'error' | 'postprocessing-ready' =
    solverStatus === 'failed' ? 'error' : solverStatus === 'cancelled' ? 'idle' : solverStatus;

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [gridVisible, setGridVisible] = useState(true);
  const [cameraMode, setCameraMode] = useState<'perspective' | 'orthographic'>('perspective');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showResultsPanel, setShowResultsPanel] = useState(false);
  const [dipoleDialogOpen, setDipoleDialogOpen] = useState(false);
  const [loopDialogOpen, setLoopDialogOpen] = useState(false);
  const [rodDialogOpen, setRodDialogOpen] = useState(false);
  const [customDialogOpen, setCustomDialogOpen] = useState(false);
  const [editingCustomElement, setEditingCustomElement] = useState<string | null>(null);
  const [lumpedDialogOpen, setLumpedDialogOpen] = useState(false);
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [showSaveIndicator, setShowSaveIndicator] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const previousElementCountRef = useRef<number>(0);
  const [triggerSave, setTriggerSave] = useState(0);
  // Track if project is being loaded to skip auto-saves during load
  const projectLoadingRef = useRef<boolean>(true);
  const [currentTab, setCurrentTab] = useState<PeecStepId>('designer');
  const [submitDialogOpen, setSubmitDialogOpen] = useState(false);
  const [loadError, setLoadError] = useState<{ projectId: string; title: string; message: string } | null>(null);

  // Submission state
  const submitLoading = useAppSelector(selectSubmitLoading);
  const submitError = useAppSelector(selectSubmissionsError);
  const folders = useAppSelector((state) => state.folders.folders);

  const handleTabChange = (newValue: PeecStepId) => {
    // Locked steps open to explain why; only block switching while postprocessing runs
    if (newValue === 'postprocessing' && solverState.postprocessingStatus === 'running') return;
    setCurrentTab(newValue);
  };

  // Get current project from Redux to detect when it loads
  const currentProject = useAppSelector((state) => state.projects.currentProject);

  // Determine if this project belongs to a course (folder has source_course_id)
  const projectFolder = currentProject?.folder_id
    ? folders.find((f: { id: string; source_course_id?: string }) => f.id === currentProject.folder_id)
    : null;
  const sourceCourseId = (projectFolder as { source_course_id?: string } | null | undefined)?.source_course_id ?? null;

  // Load project on mount if projectId exists
  useEffect(() => {
    let active = true;
    if (projectId) {
      dispatch(fetchProject(projectId))
        .unwrap()
        .then(() => {
          if (active) setLoadError(null);
        })
        .catch((error) => {
          if (!active) return;
          const missing = (error as { status?: number })?.status === 404;
          setLoadError({
            projectId,
            title: missing ? 'Project not found' : 'The project could not be loaded',
            message: missing
              ? 'It may have been deleted, or it belongs to someone else.'
              : formatErrorMessage(error),
          });
        });
      // Clear documentation state so stale content from a previous project
      // isn't shown while the new project's docs load
      dispatch(clearDocumentation());
    }
    // Load user folders to determine course association
    dispatch(fetchFolders());
    return () => {
      active = false;
    };
  }, [projectId, dispatch]);

  // Parse and restore design elements from project
  useEffect(() => {
    if (!currentProject) return;

    // Load solver state from simulation_results (FIRST — resetSolver clears requestedFields)
    if (currentProject.simulation_results && Object.keys(currentProject.simulation_results).length > 0) {
      console.log('Loading solver state from simulation_results');
      dispatch(loadSolverState(currentProject.simulation_results));
    } else {
      console.log('No simulation results — resetting solver');
      dispatch(resetSolver());
    }

    // Load requested fields from simulation_config (AFTER solver reset so they aren't clobbered)
    const simConfig = currentProject.simulation_config;
    if (simConfig?.requested_fields && Array.isArray(simConfig.requested_fields)) {
      console.log('Loading requested fields from simulation_config:', simConfig.requested_fields);
      dispatch(setFieldDefinitions(simConfig.requested_fields));
    } else {
      dispatch(setFieldDefinitions([]));
    }

    // Load view configurations from ui_state
    const uiState = currentProject.ui_state;
    if (uiState?.view_configurations && Array.isArray(uiState.view_configurations)) {
      console.log('Loading view configurations from ui_state:', uiState.view_configurations);
      dispatch(loadViewConfigurations(uiState.view_configurations));
    } else {
      dispatch(clearViewConfigurations());
    }

    // Determine if the project was solved (needed for loadDesign to set isSolved)
    const hasSolverResults = currentProject.simulation_results && Object.keys(currentProject.simulation_results).length > 0;
    const solverWasReady = hasSolverResults && (
      currentProject.simulation_results.solverState === 'solved' ||
      currentProject.simulation_results.solverState === 'postprocessing-ready' ||
      // Fallback: check for actual result data (handles projects saved before solverState was persisted)
      !!currentProject.simulation_results.results ||
      !!currentProject.simulation_results.frequencySweep
    );

    // Restore design elements from design_state
    const designState = currentProject.design_state;
    if (designState?.elements && Array.isArray(designState.elements) && designState.elements.length > 0) {
      console.log('Restored design elements from design_state:', designState.elements);
      dispatch(loadDesign({
        elements: designState.elements,
        isSolved: solverWasReady,
        groundPlane: designState.ground_plane === true,
      }));
    } else {
      console.log('Empty project loaded, clearing design state');
      dispatch(loadDesign({ elements: [] }));
    }

    // Restore variables from design_state (v3+), otherwise reset to defaults
    if (designState?.variables && Array.isArray(designState.variables)) {
      console.log('Restored variables from design_state:', designState.variables);
      dispatch(setVariables(designState.variables));
    } else {
      dispatch(resetVariables());
    }

    // Mark design as solved if project has solver results
    // (Belt-and-suspenders: also dispatch markAsSolved in case loadDesign didn't set it)
    if (solverWasReady) {
      dispatch(markAsSolved());
    }

    // Mark project loading complete after state settles (skip auto-saves until then)
    setTimeout(() => {
      projectLoadingRef.current = false;
    }, 500);
    // Load once per project id: the project object is refreshed after every save and
    // must not reload the design over the user's edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject?.id, dispatch]);

  // Reset loading flag when switching projects
  useEffect(() => {
    projectLoadingRef.current = true;
  }, [projectId]);

  // Auto-save function with retry logic (debounced), one per project
  type SaveSnapshot = {
    elements: typeof elements;
    fields: typeof requestedFields;
    views: typeof viewConfigurations;
    solverData: ReturnType<typeof getPersistableSolverState>;
    variables: VariableDefinition[];
    groundPlane: typeof groundPlane;
  };
  const saveProjectDebounced = useMemo(() => {
    // Sweep that turned out too large to save: later saves leave it out at once
    const unsavable: { sweep: unknown } = { sweep: null };
    const save = debounce(async (snapshot: SaveSnapshot, retryCount = 0) => {
      if (!projectId) {
        return;
      }
      const { elements: projectElements, fields, views, variables: projectVariables } = snapshot;
      const sweep = snapshot.solverData.parameterStudy ?? snapshot.solverData.frequencySweep;
      const solverData =
        sweep && sweep === unsavable.sweep
          ? { ...snapshot.solverData, parameterStudy: null, frequencySweep: null, solveMode: 'single' as const }
          : snapshot.solverData;

      const MAX_RETRIES = 3;
      const RETRY_DELAYS = [1000, 2000, 4000]; // Exponential backoff

      try {
        setSaveStatus('saving');
        setShowSaveIndicator(true);
        setSaveError(null);

        // Save using structured JSON blobs instead of description hack
        await dispatch(updateProject({
          id: projectId,
          data: {
            // Elements snapshot with schema version
            design_state: {
              elements: projectElements,
              variables: projectVariables,
              ground_plane: snapshot.groundPlane,
              version: 3,
            },
            // Solver / postprocessor settings
            simulation_config: {
              requested_fields: fields,
            },
            // Solver output
            simulation_results: solverData,
            // Frontend-only view state
            ui_state: {
              view_configurations: views,
            },
          },
        })).unwrap();

        console.log('Auto-saved project with', projectElements.length, 'elements,', fields.length, 'fields,', views.length, 'views, and solver state');

        setSaveStatus('saved');

        // Hide indicator after 2 seconds
        setTimeout(() => {
          setShowSaveIndicator(false);
          setSaveStatus('idle');
        }, 2000);
      } catch (error) {
        console.error(`Auto-save failed (attempt ${retryCount + 1}/${MAX_RETRIES + 1}):`, error);

        // Check if error is retryable (e.g., 413 Payload Too Large is NOT retryable)
        const parsedError = parseApiError(error);

        if ((error as { status?: number })?.status === 413 && sweep && unsavable.sweep !== sweep) {
          // Keep everything else: save again without the sweep
          unsavable.sweep = sweep;
          dispatch(showWarning(
            'The sweep results are too large to save. The project is saved without them: export them before you leave, or sweep fewer points.',
            15000,
          ));
          save(snapshot, retryCount);
        } else if (parsedError.retryable && retryCount < MAX_RETRIES) {
          // Retry after delay
          const delay = RETRY_DELAYS[retryCount];
          setSaveStatus('saving');
          setSaveError(`Retrying in ${delay / 1000}s...`);

          setTimeout(() => {
            save(snapshot, retryCount + 1);
          }, delay);
        } else {
          // Non-retryable error or all retries failed
          setSaveStatus('error');
          setSaveError(parsedError.message || 'Failed to save changes. Please check your connection.');

          // Keep error visible longer
          setTimeout(() => {
            setShowSaveIndicator(false);
            setSaveStatus('idle');
            setSaveError(null);
          }, 5000);
        }
      }
    }, 1500); // 1.5 second debounce
    return save;
  }, [projectId, dispatch]);

  // Leaving the designer (or switching project) writes a pending save instead of dropping it
  useEffect(() => () => {
    saveProjectDebounced.flush();
  }, [saveProjectDebounced]);

  // The auto-save effects below only decide WHEN to save; what to save is always
  // the current state. saveNowRef holds that call, refreshed after every render
  // (this effect runs before the trigger effects declared after it).
  const saveNowRef = useRef(() => {});
  useEffect(() => {
    saveNowRef.current = () => {
      saveProjectDebounced({
        elements,
        fields: requestedFields,
        views: viewConfigurations,
        solverData: getPersistableSolverState(),
        variables,
        groundPlane,
      });
    };
  });

  // Auto-save when elements change due to property updates
  useEffect(() => {
    if (projectLoadingRef.current) return; // Skip during project load
    if (triggerSave > 0 && projectId && elements.length > 0) {
      saveNowRef.current();
    }
  }, [triggerSave, projectId, elements, requestedFields, viewConfigurations, solverState]);

  // Auto-save on element addition only (not on every property change)
  const elementCount = elements?.length ?? 0;
  useEffect(() => {
    if (projectLoadingRef.current) return; // Skip during project load
    // Only save if new elements were added (count increased)
    if (elementCount > previousElementCountRef.current) {
      previousElementCountRef.current = elementCount;
      saveNowRef.current();
    } else if (elementCount < previousElementCountRef.current) {
      // Update count if elements were removed
      previousElementCountRef.current = elementCount;
    }
  }, [elementCount]); // count only: additions, not every edit

  // Auto-save when requested fields (or elements) change.
  // Also when both are empty: deleting the last element must be persisted,
  // otherwise it reappears after a reload (TEST_PLAN B7).
  useEffect(() => {
    if (projectLoadingRef.current) return; // Skip during project load
    if (projectId) {
      saveNowRef.current();
    }
  }, [requestedFields, projectId, elements, viewConfigurations, solverState]);

  // Auto-save when the ground plane is switched
  useEffect(() => {
    if (projectLoadingRef.current) return;
    if (projectId) {
      saveNowRef.current();
    }
  }, [groundPlane, projectId]);

  // Auto-save when view configurations change
  useEffect(() => {
    // Skip auto-save during project load
    if (projectLoadingRef.current) {
      console.log('View configurations changed, skipping save during project load');
      return;
    }
    // Save view configurations even when empty (to persist deletions)
    if (projectId) {
      saveNowRef.current();
    }
  }, [viewConfigurations, projectId, elements, requestedFields, solverState]);

  // Auto-save when solver completes (results, radiation pattern, field data, etc.)
  useEffect(() => {
    if (projectLoadingRef.current) return; // Skip during project load
    if (projectId && solverState.results) {
      saveNowRef.current();
    }
  }, [solverState.results, solverState.radiationPattern, solverState.multiAntennaResults, solverState.frequencySweep, projectId, elements, requestedFields, viewConfigurations, solverState]);

  // Auto-save when variables change
  useEffect(() => {
    if (projectLoadingRef.current) return;
    if (projectId && elements.length > 0) {
      saveNowRef.current();
    }
  }, [variables, projectId, elements.length]);

  // Re-mesh elements whose expressions depend on changed variables
  const prevVariablesRef = useRef<VariableDefinition[]>(variables);
  useEffect(() => {
    if (projectLoadingRef.current) return;
    // Skip initial render and identical references
    if (prevVariablesRef.current === variables) return;
    prevVariablesRef.current = variables;

    // Evaluate full variable context (built-ins + user variables)
    const varCtx = {
      ...BUILTIN_CONSTANTS,
      ...evaluateVariableContextNumeric(variables),
    };

    // Check each element that has stored expressions
    for (const el of elements) {
      if (!el.expressions || Object.keys(el.expressions).length === 0) continue;

      // Re-evaluate each expression and see if the resolved value changed
      const resolved: Record<string, number> = {};
      let changed = false;
      const rawCfg = el.config as Record<string, unknown>;
      const params = (rawCfg.parameters || rawCfg) as Record<string, number>;

      // Map from expression keys to config keys per type
      const EXPR_MAP: Record<string, Record<string, string>> = {
        dipole: {
          length: 'length', radius: 'wire_radius', gap: 'gap', segments: 'segments',
          positionX: 'positionX', positionY: 'positionY', positionZ: 'positionZ',
          orientationX: 'orientationX', orientationY: 'orientationY', orientationZ: 'orientationZ',
        },
        loop: {
          radius: 'radius', wireRadius: 'wire_radius', feedGap: 'gap', segments: 'segments',
          positionX: 'positionX', positionY: 'positionY', positionZ: 'positionZ',
          normalX: 'normalX', normalY: 'normalY', normalZ: 'normalZ',
        },
        rod: {
          radius: 'wire_radius', segments: 'segments',
          start_x: 'start_x', start_y: 'start_y', start_z: 'start_z',
          end_x: 'end_x', end_y: 'end_y', end_z: 'end_z',
        },
      };
      const mapping = EXPR_MAP[el.type] || {};

      // Extract individual position/orientation/normal values from config arrays
      // so the comparison works for these decomposed expression keys too.
      const vectors = params as unknown as Record<string, number[] | undefined>;
      const pos = vectors.center_position || el.position || [0, 0, 0];
      const ori = vectors.orientation || vectors.normal_vector || [0, 0, 1];
      const extendedParams: Record<string, number> = {
        ...params,
        positionX: pos[0], positionY: pos[1], positionZ: pos[2],
        orientationX: ori[0], orientationY: ori[1], orientationZ: ori[2],
        normalX: ori[0], normalY: ori[1], normalZ: ori[2],
      };

      for (const [key, expr] of Object.entries(el.expressions)) {
        try {
          const newVal = parseNumericOrExpression(expr, varCtx);
          resolved[key] = newVal;

          // Compare with current config value
          const configKey = mapping[key];
          if (configKey) {
            const currentVal: number = extendedParams[configKey];
            if (currentVal === undefined || Math.abs(newVal - currentVal) > 1e-15) {
              changed = true;
            }
          }
        } catch {
          // Expression evaluation failed (e.g., undefined variable) — skip
        }
      }

      if (changed) {
        console.log(`Variable change triggers remesh of ${el.name} (${el.id})`);
        dispatch(remeshElementExpressions({ elementId: el.id, resolvedValues: resolved }));
      } else if (sourceExcitationChanged(el.sources, resolved)) {
        // Only the excitation (sourceAmplitude/sourcePhase) changed: no re-mesh
        dispatch(setSourceExcitation({ id: el.id, resolved }));
      }
    }
  }, [variables, elements, dispatch]);

  // Reset element count when opening a different project
  useEffect(() => {
    if (currentProject?.id) {
      previousElementCountRef.current = elements.length;
    }
    // Only on a project switch: with elements.length here the count would follow every
    // change and the auto-save above would no longer detect added elements.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject?.id]);

  const handleAntennaTypeSelect = (type: string) => {
    console.log('Antenna type selected:', type);

    // Open corresponding dialog
    switch (type.toLowerCase()) {
      case 'dipole':
        setDipoleDialogOpen(true);
        break;
      case 'loop':
        setLoopDialogOpen(true);
        break;
      case 'rod':
        setRodDialogOpen(true);
        break;
      case 'custom':
        setCustomDialogOpen(true);
        break;
      case 'lumped-element':
        setLumpedDialogOpen(true);
        break;
      case 'voltage-source':
        setSourceDialogOpen(true);
        break;
      case 'circuit-editor':
        setCurrentTab('circuit');
        break;
      default:
        console.log('Unknown antenna type:', type);
    }
  };

  const handleDipoleGenerate = async (data: Parameters<typeof generateDipole>[0]) => {
    try {
      await dispatch(generateDipole(data)).unwrap();
      dispatch(addNotification({
        id: Date.now(),
        message: `Dipole antenna "${data.name}" generated successfully!`,
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to generate dipole antenna'),
        severity: 'error',
        duration: 5000,
      }));
      throw error; // Re-throw so dialog can handle it
    }
  };

  const handleLoopGenerate = async (data: Parameters<typeof generateLoop>[0]) => {
    try {
      await dispatch(generateLoop(data)).unwrap();
      dispatch(addNotification({
        id: Date.now(),
        message: `Loop antenna "${data.name}" generated successfully!`,
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to generate loop antenna'),
        severity: 'error',
        duration: 5000,
      }));
      throw error; // Re-throw so dialog can handle it
    }
  };

  const handleRodGenerate = async (data: Parameters<typeof generateRod>[0]) => {
    try {
      await dispatch(generateRod(data)).unwrap();
      dispatch(addNotification({
        id: Date.now(),
        message: `Rod generated successfully!`,
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to generate rod'),
        severity: 'error',
        duration: 5000,
      }));
      throw error;
    }
  };

  const handleCustomGenerate = async (data: Parameters<typeof generateCustom>[0]) => {
    try {
      // If editing, remove the old element first
      if (editingCustomElement) {
        dispatch(removeElement(editingCustomElement));
        setEditingCustomElement(null);
      }
      await dispatch(generateCustom(data)).unwrap();
      dispatch(addNotification({
        id: Date.now(),
        message: `Custom antenna "${data.name}" ${editingCustomElement ? 'updated' : 'generated'} successfully!`,
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to generate custom antenna'),
        severity: 'error',
        duration: 5000,
      }));
      throw error;
    }
  };

  const handleEditElement = (elementId: string) => {
    const element = elements.find((el) => el.id === elementId);
    if (!element || element.type !== 'custom') return;
    setEditingCustomElement(elementId);
    setCustomDialogOpen(true);
  };

  const handleAddLumpedElement = async (data: LumpedElementFormInput) => {
    try {
      const element = await addLumpedElementToMesh(data);

      // Check if antennaId is provided (for multi-antenna mode)
      if (data.antennaId) {
        dispatch(addLumpedElementToElement({
          elementId: data.antennaId,
          lumpedElement: element
        }));
      } else {
        // Fallback to global array for backward compatibility
        dispatch(addLumpedElement(element));
      }

      dispatch(addNotification({
        id: Date.now(),
        message: 'Lumped element added to mesh',
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to add lumped element'),
        severity: 'error',
        duration: 5000,
      }));
      throw error;
    }
  };

  const handleAddSource = async (data: SourceFormInput) => {
    try {
      const source = await addSourceToMesh(data);

      // Check if antennaId is provided (for multi-antenna mode)
      if (data.antennaId) {
        dispatch(addSourceToElement({
          elementId: data.antennaId,
          source
        }));
      } else {
        // Fallback to global array for backward compatibility
        dispatch(addSource(source));
      }

      dispatch(addNotification({
        id: Date.now(),
        message: `${data.type === 'voltage' ? 'Voltage' : 'Current'} source added successfully`,
        severity: 'success',
        duration: 5000,
      }));
    } catch (error) {
      dispatch(addNotification({
        id: Date.now(),
        message: errorMessage(error, 'Failed to add source'),
        severity: 'error',
        duration: 5000,
      }));
      throw error;
    }
  };

  // Circuit editor handler — batch-replace sources + lumped elements + ports + appended nodes
  const handleCircuitApply = (data: {
    sources: Source[];
    lumped_elements: LumpedElement[];
    ports: Port[];
    appended_nodes: Array<{ index: number; label: string }>;
  }) => {
    const elementId = selectedElementId;
    if (!elementId) return;
    dispatch(setElementCircuit({
      elementId,
      sources: data.sources,
      lumped_elements: data.lumped_elements,
      ports: data.ports,
      appended_nodes: data.appended_nodes,
    }));
    dispatch(addNotification({
      id: Date.now(),
      message: 'Circuit updated',
      severity: 'success',
      duration: 3000,
    }));
    // Trigger auto-save
    setTriggerSave(prev => prev + 1);
  };

  // Get terminal node indices for the selected element
  const getTerminalNodeIndices = (element: typeof elements[number]): number[] => {
    if (element.type === 'custom') {
      const cfg = element.config as { nodes?: Array<{ id: number; nodeType?: string; type?: string }> };
      if (cfg?.nodes) {
        return cfg.nodes
          .filter((n) => n.nodeType === 'terminal' || n.type === 'terminal')
          .map((n) => n.id);
      }
    }
    // For built-in types: use source nodes as terminals (the feed gap nodes)
    const indices = new Set<number>();
    for (const src of element.sources || []) {
      if (src.node_start != null && src.node_start > 0) indices.add(src.node_start);
      if (src.node_end != null && src.node_end > 0) indices.add(src.node_end);
    }
    return Array.from(indices);
  };

  // Workflow steps (shared shell): status per step, Next
  const viewCount = useAppSelector((state) => state.postprocessing.viewConfigurations.length);
  const peec = peecProgress({
    elements,
    solved: solverWorkflowState !== 'idle',
    resultsStale: !!solverState.resultsStale,
    viewCount,
  });
  const stepStatus = stepStatuses(PEEC_STEPS, peec.done, peec.attention);
  const next = nextStep(PEEC_STEPS, stepStatus);
  const activeStep = PEEC_STEPS.find((s) => s.id === currentTab)!;
  // Right panel: the project's documentation (as before) or Learn
  const [chosenPanelTab, setPanelTab] = useState<SidePanelTab | null>(null);
  const panelTab: SidePanelTab = chosenPanelTab ?? (projectId ? 'docs' : 'learn');

  // Element selection handler
  const handleElementSelect = (elementId: string) => {
    dispatch(setSelectedElement(elementId));
    // Close doc panel so properties panel can show on the Designer tab
    if (docPanelOpen && currentTab === 'designer') {
      dispatch(closeDocPanel());
    }
  };

  // Color change handler
  const handleColorChange = (elementId: string, color: string) => {
    console.log('Color changed:', elementId, color);
    dispatch(setElementColor({ id: elementId, color }));
    // Trigger auto-save after state update
    setTriggerSave(prev => prev + 1);
  };

  // Position change handler
  const handlePositionChange = (elementId: string, position: [number, number, number]) => {
    console.log('Position changed:', elementId, position);
    dispatch(setElementPosition({ id: elementId, position }));
    // Trigger auto-save after state update
    setTriggerSave(prev => prev + 1);
  };

  // Rotation change handler
  const handleRotationChange = (elementId: string, rotation: [number, number, number]) => {
    console.log('Rotation changed:', elementId, rotation);
    dispatch(setElementRotation({ id: elementId, rotation }));
    // Trigger auto-save after state update
    setTriggerSave(prev => prev + 1);
  };

  // Orientation change handler — re-meshes element via preprocessor
  const remeshOrientationDebounced = useMemo(
    () => debounce(async (elementId: string, orientation: [number, number, number]) => {
      // Validate that the orientation vector is not zero
      if (orientation[0] === 0 && orientation[1] === 0 && orientation[2] === 0) {
        return;
      }
      console.log('Orientation changed, re-meshing:', elementId, orientation);
      try {
        await dispatch(remeshElementOrientation({ elementId, orientation })).unwrap();
        dispatch(showSuccess('Mesh updated with new orientation', 2000));
        // Trigger auto-save after re-mesh
        setTriggerSave(prev => prev + 1);
      } catch (error) {
        console.error('Re-mesh failed:', error);
        dispatch(showError(`Failed to update orientation: ${errorMessage(error, 'unknown error')}`, 5000));
      }
    }, 500),
    [dispatch],
  );

  const handleOrientationChange = (elementId: string, orientation: [number, number, number]) => {
    remeshOrientationDebounced(elementId, orientation);
  };

  const handleSourceChange = (elementId: string, source: Source) => {
    dispatch(updateElementSource({ elementId, source }));
  };

  // Element management handlers
  const handleElementRename = (elementId: string, newName: string) => {
    dispatch(updateElement({ id: elementId, updates: { name: newName } }));
    dispatch(addNotification({
      id: Date.now(),
      message: `Element renamed to "${newName}"`,
      severity: 'success',
      duration: 3000,
    }));
  };

  const handleElementDuplicate = (elementId: string) => {
    dispatch(duplicateElement(elementId));
    dispatch(addNotification({
      id: Date.now(),
      message: 'Element duplicated',
      severity: 'success',
      duration: 3000,
    }));
  };

  const handleElementDelete = (elementId: string) => {
    dispatch(removeElement(elementId));
    dispatch(addNotification({
      id: Date.now(),
      message: 'Element deleted',
      severity: 'success',
      duration: 3000,
    }));
  };

  const handleElementLock = (elementId: string, locked: boolean) => {
    dispatch(setElementLocked({ id: elementId, locked }));
  };

  const handleElementVisibilityToggle = (elementId: string, visible: boolean) => {
    dispatch(setElementVisibility({ id: elementId, visible }));
  };

  const handleAnalysisAction = async (action: string) => {
    console.log('Analysis action:', action);

    if (action === 'validate-geometry') {
      const issues = validateGeometry(elements || [], currentFrequency ? currentFrequency * 1e6 : undefined);
      if (issues.length === 0) {
        dispatch(addNotification({
          id: Date.now(),
          message: 'Geometry validation passed — no issues found.',
          severity: 'success',
          duration: 4000,
        }));
      } else {
        const errors = issues.filter((i) => i.severity === 'error');
        const warnings = issues.filter((i) => i.severity === 'warning');
        const summary = [
          errors.length > 0 ? `${errors.length} error(s)` : '',
          warnings.length > 0 ? `${warnings.length} warning(s)` : '',
        ].filter(Boolean).join(', ');
        const details = issues
          .map((i) => `[${i.element}] ${i.message}`)
          .join('\n');
        dispatch(addNotification({
          id: Date.now(),
          message: `Geometry validation: ${summary}.\n${details}`,
          severity: errors.length > 0 ? 'error' : 'warning',
          duration: 8000,
        }));
      }
      return;
    }

    if (action === 'generate-mesh') {
      dispatch(addNotification({
        id: Date.now(),
        message: 'Mesh is automatically generated when antenna is created.',
        severity: 'info',
        duration: 4000,
      }));
    }
  };

  const handleViewOption = (option: string) => {
    if (option === 'toggle-grid') {
      setGridVisible(!gridVisible);
    } else if (option === 'toggle-camera') {
      setCameraMode((mode) => (mode === 'perspective' ? 'orthographic' : 'perspective'));
    } else if (option === 'view-front' || option === 'view-side' || option === 'view-top') {
      scene3DRef.current?.setView(option.slice(5) as ViewPreset);
    }
  };

  const scene3DRef = useRef<Scene3DHandle>(null);

  const handleZoomIn = () => {
    console.log('[DesignPage] Zoom in triggered');
    scene3DRef.current?.zoomIn();
  };

  const handleZoomOut = () => {
    console.log('[DesignPage] Zoom out triggered');
    scene3DRef.current?.zoomOut();
  };

  const handleResetView = () => {
    console.log('[DesignPage] Reset view triggered');
    scene3DRef.current?.resetView();
  };

  const handleToggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
    if (!isFullscreen) {
      document.documentElement.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  };

  // ── Submission handlers ──────────────────────────────────────────────────
  const handleSubmitClick = () => {
    setSubmitDialogOpen(true);
  };

  const handleSubmitConfirm = async () => {
    if (!sourceCourseId || !currentProject?.id) return;
    const result = await dispatch(
      submitProjectThunk({
        courseId: sourceCourseId,
        projectId: String(currentProject.id),
      }),
    );
    if (submitProjectThunk.fulfilled.match(result)) {
      setSubmitDialogOpen(false);
      dispatch(showSuccess('Project submitted successfully!'));
    }
  };

  if (loadError && loadError.projectId === projectId) {
    return (
      <Box sx={{ textAlign: 'center', py: 10, px: 2 }}>
        <Typography variant="h5" gutterBottom>{loadError.title}</Typography>
        <Typography variant="body1" sx={{ color: 'text.secondary', mb: 3 }}>{loadError.message}</Typography>
        <Button variant="contained" onClick={() => navigate('/projects')}>My projects</Button>
      </Box>
    );
  }

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Read-only submission preview banner */}
      {isReadOnly && (
        <Alert
          severity="warning"
          icon={<LockIcon fontSize="small" />}
          sx={{ borderRadius: 0, py: 0.5, flexShrink: 0 }}
          action={
            readOnlyBackUrl ? (
              <Button
                size="small"
                color="inherit"
                startIcon={<BackIcon />}
                onClick={() => navigate(readOnlyBackUrl)}
              >
                Back to Submissions
              </Button>
            ) : undefined
          }
        >
          <strong>Read-Only Submission Preview</strong> — No changes will be saved.
        </Alert>
      )}
      {/* Tab Navigation */}
      <WorkflowBar
        steps={PEEC_STEPS}
        statuses={stepStatus}
        active={currentTab}
        onChange={handleTabChange}
        notes={peec.notes}
        next={next}
        panelOpen={docPanelOpen}
        onTogglePanel={() => dispatch(toggleDocPanel())}
      />

      {/* Tab Content + Documentation Panel */}
      <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Tab Content */}
        <Box sx={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      {currentTab === 'designer' && (
      <DesignCanvas
        elements={elements}
        selectedElementId={selectedElementId}
        onElementSelect={handleElementSelect}
        mesh={mesh || undefined} // Keep for backward compatibility
        currentDistribution={currentDistribution || undefined} // Pass solver results
        hideRightPanel={docPanelOpen}
        gridVisible={gridVisible}
        cameraMode={cameraMode}
        scene3DRef={scene3DRef}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onResetView={handleResetView}
        onToggleGrid={() => handleViewOption('toggle-grid')}
        onViewPreset={(preset) => handleViewOption(`view-${preset}`)}
        onToggleCameraMode={() => handleViewOption('toggle-camera')}
        onToggleFullscreen={handleToggleFullscreen}
        isFullscreen={isFullscreen}
        leftPanel={
          <TreeViewPanel
            elements={elements}
            selectedElementId={selectedElementId}
            onElementSelect={handleElementSelect}
            onElementDelete={handleElementDelete}
            onElementDuplicate={handleElementDuplicate}
            onElementRename={handleElementRename}
            onElementEdit={handleEditElement}
            onElementLock={handleElementLock}
            onElementVisibilityToggle={handleElementVisibilityToggle}
            // Legacy props for backward compatibility
            mesh={mesh || undefined}
            sources={sources}
            lumpedElements={lumpedElements}
            antennaType={antennaType ? `${antennaType.charAt(0).toUpperCase()}${antennaType.slice(1)} Antenna` : 'Antenna'}
            selectedNodeId={selectedNodeId || undefined}
            onSelectNode={setSelectedNodeId}
          />
        }
        rightPanel={
          <PropertiesPanel
            antennaElement={
              selectedElementId
                ? elements?.find(el => el.id === selectedElementId)
                : undefined
            }
            onColorChange={handleColorChange}
            onPositionChange={handlePositionChange}
            onRotationChange={handleRotationChange}
            onOrientationChange={handleOrientationChange}
            onSourceChange={handleSourceChange}
            selectedElement={
              selectedNodeId && !selectedElementId
                ? {
                    id: selectedNodeId,
                    type: 'edge',
                    properties: {
                      startNode: {
                        label: 'Start Node',
                        value: '0',
                        type: 'text',
                        editable: false,
                      },
                      endNode: {
                        label: 'End Node',
                        value: '1',
                        type: 'text',
                        editable: false,
                      },
                      radius: {
                        label: 'Radius',
                        value: 0.001,
                        type: 'number',
                        unit: 'm',
                        editable: true,
                      },
                      material: {
                        label: 'Material',
                        value: 'copper',
                        type: 'select',
                        options: ['copper', 'aluminum', 'steel'],
                        editable: true,
                      },
                    },
                  }
                : null
            }
          />
        }
        topToolbar={
          <RibbonMenu
            currentTab={currentTab}
            onAntennaTypeSelect={handleAntennaTypeSelect}
            onAnalysisAction={handleAnalysisAction}
            onViewOption={handleViewOption}
            solverStatus={solverStatus}
            solverProgress={solverProgress}
            showSubmit={!!sourceCourseId && !isReadOnly}
            onSubmit={handleSubmitClick}
            designerExtra={
              OptimizeButton && !isReadOnly ? (
                <Suspense fallback={null}>
                  <OptimizeButton projectId={projectId} />
                </Suspense>
              ) : undefined
            }
          />
        }
        bottomPanel={
          <ResultsPanel
            onClose={() => setShowResultsPanel(false)}
            impedance={results?.input_impedance}
            currentDistribution={currentDistribution || undefined}
            radiationPattern={radiationPattern || undefined}
            isLoadingPattern={false}
          />
        }
        showResultsPanel={showResultsPanel}
      />
      )}

      {/* Circuit Tab: sources, loads and ports of the selected antenna */}
      {currentTab === 'circuit' && stepStatus.circuit !== 'locked' && (
        <CircuitTab
          elements={elements}
          selectedElementId={selectedElementId}
          onSelect={(id) => dispatch(setSelectedElement(id))}
          onApply={handleCircuitApply}
          terminalNodeIndices={getTerminalNodeIndices}
          readOnly={isReadOnly}
        />
      )}

      {/* A locked step explains what has to be done first */}
      {stepStatus[currentTab] === 'locked' && <LockedStep step={activeStep} steps={PEEC_STEPS} />}

      {/* Solver Tab */}
      {currentTab === 'solver' && stepStatus.solver !== 'locked' && (
        <SolverTab
          elements={elements}
          selectedElementId={selectedElementId}
          onElementSelect={handleElementSelect}
          onElementVisibilityToggle={handleElementVisibilityToggle}
          solverStatus={solvableStatus}
        />
      )}

      {/* Postprocessing Tab (placeholder) */}
      {currentTab === 'postprocessing' && stepStatus.postprocessing !== 'locked' && (
        <PostprocessingTab
          solverState={solverWorkflowState}
          elements={elements}
          requestedFields={requestedFields}
          directivityRequested={directivityRequested}
          fieldResults={fieldResults}
          currentFrequency={currentFrequency}
          frequencySweep={frequencySweep}
          fieldData={fieldData}
          projectName={currentProject?.name}
        />
      )}
        </Box>

        {/* Right panel (all tabs): the project's documentation, or Learn */}
        {docPanelOpen && (
          <SidePanel projectId={projectId} tab={panelTab} onTabChange={setPanelTab} step={activeStep} />
        )}
      </Box>

      {/* Antenna Configuration Dialogs */}
      <DipoleDialog
        open={dipoleDialogOpen}
        onClose={() => setDipoleDialogOpen(false)}
        onGenerate={handleDipoleGenerate}
      />
      <LoopDialog
        open={loopDialogOpen}
        onClose={() => setLoopDialogOpen(false)}
        onGenerate={handleLoopGenerate}
      />
      <RodDialog
        open={rodDialogOpen}
        onClose={() => setRodDialogOpen(false)}
        onGenerate={handleRodGenerate}
        loading={meshGenerating}
      />
      <CustomAntennaDialog
        open={customDialogOpen}
        onClose={() => { setCustomDialogOpen(false); setEditingCustomElement(null); }}
        onGenerate={handleCustomGenerate}
        initialData={(() => {
          if (!editingCustomElement) return undefined;
          const el = elements.find((e) => e.id === editingCustomElement);
          if (!el || el.type !== 'custom') return undefined;
          // Stored config: flat or {parameters}; older projects may use index/position/start/end
          type LooseNode = { id?: number; index?: number; x?: number; y?: number; z?: number; position?: number[] };
          type LooseEdge = { node_start?: number; node_end?: number; start?: number; end?: number; radius?: number };
          const stored = el.config as Partial<CustomConfig> & { parameters?: Partial<CustomConfig> };
          const cfg = (stored.parameters ?? stored) as { nodes?: LooseNode[]; edges?: LooseEdge[] };
          // Fallback: the mesh ([x, y, z] nodes, 1-based [start, end] edges)
          const meshNodes: LooseNode[] = (el.mesh?.nodes ?? []).map((p, i) => ({ id: i + 1, x: p[0], y: p[1], z: p[2] }));
          const meshEdges: LooseEdge[] = (el.mesh?.edges ?? []).map((e, i) => ({
            node_start: e[0], node_end: e[1], radius: el.mesh?.radii?.[i],
          }));
          const sourceIds = (el.sources ?? []).flatMap((s) =>
            [s.node_start, s.node_end].filter((id): id is number => id != null && id > 0)
          );
          return {
            elementId: el.id,
            name: el.name,
            nodes: (cfg.nodes ?? meshNodes).map((n) => ({
              id: n.id ?? n.index,
              x: n.x ?? n.position?.[0] ?? 0,
              y: n.y ?? n.position?.[1] ?? 0,
              z: n.z ?? n.position?.[2] ?? 0,
            })),
            edges: (cfg.edges ?? meshEdges).map((e) => ({
              node_start: e.node_start ?? e.start,
              node_end: e.node_end ?? e.end,
              radius: e.radius,
            })),
            sourceNodeIds: sourceIds,
          };
        })()}
      />
      <LumpedElementDialog
        open={lumpedDialogOpen}
        onClose={() => setLumpedDialogOpen(false)}
        onAdd={handleAddLumpedElement}
        loading={false}
        elements={elements}
      />
      <SourceDialog
        open={sourceDialogOpen}
        onClose={() => setSourceDialogOpen(false)}
        onAdd={handleAddSource}
        loading={false}
        elements={elements}
      />

      {/* Postprocessing Dialogs */}
      <AddViewDialog />
      <AddAntennaElementDialog />
      <AddFieldVisualizationDialog />
      <AddScalarPlotDialog />

      {/* Submit to Course Dialog */}
      <SubmitDialog
        open={submitDialogOpen}
        onClose={() => setSubmitDialogOpen(false)}
        onConfirm={handleSubmitConfirm}
        projectName={currentProject?.name ?? 'Untitled'}
        courseName={projectFolder?.name}
        examinerName={(projectFolder as { examiner_name?: string } | null | undefined)?.examiner_name}
        loading={submitLoading}
        error={submitError}
      />

      {/* Auto-save indicator */}
      <Snackbar
        open={showSaveIndicator}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        sx={{ mb: 2, mr: 2 }}
      >
        <Alert
          severity={saveStatus === 'saved' ? 'success' : saveStatus === 'error' ? 'error' : 'info'}
          variant="filled"
          sx={{ minWidth: 250 }}
        >
          {saveStatus === 'saving' && 'Saving...'}
          {saveStatus === 'saved' && '✓ Project saved'}
          {saveStatus === 'error' && saveError && saveError}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default DesignPage;
