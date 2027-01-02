/**
 * Preprocessor API client
 * Handles antenna geometry creation and mesh generation
 */

import { preprocessorClient, handleApiResponse } from './client'
import type {
  DipoleConfig,
  LoopConfig,
  RodConfig,
  CustomConfig,
  PreprocessorResponse,
  LumpedElement,
  Source,
} from '@/types/models'

// ============================================================================
// Health Check
// ============================================================================

export const checkHealth = async (): Promise<{ status: string }> => {
  const response = await preprocessorClient.get('/health')
  return handleApiResponse(response)
}

// ============================================================================
// Antenna Builders
// ============================================================================

/**
 * Create a dipole antenna
 */
export const createDipole = async (
  config: DipoleConfig
): Promise<PreprocessorResponse> => {
  const response = await preprocessorClient.post('/api/antenna/dipole', config)
  return handleApiResponse(response)
}

/**
 * Create a loop antenna (circular, rectangular, or polygon)
 */
export const createLoop = async (config: LoopConfig): Promise<PreprocessorResponse> => {
  const response = await preprocessorClient.post('/api/antenna/loop', config)
  return handleApiResponse(response)
}

/**
 * Create a rod (monopole) antenna
 */
export const createRod = async (config: RodConfig): Promise<PreprocessorResponse> => {
  const response = await preprocessorClient.post('/api/antenna/rod', config)
  return handleApiResponse(response)
}

/**
 * Create a custom antenna from explicit node/edge definitions
 */
export const createCustom = async (config: CustomConfig): Promise<PreprocessorResponse> => {
  const response = await preprocessorClient.post('/api/antenna/custom', config)
  return handleApiResponse(response)
}

// ============================================================================
// Mesh Operations
// ============================================================================

// ============================================================================
// Convenience wrappers for dialogs
// ============================================================================

/**
 * Generate dipole mesh from dialog form data
 */
export const generateDipoleMesh = async (formData: {
  name: string;
  length: number;
  radius: number;
  gap: number;
  frequency: number;
  segments: number;
  feedType: 'gap' | 'balanced';
  sourceType?: 'voltage' | 'current';
  sourceAmplitude?: number;
  sourcePhase?: number;
  position?: { x: number; y: number; z: number };
  orientation?: { x: number; y: number; z: number };
}): Promise<PreprocessorResponse> => {
  // Use orientation vector directly (backend will normalize it)
  const orientX = formData.orientation?.x || 0;
  const orientY = formData.orientation?.y || 0;
  const orientZ = formData.orientation?.z || 1; // Default to Z-axis

  // Convert polar (amplitude + phase) to cartesian (real + imag)
  const amplitude = formData.sourceAmplitude ?? 1;
  const phaseDeg = formData.sourcePhase ?? 0;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const real = amplitude * Math.cos(phaseRad);
  const imag = amplitude * Math.sin(phaseRad);

  const config: DipoleConfig = {
    length: formData.length,
    wire_radius: formData.radius,
    gap: formData.gap,
    segments: formData.segments,
    balanced_feed: formData.feedType === 'balanced',
    // Always generate at origin - frontend will apply position offset
    center_position: [0, 0, 0],
    // Use orientation vector directly
    orientation: [orientX, orientY, orientZ],
    // Source from dialog configuration
    source: {
      type: formData.sourceType || 'voltage',
      amplitude: { real, imag },
      node_start: 1,
      node_end: 2,
      position: 'center',
    },
  };

  return createDipole(config);
};

/**
 * Generate loop mesh from dialog form data
 */
export const generateLoopMesh = async (formData: {
  name: string;
  radius: number;
  wireRadius: number;
  feedGap: number;
  frequency: number;
  segments: number;
  sourceType?: 'voltage' | 'current';
  sourceAmplitude?: number;
  sourcePhase?: number;
  position?: { x: number; y: number; z: number };
  orientation?: { rotX: number; rotY: number; rotZ: number };
}): Promise<PreprocessorResponse> => {
  // Convert polar (amplitude + phase) to cartesian (real + imag)
  const amplitude = formData.sourceAmplitude ?? 1;
  const phaseDeg = formData.sourcePhase ?? 0;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const real = amplitude * Math.cos(phaseRad);
  const imag = amplitude * Math.sin(phaseRad);

  const config: LoopConfig = {
    loop_type: 'circular',
    radius: formData.radius,
    wire_radius: formData.wireRadius,
    gap: formData.feedGap,
    segments: formData.segments,
    // Always generate at origin - frontend will apply position offset
    center_position: [0, 0, 0] as [number, number, number],
    normal_vector: [0, 0, 1] as [number, number, number],
    source: {
      type: formData.sourceType || 'voltage',
      amplitude: { real, imag },
      series_R: 0.0,
      series_L: 0.0,
      series_C_inv: 0.0,
      tag: 'Feed',
    },
  };

  return createLoop(config);
};

/** Fields of the rod dialog that generateRodMesh reads (metres). */
export interface RodFormInput {
  start_x: number
  start_y: number
  start_z: number
  end_x: number
  end_y: number
  end_z: number
  radius: number
  segments: number
}

/** Fields of the lumped-element dialog (capacitors arrive as 1/C, converted by the dialog). */
export interface LumpedElementFormInput {
  node1: number
  node2: number
  antennaId?: string
  element_type: string
  resistance?: number
  inductance?: number
  capacitance_inv?: number
}

/** Fields of the source dialog. */
export interface SourceFormInput {
  type: 'voltage' | 'current'
  value: number
  node1: number
  node2: number
  seriesR?: number
  seriesL?: number
  seriesC?: number
  antennaId?: string
}

// Wrapper function for rod dialog
export async function generateRodMesh(formData: RodFormInput): Promise<PreprocessorResponse> {
  const startPoint: [number, number, number] = [formData.start_x, formData.start_y, formData.start_z]
  const endPoint: [number, number, number] = [formData.end_x, formData.end_y, formData.end_z]
  const dx = endPoint[0] - startPoint[0]
  const dy = endPoint[1] - startPoint[1]
  const dz = endPoint[2] - startPoint[2]
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const direction: [number, number, number] = length > 0 ? [dx / length, dy / length, dz / length] : [0, 0, 1]

  const config: RodConfig = {
    length,
    base_position: startPoint,
    direction,
    wire_radius: formData.radius,
    segments: formData.segments,
    start_point: startPoint,
    end_point: endPoint,
  }

  return createRod(config)
}

/**
 * Generate custom antenna mesh from dialog form data
 */
export const generateCustomMesh = async (formData: {
  name: string
  nodes: Array<{ id: number; x: number; y: number; z: number; radius?: number }>
  edges: Array<{ node_start: number; node_end: number; radius?: number }>
  sources?: Array<{
    type: 'voltage' | 'current'
    amplitude: { real: number; imag: number }
    node_start: number
    node_end: number
    series_R?: number
    series_L?: number
    series_C_inv?: number
    tag?: string
  }>
  lumped_elements?: Array<{
    type: string
    R?: number
    L?: number
    C_inv?: number
    node_start: number
    node_end: number
    tag?: string
  }>
  variable_context?: Array<{ name: string; expression: string; unit?: string; description?: string }>
}): Promise<PreprocessorResponse> => {
  const config: CustomConfig = {
    name: formData.name,
    nodes: formData.nodes.map(({ id, x, y, z, radius }) => ({ id, x, y, z, ...(radius != null ? { radius } : {}) })),
    edges: formData.edges,
    sources: formData.sources,
    lumped_elements: formData.lumped_elements,
    variable_context: formData.variable_context,
  }
  return createCustom(config)
}

// Wrapper function for lumped element dialog
export async function addLumpedElementToMesh(formData: LumpedElementFormInput): Promise<LumpedElement> {
  // Convert dialog data to LumpedElement shape
  // Since backend doesn't have a separate endpoint for adding lumped elements,
  // we just return the converted data structure to be stored in Redux
  // and included in the next antenna creation/solver call

  const base: LumpedElement = {
    type: 'rlc',
    node_start: formData.node1,
    node_end: formData.node2,
    R: 0,
    L: 0,
    C_inv: 0,
    tag: formData.antennaId ? `Element on ${formData.antennaId}` : undefined,
  }

  if (formData.element_type === 'R') {
    return { ...base, type: 'resistor', R: formData.resistance }
  }

  if (formData.element_type === 'L') {
    return { ...base, type: 'inductor', L: formData.inductance }
  }

  if (formData.element_type === 'C') {
    return { ...base, type: 'capacitor', C_inv: formData.capacitance_inv }
  }

  // RLC combined (should not happen with current UI, but kept for safety)
  return {
    ...base,
    type: 'rlc',
    R: formData.resistance || 0,
    L: formData.inductance || 0,
    C_inv: formData.capacitance_inv || 0,
  }
}

// Wrapper function for source dialog
export async function addSourceToMesh(formData: SourceFormInput): Promise<Source> {
  // Convert dialog data to Source shape
  // Since backend doesn't have a separate endpoint for adding sources,
  // we just return the converted data structure to be stored in Redux
  // and included in the next solver call

  const source: Source = {
    type: formData.type, // 'voltage' or 'current'
    amplitude: { real: formData.value, imag: 0 }, // Assuming real amplitude from UI
    node_start: formData.node1,
    node_end: formData.node2,
    series_R: formData.seriesR || 0,
    series_L: formData.seriesL || 0,
    series_C_inv: formData.seriesC && formData.seriesC > 0 ? 1 / formData.seriesC : 0, // Convert C to C_inv
    tag: formData.antennaId ? `Source on ${formData.antennaId}` : undefined,
  }

  return source
}

// Export all functions as a single object (kept at bottom for clarity)
const preprocessorApi = {
  checkHealth,
  createDipole,
  createLoop,
  createRod,
  createCustom,
  generateDipoleMesh,
  generateLoopMesh,
  generateRodMesh,
  generateCustomMesh,
  addLumpedElementToMesh,
  addSourceToMesh,
}

export default preprocessorApi
